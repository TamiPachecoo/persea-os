// Inteligência da turma (Dez 2026). Only the people on
// public.insights_viewers (Nay and Tami for now) can run it or read it. Reads, for every active participant, the Meet transcripts copied into
// PERSEA (google_meet_drive_artifacts.transcript_text, see
// meet-transcripts-sync) and the team's notes (client_internal_notes, the
// agenda's prep/follow-up notes, WhatsApp notes), asks Claude for an analysis
// — who needs attention and why, needs and wants, content ideas for the
// group, recurring patterns — and stores the run in public.turma_insights.
//
// POST {action:"run", from?:"YYYY-MM-DD", to?:"YYYY-MM-DD"} reads only the
// meetings in that period (São Paulo dates; none = everything), so each run
// costs only what that period needs. It inserts a 'running' row, answers at once
// with its id and keeps working in the background (EdgeRuntime.waitUntil);
// the page polls the row. Needs the ANTHROPIC_API_KEY secret.
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@1.21.0";

const MODEL = "claude-opus-5-5";
const MAX_CHARS = 2_600_000; // ~700k tokens: well inside the 1M context

const ALLOWED_ORIGINS = ["http://localhost:8934", "https://persea-os.pachecootami.workers.dev", "https://persea-os-pages.pages.dev", "https://app.naymurta.com"];
function cors(req: Request) {
  const o = req.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": o && ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[3],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (b: unknown, status: number, h: Record<string, string>) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...h } });

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumo", "alunas", "conteudos", "padroes"],
  properties: {
    resumo: { type: "string" },
    alunas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "atencao", "motivo", "necessidades", "desejos", "proximo_passo", "citacao"],
        properties: {
          id: { type: "string" },
          atencao: { type: "string", enum: ["alta", "media", "baixa"] },
          motivo: { type: "string" },
          necessidades: { type: "array", items: { type: "string" } },
          desejos: { type: "array", items: { type: "string" } },
          proximo_passo: { type: "string" },
          citacao: { type: "string" },
        },
      },
    },
    conteudos: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["titulo", "formato", "por_que", "alunas"],
        properties: {
          titulo: { type: "string" },
          formato: { type: "string" },
          por_que: { type: "string" },
          alunas: { type: "array", items: { type: "string" } },
        },
      },
    },
    padroes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["padrao", "alunas", "sugestao"],
        properties: {
          padrao: { type: "string" },
          alunas: { type: "array", items: { type: "string" } },
          sugestao: { type: "string" },
        },
      },
    },
  },
};

const INSTRUCTIONS = `Você apoia a Nay, mentora de um programa de posicionamento e marca, a acompanhar a turma. Abaixo estão, para cada participante, as transcrições dos encontros (Google Meet) e as anotações da equipe.

Produza uma análise para ela saber onde colocar atenção agora (o material cobre o período indicado em <periodo>):
- resumo: 2 a 4 frases sobre a turma agora.
- alunas: uma entrada para CADA participante listada (use o id exato). atencao = "alta" quando há risco de desistir, travas que se repetem ou silêncio longo; "media" quando há uma trava clara mas a pessoa avança; "baixa" quando está em dia. motivo em 1 a 2 frases; necessidades (o que precisa) e desejos (o que quer) em itens curtos; proximo_passo = ação concreta para a Nay; citacao = uma frase curta dita pela própria participante, copiada da transcrição (vazia se não houver transcrição).
- conteudos: 3 a 6 temas para lives, aulas ou posts do grupo, nascidos das dúvidas reais, com os ids de quem motivou cada tema.
- padroes: 3 a 6 padrões que se repetem na turma, com os ids e um ajuste sugerido para o programa.

Use só o que está no material; não invente fatos. Quando o material de alguém for pouco, diga isso no motivo. Português do Brasil, frases curtas, linguagem neutra de gênero ao falar do grupo. A IA sugere; a decisão é da Nay.`;

type Period = { from: string | null; to: string | null };
const spDate = (iso: string | null) => iso ? new Date(new Date(iso).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10) : "";
const inPeriod = (iso: string | null, p: Period) => { const d = spDate(iso); return !!d && (!p.from || d >= p.from) && (!p.to || d <= p.to); };
const br = (d: string) => d.split("-").reverse().join("/");
const periodLabel = (p: Period) => p.from && p.to ? `${br(p.from)} a ${br(p.to)}` : p.from ? `${br(p.from)} em diante` : p.to ? `até ${br(p.to)}` : "todo o período";

async function buildMaterial(db: any, period: Period) {
  const { data: clients } = await db.from("clients")
    .select("id, full_name, status, program_slug, is_demo")
    .neq("status", "archived").eq("is_demo", false).order("full_name");
  const ids = (clients || []).map((c: any) => c.id);
  if (!ids.length) return { text: "", sources: [] };
  const [tr, notes, agenda, wa, plans] = await Promise.all([
    db.from("google_meet_drive_artifacts").select("client_id, name, drive_created_time, transcript_text")
      .eq("artifact_type", "transcript").is("ignored_at", null).not("transcript_text", "is", null).in("client_id", ids)
      .order("drive_created_time"),
    db.from("client_internal_notes").select("client_id, note, encounter_notes").in("client_id", ids),
    db.from("agenda_items").select("related_student_id, title, item_date, prep_notes, general_notes, follow_up_notes")
      .in("related_student_id", ids).order("item_date"),
    db.from("whatsapp_notes").select("client_id, created_at, text").in("client_id", ids).order("created_at"),
    db.from("client_encounter_plans").select("client_id, current_encounter").in("client_id", ids),
  ]);
  const sources: any[] = [];
  const parts: string[] = [];
  for (const c of clients) {
    const t = (tr.data || []).filter((x: any) => x.client_id === c.id && inPeriod(x.drive_created_time, period));
    const a = (agenda.data || []).filter((x: any) => x.related_student_id === c.id && (x.prep_notes || x.general_notes || x.follow_up_notes) && inPeriod(x.item_date, period));
    const w = (wa.data || []).filter((x: any) => x.client_id === c.id && inPeriod(x.created_at, period));
    // Only people with something in the period; the team's general notes
    // (no date) come along as context for them.
    if (!t.length && !a.length && !w.length) continue;
    const n = (notes.data || []).find((x: any) => x.client_id === c.id);
    const p = (plans.data || []).find((x: any) => x.client_id === c.id);
    let s = `<participante id="${c.id}" nome="${c.full_name}" programa="${c.program_slug || ""}" encontro_atual="${p?.current_encounter ?? ""}">\n`;
    for (const x of t) s += `<transcricao arquivo="${x.name}" data="${(x.drive_created_time || "").slice(0, 10)}">\n${x.transcript_text}\n</transcricao>\n`;
    if (n?.note) s += `<anotacao_equipe>\n${n.note}\n</anotacao_equipe>\n`;
    if (n?.encounter_notes) s += `<anotacoes_por_encontro>\n${JSON.stringify(n.encounter_notes)}\n</anotacoes_por_encontro>\n`;
    for (const x of a) s += `<encontro titulo="${x.title || ""}" data="${(x.item_date || "").slice(0, 10)}">\n${[x.prep_notes, x.general_notes, x.follow_up_notes].filter(Boolean).join("\n")}\n</encontro>\n`;
    for (const x of w) s += `<whatsapp data="${(x.created_at || "").slice(0, 10)}">${x.text}</whatsapp>\n`;
    s += `</participante>`;
    parts.push(s);
    sources.push({ id: c.id, nome: c.full_name, transcricoes: t.length, anotacoes: (n ? 1 : 0) + a.length + w.length, caracteres: s.length });
  }
  return { text: parts.join("\n\n"), sources };
}

async function run(db: any, rowId: string, period: Period) {
  try {
    const { text, sources } = await buildMaterial(db, period);
    await db.from("turma_insights").update({ sources }).eq("id", rowId);
    if (!sources.length) throw new Error("Nenhum encontro com transcrição ou anotação neste período.");
    if (text.length > MAX_CHARS) throw new Error(`Material grande demais para uma análise (${text.length} caracteres).`);

    const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      system: INSTRUCTIONS,
      messages: [{ role: "user", content: `<periodo>${periodLabel(period)}</periodo>\n<material>\n${text}\n</material>` }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("A IA recusou esta análise.");
    if (msg.stop_reason === "max_tokens") throw new Error("A resposta da IA foi cortada (limite de tamanho).");
    const out = msg.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    const result = JSON.parse(out);
    const known = new Set(sources.map((s: any) => s.id));
    result.alunas = (result.alunas || []).filter((a: any) => known.has(a.id));
    result.periodo = periodLabel(period);
    await db.from("turma_insights").update({
      status: "done", result, model: msg.model || MODEL, finished_at: new Date().toISOString(),
    }).eq("id", rowId);
  } catch (e) {
    let m = String(e instanceof Error ? e.message : e);
    if (e instanceof Anthropic.AuthenticationError) m = "Chave da Anthropic ausente ou inválida (ANTHROPIC_API_KEY).";
    else if (e instanceof Anthropic.RateLimitError) m = "Limite de uso da IA atingido. Tente de novo em alguns minutos.";
    await db.from("turma_insights").update({ status: "error", error: m.slice(0, 500), finished_at: new Date().toISOString() }).eq("id", rowId);
  }
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ error: "POST only" }, 405, h);
  const auth = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await auth.auth.getUser();
  if (!user) return json({ error: "não autenticado" }, 401, h);
  const { data: allowed } = await auth.rpc("can_view_insights");
  if (allowed !== true) return json({ error: "Sem acesso à Inteligência da turma." }, 403, h);
  const body = await req.json().catch(() => ({}));
  const okDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
  const period: Period = { from: okDate(body?.from), to: okDate(body?.to) };

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return json({ error: "Falta configurar a chave da Anthropic (ANTHROPIC_API_KEY) no Supabase." }, 500, h);
  const { data: busy } = await db.from("turma_insights").select("id").eq("status", "running")
    .gt("created_at", new Date(Date.now() - 10 * 60 * 1000).toISOString()).limit(1);
  if (busy?.length) return json({ id: busy[0].id, already: true }, 200, h);
  const { data: row, error } = await db.from("turma_insights").insert({ created_by: user.id, model: MODEL, period_from: period.from, period_to: period.to }).select("id").single();
  if (error) return json({ error: error.message }, 500, h);
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(run(db, row.id, period));
  return json({ id: row.id }, 200, h);
});
