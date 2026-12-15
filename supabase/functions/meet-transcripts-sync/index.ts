// Copies the TEXT of Meet transcripts into PERSEA (Dez 2026), so students
// read them inside the app. The transcripts are Google Docs in Nay's Drive,
// not shared with the students: opening the Drive link asked them to request
// access. The Google connection only reads Meet files (drive.meet.readonly),
// so instead of changing sharing, this exports each transcript as plain text
// and saves it on its google_meet_drive_artifacts row (transcript_text),
// which the student can already read (RLS: her own matched files).
//
// Runs every 15 minutes (pg_cron → net.http_post with the vault token
// meet_transcripts_token, see migration 20261210170000). Each run handles up
// to 25 transcripts without text; a file that fails is retried up to 5 times.
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const DOC = "application/vnd.google-apps.document";

async function accessTokenFor(refreshToken: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CLIENT_ID")!, client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET")!,
      refresh_token: refreshToken, grant_type: "refresh_token",
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error_description || j.error || "token refresh failed");
  return j.access_token as string;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: expected } = await db.rpc("meet_transcripts_token");
  if (!expected || req.headers.get("x-internal-token") !== expected) return json({ error: "forbidden" }, 403);

  const { data: rows } = await db.from("google_meet_drive_artifacts")
    .select("id, google_drive_file_id, mime_type, discovered_by, transcript_attempts")
    .eq("artifact_type", "transcript").is("transcript_text", null).is("ignored_at", null)
    .lt("transcript_attempts", 5).order("discovered_at", { ascending: false }).limit(25);
  if (!rows?.length) return json({ ok: true, saved: 0 });

  // Connections: the staff account that found the file, else any admin's.
  const { data: conns } = await db.from("calendar_connections")
    .select("internal_user_id, refresh_token, status, profiles!inner(role)")
    .eq("provider", "google").eq("status", "connected").not("refresh_token", "is", null);
  const tokens = new Map<string, string>();
  const tokenFor = async (userId: string | null) => {
    const conn = (conns || []).find((c: any) => c.internal_user_id === userId)
      || (conns || []).find((c: any) => c.profiles?.role === "admin");
    if (!conn) return null;
    if (!tokens.has(conn.internal_user_id)) tokens.set(conn.internal_user_id, await accessTokenFor(conn.refresh_token));
    return tokens.get(conn.internal_user_id)!;
  };

  const report = { saved: 0, failed: [] as string[] };
  for (const r of rows) {
    try {
      const token = await tokenFor(r.discovered_by);
      if (!token) { report.failed.push(`${r.id}: no Google connection`); break; }
      const id = encodeURIComponent(r.google_drive_file_id);
      const res = r.mime_type === DOC || !r.mime_type
        ? await fetch(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=text/plain`, { headers: { Authorization: `Bearer ${token}` } })
        : await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error?.message || `HTTP ${res.status}`);
      }
      const text = (await res.text()).replace(/^\uFEFF/, "").trim();
      await db.from("google_meet_drive_artifacts").update({
        transcript_text: text.slice(0, 400000), transcript_fetched_at: new Date().toISOString(), transcript_error: null,
      }).eq("id", r.id);
      report.saved++;
    } catch (e) {
      // "Not granted" means the Google connection lacks Drive read access
      // (it was made before drive.readonly was requested). Every file would
      // fail the same way, so stop here without spending retries: the job
      // starts copying by itself once Nay reconnects Google on the Agenda.
      if (/not granted|insufficient.*(scope|permission)/i.test(String(e))) {
        await db.from("google_meet_drive_artifacts").update({ transcript_error: "aguardando permissão de leitura do Google Drive" }).eq("id", r.id);
        report.failed.push("permission: reconnect Google with Drive read access");
        break;
      }
      await db.from("google_meet_drive_artifacts").update({
        transcript_attempts: (r.transcript_attempts || 0) + 1, transcript_error: String(e).slice(0, 300),
      }).eq("id", r.id);
      report.failed.push(`${r.id}: ${String(e).slice(0, 120)}`);
    }
  }
  if (report.failed.length) console.log("meet-transcripts-sync failures:", report.failed.join(" | "));
  return json({ ok: true, ...report });
});
