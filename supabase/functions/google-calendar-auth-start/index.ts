// Starts the Google Calendar OAuth flow. Called from the browser via
// supabase.functions.invoke() (so the caller's JWT is forwarded and RLS-
// checked below) — returns the Google consent URL as JSON rather than an
// HTTP redirect, since the caller is a fetch, not a top-level navigation;
// the frontend does `window.location.href = data.url` itself to perform
// the actual navigation to Google.
//
// GOOGLE_CLIENT_SECRET is never read here — the authorization-code request
// (this step) only ever needs the client_id; the secret is only used later,
// server-side, in google-calendar-callback's token exchange.
import { createClient } from "npm:@supabase/supabase-js@2";

// Known real frontend origins. Cloudflare preview URLs
// (*-persea-os.pachecootami.workers.dev) are deliberately NOT included —
// only the production/staging Worker URL, the Cloudflare Pages staging/test
// deployment, the app.naymurta.com production domain, and local dev.
// Also doubles as the CORS allowlist below instead of a bare "*".
const ALLOWED_ORIGINS = ["http://localhost:8934", "https://persea-os.pachecootami.workers.dev", "https://persea-os-pages.pages.dev", "https://app.naymurta.com"];
function resolveOrigin(req: Request): string {
  const origin = req.headers.get("Origin");
  if (origin && ALLOWED_ORIGINS.includes(origin)) return origin;
  return Deno.env.get("APP_BASE_URL") || ALLOWED_ORIGINS[0];
}
function corsHeadersFor(req: Request) {
  const origin = req.headers.get("Origin");
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors } });
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmacSign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return toBase64Url(new Uint8Array(sig));
}

// Every internal role gets her own Google connection (calendar_connections
// is keyed by internal_user_id) — the callback learns which agenda page to
// return to from the signed state.
const RETURN_PATH_BY_ROLE: Record<string, string> = {
  admin: "/admin/agenda.html",
  assistant: "/assistant/agenda.html",
};

// state = base64url(payload_json) + "." + base64url(HMAC-SHA256(payload_json)).
async function buildSignedState(secret: string, uid: string, origin: string, returnPath: string): Promise<string> {
  const payload = JSON.stringify({ uid, iat: Date.now(), nonce: crypto.randomUUID(), origin, returnPath });
  const payloadB64 = toBase64Url(new TextEncoder().encode(payload));
  const sig = await hmacSign(secret, payloadB64);
  return `${payloadB64}.${sig}`;
}

Deno.serve(async (req) => {
  const cors = corsHeadersFor(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405, cors);
  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "não autenticado" }, 401, cors);

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!profile || !["admin", "assistant"].includes(profile.role)) {
      return json({ error: "apenas admin ou assistente podem conectar o Google Calendar" }, 403, cors);
    }

    const CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID");
    const REDIRECT_URI = Deno.env.get("GOOGLE_CALENDAR_REDIRECT_URI");
    const STATE_SECRET = Deno.env.get("GOOGLE_OAUTH_STATE_SECRET");
    if (!CLIENT_ID || !REDIRECT_URI || !STATE_SECRET) {
      return json({ error: "Google Calendar OAuth não configurado (faltam secrets)" }, 500, cors);
    }

    const returnPath = RETURN_PATH_BY_ROLE[profile.role];
    const state = await buildSignedState(STATE_SECRET, user.id, resolveOrigin(req), returnPath);

    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      // calendar.events: read/create/update/cancel events + Meet links.
      // drive.meet.readonly: list/download the files Google Meet creates
      // (recordings, transcripts).
      // drive.readonly (Dez 2026): Google refuses to EXPORT Meet transcripts
      // (Google Docs) as text under drive.meet.readonly alone, which blocked
      // copying them into PERSEA (meet-transcripts-sync) and the student
      // insights. Read-only: PERSEA never writes, moves or deletes Drive files.
      scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.meet.readonly https://www.googleapis.com/auth/drive.readonly",
      access_type: "offline", // required for Google to ever issue a refresh_token
      prompt: "consent", // forces the consent screen (and a fresh refresh_token) even on reconnect
      include_granted_scopes: "true",
      state,
    });

    return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` }, 200, cors);
  } catch (e) {
    return json({ error: String(e) }, 500, cors);
  }
});
