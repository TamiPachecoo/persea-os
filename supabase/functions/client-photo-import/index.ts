// Copies a student's profile photo onto PERSEA's own storage (bucket
// client-photos, public read) and points clients.photo_url at that copy
// (Dez 2026). Instagram CDN links expire within days and phones refuse to
// show them on another site, so a pasted link is never stored as is.
//
//   { client_id, url }  — staff: download that image link, save, update.
//   { all: true }       — admin: copy every student's current external
//                         photo link (a one-time move); returns which ones
//                         failed (expired link, or a page instead of an image).
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = ["http://localhost:8934", "https://persea-os.pachecootami.workers.dev", "https://persea-os-pages.pages.dev", "https://app.naymurta.com"];
function cors(req: Request) {
  const o = req.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": o && ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const MAX = 5 * 1024 * 1024;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif" };

Deno.serve(async (req) => {
  const h = cors(req);
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // The one-time bulk move can also be started from the database
    // (x-internal-token from the vault, like contracts-auto-sync).
    const internal = req.headers.get("x-internal-token");
    let me: { role: string } | null = null;
    let caller = db;
    if (internal) {
      const { data: tok } = await db.rpc("photo_import_token");
      if (!tok || internal !== tok) return json({ error: "forbidden" }, 403);
      me = { role: "admin" };
    } else {
      caller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
      const { data: { user } } = await caller.auth.getUser();
      if (!user) return json({ error: "não autenticado" }, 401);
      const { data: prof } = await caller.from("profiles").select("role").eq("id", user.id).maybeSingle();
      me = prof;
    }
    if (!me || !["admin", "assistant"].includes(me.role)) return json({ error: "apenas a equipe" }, 403);
    const base = `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/client-photos/`;

    const importOne = async (clientId: string, url: string): Promise<{ ok: true; photo_url: string } | { ok: false; reason: string }> => {
      if (!/^https?:\/\//i.test(url)) return { ok: false, reason: "link inválido" };
      if (url.startsWith(base)) return { ok: true, photo_url: url };
      let res: Response;
      try {
        res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (PERSEA photo import)", "Accept": "image/*" }, redirect: "follow" });
      } catch { return { ok: false, reason: "não foi possível abrir o link" }; }
      if (!res.ok) return { ok: false, reason: res.status === 403 || res.status === 410 ? "o link expirou" : `o link respondeu ${res.status}` };
      const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!EXT[type]) return { ok: false, reason: "o link é uma página, não uma imagem" };
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAX) return { ok: false, reason: "imagem maior que 5 MB" };
      const path = `${clientId}/${crypto.randomUUID()}.${EXT[type]}`;
      const { error: upErr } = await db.storage.from("client-photos").upload(path, bytes, { contentType: type });
      if (upErr) return { ok: false, reason: upErr.message };
      const photo_url = base + path;
      const { error: updErr } = await db.from("clients").update({ photo_url }).eq("id", clientId);
      if (updErr) return { ok: false, reason: updErr.message };
      return { ok: true, photo_url };
    };

    const body = await req.json();
    if (body?.all) {
      if (me.role !== "admin") return json({ error: "apenas admin" }, 403);
      const { data: rows } = await db.from("clients").select("id, full_name, photo_url").not("photo_url", "is", null).neq("photo_url", "");
      const imported: string[] = []; const failed: { name: string; reason: string }[] = [];
      for (const c of rows || []) {
        if (String(c.photo_url).startsWith(base)) continue;
        const r = await importOne(c.id, String(c.photo_url).trim());
        if (r.ok) imported.push(c.full_name); else failed.push({ name: c.full_name, reason: r.reason });
      }
      return json({ ok: true, imported, failed });
    }
    const { client_id, url } = body || {};
    if (!client_id || !url) return json({ error: "client_id e url são obrigatórios" }, 400);
    // Same visibility as the caller: the client must be readable by them.
    const { data: c } = await caller.from("clients").select("id").eq("id", client_id).maybeSingle();
    if (!c) return json({ error: "cliente não encontrada" }, 404);
    const r = await importOne(client_id, String(url).trim());
    return r.ok ? json(r) : json({ error: r.reason }, 422);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
