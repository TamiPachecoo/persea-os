// Runs every 10 minutes (pg_cron → net.http_post, see migration
// 20261201160000_contracts_auto_sync.sql). Two jobs, no staff click needed:
//
//  1. Contracts out for signature on Autentique: checks each one (same
//     classification as autentique-status). When every required signer has
//     signed, saves the signed PDF in signed-contracts, marks the contract
//     completed and logs it — exactly what the manual check does.
//  2. Signed contracts whose student has no app login yet: creates her
//     login and e-mails the access invite (same as invite-client's e-mail
//     path), then marks the contract access_invite_handled_at so it never
//     runs twice. If she already has a login (staff invited her by hand),
//     it only marks it. Demo clients and students without an e-mail are
//     skipped and left for staff. A failed invite (e.g. Supabase's e-mail
//     rate limit) is retried on the next run.
//
// Not callable from the browser: requires the x-internal-token kept in the
// vault (contracts_sync_token), which only the cron job sends.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP = "https://app.naymurta.com";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function classify(signatures: any[]): string {
  const required = (signatures || []).filter((s) => !!s?.action?.name);
  if (!required.length) return "ERROR";
  if (required.some((s) => !!s.rejected || !!s.biometric_rejected)) return "REJECTED";
  if (required.every((s) => !!s.signed)) return "COMPLETED";
  return "AWAITING_SIGNATURE";
}

async function autentique(token: string, query: string, variables: Record<string, unknown>) {
  const res = await fetch("https://api.autentique.com.br/v2/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return await res.json();
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: expected } = await db.rpc("contracts_sync_token");
  if (!expected || req.headers.get("x-internal-token") !== expected) return json({ error: "forbidden" }, 403);

  const report = { checked: 0, signed: [] as string[], invited: [] as string[], marked: 0, errors: [] as string[] };
  const now = () => new Date().toISOString();

  // 1. Pick up new signatures.
  const AUT = Deno.env.get("AUTENTIQUE_API_TOKEN");
  if (AUT) {
    const { data: pending } = await db.from("contracts").select("id, client_id, autentique_document_id")
      .not("autentique_document_id", "is", null).neq("status", "completed");
    for (const c of pending || []) {
      report.checked++;
      try {
        const r = await autentique(AUT, `query($id: UUID!) { document(id: $id) { files { signed }
          signatures { action { name } signed { created_at } rejected { created_at } biometric_rejected { created_at } } } }`, { id: c.autentique_document_id });
        if (r.errors) { report.errors.push(`${c.id}: ${r.errors[0]?.message}`); continue; }
        const doc = r.data?.document;
        if (classify(doc?.signatures) !== "COMPLETED" || !doc?.files?.signed) continue;
        const file = await fetch(doc.files.signed, { headers: { Authorization: `Bearer ${AUT}` } });
        if (!file.ok) { report.errors.push(`${c.id}: download ${file.status}`); continue; }
        const path = `${c.client_id}/${Date.now()}-assinado.pdf`;
        const { error: upErr } = await db.storage.from("signed-contracts").upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: "application/pdf" });
        if (upErr) { report.errors.push(`${c.id}: ${upErr.message}`); continue; }
        // Only flips a contract that is still not completed (a manual check
        // running at the same moment can't produce a second signed file row).
        const { data: upd, error: updErr } = await db.from("contracts").update({
          status: "completed", signed_file_path: path, signed_file_name: "contrato-assinado.pdf", signed_file_uploaded_at: now(),
        }).eq("id", c.id).neq("status", "completed").select("id");
        if (updErr) { report.errors.push(`${c.id}: ${updErr.message}`); continue; }
        if (!upd?.length) { await db.storage.from("signed-contracts").remove([path]); continue; }
        await db.from("client_activity_log").insert({ client_id: c.client_id, event_type: "contract_signed", occurred_at: now(),
          text: "Contrato assinado via Autentique — recebido automaticamente pelo sistema." });
        report.signed.push(c.id);
      } catch (e) { report.errors.push(`${c.id}: ${String(e)}`); }
    }
  }

  // 2. Signed → access invite, once.
  const { data: done } = await db.from("contracts").select("id, client_id, clients(id, full_name, email, is_demo, status, program_slug)")
    .eq("status", "completed").is("access_invite_handled_at", null);
  for (const c of done || []) {
    const client: any = (c as any).clients;
    if (!client) continue;
    try {
      const { data: prof } = await db.from("profiles").select("id").eq("client_id", client.id).maybeSingle();
      if (prof) { await db.from("contracts").update({ access_invite_handled_at: now() }).eq("id", c.id); report.marked++; continue; }
      if (client.is_demo || !client.email) continue; // staff handles these by hand
      const { data: invited, error: invErr } = await db.auth.admin.inviteUserByEmail(client.email, {
        data: { full_name: client.full_name, program_slug: client.program_slug || "persea" }, redirectTo: `${APP}/client/set-password.html`,
      });
      if (invErr || !invited?.user) { report.errors.push(`${client.id}: ${invErr?.message || "convite falhou"}`); continue; }
      const { data: same } = await db.from("profiles").select("id, role").eq("id", invited.user.id).maybeSingle();
      if (same && same.role !== "client") { report.errors.push(`${client.id}: e-mail pertence à equipe`); continue; }
      if (!same) {
        const { error: pErr } = await db.from("profiles").insert({ id: invited.user.id, role: "client", full_name: client.full_name, email: client.email, client_id: client.id });
        if (pErr) { report.errors.push(`${client.id}: ${pErr.message}`); continue; }
      }
      const upd: Record<string, unknown> = { access_status: "created" };
      if (client.status !== "active") upd.status = "active";
      await db.from("clients").update(upd).eq("id", client.id);
      await db.from("contracts").update({ access_invite_handled_at: now() }).eq("id", c.id);
      await db.from("client_activity_log").insert({ client_id: client.id, event_type: "access_invited", occurred_at: now(),
        text: `Contrato assinado — convite de acesso ao app enviado automaticamente para ${client.email}.` });
      report.invited.push(client.id);
    } catch (e) { report.errors.push(`${client.id}: ${String(e)}`); }
  }

  if (report.errors.length) console.log("contracts-auto-sync errors:", report.errors.join(" | "));
  return json({ ok: true, ...report });
});
