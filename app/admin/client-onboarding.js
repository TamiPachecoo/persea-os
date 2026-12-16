// Real client onboarding action panel — Production Migration Batch 5.
// Reached from admin/crm.js's real Clientes list (production only).
// Every action here reuses existing, already-real infrastructure — no
// second invitation/contract/token system:
//   - registration link: generate-registration-link Edge Function (new
//     this batch, narrow: only (re)issues a token for a client that
//     already exists — client creation itself stays in
//     create-client-registration).
//   - contract: the existing admin/contract.js (real, already handles
//     Autentique send/status) — this page only creates the initial empty
//     `contracts` row if one doesn't exist yet (the old MockDB-lead-
//     conversion flow used to do this; a client created directly via
//     "Novo Cliente" has no lead to convert from), then hands off.
//   - invite: the existing invite-client Edge Function, unchanged.
// Available to both admin and assistant — every action here (client read,
// token issuance, contract-row creation, invite) is already permitted to
// both roles at the RLS/Edge-Function level; this page doesn't add a new
// restriction beyond what already exists (see the delivery report for the
// one real boundary found: `profiles` is admin-only readable, which is why
// activation state is derived from clients.access_status instead, already
// readable by both roles).
import { PROGRAM_LABEL_BY_SLUG } from '../shared/mock-db.js';
import { getCurrentProfile, signOut } from '../shared/supabase-auth.js';
import { supabase } from '../shared/supabase-client.js';
import {
  renderShell, card, toast, openModal, formatDateTime, formatDate, brl, isValidHttpUrl, externalLinkAttrs, functionErrorMessage, initialsAvatar,
  boardEmptyState, mountPinterestBoard, phaseColor, phaseChip,
  archetypePortrait, archetypeIntensityBar,
} from '../shared/ui.js';
import { deriveClientStatus, NEXT_ACTION_LABEL } from '../shared/client-status.js';
import { loadActiveObligations } from '../shared/financial-model.js';
import { splitInstallments } from '../shared/installments.js';
import { loadValueAssessment } from '../shared/value-analysis-model.js';
import { SECTIONS, VALUE_ASSESSMENT_STATUS_LABEL, VALUE_ASSESSMENT_STATUS_BADGE_CLASS, fmtBRL } from '../shared/value-analysis-schema.js';
import { getLatestAttempt, getAttemptResponses, getArchetypeQuestions, loadArchetypeResults } from '../shared/archetype-model.js';
import { loadProgramState, loadNextMeeting } from '../shared/program-model.js';
import { computeTeamNextStep, loadEncounterJourney } from '../shared/team-action-model.js';
import { markHublaAccessGranted } from '../shared/hubla-model.js';
import { loadArtifactsForClient, loadUnlinkedArtifacts, linkSessionToMeeting, detachArtifactFromMeeting, sessionKeyFor, unlinkArtifact } from '../shared/drive-artifacts-model.js';
import { DIAGNOSTIC_TITLE, groupBySection } from '../shared/diagnostic-template.js';
import { ENCOUNTER_MATERIALS, MATERIALS_BUCKET, encounterNumber, loadEncounterMaterials } from '../shared/encounter-materials.js';
import { RETRO_SECTIONS } from '../shared/retrospective-questions.js';
import { birthdayInfo, birthdayLabel, validBirthDate } from '../shared/birthday.js';
import { loadOpenRequests, checkpointBalance, studentRequestsCardHtml, wireRequests } from './meeting-requests.js';
import { GUIDE_LABELS, ENSAIO_SLUG, E3_OPTIONS, e3Slugs, guideLabel } from '../shared/image-guides.js';
import { IMAGE_PHASE, skippedPhaseSet, applicableEncounters } from '../shared/journey-skips.js';
import {
  loadEncounterRefs, loadPlan, savePlan, clientSequence, homeworkFor, teamDeliverablesFor,
  activityStatusFromProgramState, homeworkProgress, encounterDetailHtml, studentTrackHtml,
  withPlan, encounterFocus, encounterBring, encounterCustom, isCustomEncounter, saveEncounterCustom, studentEncounterLabel,
} from '../shared/encounter-journey.js';
import { mountClientTasks } from '../shared/team-tasks.js';
import { icon } from '../shared/icons.js';
import { loadSignature, voice, openSignatureModal, openRegistrationMessageModal } from '../shared/signature.js';


// Staff-side conversion of Business Survey / Brand Direction / Value
// Analysis off MockDB (client-detail.js's MockDB.getBrandDirection/
// getValueAssessment/getBusinessSurvey are the old, still-MockDB versions —
// not converted in place there because client-detail.html is never reached
// for a real client: admin/crm.js's production client list links to THIS
// page, never to client-detail.html, for every real client — see
// productionClientRow(). Rather than retrofit a real-client identity path
// onto a 2500-line MockDB-shaped page that nothing routes to in production,
// these three real-data sections live where real clients are actually
// reviewed. client-detail.html stays exactly as-is (demo/legacy clients
// only) — a disclosed architecture decision, not an oversight.
//
// Real, same-Supabase-row source of truth throughout: the client reads
// business_surveys/business_survey_responses, brand_directions (+3 sibling
// tables), and value_assessments (+ its answer/offer/cost tables) directly
// (see client/business-survey.js, client/brand-direction.js,
// client/value-analysis.js) — the exact same rows are read/written here,
// never a second copy.
const BUSINESS_SURVEY_STAFF_ROLES = ['admin', 'assistant']; // business_surveys_staff_all / business_survey_responses_staff_all RLS covers both
// Brand Direction real RLS (unchanged from the client-side batch):
// *_admin_write is ALL for admin, *_assistant_read/*_client_read are
// SELECT-only — so assistant genuinely cannot write here; the UI reflects
// that rather than fighting it.
// Value Analysis real RLS: value_assessments/value_published_deliverables/
// the internal analysis tables all have an admin-only policy and NO
// assistant policy at all (confirmed via pg_policies before writing this —
// not assumed) — assistant is not given any Value Analysis UI at all below,
// rather than showing controls RLS would silently reject.

const clientId = new URLSearchParams(location.search).get('id');

const profile = await getCurrentProfile();
await loadSignature(profile).catch(() => null); // staff signature for prepared messages
if (profile?.role === 'client') {
  // A student on a staff page (shared computer): her own home, not a sign-out.
  location.href = '/client/program.html';
  throw new Error('not authorized');
}
if (!profile || !['admin', 'assistant'].includes(profile.role)) {
  await signOut();
  location.href = `../login.html?next=${encodeURIComponent(location.pathname + location.search)}`;
  throw new Error('not authorized');
}
document.body.innerHTML = renderShell({ role: profile.role, active: profile.role === 'assistant' ? 'leads.html' : 'crm.html', title: 'Onboarding' });
const content = document.getElementById('app-content');
const isAssistant = profile.role === 'assistant';
// Old 'pesquisa' tab links (bookmarks, notifications) land on Questionários.
const tabAlias = (t) => (t === 'pesquisa' ? 'questionarios' : t);
// The open tab lives in the URL (?tab=) and in the browser history, so the
// phone's back gesture / the ← Voltar arrow steps back through the tabs
// she opened before leaving the student's page (Dez 2026).
let activeTab = tabAlias(new URLSearchParams(location.search).get('tab') || 'jornada');
function goTab(tab) {
  tab = tabAlias(tab);
  if (tab !== activeTab) {
    const url = new URL(location.href);
    if (tab === 'jornada') url.searchParams.delete('tab'); else url.searchParams.set('tab', tab);
    history.pushState({ tab, inPage: true }, '', url);
  }
  activeTab = tab;
  render();
}
history.replaceState({ ...(history.state || {}), tab: activeTab }, '', location.href);
window.addEventListener('popstate', (e) => {
  activeTab = tabAlias(e.state?.tab || new URLSearchParams(location.search).get('tab') || 'jornada');
  render();
});
const CLIENT_LIST_HREF = profile.role === 'assistant' ? '/assistant/clients.html' : '/admin/crm.html';
// ← Voltar: the previous tab if she moved between tabs here; otherwise the
// page she came from inside the app; otherwise the student list.
function goBack() {
  if (history.state?.inPage) { history.back(); return; }
  let sameApp = false;
  try { sameApp = !!document.referrer && new URL(document.referrer).origin === location.origin && !document.referrer.includes('client-onboarding.html'); } catch { /* ignore */ }
  if (sameApp && history.length > 1) history.back(); else location.href = CLIENT_LIST_HREF;
}
const ASSISTANT_HIDDEN_TABS = new Set(['pesquisa']);

if (!clientId) {
  content.innerHTML = card('<p class="text-sm" style="color:var(--terracotta);">Falta o parâmetro ?id= na URL.</p>');
  throw new Error('missing client id');
}

const TIER_LABEL = { premium: 'Premium', essential: 'Essential' };
const CONTRACT_STATUS_LABEL = {
  info_pending: 'Aguardando informações comerciais', info_received: 'Informações recebidas',
  contract_prepared: 'Contrato preparado', sent_for_signature: 'Enviado para assinatura externa',
  awaiting_signature: 'Aguardando assinatura', signed: 'Assinado', completed: 'Concluído',
};

// Sub-tabs — same real component (.tab-btn) and click pattern
// (`[data-tab]` -> activeTab = ... -> render()) as the MockDB/demo
// prototype's own admin/client-detail.js, so this reads like the same
// product, not a bespoke one. Jornada groups the phase/encounter/activity
// breakdown (see phaseBreakdownCard); Financeiro consolidates registration
// info, the contract, and the payment plan into one place instead of them
// being scattered at the top of the page; each real content-producing
// activity Nay actually reviews/edits gets its own tab, same as the demo's
// "Direção da Marca" example. Value Analysis is admin-only (no assistant
// RLS policy exists for it at all — see this file's own header comment).
const ALL_TABS = [
  ['jornada', 'Jornada'],
  ['mensagens', 'Mensagens'],
  ['encontros', 'Encontros'],
  ['questionarios', 'Questionários'],
  ['financeiro', 'Financeiro'],
  ['direcao-marca', 'Direção de Marca'],
  ['pesquisa', 'Precificação & Valor'],
  ['arquetipos', 'Arquétipos'],
  ['projeto-imagem', 'Projeto de Imagem'],
];
// Explicit per feedback: the assistant's CRM should show Jornada,
// Financeiro, Direção de Marca, Arquétipos, and Projeto de Imagem (the
// part of the program she's actually responsible for) — not Precificação
// & Valor (Valor is already RLS-blocked for her — see this file's own
// header comment; Precificação/business survey is bundled with it).
const TABS = isAssistant ? ALL_TABS.filter(([key]) => !ASSISTANT_HIDDEN_TABS.has(key)) : ALL_TABS;

async function loadAll() {
  const [{ data: client }, { data: partyInfo }, { data: contract }, { data: tokens }] = await Promise.all([
    supabase.from('clients').select('*').eq('id', clientId).maybeSingle(),
    supabase.from('party_info').select('*').eq('client_id', clientId).maybeSingle(),
    supabase.from('contracts').select('*').eq('client_id', clientId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('client_registration_tokens').select('id, expires_at, consumed_at, created_at').eq('client_id', clientId).order('created_at', { ascending: false }).limit(1),
  ]);
  const latestToken = tokens?.[0] || null;
  const tokenActive = latestToken && !latestToken.consumed_at && new Date(latestToken.expires_at).getTime() > Date.now();
  return { client, partyInfo, contract, latestToken, tokenActive };
}

async function loadBusinessSurvey() {
  const [{ data: questions }, { data: survey }, { data: responses }] = await Promise.all([
    supabase.from('business_survey_questions').select('*').order('sort_order'),
    supabase.from('business_surveys').select('*').eq('client_id', clientId).maybeSingle(),
    supabase.from('business_survey_responses').select('*').eq('client_id', clientId),
  ]);
  return { questions: questions || [], survey, responseByKey: new Map((responses || []).map((r) => [r.question_key, r.response])) };
}

function businessSurveyCard({ questions, survey, responseByKey }) {
  if (!survey || survey.status !== 'submitted' || !questions.length) {
    return card(`
      <p class="text-sm text-white/50 mb-1">Questionário de Negócios</p>
      <p class="text-xs" style="color:var(--muted);">Questionário de negócios ainda não respondido.</p>
    `, 'mb-6');
  }
  return card(`
    <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
      <p class="text-sm text-white/50">Questionário de Negócios</p>
      <p class="text-xs" style="color:var(--gold);">Enviado em ${formatDateTime(survey.submitted_at)}</p>
    </div>
    <div class="grid sm:grid-cols-2 gap-4">
      ${questions.map((q) => `
        <div>
          <p class="text-xs text-white/30 mb-1">${q.label}</p>
          <p class="text-sm">${responseByKey.get(q.key) || '—'}</p>
        </div>
      `).join('')}
    </div>
  `, 'mb-6');
}

async function loadBrandDirection() {
  const [{ data: bdRow }, { data: keywords }, { data: references }, { data: styleNotes }] = await Promise.all([
    supabase.from('brand_directions').select('*').eq('client_id', clientId).maybeSingle(),
    supabase.from('brand_direction_keywords').select('*').eq('client_id', clientId).order('sort_order'),
    supabase.from('brand_direction_references').select('*').eq('client_id', clientId).order('sort_order'),
    supabase.from('brand_direction_style_notes').select('*').eq('client_id', clientId).order('sort_order'),
  ]);
  return { bdRow, keywords: keywords || [], references: references || [], styleNotes: styleNotes || [] };
}

function brandDirectionCard({ bdRow, keywords, references, styleNotes }) {
  const belongs = styleNotes.filter((n) => n.polarity === 'belongs').map((n) => n.text);
  const doesntBelong = styleNotes.filter((n) => n.polarity === 'doesnt_belong').map((n) => n.text);
  const hasContent = Boolean(bdRow || keywords.length || references.length || styleNotes.length);

  if (isAssistant) {
    // Read-only, matching brand_directions_assistant_read — no form, no
    // save controls, so there's nothing here that could look like it works
    // and then silently be rejected by RLS.
    if (!hasContent) {
      return card(`<p class="text-sm text-white/50 mb-1">Direção de Marca</p><p class="text-xs" style="color:var(--muted);">Direção de Marca ainda não criada.</p>`, 'mb-6');
    }
    // The board itself — real gap found: neither role ever actually
    // mounted the embed here (only the raw pinterest_url text field
    // existed, on admin's own edit form below) — reused verbatim from
    // client/brand-direction.js's own board-area + mountPinterestBoard
    // pattern (see render()'s wiring below for the mount call), so this is
    // the exact same real board Nay sees on the client's own page.
    const boardUrlOk = isValidHttpUrl(bdRow?.pinterest_url);
    return card(`
      <p class="text-sm text-white/50 mb-3">Direção de Marca <span class="text-xs text-white/30">(somente leitura)</span></p>
      ${bdRow?.mood_board_intro ? `<p class="text-sm text-white/50 mb-3">${bdRow.mood_board_intro}</p>` : ''}
      <div class="board-area mb-5" id="bd-board-area">${boardUrlOk ? '' : boardEmptyState()}</div>
      <div class="space-y-3 text-sm">
        ${bdRow?.positioning_summary ? `<div><p class="text-xs text-white/30 mb-1">Posicionamento</p><p>${bdRow.positioning_summary}</p></div>` : ''}
        ${bdRow?.tone ? `<div><p class="text-xs text-white/30 mb-1">Tom de Comunicação</p><p>${bdRow.tone}</p></div>` : ''}
        ${bdRow?.guidance ? `<div><p class="text-xs text-white/30 mb-1">Orientações</p><p>${bdRow.guidance}</p></div>` : ''}
        ${keywords.length ? `<div><p class="text-xs text-white/30 mb-1">Palavras-chave</p><p>${keywords.map((k) => k.keyword).join(', ')}</p></div>` : ''}
        ${references.length ? `<div><p class="text-xs text-white/30 mb-1">Referências</p><p>${references.map((r) => r.reference).join(', ')}</p></div>` : ''}
      </div>
    `, 'mb-6');
  }

  // Admin: real edit form, writing the exact same rows client/brand-
  // direction.js reads. Scalar fields upsert brand_directions (PK is
  // client_id — no separate id column); the three list-shaped tables use a
  // delete-all-then-reinsert per save, the smallest correct way to sync a
  // freeform list of lines to a sort_order-keyed table without a second
  // per-item CRUD UI.
  return card(`
    <p class="text-sm text-white/50 mb-4">Direção de Marca <span class="text-xs text-white/30">— salvo aqui, visível no app de quem é cliente imediatamente</span></p>
    <form id="bd-form" class="space-y-3">
      <div><label class="text-xs text-white/40 block mb-1">Link do Pinterest</label><input name="pinterestUrl" class="field text-sm" value="${bdRow?.pinterest_url || ''}" placeholder="https://pinterest.com/..." /></div>
      <div><label class="text-xs text-white/40 block mb-1">Introdução do Mural</label><textarea name="moodBoardIntro" rows="2" class="field text-sm">${bdRow?.mood_board_intro || ''}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">Posicionamento</label><textarea name="positioningSummary" rows="2" class="field text-sm">${bdRow?.positioning_summary || ''}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">Tom de Comunicação</label><textarea name="tone" rows="2" class="field text-sm">${bdRow?.tone || ''}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">Orientações da Nay</label><textarea name="guidance" rows="2" class="field text-sm">${bdRow?.guidance || ''}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">Palavras-chave <span class="text-white/20">(uma por linha)</span></label><textarea name="keywords" rows="3" class="field text-sm">${keywords.map((k) => k.keyword).join('\n')}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">Direção Visual / Referências <span class="text-white/20">(uma por linha)</span></label><textarea name="references" rows="3" class="field text-sm">${references.map((r) => r.reference).join('\n')}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">O que pertence a esta marca <span class="text-white/20">(uma por linha)</span></label><textarea name="belongs" rows="3" class="field text-sm">${belongs.join('\n')}</textarea></div>
      <div><label class="text-xs text-white/40 block mb-1">O que não pertence a esta marca <span class="text-white/20">(uma por linha)</span></label><textarea name="doesntBelong" rows="3" class="field text-sm">${doesntBelong.join('\n')}</textarea></div>
      <div class="flex justify-end pt-1"><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar Direção de Marca</button></div>
    </form>
  `, 'mb-6');
}

async function saveBrandDirection(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Salvando…';
  const fd = new FormData(form);
  const trim = (k) => (fd.get(k) || '').toString().trim() || null;
  const lines = (k) => (fd.get(k) || '').toString().split('\n').map((s) => s.trim()).filter(Boolean);

  const { error: bdErr } = await supabase.from('brand_directions').upsert({
    client_id: clientId,
    pinterest_url: trim('pinterestUrl'),
    mood_board_intro: trim('moodBoardIntro'),
    positioning_summary: trim('positioningSummary'),
    tone: trim('tone'),
    guidance: trim('guidance'),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'client_id' });

  const keywordLines = lines('keywords');
  const referenceLines = lines('references');
  const belongsLines = lines('belongs');
  const doesntBelongLines = lines('doesntBelong');

  await Promise.all([
    supabase.from('brand_direction_keywords').delete().eq('client_id', clientId),
    supabase.from('brand_direction_references').delete().eq('client_id', clientId),
    supabase.from('brand_direction_style_notes').delete().eq('client_id', clientId),
  ]);
  const inserts = [];
  if (keywordLines.length) inserts.push(supabase.from('brand_direction_keywords').insert(keywordLines.map((keyword, i) => ({ client_id: clientId, keyword, sort_order: i }))));
  if (referenceLines.length) inserts.push(supabase.from('brand_direction_references').insert(referenceLines.map((reference, i) => ({ client_id: clientId, reference, sort_order: i }))));
  const styleRows = [
    ...belongsLines.map((text, i) => ({ client_id: clientId, polarity: 'belongs', text, sort_order: i })),
    ...doesntBelongLines.map((text, i) => ({ client_id: clientId, polarity: 'doesnt_belong', text, sort_order: i })),
  ];
  if (styleRows.length) inserts.push(supabase.from('brand_direction_style_notes').insert(styleRows));
  const results = await Promise.all(inserts);

  if (bdErr || results.some((r) => r.error)) {
    toast('Não foi possível salvar agora.', { tone: 'error' });
    btn.disabled = false;
    btn.textContent = 'Salvar Direção de Marca';
    return;
  }
  toast('Direção de Marca salva.');
  render();
}

function valueAnalysisCard(va) {
  if (!va) {
    return card(`<p class="text-sm text-white/50 mb-1">Análise de Valor</p><p class="text-xs" style="color:var(--muted);">Análise de Valor ainda não iniciada.</p>`, 'mb-6');
  }
  const rows = [];
  SECTIONS.forEach((s) => {
    s.fields.forEach((f) => {
      const v = va.answers[s.key]?.[f.key];
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return;
      const display = f.type === 'currency' ? fmtBRL(v) : Array.isArray(v) ? v.join(', ') : String(v);
      rows.push(`<div><p class="text-xs text-white/30">${f.label}</p><p class="text-sm">${display}</p></div>`);
    });
  });
  const dl = va.publishedDeliverable;
  return card(`
    <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
      <p class="text-sm text-white/50">Análise de Valor <span class="text-xs text-white/30">(somente administradoras — RLS não concede acesso à assistente aqui)</span></p>
      <span class="badge ${VALUE_ASSESSMENT_STATUS_BADGE_CLASS[va.status] || 'badge-progress'}">${VALUE_ASSESSMENT_STATUS_LABEL[va.status] || va.status}</span>
    </div>
    <p class="text-xs text-white/30 mb-2">Respostas recebidas</p>
    <div class="grid sm:grid-cols-2 gap-3 mb-6">${rows.join('') || '<p class="text-xs" style="color:var(--muted);">Sem respostas registradas ainda.</p>'}</div>
    <div class="pt-4" style="border-top:1px solid var(--line);">
      <p class="text-sm text-white/50 mb-3">Devolutiva Publicada <span class="text-xs text-white/30">— única parte desta análise visível no app</span></p>
      ${dl ? `<p class="text-xs mb-3" style="color:var(--gold);">Publicada em ${formatDateTime(dl.publishedAt)}</p>` : ''}
      <form id="value-publish-form" class="space-y-3">
        <div class="grid sm:grid-cols-2 gap-3">
          <div><label class="text-xs text-white/40 block mb-1">Preço estratégico (R$)</label><input name="strategicPrice" type="number" step="0.01" class="field text-sm" value="${dl?.strategicPriceCents != null ? (dl.strategicPriceCents / 100).toFixed(2) : ''}" /></div>
          <div><label class="text-xs text-white/40 block mb-1">Mínimo matemático (R$)</label><input name="mathematicalMinimum" type="number" step="0.01" class="field text-sm" value="${dl?.mathematicalMinimumCents != null ? (dl.mathematicalMinimumCents / 100).toFixed(2) : ''}" /></div>
          <div><label class="text-xs text-white/40 block mb-1">Data da recomendação</label><input name="recommendationDate" type="date" class="field text-sm" value="${dl?.recommendationDate || ''}" /></div>
          <div><label class="text-xs text-white/40 block mb-1">Rever em</label><input name="reviewDate" type="date" class="field text-sm" value="${dl?.reviewDate || ''}" /></div>
        </div>
        <div><label class="text-xs text-white/40 block mb-1">Explicação que aparece no app</label><textarea name="explanation" rows="3" class="field text-sm">${dl?.explanation || ''}</textarea></div>
        <div class="flex justify-end pt-1"><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">${dl ? 'Atualizar Devolutiva' : 'Publicar Devolutiva'}</button></div>
      </form>
    </div>
  `, 'mb-6');
}

async function publishValueDeliverable(e, assessmentId) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Publicando…';
  const fd = new FormData(form);
  const toCents = (k) => {
    const raw = (fd.get(k) || '').toString().trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  const publishedAt = new Date().toISOString();
  const { error } = await supabase.from('value_published_deliverables').upsert({
    assessment_id: assessmentId,
    strategic_price_cents: toCents('strategicPrice'),
    mathematical_minimum_cents: toCents('mathematicalMinimum'),
    explanation: (fd.get('explanation') || '').toString().trim() || null,
    recommendation_date: fd.get('recommendationDate') || null,
    review_date: fd.get('reviewDate') || null,
    published_at: publishedAt,
  }, { onConflict: 'assessment_id' });
  if (error) {
    toast('Não foi possível publicar agora.', { tone: 'error' });
    btn.disabled = false;
    btn.textContent = 'Publicar Devolutiva';
    return;
  }
  await supabase.from('value_assessments').update({ status: 'published', published_at: publishedAt }).eq('id', assessmentId);
  toast('Devolutiva publicada — já aparece no app.');
  render();
}

// Archetypes + Quiz — staff view (both admin and assistant; the real
// archetype_quiz_attempts/_responses RLS already grants both roles ALL
// access — this only *reads*, matching item 8's "do not give assistant
// permission to alter scoring unless clearly intended": no editing UI is
// built on top of the real staff write access RLS already happens to
// allow). Same shared/archetype-model.js the client pages use — one real
// source of truth, result computed fresh here too, never stored/trusted.
async function loadArchetypeState() {
  const latest = await getLatestAttempt(clientId);
  if (!latest) return { status: 'not_started' };
  if (latest.status === 'in_progress') {
    const [responses, questions] = await Promise.all([getAttemptResponses(latest.id), getArchetypeQuestions()]);
    return { status: 'in_progress', answered: responses.size, total: questions.length };
  }
  const results = await loadArchetypeResults(clientId);
  return { status: 'completed', results };
}

function archetypeCard(state) {
  if (state.status === 'not_started') {
    return card(`<p class="text-sm text-white/50 mb-1">Teste de Arquétipos</p><p class="text-xs" style="color:var(--muted);">Teste de Arquétipos ainda não iniciado.</p>`, 'mb-6');
  }
  if (state.status === 'in_progress') {
    return card(`
      <p class="text-sm text-white/50 mb-1">Teste de Arquétipos</p>
      <p class="text-xs" style="color:var(--muted);">Em andamento — ${state.answered} de ${state.total} afirmações respondidas.</p>
    `, 'mb-6');
  }
  // Dez 2026: Nay sees the resumo of every archetype (what it shows: desejo
  // central, potenciais, ponto de atenção, direção visual), the same texts
  // the student reads on her result page — the featured ones open, the rest
  // a tap away in the full map.
  const r = state.results;
  const e = (v) => escHtml(String(v || '').trim());
  const resumo = (a) => `
    <dl class="os-arq-resumo">
      ${a.centralDesire ? `<dt>Desejo central</dt><dd>${e(a.centralDesire)}</dd>` : ''}
      ${a.potentials ? `<dt>Potenciais</dt><dd>${e(a.potentials)}</dd>` : ''}
      ${a.caution ? `<dt>Ponto de atenção</dt><dd>${e(a.caution)}</dd>` : ''}
      ${a.visualDirection ? `<dt>Direção visual</dt><dd>${e(a.visualDirection)}</dd>` : ''}
    </dl>`;
  const names = r.featured.map((f) => e(f.name));
  const namesList = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0] || '';
  const first = escHtml(String(currentClient?.full_name || '').split(' ')[0] || 'a aluna');
  return `
    <section class="os-paper mb-6 os-arq">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <h2 class="os-paper-title">Arquétipos de ${first}</h2>
        <span class="os-paper-sub" style="margin:0;">Concluído em ${formatDateTime(r.completedAt)} · versão ${r.visualSet === 'male' ? 'masculina' : 'feminina'}</span>
      </div>
      ${r.featured.length ? `
        <p class="os-arq-lead">A combinação de <b>${namesList}</b> forma a marca pessoal ${r.visualSet === 'male' ? 'dele' : 'dela'} hoje. ${r.featured.map((f) => `<b>${e(f.name)}</b> traz o desejo de ${e(String(f.centralDesire || '').replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase()))}`).join('; ')}.</p>` : ''}
      ${r.hasTie ? '<p class="os-paper-sub">Há um empate na faixa de destaque.</p>' : ''}
      <p class="os-paper-kicker mt-4 mb-2" style="font-size:13px;">Em destaque</p>
      <div class="os-arq-featured">
        ${r.featured.map((f) => `
          <article class="os-arq-card">
            <div class="flex items-center gap-3">
              ${archetypePortrait(f, { size: 64 })}
              <div><p class="os-arq-name">${e(f.name)}</p><p class="os-arq-score">${f.rawScore}/20 · ${f.percentage}%</p></div>
            </div>
            ${resumo(f)}
          </article>`).join('')}
      </div>
      <p class="os-paper-kicker mt-5 mb-2" style="font-size:13px;">Mapa completo <span style="font-weight:400;opacity:.7;">· toque para ver o resumo</span></p>
      <div class="os-arq-map">
        ${r.scores.map((s) => `
          <details class="os-arq-row">
            <summary>
              ${archetypePortrait(s, { size: 40 })}
              <span class="os-arq-row-main"><span class="os-arq-row-top"><b>#${s.rank} ${e(s.name)}</b><span>${s.rawScore}/20 · ${s.percentage}%</span></span>${archetypeIntensityBar(s.percentage)}</span>
            </summary>
            ${resumo(s)}
          </details>`).join('')}
      </div>
    </section>`;
}


const TIER_NAME = { premium: 'Persea Premium', essential: 'Persea Essencial' };

// Program/Journey — staff summary, reusing the exact same shared/
// program-model.js the client page uses (loadProgramState/loadNextMeeting)
// — one real source of truth, not a second hand-rolled staff view. Compact
// by design (per "do not recreate the entire client Program page for
// staff") — status/phase/next-action/next-meeting only, no per-activity
// card wall.
// state is fetched once in render() and shared with phaseBreakdownCard —
// this used to fetch its own copy of loadProgramState, duplicating the
// exact same 5-table query render() also needed for the phase breakdown.
async function programSummaryCard(client, state) {
  const [nextMeeting, teamNextStep] = await Promise.all([loadNextMeeting(clientId), computeTeamNextStep(client, clientId)]);
  const { programDef, progress } = state;
  if (!programDef) {
    return card(`<p class="text-sm text-white/50 mb-1">Programa</p><p class="text-xs" style="color:var(--muted);">Programa ainda não configurado.</p>`, 'mb-6');
  }
  return card(`
    <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
      <p class="text-sm text-white/50">Programa</p>
      ${!isAssistant ? `<a href="agenda.html?client=${clientId}" class="btn-ghost">Agendar encontro</a>` : ''}
    </div>
    <div class="grid sm:grid-cols-2 gap-4 text-sm mb-5">
      <div><p class="text-xs text-white/30">Plano</p><p>${client.program_slug?.startsWith('persea') ? (TIER_NAME[client.tier] || programDef.name) : programDef.name}</p></div>
      <div><p class="text-xs text-white/30">Fase atual</p><p class="mt-1">${phaseChip(client.phase_index || 0)}</p></div>
      <div><p class="text-xs text-white/30">Atividades</p><p>${progress.completedCount} de ${progress.totalIncluded} concluídas (${progress.pct}%)</p></div>
      <div><p class="text-xs text-white/30">Próxima ação no app</p><p>${progress.nextActivity ? progress.nextActivity.title : 'Tudo em dia'}</p></div>
      <div class="sm:col-span-2"><p class="text-xs text-white/30">Próximo encontro</p><p>${nextMeeting ? `${nextMeeting.title || 'Encontro agendado'} — ${formatDateTime(nextMeeting.item_date)}` : 'Não agendado'}</p></div>
    </div>
    <div class="pt-4" style="border-top:1px solid var(--line);">
      <p class="text-xs uppercase mb-1" style="color:var(--gold); letter-spacing:.1em;">Próxima Ação da Equipe</p>
      <p class="text-sm font-medium mb-1">${teamNextStep.label}</p>
      <p class="text-xs text-white/40 max-w-2xl">${teamNextStep.detail}</p>
    </div>
  `, 'mb-6');
}

async function openLinkModal(url, expiresAt) {
  const { data: c } = await supabase.from('clients').select('full_name').eq('id', clientId).maybeSingle();
  const { data: p } = await supabase.from('party_info').select('whatsapp, social_name').eq('client_id', clientId).maybeSingle();
  openRegistrationMessageModal({
    name: p?.social_name || c?.full_name, url, expiresAt, phone: p?.whatsapp, profile,
    note: `Envie esta mensagem com o link de cadastro. O link expira em ${formatDateTime(expiresAt)} e só pode ser usado uma vez.`,
  });
}

let generatingLink = false;
async function generateLink(e) {
  // Same double-click guard as admin/crm.js's "Criar Cliente" — this
  // function always revokes any existing active token before issuing a
  // new one (that's its whole job), so firing it twice in a row would
  // silently burn a link the admin had just generated and not yet copied.
  if (generatingLink) return;
  generatingLink = true;
  const btn = e?.target;
  if (btn) btn.disabled = true;
  try {
    const { data, error } = await supabase.functions.invoke('generate-registration-link', { body: { client_id: clientId } });
    if (error || data?.error) { toast(data?.error || 'Não foi possível gerar o link agora.', { tone: 'error' }); return; }
    openLinkModal(data.registration_url, data.expires_at);
    render();
  } finally {
    generatingLink = false;
    if (btn) btn.disabled = false;
  }
}

// Real E2E test found: this had no double-click guard at all (unlike
// generateLink()/the CRM "Criar Cliente" button, which got this exact fix
// in an earlier batch) — contracts.client_id is UNIQUE, so a double-click
// fires two concurrent inserts; one succeeds and navigates via
// location.href, the other hits the unique-violation and shows "Não foi
// possível criar o contrato" at almost the same moment — the confusing
// "error, but it worked anyway" the live test reported. Fixed two ways:
// (1) the usual disabled-button guard against a double-click in the same
// session, and (2) check for an already-existing contract FIRST and just
// navigate to it — so even a genuine retry (refresh, click again after a
// slow network) can never attempt a second insert or show a false error
// for a contract that already exists, per the "reuse an existing prepared
// contract, don't create a duplicate on retry" requirement.
let preparingContract = false;
async function prepareContract(client, btn) {
  if (preparingContract) return;
  preparingContract = true;
  if (btn) btn.disabled = true;
  try {
    const { data: existing } = await supabase.from('contracts').select('id').eq('client_id', clientId).maybeSingle();
    if (existing) { location.href = `contract.html?client_id=${clientId}`; return; }
    // A cadastro sent before the contract existed must not leave it stuck as
    // "aguardando informações" (happened with Monique).
    const { data: party } = await supabase.from('party_info').select('submitted').eq('client_id', clientId).maybeSingle();
    const { error } = await supabase.from('contracts').insert({ client_id: clientId, status: party?.submitted ? 'info_received' : 'info_pending' });
    if (error) {
      // A unique-violation here means another request (a near-simultaneous
      // click, or a retry) already created the row — that's a real success,
      // not a failure, so route there instead of showing a false error.
      if (error.code === '23505') { location.href = `contract.html?client_id=${clientId}`; return; }
      toast('Não foi possível preparar o contrato agora.', { tone: 'error' });
      return;
    }
    location.href = `contract.html?client_id=${clientId}`;
  } finally {
    preparingContract = false;
    if (btn) btn.disabled = false;
  }
}

async function sendInvite() {
  if (!confirm('Isto envia um convite real de acesso por e-mail. Confirmar?')) return;
  const { data, error } = await supabase.functions.invoke('invite-client', { body: { client_id: clientId } });
  if (error || data?.error) { toast(data?.error || 'Não foi possível enviar o convite agora.', { tone: 'error' }); return; }
  toast('Convite enviado.');
  render();
}

// Same invite, sent on WhatsApp: invite-client (channel 'link') creates
// her account and returns the one-time create-password link instead of
// e-mailing it. A new link cancels earlier ones (e-mail included).
async function sendInviteWhatsApp(client, partyInfo) {
  if (!confirm('Gerar o link de acesso para enviar pelo WhatsApp? Se um convite já foi enviado antes, o link anterior deixa de valer.')) return;
  const { data, error } = await supabase.functions.invoke('invite-client', { body: { client_id: clientId, channel: 'link' } });
  if (error || data?.error || !data?.url) { toast(await functionErrorMessage(data, error), { tone: 'error' }); return; }
  const first = (partyInfo?.social_name || client.full_name || '').trim().split(/\s+/)[0];
  const me = voice(profile);
  const msg = [
    me.hello(first, { emoji: true }),
    '',
    'Seu acesso ao app *PERSEA* está pronto. Toque no link abaixo para criar a sua senha (mínimo de 8 caracteres):',
    data.url,
    '',
    `Depois, é só entrar em *app.naymurta.com* com o seu e-mail (${client.email}) e a sua senha.`,
    '',
    'Para instalar o app no celular ou no computador (1 minuto): app.naymurta.com/tutorial-instalar.html',
    '',
    'O link é pessoal e vale por 24 horas.',
    '',
    me.sign,
  ].join('\n');
  const digits = (partyInfo?.whatsapp || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  const { el } = openModal({
    title: 'Convite pelo WhatsApp',
    bodyHtml: `
      <p class="text-xs text-white/40 mb-3">O acesso foi criado. Envie esta mensagem — basta tocar no link, criar a senha e entrar no app.</p>
      <textarea class="field text-sm" rows="12" readonly style="line-height:1.55;">${escHtml(msg)}</textarea>
      <div class="flex gap-2 flex-wrap mt-3">
        ${digits ? `<a href="https://wa.me/55${digits}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Abrir WhatsApp</a>` : '<span class="text-xs" style="color:var(--terracotta);">Sem WhatsApp no cadastro — copie e envie manualmente.</span>'}
        <button type="button" id="copy-invite-msg" class="btn-ghost" style="padding:9px 18px;font-size:12.5px;">Copiar mensagem</button>
      </div>`,
  });
  el.querySelector('#copy-invite-msg').addEventListener('click', async () => { try { await navigator.clipboard.writeText(msg); toast('Mensagem copiada.'); } catch { window.prompt('Copie a mensagem:', msg); } });
  supabase.from('client_message_log').insert({ client_id: clientId, kind: 'invite', channel: 'whatsapp', body: msg, sent_by: profile.id, sent_by_name: String(profile.full_name || '').replace(/\(.*?\)/g, '').trim() || null }).then(() => {});
  render();
}

function partyInfoSummary(info) {
  if (!info) return '';
  const isPJ = info.party_type === 'PJ';
  const rows = [
    ['Nome', info.full_name], ['Tipo', isPJ ? 'Pessoa Jurídica' : 'Pessoa Física'],
    ['Nascimento', birthdayInfo(info.birth_date) ? `${birthdayInfo(info.birth_date).full} (${birthdayInfo(info.birth_date).age} anos)` : null],
    [isPJ ? 'CNPJ' : 'CPF', isPJ ? info.cnpj : info.cpf], ['Email', info.email], ['WhatsApp', info.whatsapp],
    ['Endereço', [info.street, info.number, info.neighborhood, info.city, info.state].filter(Boolean).join(', ') || null],
  ].filter(([, v]) => v);
  return card(`
    <p class="text-sm text-white/50 mb-3">Informações do Cadastro</p>
    <div class="grid sm:grid-cols-2 gap-3">
      ${rows.map(([label, value]) => `<div><p class="text-xs text-white/30">${label}</p><p class="text-sm">${value}</p></div>`).join('')}
    </div>
  `, 'mb-6');
}

function registrationLinkCard({ tokenActive, latestToken }) {
  if (tokenActive) {
    return card(`
      <div class="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p class="text-sm text-white/50 mb-1">Link de Cadastro</p>
          <p class="text-xs" style="color:var(--muted);">Ativo — expira em ${formatDateTime(latestToken.expires_at)}. Por segurança, o link em si só é exibido no momento em que é gerado.</p>
        </div>
        <button id="regenerate-link" class="btn-ghost">Gerar novo link</button>
      </div>
    `, 'mb-6');
  }
  return card(`
    <div class="flex items-center justify-between flex-wrap gap-3">
      <p class="text-sm text-white/50">Nenhum link de cadastro ativo${latestToken ? ' — o anterior expirou ou já foi utilizado' : ''}.</p>
      <button id="generate-link" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Gerar link de cadastro</button>
    </div>
  `, 'mb-6');
}

function nextActionCard(nextAction) {
  if (!nextAction) return '';
  const label = NEXT_ACTION_LABEL[nextAction];
  return card(`
    <p class="text-xs uppercase mb-2" style="color:var(--gold); letter-spacing:.12em;">Próxima Ação</p>
    <p class="text-lg font-serif">${label}</p>
  `, 'mb-6');
}

// Client profile — ported from the MockDB/demo prototype's
// admin/client-detail.js "Programa" tab (photo, staff-only private notes,
// full E1-E8 journey), the thing this whole request was about: one real
// place either role opens to see who this client is and what phase she's
// actually in, instead of it living only in a mock preview no real client
// could ever be attached to. Real Supabase now — see the
// client_profile_photo_and_internal_notes migration (clients.photo_url +
// the new client_internal_notes table, staff-only RLS, no client policy
// at all so "never visible to the cliente" is enforced at the database
// level, not just by omitting it from her own pages).
// Split across two real tables per explicit feedback: the "Quem é"
// WHO/WHAT/WHY/HOW summary should be visible to the assistant too (shown
// inside Direção de Marca — see TAB_CONTENT below), but the free-form
// private note stays Nay-only. One RLS policy can't grant that split on a
// single table's columns, so client_profile_summary (staff-all) and
// client_internal_notes (admin-only, note only now) are genuinely
// separate tables — see the split_profile_summary_from_private_notes
// migration.
async function loadInternalProfile() {
  const [{ data: summary }, note] = await Promise.all([
    supabase.from('client_profile_summary').select('*').eq('client_id', clientId).maybeSingle(),
    isAssistant ? Promise.resolve(null) : supabase.from('client_internal_notes').select('note, encounter_notes').eq('client_id', clientId).maybeSingle().then((r) => r.data),
  ]);
  return { who: summary?.who || '', what: summary?.what || '', why: summary?.why || '', how: summary?.how || '', note: note?.note || '', encounterNotes: note?.encounter_notes || {} };
}

async function saveProfileSummary(fields) {
  const { error } = await supabase.from('client_profile_summary')
    .upsert({ client_id: clientId, ...fields, updated_at: new Date().toISOString(), updated_by: profile.id }, { onConflict: 'client_id' });
  return error;
}

async function saveInternalNote(note, encounterNotes = {}) {
  const { error } = await supabase.from('client_internal_notes')
    .upsert({ client_id: clientId, note, encounter_notes: encounterNotes, updated_at: new Date().toISOString(), updated_by: profile.id }, { onConflict: 'client_id' });
  return error;
}

// Same URL-based approach the old demo used ("no real photo upload exists"
// — still true here; a URL field, not a Storage upload widget, is the
// honest minimal version) — falls back to the real shared initialsAvatar
// (ui.js) exactly like every other avatar in this app when there's no URL
// or it fails to load.
// Real bug found: a syntactically-valid URL (isValidHttpUrl only checks
// shape) can still fail to actually load — e.g. a raw Instagram CDN link
// someone right-clicked "copy image address" on, which carries a
// short-lived signed token and is often blocked from loading on any other
// site entirely. The old onerror just removed the broken <img>, leaving a
// blank hole instead of falling back to initials — this renders both,
// hidden/visible, so a real load failure swaps to the initials avatar
// instead of nothing (same pattern client-detail.js's own photo already
// uses).
function clientPhoto(c, size = 96) {
  if (isValidHttpUrl(c.photo_url)) {
    return `
      <div style="width:${size}px;height:${size}px;flex-shrink:0;position:relative;">
        <img src="${c.photo_url}" alt="${c.full_name}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;border:1px solid var(--line);" data-fallback-next="flex" />
        <div style="display:none;">${initialsAvatar(c.full_name, size)}</div>
      </div>
    `;
  }
  return initialsAvatar(c.full_name, size);
}

// Same layout as the demo's own Programa tab header — photo, name and a
// one-line tagline sitting right next to it (not stacked below in a
// separate column), the photo-URL editor directly under the name. Kept as
// one card, exactly as it was there, rather than the earlier version's
// separate photo/name blocks.
function profileHeaderCard(c, status) {
  return card(`
    <div class="flex items-start gap-5 flex-wrap">
      ${clientPhoto(c)}
      <div class="flex-1" style="min-width:220px;">
        <div class="flex items-center gap-3 flex-wrap">
          <p class="text-xl font-serif">${c.full_name}</p>
          <span class="badge ${status.badgeClass}">${status.label}</span>
        </div>
        <p class="text-xs text-white/30 mt-0.5">${c.email || 'sem e-mail'}${c.program_slug?.startsWith('persea') ? ` · ${TIER_LABEL[c.tier] || c.tier}` : ''}${c.program_slug ? ` · ${PROGRAM_LABEL_BY_SLUG[c.program_slug] || c.program_slug}` : ''}</p>
        ${socialLinksRow(c)}
        <a href="/client/program.html?ver_como=${c.id}" target="_blank" rel="noopener" class="btn-ghost inline-block mt-3" style="padding:7px 14px;font-size:12px;">Ver o app como ${c.full_name.split(' ')[0]} ↗</a>
        <form id="photo-form" class="flex items-center gap-2 mt-3 flex-wrap">
          <input name="photo_url" class="field text-sm" style="max-width:340px;" placeholder="Link da foto de perfil" value="${c.photo_url || ''}" />
          <button type="submit" class="btn-ghost">Salvar</button>
        </form>
        <p class="text-xs text-white/20 mt-1">Cole o link e a foto aparece assim que salvar (para você e no topo do app de quem é cliente) — precisa ser um link direto para a imagem, não uma página.</p>
        <form id="social-links-form" class="flex items-center gap-2 mt-2 flex-wrap">
          <input name="instagram_url" class="field text-sm" style="max-width:260px;" placeholder="Link do Instagram" value="${c.instagram_url || ''}" />
          <input name="linkedin_url" class="field text-sm" style="max-width:260px;" placeholder="Link do LinkedIn" value="${c.linkedin_url || ''}" />
          <button type="submit" class="btn-ghost">Salvar</button>
        </form>
      </div>
    </div>
  `, 'mb-6');
}

// Clickable badges shown right under the name whenever a link is on file —
// hidden entirely when neither is set, so the edit form below is the only
// thing prompting for them on a fresh profile.
function socialLinksRow(c) {
  const links = [
    isValidHttpUrl(c.instagram_url) ? { url: c.instagram_url, label: 'Instagram' } : null,
    isValidHttpUrl(c.linkedin_url) ? { url: c.linkedin_url, label: 'LinkedIn' } : null,
  ].filter(Boolean);
  if (!links.length) return '';
  return `
    <div class="flex items-center gap-3 mt-1.5">
      ${links.map((l) => `<a href="${l.url}" target="_blank" rel="noopener" class="text-xs" style="color:var(--gold);">${l.label} ↗</a>`).join('')}
    </div>
  `;
}

// "Quem é [Nome]" — the WHO/WHAT/WHY/HOW summary Nay fills in from E1/E2,
// ported verbatim from the demo's own card (same fields, same caption).
// This is the concrete answer to "extracting WHO she is and WHY she does
// what she does": once filled in here, anyone on the team opening this
// page gets it at a glance instead of re-deriving it from her raw
// Extração de Marca / Arquétipos answers every time.
function profileSummaryCard(c, p) {
  const firstName = c.full_name.split(' ')[0];
  return card(`
    <p class="text-sm text-white/50 mb-1">Quem é ${firstName}</p>
    <p class="text-xs text-white/20 mb-4">Preenchido a partir do E1 e do E2 — o resumo que qualquer pessoa da equipe precisa para entender esta cliente rapidamente.</p>
    <form id="summary-form" class="space-y-4">
      <div>
        <label class="text-xs text-white/40 block mb-1">QUEM é</label>
        <textarea name="who" rows="2" class="field text-sm">${p.who}</textarea>
      </div>
      <div class="grid sm:grid-cols-2 gap-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">O QUE vende</label>
          <textarea name="what" rows="2" class="field text-sm">${p.what}</textarea>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">POR QUE vende</label>
          <textarea name="why" rows="2" class="field text-sm">${p.why}</textarea>
        </div>
      </div>
      <div>
        <label class="text-xs text-white/40 block mb-1">COMO vende</label>
        <textarea name="how" rows="2" class="field text-sm">${p.how}</textarea>
      </div>
      <div class="flex justify-end">
        <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar Resumo</button>
      </div>
    </form>
  `, 'mb-6');
}

// Notas internas (Nay only): "Geral" plus one tab per encounter of this
// student, in her order and with her encounter names (Dez 2026).
let notesTab = 'geral';
function internalNotesCard(p, seq = []) {
  const tabs = [['geral', 'Geral', p.note], ...seq.map((d) => [String(d.number), `E${d.number} · ${d.name}`, p.encounterNotes?.[String(d.number)] || ''])];
  if (!tabs.some(([k]) => k === notesTab)) notesTab = 'geral';
  return card(`
    <p class="text-sm text-white/50 mb-1">Notas Internas</p>
    <p class="text-xs text-white/20 mb-3">Só a Nay vê — nunca no app de quem é cliente. Uma aba para cada encontro.</p>
    <form id="internal-notes-form" class="space-y-3">
      <div class="os-note-tabs" role="tablist">${tabs.map(([k, label, text]) => `
        <button type="button" role="tab" class="os-note-tab ${k === notesTab ? 'on' : ''}" data-note-tab="${k}">${escHtml(label)}${String(text || '').trim() ? ' <span class="os-note-dot" title="Tem anotações">●</span>' : ''}</button>`).join('')}</div>
      ${tabs.map(([k, label, text]) => `<textarea name="note_${k}" rows="6" class="field text-sm" data-note-pane="${k}" ${k === notesTab ? '' : 'hidden'} placeholder="${k === 'geral' ? 'Anotações gerais sobre ela…' : `Anotações do ${escHtml(label)}…`}">${escHtml(text || '')}</textarea>`).join('')}
      <div class="flex justify-end"><button type="submit" class="btn-ghost">Salvar Notas</button></div>
    </form>
  `, 'mb-6');
}

const ENCOUNTER_STATUS_LABEL = {
  completed: 'Concluído', scheduled: 'Agendado', pending: 'Pronto para agendar',
  waiting_on_client: 'Aguardando cliente', locked: 'Ainda não chegou a vez', skipped: 'Não se aplica',
};
const ENCOUNTER_STATUS_CLASS = {
  completed: 'badge-completed', scheduled: 'badge-progress', pending: 'badge-progress',
  waiting_on_client: 'badge-locked', locked: 'badge-locked', skipped: 'badge-locked',
};

// E3 (Imagem e Estratégia) is the one encounter the assistant directly
// prepares for — its own real purpose text (encounter_defs) names exactly
// the materials the new Projeto de Imagem tab manages. Same [data-tab]
// jump mechanism phaseActivityRow's "Ver material →" already uses below.
const ENCOUNTER_TAB_LINK = { 3: 'projeto-imagem' };

function encounterRow(e) {
  const detail = e.status === 'scheduled' ? `${formatDateTime(e.scheduledAt)} — ${e.purpose}` : e.purpose;
  const tabKey = e.status === 'skipped' ? null : ENCOUNTER_TAB_LINK[e.number];
  return `
    <div class="py-3 border-b border-white/5 last:border-0">
      <div class="flex items-center justify-between flex-wrap gap-2 mb-1">
        <p class="text-sm font-medium">E${e.number} — ${e.name}</p>
        <div class="flex items-center gap-3">
          ${tabKey ? `<button type="button" data-tab="${tabKey}" class="btn-text">Editar material →</button>` : ''}
          <span class="badge ${ENCOUNTER_STATUS_CLASS[e.status]}">${ENCOUNTER_STATUS_LABEL[e.status]}</span>
        </div>
      </div>
      <p class="text-xs text-white/30 max-w-2xl">${detail}</p>
      ${jornadaMaterials && ENCOUNTER_MATERIALS[e.number] && e.status !== 'skipped' ? materialSlotHtml(e.number, jornadaMaterials) : ''}
      ${jornadaMaterials && e.number === 3 && e.status !== 'skipped' ? e3MaterialsHtml(currentImageProject) : ''}
      ${jornadaMaterials && e.number === 4 && e.status !== 'skipped' ? ensaioMaterialsHtml(currentImageProject) : ''}
    </div>
  `;
}
// Encounter materials (Guia de Posicionamento on E2, Kit Digital on E4) are
// also offered right under those encounters in Jornada → Fases do Programa,
// where Nay naturally looks for E2/E4 — same slot as the Encontros tab.
let jornadaMaterials = null;

// Clicking a material's slug jumps straight to that tab (see the [data-tab]
// delegation in render()) — the same navigation any other tab button uses,
// not a second mechanism. Slugs without a dedicated staff-editable tab
// today (brand-extraction, activity-guide, initial-images, pitch, content,
// business) just show their status, no link — an honest gap, not hidden.
const ACTIVITY_TAB_LINK = { retrospective: 'questionarios', 'brand-extraction': 'questionarios', 'brand-direction': 'direcao-marca', 'business-survey': 'questionarios', 'archetype-test': 'arquetipos' };

function phaseActivityRow(a) {
  const tabKey = ACTIVITY_TAB_LINK[a.slug];
  return `
    <div class="flex items-center justify-between py-2 border-b border-white/5 last:border-0 flex-wrap gap-2">
      <p class="text-sm">${a.title}</p>
      <div class="flex items-center gap-3">
        <span class="badge ${a.badgeClass}">${a.statusLabel}</span>
        ${tabKey ? `<button type="button" data-tab="${tabKey}" class="btn-text">Ver material →</button>` : ''}
      </div>
    </div>
  `;
}

// --- Linha dos encontros (her order) + Nay's controls --------------------
// The track shows her encounters in HER order (client_encounter_plans),
// each with the homework the student finishes before it; clicking one opens
// the full detail (homework status, the team's deliverables, what is
// released). Nay can reorder and set the current encounter by hand.
const JOURNEY_NODE_STATE = { completed: 'done', scheduled: 'current', pending: 'current', waiting_on_client: 'current', locked: 'upcoming' };
const ACTIVITY_STAFF_TAB = { retrospective: 'questionarios', 'brand-extraction': 'questionarios', 'brand-direction': 'direcao-marca', 'business-survey': 'questionarios', 'archetype-test': 'arquetipos', 'activity-guide': 'projeto-imagem', 'initial-images': 'projeto-imagem' };
let encounterCtx = null; // { refs, plan, activityStatus, journey }

function encounterTrackCard(journey, refs, activityStatus, plan) {
  const nodes = journey.filter((e) => e.status !== 'skipped').map((e) => ({
    def: e, state: JOURNEY_NODE_STATE[e.status] || 'upcoming',
    hw: homeworkProgress(homeworkFor(e.number, refs, activityStatus)),
  }));
  if (!nodes.length) return '';
  const cur = nodes.find((n) => n.state === 'current');
  const subtitle = cur
    ? `Agora: E${cur.def.number} · ${escHtml(cur.def.name)}${plan?.current_encounter ? ' (definido pela Nay)' : ''}`
    : 'Todos os encontros concluídos';
  return studentTrackHtml(nodes, { title: 'Linha dos encontros', subtitle });
}

// Encontros tab (Nov 2026): Nay's plan for this student — every encounter
// she offers (what the student does before it, what the team prepares, what
// the student receives), in THIS student's order, with ↑ ↓ to reorder and
// "Agendar" on each. Encounters outside her program (Premium-only, or in a
// phase Nay skipped) are listed apart. Same #encounter-plan form, so saving
// works exactly as before (wireEncounterTrack).
const PLAN_STATUS = { completed: ['Concluído', 'done'], scheduled: ['Agendado', 'sched'], pending: ['Próximo · a agendar', 'next'], waiting_on_client: ['Próximo · aguardando a cliente', 'next'], locked: ['Mais adiante', 'later'] };
function osEncounterPlanHtml(client, refs, plan, journey) {
  const seq = clientSequence(refs.defs, client, plan);
  if (!seq.length) return '';
  const custom = !!plan?.encounter_order?.length;
  const byNumber = new Map((journey || []).map((e) => [e.number, e]));
  const inSeq = new Set(seq.map((d) => d.number));
  const outside = refs.defs.filter((d) => !inSeq.has(d.number));
  const chosen = !!plan?.included_encounters?.length || client.program_slug === 'ascensao-marca';
  const offer = (d) => {
    const hw = homeworkFor(d.number, refs, encounterCtx?.activityStatus);
    const del = teamDeliverablesFor(d.number, refs);
    const focus = encounterFocus(d.number, refs);
    const line = (label, items) => items.length ? `<p class="os-plan-offer"><b>${label}:</b> ${items.map(escHtml).join(' · ')}</p>` : '';
    return `
      ${focus ? `<p class="os-plan-offer" style="white-space:pre-line;">${escHtml(focus)}</p>` : ''}
      ${line('A cliente faz antes', hw.map((h) => h.title))}
      ${line('A cliente prepara', encounterBring(d.number, refs))}
      ${line('A equipe prepara', del.prep)}
      ${line('A cliente recebe', del.released)}
`;
  };
  return `
    <section class="os-paper os-plan mb-6">
      <div class="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 class="os-paper-title">Plano de encontros de ${escHtml(client.full_name.split(' ')[0])}</h2>
          <p class="os-paper-sub">Tudo o que cada encontro oferece, na ordem em que ela vai passar por eles. Use ↑ ↓ para mudar a ordem só para ela (salva na hora), e “Personalizar para ela” para mudar o que é trabalhado, pedido e entregue em cada encontro. Sem personalização, vale o programa padrão. Ela vê apenas “Encontro 1, 2, 3…”, nesta ordem.</p>
        </div>
        <span class="os-plan-tag">${custom ? 'Ordem personalizada' : 'Ordem padrão'}</span>
      </div>
      <form id="encounter-plan" class="mt-4" data-autosave>
        <div id="enc-order-list">
          ${seq.map((d, i) => {
            const j = byNumber.get(d.number) || {};
            const [stLabel, stCls] = PLAN_STATUS[j.status] || ['Mais adiante', 'later'];
            const canSchedule = !['completed', 'scheduled', 'skipped'].includes(j.status);
            return `
            <div class="os-plan-row os-plan-${stCls}" data-order-number="${d.number}">
              <span class="os-plan-pos" data-order-pos>${i + 1}</span>
              <details class="os-plan-body">
                <summary>
                  <span class="os-plan-name"><b>E${d.number}</b> — ${escHtml(d.name)}${d.standardName ? ` <span class="os-plan-std">(padrão: ${escHtml(d.standardName)})</span>` : ''}${d.premium_only ? ' <span class="os-step-prem">Premium</span>' : ''}${d.led_by_role === 'assistant' ? ' <span class="os-plan-led">assistente</span>' : ''}${isCustomEncounter(d.number, refs) ? ' <span class="os-plan-custom">personalizado</span>' : ''}</span>
                  <span class="os-plan-status">${stLabel}${j.status === 'scheduled' && j.scheduledAt ? ` · ${formatDateTime(j.scheduledAt)}` : ''}</span>
                </summary>
                <div class="os-plan-detail">${offer(d)}</div>
              </details>
              <div class="os-plan-actions">
                ${canSchedule ? `<button type="button" class="os-paper-btn" data-plan-schedule="${d.number}">Agendar</button>` : ''}
                ${['scheduled', 'pending', 'waiting_on_client'].includes(j.status) ? `<button type="button" class="os-paper-btn os-plan-done-btn" data-plan-done="${d.number}" title="Marcar este encontro como realizado">✓ Concluído</button>` : ''}
                <button type="button" class="os-paper-btn" data-plan-open="${d.number}">Ver tudo</button>
                <button type="button" class="os-paper-btn" data-plan-edit="${d.number}" title="Escolher o que ela precisa enviar e o que você entrega neste encontro">✎ ${isCustomEncounter(d.number, refs) ? 'Editar' : 'Personalizar'}</button>
                ${j.status !== 'completed' && seq.length > 1 ? `<button type="button" class="os-paper-btn" data-plan-remove="${d.number}" title="Tirar este encontro da jornada dela">✕ Tirar</button>` : ''}
                <span class="os-plan-move"><button type="button" class="enc-order-btn" data-order-move="-1" aria-label="Subir E${d.number}" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="enc-order-btn" data-order-move="1" aria-label="Descer E${d.number}" ${i === seq.length - 1 ? 'disabled' : ''}>↓</button></span>
              </div>
            </div>`;
          }).join('')}
        </div>
        ${outside.length ? `
          <p class="os-paper-kicker mt-5 mb-2" style="font-size:13px;">Fora da jornada dela</p>
          ${outside.map((d) => `
            <div class="os-plan-row os-plan-later">
              <details class="os-plan-body os-plan-out">
                <summary><span class="os-plan-name"><b>E${d.number}</b> — ${escHtml(d.name)}</span><span class="os-plan-status">${chosen ? 'Não incluído para ela' : d.premium_only && client.tier !== 'premium' ? 'Só no Premium' : 'Fase pulada'}</span></summary>
                <div class="os-plan-detail">${offer(d)}</div>
              </details>
              <div class="os-plan-actions"><button type="button" class="os-paper-btn" data-plan-include="${d.number}" title="Incluir este encontro na jornada dela">+ Incluir</button></div>
            </div>`).join('')}` : ''}
        <p class="os-paper-sub mt-3" style="font-size:12.5px;">${seq.length} encontro${seq.length === 1 ? '' : 's'} na jornada dela · ${plan?.included_encounters?.length ? 'escolhidos para ela' : 'padrão do programa'}. Use “+ Incluir” e “✕ Tirar” para mudar quantos e quais encontros ela tem.${plan?.included_encounters?.length ? ' <button type="button" class="btn-text" data-plan-included-reset style="font-size:12.5px;">Voltar ao padrão do programa</button>' : ''}</p>
        <div class="flex items-end justify-between gap-3 mt-5 flex-wrap">
          <div>
            <label class="os-paper-sub block mb-1">Encontro atual</label>
            <select name="current_encounter" class="field text-sm" style="width:auto;">
              <option value="">Automático (pelos encontros realizados)</option>
              ${seq.map((d) => `<option value="${d.number}" ${plan?.current_encounter === d.number ? 'selected' : ''}>E${d.number} — ${escHtml(d.name)}</option>`).join('')}
            </select>
          </div>
          <div class="flex gap-2 flex-wrap">
            ${custom ? '<button type="button" id="encounter-plan-reset" class="os-paper-btn">Voltar à ordem padrão</button>' : ''}
            <span class="os-paper-sub" style="font-size:12px;">↑ ↓ e “Encontro atual” salvam na hora.</span>
          </div>
        </div>
      </form>
    </section>`;
}

function encounterPlanCard(client, refs, plan) {
  const seq = clientSequence(refs.defs, client, plan);
  if (!seq.length) return '';
  const custom = !!plan?.encounter_order?.length;
  return card(`
    <div class="flex items-baseline justify-between flex-wrap gap-2 mb-1">
      <p class="text-sm text-white/50">Ordem dos encontros deste cadastro</p>
      ${custom ? '<span class="text-xs" style="color:var(--gold);">Ordem personalizada</span>' : '<span class="text-xs text-white/30">Ordem padrão</span>'}
    </div>
    <p class="text-xs text-white/30 mb-3">Use ↑ ↓ para mudar a ordem só neste caso (ex.: E3 antes do E2). A lição de casa de cada encontro vai junto. Nada muda nos outros cadastros.</p>
    <form id="encounter-plan">
      <div id="enc-order-list">
        ${seq.map((d, i) => `
          <div class="enc-order-row" data-order-number="${d.number}">
            <span class="text-xs text-white/30" style="width:18px;">${i + 1}.</span>
            <span class="text-sm flex-1"><b>E${d.number}</b> — ${escHtml(d.name)}</span>
            <button type="button" class="enc-order-btn" data-order-move="-1" aria-label="Subir E${d.number}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="enc-order-btn" data-order-move="1" aria-label="Descer E${d.number}" ${i === seq.length - 1 ? 'disabled' : ''}>↓</button>
          </div>`).join('')}
      </div>
      <div class="mt-4">
        <label class="text-xs text-white/40 block mb-1">Encontro atual</label>
        <select name="current_encounter" class="field text-sm" style="width:auto;">
          <option value="">Automático (pelos encontros realizados)</option>
          ${seq.map((d) => `<option value="${d.number}" ${plan?.current_encounter === d.number ? 'selected' : ''}>E${d.number} — ${escHtml(d.name)}</option>`).join('')}
        </select>
      </div>
      <div class="flex justify-end gap-2 mt-4 flex-wrap">
        ${custom ? '<button type="button" id="encounter-plan-reset" class="btn-ghost" style="padding:8px 16px;font-size:12px;">Voltar à ordem padrão</button>' : ''}
        <button type="submit" class="btn-primary" style="padding:8px 16px;font-size:12px;">Salvar ordem</button>
      </div>
    </form>
  `, 'mb-6');
}

function wireEncounterTrack(root) {
  if (!encounterCtx) return;
  root.querySelectorAll('[data-encounter-open]').forEach((btn) => btn.addEventListener('click', () => {
    const number = Number(btn.dataset.encounterOpen);
    const def = encounterCtx.journey.find((e) => e.number === number) || encounterCtx.refs.defByNumber.get(number);
    const { el, close } = openModal({
      title: `Encontro ${number}`,
      bodyHtml: encounterDetailHtml({
        def,
        homework: homeworkFor(number, encounterCtx.refs, encounterCtx.activityStatus),
        deliverables: teamDeliverablesFor(number, encounterCtx.refs),
        focus: encounterFocus(number, encounterCtx.refs), bring: encounterBring(number, encounterCtx.refs), custom: isCustomEncounter(number, encounterCtx.refs),
        audience: isAssistant ? 'assistant' : 'admin',
        positionLabel: { completed: 'Concluído', scheduled: `Agendado · ${def.scheduledAt ? formatDateTime(def.scheduledAt) : ''}`, pending: 'Próximo — a agendar', waiting_on_client: 'Próximo — aguardando resposta', locked: 'Mais adiante' }[def.status] || '',
      }) + `<div class="flex gap-3 flex-wrap mt-2">${(homeworkFor(number, encounterCtx.refs, encounterCtx.activityStatus)).map((h) => ACTIVITY_STAFF_TAB[h.slug] ? `<button type="button" class="btn-text" data-modal-tab="${ACTIVITY_STAFF_TAB[h.slug]}">Ver ${escHtml(h.title)} →</button>` : '').join('')}</div>`,
    });
    el.querySelectorAll('[data-modal-tab]').forEach((b) => b.addEventListener('click', () => { close(); goTab(b.dataset.modalTab); }));
  }));

  const form = root.querySelector('#encounter-plan');
  if (!form) return;
  const listEl = form.querySelector('#enc-order-list');
  const refreshButtons = () => {
    const rows = [...listEl.querySelectorAll('[data-order-number]')];
    rows.forEach((r, i) => {
      const pos = r.querySelector('[data-order-pos]');
      if (pos) pos.textContent = String(i + 1); else r.querySelector('span').textContent = `${i + 1}.`;
      r.querySelector('[data-order-move="-1"]').disabled = i === 0;
      r.querySelector('[data-order-move="1"]').disabled = i === rows.length - 1;
    });
  };
  listEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-order-move]');
    if (!b) return;
    const row = b.closest('[data-order-number]');
    if (b.dataset.orderMove === '-1' && row.previousElementSibling) listEl.insertBefore(row, row.previousElementSibling);
    if (b.dataset.orderMove === '1' && row.nextElementSibling) listEl.insertBefore(row.nextElementSibling, row);
    refreshButtons();
    if (autosave) saveNow();
  });
  const save = async (order, current, msg = 'Ordem dos encontros salva — já aparece assim no app e para a equipe.') => {
    const { error } = await savePlan(clientId, { encounterOrder: order, currentEncounter: current }, profile.id);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return false; }
    toast(msg);
    render();
    return true;
  };
  // Plano de encontros (Dez 2026): ↑ ↓ and "Encontro atual" save on the
  // spot. Before, they only moved the rows on screen until "Salvar ordem";
  // any other click (Tirar, Incluir, Agendar, Personalizar) redrew the page
  // and the new order was lost without a word.
  const autosave = form.hasAttribute('data-autosave');
  const readOrder = () => {
    const order = [...listEl.querySelectorAll('[data-order-number]')].map((r) => Number(r.dataset.orderNumber));
    return order.every((n, i) => i === 0 || n > order[i - 1]) ? null : order;
  };
  let saveTimer = null;
  const saveNow = () => {
    clearTimeout(saveTimer);
    listEl.style.opacity = '0.6';
    saveTimer = setTimeout(() => {
      save(readOrder(), Number(new FormData(form).get('current_encounter')) || null, 'Ordem salva.').then((ok) => { if (!ok) listEl.style.opacity = ''; });
    }, 700);
  };
  if (autosave) {
    form.querySelector('[name=current_encounter]')?.addEventListener('change', () => {
      save(readOrder(), Number(new FormData(form).get('current_encounter')) || null, 'Encontro atual salvo.');
    });
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const order = [...listEl.querySelectorAll('[data-order-number]')].map((r) => Number(r.dataset.orderNumber));
    const isDefault = order.every((n, i) => i === 0 || n > order[i - 1]);
    const current = Number(new FormData(form).get('current_encounter')) || null;
    const btn = form.querySelector('[type=submit]'); if (btn) btn.disabled = true;
    if (!(await save(isDefault ? null : order, current)) && btn) btn.disabled = false;
  });
  form.querySelector('#encounter-plan-reset')?.addEventListener('click', async () => {
    if (!confirm('Voltar à ordem padrão (E1, E2, E3…) neste cadastro?')) return;
    await save(null, Number(new FormData(form).get('current_encounter')) || null);
  });
}

const PHASE_STATUS_LABEL = { completed: 'Concluída', current: 'Fase atual', upcoming: 'Próxima', skipped: 'Não se aplica' };
const PHASE_STATUS_CLASS = { completed: 'badge-completed', current: 'badge-progress', upcoming: 'badge-locked', skipped: 'badge-locked' };

// Nay's control over this client's journey: her current phase and which
// phases she skips (clients.skipped_phases — see shared/journey-skips.js).
// A skipped phase's encounters, activities and deliverables are left out
// for her (and Fase 2 also drops the image activities and Projeto de Imagem).
function journeyControlCard(client, state) {
  if (isAssistant || !state.programDef || !client.program_slug?.startsWith('persea')) return '';
  const skipped = skippedPhaseSet(client);
  const phases = state.phases;
  return card(`
    <p class="text-sm text-white/50 mb-1">Fases da jornada</p>
    <p class="text-xs text-white/30 mb-4">Mude a fase atual a cada avanço. Marque uma fase como pulada se ela não fizer parte deste caso: os encontros, atividades e entregas dessa fase saem da jornada${skipped.has(IMAGE_PHASE) ? '' : ' (pular a Fase 2 também tira o Guia Imagético, o Upload das Imagens e o Projeto de Imagem)'}.</p>
    <form id="journey-control" class="space-y-4">
      <div>
        <label class="text-xs text-white/40 block mb-1">Fase atual</label>
        <select name="phase_index" class="field text-sm" style="width:auto;">
          ${phases.map((ph) => `<option value="${ph.id}" ${(client.phase_index || 0) === ph.id ? 'selected' : ''} ${skipped.has(ph.id) ? 'disabled' : ''}>Fase ${ph.id + 1}${skipped.has(ph.id) ? ' (pulada)' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="space-y-2">
        ${phases.filter((ph) => ph.id > 0).map((ph) => `
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" name="skip" value="${ph.id}" ${skipped.has(ph.id) ? 'checked' : ''} />
            Pular Fase ${ph.id + 1}${ph.description ? ` <span class="text-xs text-white/30">· ${escHtml(ph.description.slice(0, 70))}${ph.description.length > 70 ? '…' : ''}</span>` : ''}
          </label>`).join('')}
      </div>
      <div class="flex justify-end"><button type="submit" class="btn-primary" style="padding:8px 16px;font-size:12px;">Salvar jornada</button></div>
    </form>
  `, 'mb-6');
}

// The core of "focus on each client's journey": one collapsible block per
// phase (open by default only for her current one — click any other to
// see it), each showing that phase's real encounters (encounter_defs.phase
// — the exact same real column powering computeTeamNextStep/
// loadEncounterJourney) alongside its real activities/materials (the same
// state.phases loadProgramState already computes for the client's own
// Program Hub — never a second, admin-only grouping that could drift from
// what she sees).
function phaseBreakdownCard(state, journey) {
  if (!state.programDef) return '';
  return card(`
    <p class="text-sm text-white/50 mb-1">Fases do Programa</p>
    <p class="text-xs text-white/20 mb-4">Clique em uma fase para ver os encontros, atividades e materiais.</p>
    ${state.phases.map((phase) => `
      <details class="mb-2 rounded" ${phase.status === 'current' ? 'open' : ''} style="border-left:5px solid ${phaseColor(phase.id)};background:${phaseColor(phase.id)}${phase.status === 'current' ? '26' : '12'};padding:0 14px;">
        <summary class="text-sm cursor-pointer py-3 flex items-center gap-3 flex-wrap" style="list-style:none;">
          <span class="badge" style="background:${phaseColor(phase.id)};color:#16100a;border-color:${phaseColor(phase.id)};font-weight:600;">Fase ${phase.id + 1}</span>
          ${phase.description ? `<span class="text-xs text-white/30">${phase.description}</span>` : ''}
          <span class="badge ${PHASE_STATUS_CLASS[phase.status]}">${PHASE_STATUS_LABEL[phase.status]}</span>
        </summary>
        <div class="pl-1 pb-3">
          ${journey.filter((e) => e.phase === phase.id).length ? `
            <p class="text-xs uppercase mt-2 mb-1" style="color:var(--muted); letter-spacing:.08em;">Encontros</p>
            ${journey.filter((e) => e.phase === phase.id).map(encounterRow).join('')}
          ` : ''}
          ${phase.includedActivities.length ? `
            <p class="text-xs uppercase mt-3 mb-1" style="color:var(--muted); letter-spacing:.08em;">Atividades e Materiais</p>
            ${phase.includedActivities.map(phaseActivityRow).join('')}
          ` : '<p class="text-xs text-white/20 mt-2">Nenhuma atividade nesta fase.</p>'}
        </div>
      </details>
    `).join('')}
  `, 'mb-6');
}

// Financeiro — real E2E test found: a signed contract's payment obligations
// (contract_payment_lines, via the same loadActiveObligations already used
// by admin/financial.js and client/financial.js — never a second formula)
// had no operational payment/checkout attached to them anywhere staff could
// act on. This is that missing generation step, on the one workspace both
// admin and assistant already share for a real client. Reuses
// sumup-create-checkout (already real, already idempotent, already
// derives the amount/client server-side from the payment line itself —
// see that function's own header) and sumup-verify (the existing manual
// reconciliation path) — no new payment infrastructure.
const FIN_METHOD_LABEL = { pix: 'PIX', cartao_credito: 'Cartão de crédito', boleto: 'Boleto', transferencia: 'Transferência', permuta: 'Permuta' };
// Receipts can also be a permuta: part of the contract settled with a
// service or product instead of money. It lowers what she owes like any
// receipt, but Relatórios keeps it out of the cash received. Plan lines
// can carry it too (e.g. 3 botox sessions whose dates are agreed later).
const RECEIPT_METHOD_LABEL = FIN_METHOD_LABEL;

async function loadFinanceiro(contract) {
  if (!contract) return null;
  const [{ lines, error }, { data: payments }, { data: tenantPix }] = await Promise.all([
    loadActiveObligations({ contractId: contract.id }),
    supabase.from('payments').select('*').eq('client_id', clientId).order('created_at', { ascending: false }),
    supabase.from('tenant_settings').select('pix_key, pix_qr_code_url').eq('id', 1).maybeSingle(),
  ]);
  if (error) return { error };
  // Newest payment per line wins — payments already ordered newest-first,
  // so the first write for a given line is the current/most relevant one
  // (a terminal failed/expired one is superseded by whatever comes next).
  const paymentByLine = new Map();
  (payments || []).forEach((p) => {
    if (p.intended_payment_line_id && !paymentByLine.has(p.intended_payment_line_id)) paymentByLine.set(p.intended_payment_line_id, p);
  });
  // Nota fiscal per line: the confirmed payment that covers it (allocations)
  // and that payment's payment_invoices row, with a signed link to the file.
  const nfByLine = new Map();
  const lineIds = (lines || []).map((l) => l.id);
  if (lineIds.length) {
    const { data: allocs } = await supabase.from('payment_allocations')
      .select('payment_line_id, payment_id, payments!inner(status)').eq('payments.status', 'paid').in('payment_line_id', lineIds);
    const paymentIds = [...new Set((allocs || []).map((a) => a.payment_id))];
    const { data: invoices } = paymentIds.length ? await supabase.from('payment_invoices').select('*').in('payment_id', paymentIds) : { data: [] };
    const invoiceByPayment = new Map((invoices || []).map((i) => [i.payment_id, i]));
    await Promise.all((invoices || []).filter((i) => i.file_url).map(async (i) => {
      const { data } = await supabase.storage.from(NF_BUCKET).createSignedUrl(i.file_url, 3600);
      if (data?.signedUrl) i.signedUrl = data.signedUrl;
    }));
    (allocs || []).forEach((a) => {
      if (!nfByLine.has(a.payment_line_id)) nfByLine.set(a.payment_line_id, { paymentId: a.payment_id, invoice: invoiceByPayment.get(a.payment_id) || null });
    });
  }
  // Recebimentos: what she actually paid (amount, day, method), each with
  // the installments it was deducted from — often not what the contract
  // schedule said (two months at once, a different amount, an early Pix).
  const paid = (payments || []).filter((p) => p.status === 'paid');
  const { data: recAllocs } = paid.length
    ? await supabase.from('payment_allocations').select('payment_id, payment_line_id, amount_cents, contract_payment_lines(label, method, due_date)').in('payment_id', paid.map((p) => p.id))
    : { data: [] };
  const receipts = paid.map((p) => ({ ...p, allocations: (recAllocs || []).filter((a) => a.payment_id === p.id) }))
    .sort((a, b) => new Date(b.paid_at || b.created_at) - new Date(a.paid_at || a.created_at));
  return {
    lines: (lines || []).slice().sort((a, b) => new Date(a.due_date) - new Date(b.due_date)),
    paymentByLine,
    nfByLine,
    receipts,
    pixKey: tenantPix?.pix_key || null,
    pixQrUrl: tenantPix?.pix_qr_code_url || null,
  };
}

// Marking a line (or a whole method block) as received manually: writes a
// real payments row (status 'paid' from the start — this already
// happened, we're recording it, not asking anyone to pay again) plus one
// payment_allocations row per line, splitting the total across exactly the
// lines it covers. Same ledger every SumUp-driven payment already writes
// to, so the "A Receber"/"Em Atraso" numbers everywhere else in the app
// (loadActiveObligations, admin/financial.js) update correctly with zero
// special-casing on their end.
// paidDate is the day the money actually arrived (YYYY-MM-DD, chosen in
// the confirmation modal — a transfer is often recorded days later), saved
// at noon Brasília time so it never shifts a day in reports. due_date is
// required on payments (it was missing here, so every manual receipt
// failed with a not-null error): the earliest due date among the lines.
async function markLinesReceived(linesToMark, contractId, paidDate) {
  // Re-read what is already allocated: a second click (or a second tab)
  // must never record the same installment twice — that is how a card
  // charge ended up counted as R$ 24.000 instead of R$ 12.000.
  const { data: already } = await supabase.from('payment_allocations')
    .select('payment_line_id, amount_cents, payments!inner(status)').eq('payments.status', 'paid').in('payment_line_id', linesToMark.map((l) => l.id));
  const covered = new Set((already || []).map((a) => a.payment_line_id));
  if (linesToMark.some((l) => covered.has(l.id))) return { error: 'Esta parcela já tem um recebimento registrado. Atualize a página.' };
  const totalCents = linesToMark.reduce((s, l) => s + l.amount_cents, 0);
  const dueDate = linesToMark.map((l) => l.due_date).filter(Boolean).sort()[0] || paidDate;
  const { data: payment, error: payErr } = await supabase.from('payments').insert({
    client_id: clientId, contract_id: contractId, amount_cents: totalCents, status: 'paid',
    paid_at: `${paidDate}T12:00:00-03:00`, due_date: dueDate, currency: 'BRL', provider: 'manual',
    method: new Set(linesToMark.map((l) => l.method)).size === 1 ? linesToMark[0].method || null : null,
    description: linesToMark.length > 1 ? `Recebido manualmente — ${linesToMark.length} parcelas` : 'Recebido manualmente',
  }).select('id').single();
  if (payErr) return { error: payErr.message };
  const { error: allocErr } = await supabase.from('payment_allocations').insert(
    linesToMark.map((l) => ({ payment_id: payment.id, payment_line_id: l.id, amount_cents: l.amount_cents })),
  );
  if (allocErr) return { error: allocErr.message };
  return { ok: true, paymentId: payment.id };
}

// Nota fiscal: every card sale needs one. The file goes to the private
// client-uploads bucket under <client>/invoices/ and payment_invoices marks
// it issued — the same record the client's own Financeiro already reads to
// show "Ver Nota Fiscal".
const NF_BUCKET = 'client-uploads';
async function attachInvoice(paymentId, file) {
  if (file.size > 8 * 1024 * 1024) return { error: 'O arquivo passa de 8 MB.' };
  const path = `${clientId}/invoices/${paymentId}-${Date.now()}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
  const { error: upErr } = await supabase.storage.from(NF_BUCKET).upload(path, file);
  if (upErr) return { error: 'Não foi possível enviar o arquivo agora.' };
  const { error } = await supabase.from('payment_invoices').upsert({
    payment_id: paymentId, status: 'issued', issued_at: new Date().toISOString(), file_name: file.name, file_url: path,
  });
  if (error) return { error: 'O arquivo foi enviado, mas a nota não foi registrada. Tente de novo.' };
  return { ok: true };
}
function nfControls(line, nf) {
  const needsNf = line.method === 'cartao_credito';
  if (nf?.invoice?.status === 'issued') {
    return `<span class="badge badge-completed" style="font-size:10px;">NF enviada</span>${nf.invoice.signedUrl ? ` <a ${externalLinkAttrs(nf.invoice.signedUrl)} class="btn-text" style="font-size:11px;">Ver NF</a>` : ''}`;
  }
  if (!nf?.paymentId) return needsNf && line.effective_status === 'paid' ? '<span class="badge badge-progress" style="font-size:10px;">NF pendente</span>' : '';
  return `${needsNf ? '<span class="badge badge-progress" style="font-size:10px;">NF pendente</span> ' : ''}<label class="btn-ghost" style="padding:6px 12px;font-size:11px;cursor:pointer;">Enviar nota fiscal<input type="file" accept="application/pdf,image/*,.xml" data-nf-upload="${nf.paymentId}" class="hidden" /></label>`;
}

function pixKeyBlock(finState) {
  if (editingPixKey) {
    return `
      <div class="mt-3 p-3" style="background:rgba(255,255,255,.02); border-radius:8px;">
        <label class="text-xs text-white/40 block mb-1">Chave Pix</label>
        <input type="text" data-pix-key-input class="field text-sm mb-2" value="${finState.pixKey || ''}" placeholder="(00) 00000-0000" />
        <label class="text-xs text-white/40 block mb-1">Link da imagem do QR Code</label>
        <input type="text" data-pix-qr-input class="field text-sm mb-3" value="${finState.pixQrUrl || ''}" placeholder="/shared/assets/pix-qr-code.jpg" />
        <div class="flex items-center gap-2">
          <button type="button" data-cancel-pix-key class="btn-text">Cancelar</button>
          <button type="button" data-save-pix-key class="btn-primary" style="padding:8px 16px;font-size:12px;">Salvar</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="mt-3 p-3 flex items-center justify-between flex-wrap gap-3" style="background:rgba(255,255,255,.02); border-radius:8px;">
      <div class="flex items-center gap-3">
        ${finState.pixQrUrl ? `<img src="${finState.pixQrUrl}" alt="QR Code Pix" style="width:56px;height:56px;border-radius:6px;object-fit:cover;" />` : ''}
        <div>
          <p class="text-xs text-white/30">Chave Pix</p>
          <p class="text-sm">${finState.pixKey || 'Nenhuma chave cadastrada ainda.'}</p>
        </div>
      </div>
      <button type="button" data-edit-pix-key class="btn-text">${finState.pixKey ? 'Editar' : 'Cadastrar chave'}</button>
    </div>
  `;
}

function cardChargedButton(line, contractId) {
  return `<button type="button" data-card-charged="${line.id}" data-contract-id="${contractId}" class="btn-ghost" style="padding:8px 16px;font-size:12px;">Cobrado no cartão + NF</button>`;
}

function markReceivedButton(lines, contractId, label = 'Marcar como recebida') {
  return `<button type="button" data-mark-received="${lines.map((l) => l.id).join(',')}" data-contract-id="${contractId}" class="btn-ghost" style="padding:8px 16px;font-size:12px;">${label}</button>`;
}

function financeiroLineRow(line, payment, contractId, opts = {}) {
  const methodLabel = FIN_METHOD_LABEL[line.method] || line.method || 'A combinar';
  const isPaid = line.effective_status === 'paid';

  if (editingLineId === line.id) {
    return `
      <div class="py-4 border-b border-white/5 last:border-0" data-edit-line-row="${line.id}">
        <div class="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p class="text-xs text-white/30 mb-1">${line.label || methodLabel}</p>
            <div class="flex items-center gap-3 flex-wrap">
              <div class="flex items-center gap-2">
                <span class="text-sm text-white/40">R$</span>
                <input type="number" step="0.01" min="0" data-edit-line-input class="field text-sm" style="width:140px;" value="${(line.amount_cents / 100).toFixed(2)}" />
              </div>
              <div class="flex items-center gap-2">
                <span class="text-xs text-white/40">Vencimento</span>
                <input type="date" data-edit-line-date class="field text-sm" value="${line.due_date}" />
              </div>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" data-cancel-edit-line class="btn-text">Cancelar</button>
            <button type="button" data-save-edit-line="${line.id}" data-contract-id="${contractId}" class="btn-primary" style="padding:8px 16px;font-size:12px;">Salvar</button>
          </div>
        </div>
      </div>
    `;
  }
  // A payment row's own status only ever drives the "link already
  // generated, here's how to share/check it" controls below — whether the
  // line itself is paid always comes from the ledger (effective_status,
  // i.e. payment_allocations against confirmed payments), never guessed
  // from a payment row alone.
  const activePayment = !isPaid && payment && payment.status === 'pending' && isValidHttpUrl(payment.sumup_link_url) ? payment : null;
  let actionHtml;
  const nf = currentNfByLine.get(line.id);
  if (isPaid) {
    actionHtml = `<div class="flex items-center gap-2 flex-wrap justify-end"><span class="badge badge-completed">Pago${payment?.status === 'paid' && payment.paid_at ? ` em ${formatDate(payment.paid_at)}` : ''}</span>${nfControls(line, nf)}</div>`;
  } else if (activePayment) {
    actionHtml = `
      <div class="flex items-center gap-2 flex-wrap justify-end">
        <span class="badge badge-progress">Link gerado</span>
        <a ${externalLinkAttrs(activePayment.sumup_link_url)} class="btn-ghost">Abrir link</a>
        <button type="button" data-copy-link="${activePayment.sumup_link_url}" class="btn-ghost">Copiar link</button>
        <button type="button" data-verify-payment="${activePayment.id}" class="btn-text">Verificar pagamento</button>
      </div>`;
  } else if (opts.compact) {
    // Sub-line inside an expanded method block — no SumUp checkout offered
    // here (that never made sense per-installment), just the manual option.
    // Card lines get the charge + nota fiscal step, for the assistant too:
    // sending the NF is her job.
    actionHtml = line.method === 'cartao_credito' ? cardChargedButton(line, contractId) : markReceivedButton([line], contractId);
  } else {
    // Transferência / boleto are paid outside SumUp — no checkout link to
    // generate; she just confirms it once the money is in.
    const offersCheckout = !['transferencia', 'boleto'].includes(line.method);
    actionHtml = `
      <div class="flex items-center gap-2 flex-wrap justify-end">
        ${offersCheckout ? `<button type="button" data-generate-checkout="${line.id}" class="btn-primary" style="padding:8px 16px;font-size:12px;">${line.method === 'pix' ? 'Gerar PIX' : 'Gerar link de pagamento'}</button>` : ''}
        ${line.method === 'cartao_credito' ? cardChargedButton(line, contractId) : markReceivedButton([line], contractId)}
      </div>`;
  }
  return `
    <div class="py-4 border-b border-white/5 last:border-0">
      <div class="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p class="text-sm">${brl(line.amount_cents / 100)}${line.label ? ` · ${line.label}` : ''} · ${methodLabel}
            ${!isAssistant ? `<button type="button" data-edit-line="${line.id}" class="btn-text" style="font-size:11px;padding:0 0 0 6px;">Editar</button>` : ''}
          </p>
          <p class="text-xs text-white/30 mt-0.5">${line.method === 'permuta' ? `Permuta · data a combinar${line.due_date ? ` (até ${formatDate(line.due_date)})` : ''}` : `Vencimento ${formatDate(line.due_date)}`}${line.method === 'cartao_credito' ? ' · acompanhe as parcelas pelo painel da SumUp' : ''}${line.allocated_cents > 0 && !isPaid ? ` · ${brl(line.allocated_cents / 100)} já alocado` : ''}</p>
        </div>
        ${actionHtml}
      </div>
    </div>
  `;
}

// Real gap found: a card installment plan (12x no cartão) is one real-world
// charge — the card network bills the client's card monthly on its own,
// and the SumUp checkout that ran it already has the full breakdown. Nay
// never needs 12 separate lines tracked in THIS system for that — a
// cartão payment is recorded here as a single line (the one real charge),
// full stop. Contract-level admin.js's own commercial-terms form creates
// it that way for new clients; contracts imported with a pre-existing
// 12-line breakdown (Carla's case) get collapsed once via
// renegotiate_payment_plan. Multi-line blocks that DO need visible
// tracking — Pix above all, since amounts and receipt dates genuinely
// vary per real payment — are grouped by method into one collapsible
// summary instead of always showing every line at once.
function groupLinesByMethod(lines) {
  const byMethod = new Map();
  for (const l of lines) {
    const key = l.method || 'outro';
    if (!byMethod.has(key)) byMethod.set(key, []);
    byMethod.get(key).push(l);
  }
  return Array.from(byMethod.entries()).map(([method, methodLines]) => ({
    method, lines: methodLines.slice().sort((a, b) => new Date(a.due_date) - new Date(b.due_date)),
  }));
}

function methodBlockRow(section, paymentByLine, contractId) {
  const { method, lines } = section;
  const label = FIN_METHOD_LABEL[method] || method || 'A combinar';
  const key = `method-${method}`;
  const totalCents = lines.reduce((s, l) => s + l.amount_cents, 0);
  const paidLines = lines.filter((l) => l.effective_status === 'paid');
  const allPaid = paidLines.length === lines.length;
  const unpaidLines = lines.filter((l) => l.effective_status !== 'paid');
  const isExpanded = expandedBlockKey === key;
  return `
    <div class="py-4 border-b border-white/5 last:border-0">
      <div class="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p class="text-sm">${brl(totalCents / 100)} · ${label} · ${lines.length} parcelas</p>
          <p class="text-xs text-white/30 mt-0.5">${paidLines.length}/${lines.length} recebidas</p>
        </div>
        <div class="flex items-center gap-2 flex-wrap justify-end">
          ${allPaid ? '<span class="badge badge-completed">Recebido</span>' : markReceivedButton(unpaidLines, contractId, 'Marcar restante como recebido')}
          <button type="button" data-toggle-block="${key}" class="btn-ghost">${isExpanded ? 'Ocultar parcelas' : 'Ver parcelas'}</button>
        </div>
      </div>
      ${isExpanded ? `<div class="mt-3 pl-4" style="border-left:1px solid var(--line);">${lines.map((l) => financeiroLineRow(l, paymentByLine.get(l.id), contractId, { compact: true })).join('')}</div>` : ''}
    </div>
  `;
}

// Editing a parcela's own value: contract_payment_lines is frozen once its
// payment_plan_version is 'active' (trg_enforce_frozen_payment_plan_lines
// blocks a direct UPDATE on purpose — see that trigger's own message) so a
// real edit here goes through renegotiate_payment_plan (admin-only RPC,
// already existed for exactly this but was never wired to any UI): it
// supersedes the current version and inserts a fresh one carrying every
// line, the edited one included, as a new version. Real case this exists
// for: a Pix parcela where the client actually paid a different amount
// than originally planned — Nay corrects the record to match reality.
let editingLineId = null;
let currentNfByLine = new Map();
let expandedBlockKey = null;
let editingPixKey = false;

// Whole-plan editor: rewrites every parcela at once (add, remove, change
// value / forma / vencimento) through the same renegotiate_payment_plan RPC
// the single-line edit uses, so the change is a new plan version and the old
// one stays in the history. Paid lines are shown locked: their seq is kept,
// which is what lets the RPC carry their payment_allocations forward.
function openPaymentPlanEditor(contractId, contractValueCents, currentLines) {
  const rows = (currentLines || []).map((l) => ({
    seq: l.seq, label: l.label || '', amount_cents: l.amount_cents, method: l.method || 'pix', due_date: l.due_date || '',
    locked: l.effective_status === 'paid' || l.allocated_cents > 0,
  }));
  if (!rows.length) rows.push({ seq: 0, label: 'Entrada', amount_cents: 0, method: 'pix', due_date: '', locked: false });
  const nextSeq = () => rows.reduce((m, r) => Math.max(m, Number(r.seq) || 0), -1) + 1;
  const methodOptions = (sel) => Object.entries(FIN_METHOD_LABEL).map(([v, l]) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${l}</option>`).join('');
  const reais = (c) => (c / 100).toFixed(2);

  const modal = openModal({ title: 'Editar plano de pagamento', bodyHtml: '<div id="plan-editor"></div>' });
  const root = modal.el.querySelector('#plan-editor');

  function readInputs() {
    root.querySelectorAll('[data-row]').forEach((el) => {
      const r = rows[Number(el.dataset.row)];
      if (!r || r.locked) return;
      r.label = el.querySelector('[data-f="label"]').value;
      const v = parseFloat(String(el.querySelector('[data-f="amount"]').value).replace(',', '.'));
      r.amount_cents = Number.isFinite(v) ? Math.round(v * 100) : 0;
      r.method = el.querySelector('[data-f="method"]').value;
      r.due_date = el.querySelector('[data-f="due"]').value;
    });
  }
  function totalHtml() {
    const total = rows.reduce((s, r) => s + (r.amount_cents || 0), 0);
    const diff = contractValueCents ? total - contractValueCents : 0;
    return `
          <p class="text-sm">Total do plano: <b style="font-weight:500;">${brl(total / 100)}</b></p>
          ${contractValueCents ? `<p class="text-xs mt-1" style="color:${diff === 0 ? 'var(--muted)' : 'var(--terracotta)'};">Valor do contrato: ${brl(contractValueCents / 100)}${diff === 0 ? ' · confere' : ` · diferença de ${brl(Math.abs(diff) / 100)} ${diff > 0 ? 'a mais' : 'a menos'}`}</p>` : ''}`;
  }
  function draw() {
    root.innerHTML = `
      <p class="text-xs text-white/40 mb-4">Cada linha é uma cobrança. Parcelamento no cartão (ex.: 12x sem juros) entra como uma linha só, com o valor total: a operadora cobra mês a mês. Parcelas já recebidas ficam travadas.</p>
      <div class="space-y-3">
        ${rows.map((r, i) => `
          <div data-row="${i}" class="p-3" style="border:1px solid var(--line);border-radius:8px;${r.locked ? 'opacity:.6;' : ''}">
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-xs text-white/40">Parcela ${i + 1}${r.locked ? ' · recebida' : ''}</span>
              ${r.locked ? '' : `<button type="button" data-remove="${i}" class="btn-text" style="font-size:11px;color:var(--terracotta);">Remover</button>`}
            </div>
            <input data-f="label" class="field text-sm mb-2" placeholder="${r.method === 'permuta' ? 'O que será trocado (ex.: sessão de botox)' : 'Descrição (ex.: Entrada por transferência)'}" value="${escHtml(r.label)}" ${r.locked ? 'disabled' : ''} />
            <div class="grid gap-2" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));">
              <div><label class="text-xs text-white/40 block mb-1">Valor (R$)</label><input data-f="amount" type="number" step="0.01" min="0" class="field text-sm" value="${reais(r.amount_cents)}" ${r.locked ? 'disabled' : ''} /></div>
              <div><label class="text-xs text-white/40 block mb-1">Forma</label><select data-f="method" class="field text-sm" ${r.locked ? 'disabled' : ''}>${methodOptions(r.method)}</select></div>
              <div><label class="text-xs text-white/40 block mb-1">${r.method === 'permuta' ? 'Usar até (opcional)' : 'Vencimento'}</label><input data-f="due" type="date" class="field text-sm" value="${r.due_date || ''}" ${r.locked ? 'disabled' : ''} /></div>
            </div>
          </div>`).join('')}
      </div>
      <div class="flex gap-2 flex-wrap mt-3">
        <button type="button" data-add class="btn-ghost" style="padding:7px 14px;font-size:12px;">+ Adicionar parcela</button>
        <button type="button" data-add-permuta class="btn-ghost" style="padding:7px 14px;font-size:12px;">+ Adicionar permuta</button>
      </div>
      <details class="mt-4 p-3" style="border:1px solid var(--line);border-radius:8px;" ${rows.some((r) => !r.locked && r.amount_cents > 0) ? '' : 'open'}>
        <summary class="text-xs text-white/60" style="cursor:pointer;">Dividir em parcelas iguais</summary>
        <p class="text-xs text-white/30 mt-2 mb-2">Substitui as parcelas ainda não recebidas por N parcelas iguais, mensais. Depois ajuste a forma de pagamento de cada uma, se precisar.</p>
        <div class="grid gap-2" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));">
          <div><label class="text-xs text-white/40 block mb-1">Valor total (R$)</label><input data-split="total" type="number" step="0.01" min="0" class="field text-sm" value="${contractValueCents ? reais(Math.max(0, contractValueCents - rows.filter((r) => r.locked).reduce((t, r) => t + r.amount_cents, 0))) : ''}" /></div>
          <div><label class="text-xs text-white/40 block mb-1">Nº de parcelas</label><input data-split="count" type="number" min="1" max="60" step="1" class="field text-sm" value="12" /></div>
          <div><label class="text-xs text-white/40 block mb-1">1º vencimento</label><input data-split="first" type="date" class="field text-sm" /></div>
          <div><label class="text-xs text-white/40 block mb-1">Forma</label><select data-split="method" class="field text-sm">${methodOptions('pix')}</select></div>
        </div>
        <button type="button" data-split-go class="btn-ghost mt-2" style="padding:7px 14px;font-size:12px;">Gerar parcelas</button>
      </details>
      <div class="mt-5 pt-4 flex items-center justify-between flex-wrap gap-3" style="border-top:1px solid var(--line);">
        <div data-total>${totalHtml()}</div>
        <div class="flex gap-2">
          <button type="button" data-cancel class="btn-text">Cancelar</button>
          <button type="button" data-save class="btn-primary" style="padding:8px 16px;font-size:12px;">Salvar plano</button>
        </div>
      </div>`;
    root.querySelectorAll('[data-f="amount"]').forEach((el) => el.addEventListener('input', () => { readInputs(); root.querySelector('[data-total]').innerHTML = totalHtml(); }));
    root.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => { readInputs(); rows.splice(Number(b.dataset.remove), 1); draw(); }));
    root.querySelector('[data-add]').addEventListener('click', () => {
      readInputs();
      const last = rows[rows.length - 1];
      rows.push({ seq: nextSeq(), label: '', amount_cents: 0, method: last?.method || 'pix', due_date: '', locked: false });
      draw();
    });
    root.querySelector('[data-add-permuta]').addEventListener('click', () => {
      readInputs();
      rows.push({ seq: nextSeq(), label: '', amount_cents: 0, method: 'permuta', due_date: '', locked: false });
      draw();
    });
    root.querySelectorAll('[data-f="method"]').forEach((el) => el.addEventListener('change', () => { readInputs(); draw(); }));
    root.querySelector('[data-split-go]').addEventListener('click', () => {
      readInputs();
      const val = (k) => root.querySelector(`[data-split="${k}"]`).value;
      const total = Math.round((parseFloat(String(val('total')).replace(',', '.')) || 0) * 100);
      const count = parseInt(val('count'), 10) || 0;
      if (!(total > 0)) { toast('Informe o valor total a dividir.', { tone: 'error' }); return; }
      if (!(count >= 1 && count <= 60)) { toast('Informe o número de parcelas (1 a 60).', { tone: 'error' }); return; }
      const method = val('method');
      if (method !== 'permuta' && !val('first')) { toast('Informe a data do 1º vencimento.', { tone: 'error' }); return; }
      // Named by position only ("Parcela 2/12"): the method can still change per row.
      const parts = splitInstallments(total, count, { firstDue: val('first'), method, label: 'Parcela' })
        .map((p) => (method === 'permuta' ? { ...p, label: '' } : p)); // a permuta's note says what is traded
      const kept = rows.filter((r) => r.locked);
      rows.length = 0;
      rows.push(...kept);
      parts.forEach((p) => rows.push({ seq: nextSeq(), label: p.label, amount_cents: p.amount_cents, method: p.method, due_date: p.due_date, locked: false }));
      draw();
      toast(`${parts.length} ${parts.length === 1 ? 'parcela gerada' : 'parcelas geradas'}. Confira e salve o plano.`);
    });
    root.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    root.querySelector('[data-save]').addEventListener('click', async (ev) => {
      readInputs();
      if (!rows.length) { toast('Inclua ao menos uma parcela.', { tone: 'error' }); return; }
      const bad = rows.findIndex((r) => !r.locked && (!(r.amount_cents > 0) || (!r.due_date && r.method !== 'permuta')));
      if (bad !== -1) { toast(`Parcela ${bad + 1}: preencha valor e vencimento.`, { tone: 'error' }); return; }
      const noWhat = rows.findIndex((r) => !r.locked && r.method === 'permuta' && !r.label.trim());
      if (noWhat !== -1) { toast(`Parcela ${noWhat + 1}: descreva o que será trocado na permuta.`, { tone: 'error' }); return; }
      const sum = rows.reduce((s, r) => s + r.amount_cents, 0);
      if (contractValueCents && sum !== contractValueCents
        && !confirm(`O total do plano (${brl(sum / 100)}) é diferente do valor do contrato (${brl(contractValueCents / 100)}). Salvar mesmo assim?`)) return;
      ev.target.disabled = true; ev.target.textContent = 'Salvando…';
      const newLines = rows.map((r) => ({ seq: r.seq, label: r.label.trim() || null, amount_cents: r.amount_cents, method: r.method, due_date: r.due_date || '' }));
      const { error } = await supabase.rpc('renegotiate_payment_plan', {
        p_contract_id: contractId, p_new_lines: newLines, p_reason: 'Plano de pagamento reorganizado',
      });
      if (error) { toast(error.message, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = 'Salvar plano'; return; }
      modal.close();
      toast('Plano de pagamento atualizado.');
      render();
    });
  }
  draw();
}

// Spreads a received amount over the open installments: same payment
// method first, then any other, oldest due date first; never more than a
// line still owes. Returns the split plus whatever didn't fit.
// A permuta has no installment of its own: it comes off the last
// installments (fromEnd) or the next ones, as chosen in the modal.
function planAllocation(lines, amountCents, method, { fromEnd = false } = {}) {
  const open = lines.filter((l) => l.outstanding_cents > 0)
    .sort((a, b) => (a.method === method ? 0 : 1) - (b.method === method ? 0 : 1) || (fromEnd ? -1 : 1) * (new Date(a.due_date) - new Date(b.due_date)));
  let left = amountCents;
  const parts = [];
  for (const l of open) {
    if (left <= 0) break;
    const take = Math.min(left, l.outstanding_cents);
    parts.push({ line: l, amount_cents: take });
    left -= take;
  }
  return { parts, leftover: left };
}

// Contract total vs what actually came in: receipts can differ from the
// schedule month by month, but together they must add up to the contract.
const receivedTotal = (receipts) => receipts.reduce((s, r) => s + r.amount_cents, 0);
function reconciliationLine(contract, lines, receipts) {
  const contractCents = contract?.value_cents;
  if (contractCents == null) return '';
  const received = receivedTotal(receipts);
  const permuta = receivedTotal(receipts.filter((r) => r.method === 'permuta'));
  const planned = lines.reduce((s, l) => s + l.amount_cents, 0);
  const left = contractCents - received;
  return `
    <div class="mt-3 p-3 rounded flex flex-wrap gap-x-6 gap-y-1 text-sm" style="border:1px solid var(--line);background:rgba(255,255,255,.02);">
      <span><span class="text-white/40 text-xs">Contrato</span> ${brl(contractCents / 100)}</span>
      <span><span class="text-white/40 text-xs">Recebido</span> ${brl((received - permuta) / 100)}</span>
      ${permuta ? `<span><span class="text-white/40 text-xs">Permuta</span> ${brl(permuta / 100)}</span>` : ''}
      <span style="color:${left < 0 ? 'var(--terracotta)' : left === 0 ? 'var(--gold)' : 'inherit'};"><span class="text-white/40 text-xs">${left < 0 ? 'Recebido a mais' : 'Falta receber'}</span> ${brl(Math.abs(left) / 100)}${left === 0 ? ' ✓' : ''}</span>
      ${planned !== contractCents ? `<span class="w-full text-xs" style="color:var(--terracotta);">As parcelas do plano somam ${brl(planned / 100)}, diferente do contrato. Ajuste em "Editar plano de pagamento".</span>` : ''}
      ${left < 0 ? '<span class="w-full text-xs" style="color:var(--terracotta);">O total recebido passou do valor do contrato. Confira se algum recebimento foi lançado duas vezes.</span>' : ''}
    </div>`;
}

function receiptsBlock(receipts) {
  if (!receipts.length) return '';
  return `
    <div class="mt-5 pt-4" style="border-top:1px solid var(--line);">
      <p class="text-xs uppercase mb-2" style="color:var(--muted);letter-spacing:.12em;">Recebimentos</p>
      ${receipts.map((r) => `
        <div class="flex items-start justify-between gap-3 flex-wrap py-2 border-b border-white/5 last:border-0">
          <div class="min-w-0">
            <p class="text-sm">${brl(r.amount_cents / 100)} · ${r.method === 'permuta' ? '<span style="color:var(--gold);">Permuta</span>' : (RECEIPT_METHOD_LABEL[r.method] || 'A combinar')} · ${r.paid_at ? formatDate(r.paid_at) : '—'}</p>
            <p class="text-xs text-white/30 mt-0.5">${r.allocations.length ? r.allocations.map((a) => `${brl(a.amount_cents / 100)} em ${escHtml(a.contract_payment_lines?.label || 'parcela')}`).join(' · ') : 'Sem parcela vinculada'}${r.internal_note ? ` · ${escHtml(r.internal_note)}` : ''}</p>
          </div>
          ${!isAssistant ? `<div class="flex gap-3"><button type="button" data-edit-receipt="${r.id}" class="btn-text" style="font-size:11px;">Editar</button><button type="button" data-delete-receipt="${r.id}" class="btn-text" style="font-size:11px;color:var(--terracotta);">Excluir</button></div>` : ''}
        </div>`).join('')}
    </div>`;
}

// "Registrar recebimento": record what actually came in — any amount, any
// day, any method — and deduct it from the open installments (see
// planAllocation). One payments row plus one payment_allocations row per
// installment it covers, the same ledger "Marcar como recebida" writes, so
// Já pago / Falta pagar / Em atraso and the reports follow it everywhere.
function openReceiptModal(contractId, rawLines, { contractCents = null, receipts = [], editing = null } = {}) {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // Editing frees what this receipt had covered, so it can be spread again.
  const freed = new Map((editing?.allocations || []).map((a) => [a.payment_line_id, a.amount_cents]));
  const lines = rawLines.map((l) => ({ ...l, outstanding_cents: l.outstanding_cents + (freed.get(l.id) || 0) }));
  const otherReceived = receivedTotal(receipts.filter((r) => r.id !== editing?.id));
  const contractLeft = contractCents == null ? null : contractCents - otherReceived;
  const totalOpen = lines.reduce((s, l) => s + Math.max(0, l.outstanding_cents), 0);
  const modal = openModal({
    title: editing ? 'Editar recebimento' : 'Registrar recebimento',
    bodyHtml: `
      <p class="text-xs text-white/40 mb-4">O que foi realmente pago, mesmo que seja diferente do contrato. O valor é abatido das parcelas em aberto (primeiro as da mesma forma de pagamento, das mais antigas para as mais novas). ${contractLeft != null ? `Falta receber do contrato: <b>${brl(contractLeft / 100)}</b>.` : `Em aberto: ${brl(totalOpen / 100)}.`}</p>
      <div class="grid gap-3" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));">
        <div><label class="text-xs text-white/50 block mb-1" for="rc-amount">Valor recebido (R$)</label><input id="rc-amount" type="number" step="0.01" min="0" class="field text-sm" /></div>
        <div><label class="text-xs text-white/50 block mb-1" for="rc-date">Data do pagamento</label><input id="rc-date" type="date" class="field text-sm" value="${today}" max="${today}" /></div>
        <div><label class="text-xs text-white/50 block mb-1" for="rc-method">Forma</label><select id="rc-method" class="field text-sm">${Object.entries(RECEIPT_METHOD_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
      </div>
      <div id="rc-permuta" class="mt-3 p-3 rounded hidden" style="border:1px solid var(--line);">
        <p class="text-xs text-white/50 mb-2">Permuta: parte do contrato paga com um serviço ou produto, sem dinheiro. O valor sai do saldo devido, mas não entra no caixa nos Relatórios.</p>
        <label class="text-xs text-white/50 block mb-1" for="rc-from">Abater de</label>
        <select id="rc-from" class="field text-sm"><option value="end">Últimas parcelas do plano</option><option value="next">Próximas parcelas a vencer</option></select>
      </div>
      <label class="text-xs text-white/50 block mt-3 mb-1" for="rc-note" id="rc-note-label">Observação (opcional)</label>
      <input id="rc-note" class="field text-sm" placeholder="Ex.: adiantou as parcelas de setembro e outubro" />
      ${editing ? '' : `<div id="rc-nf-wrap"><label class="text-xs text-white/50 block mt-3 mb-1" for="rc-nf">Nota fiscal (opcional; obrigatória para cartão)</label>
      <input id="rc-nf" type="file" accept="application/pdf,image/*,.xml" class="field text-sm" /></div>`}
      <div id="rc-preview" class="mt-4 text-xs text-white/60"></div>
      <div class="flex justify-end gap-2 mt-5">
        <button type="button" id="rc-cancel" class="btn-text">Cancelar</button>
        <button type="button" id="rc-save" class="btn-primary" style="padding:8px 16px;font-size:12px;">${editing ? 'Salvar' : 'Registrar'}</button>
      </div>`,
  });
  const $ = (id) => modal.el.querySelector(`#${id}`);
  if (editing) {
    $('rc-amount').value = (editing.amount_cents / 100).toFixed(2);
    if (editing.paid_at) $('rc-date').value = new Date(editing.paid_at).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    if (editing.method) $('rc-method').value = editing.method;
    $('rc-note').value = editing.internal_note || '';
  }
  const cents = () => Math.round((parseFloat(String($('rc-amount').value).replace(',', '.')) || 0) * 100);
  const isPermuta = () => $('rc-method').value === 'permuta';
  const allocOpts = () => ({ fromEnd: isPermuta() && $('rc-from').value === 'end' });
  const syncPermuta = () => {
    const on = isPermuta();
    $('rc-permuta').classList.toggle('hidden', !on);
    $('rc-nf-wrap')?.classList.toggle('hidden', on);
    $('rc-note-label').textContent = on ? 'O que foi trocado (obrigatório)' : 'Observação (opcional)';
    $('rc-note').placeholder = on ? 'Ex.: ensaio fotográfico para a marca da Nay' : 'Ex.: adiantou as parcelas de setembro e outubro';
  };
  const preview = () => {
    syncPermuta();
    const amount = cents();
    if (!amount) { $('rc-preview').innerHTML = ''; return; }
    const { parts, leftover } = planAllocation(lines, amount, $('rc-method').value, allocOpts());
    const over = contractLeft != null && amount > contractLeft;
    $('rc-preview').innerHTML = `${parts.length ? `<p class="mb-1" style="color:var(--muted);">Será abatido de:</p>${parts.map((p) => `<p>· ${brl(p.amount_cents / 100)} em ${escHtml(p.line.label || FIN_METHOD_LABEL[p.line.method] || 'parcela')} (venc. ${formatDate(p.line.due_date)})${p.amount_cents < p.line.outstanding_cents ? ' · parcial' : ''}</p>`).join('')}` : ''}${over
      ? `<p class="mt-1" style="color:var(--terracotta);">Passa do valor do contrato em ${brl((amount - contractLeft) / 100)}. Confira o valor ou se este pagamento já foi registrado.</p>`
      : leftover > 0 ? `<p class="mt-1" style="color:var(--muted);">${brl(leftover / 100)} entra como recebido sem parcela correspondente: ajuste o plano de pagamento para refletir esse valor.</p>` : ''}`;
  };
  $('rc-amount').addEventListener('input', preview);
  $('rc-method').addEventListener('change', preview);
  $('rc-from').addEventListener('change', preview);
  syncPermuta();
  $('rc-cancel').addEventListener('click', () => modal.close());
  $('rc-save').addEventListener('click', async (ev) => {
    const amount = cents();
    const paidDate = $('rc-date').value;
    const method = $('rc-method').value;
    if (!(amount > 0)) { toast('Informe o valor recebido.', { tone: 'error' }); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || paidDate > today) { toast('Escolha a data do pagamento.', { tone: 'error' }); return; }
    if (method === 'permuta' && !$('rc-note').value.trim()) { toast('Descreva o que foi trocado na permuta.', { tone: 'error' }); $('rc-note').focus(); return; }
    const { parts } = planAllocation(lines, amount, method, allocOpts());
    if (contractLeft != null && amount > contractLeft) { toast(`Passa do valor do contrato em ${brl((amount - contractLeft) / 100)}.`, { tone: 'error' }); return; }
    const label = editing ? 'Salvar' : 'Registrar';
    ev.target.disabled = true; ev.target.textContent = 'Salvando…';
    const note = $('rc-note').value.trim();
    const fields = {
      amount_cents: amount, method, paid_at: `${paidDate}T12:00:00-03:00`, due_date: parts[0]?.line.due_date || paidDate, internal_note: note || null,
    };
    let paymentId = editing?.id;
    if (editing) {
      const { error: upErr } = await supabase.from('payments').update(fields).eq('id', editing.id);
      if (upErr) { toast(upErr.message, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = label; return; }
      const { error: delErr } = await supabase.from('payment_allocations').delete().eq('payment_id', editing.id);
      if (delErr) { toast(delErr.message, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = label; return; }
    } else {
      const { data: payment, error: payErr } = await supabase.from('payments').insert({
        ...fields, client_id: clientId, contract_id: contractId, status: 'paid', currency: 'BRL', provider: 'manual',
        description: method === 'permuta' ? 'Permuta' : 'Recebimento registrado manualmente',
      }).select('id').single();
      if (payErr) { toast(payErr.message, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = label; return; }
      paymentId = payment.id;
    }
    if (parts.length) {
      const { error: allocErr } = await supabase.from('payment_allocations').insert(parts.map((p) => ({ payment_id: paymentId, payment_line_id: p.line.id, amount_cents: p.amount_cents })));
      if (allocErr) {
        if (!editing) await supabase.from('payments').delete().eq('id', paymentId);
        toast(allocErr.message, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = label; return;
      }
    }
    const file = !editing && method !== 'permuta' && $('rc-nf').files[0];
    if (file) {
      const nfRes = await attachInvoice(paymentId, file);
      if (nfRes.error) { modal.close(); toast(`Recebimento registrado. ${nfRes.error}`, { tone: 'error' }); render(); return; }
    }
    modal.close();
    toast(editing ? 'Recebimento atualizado.' : `Recebimento de ${brl(amount / 100)} registrado.`);
    render();
  });
}

function financeiroCard(finState, contractId, contract) {
  if (!finState) return '';
  if (finState.error) return card('<p class="text-sm" style="color:var(--terracotta);">Não foi possível carregar o financeiro agora.</p>', 'mb-6');
  const { lines, paymentByLine } = finState;
  currentNfByLine = finState.nfByLine || new Map();
  const editPlanBtn = !isAssistant && contractId ? `<button type="button" data-edit-plan="${contractId}" data-contract-value="${contract?.value_cents ?? ''}" class="btn-text" style="font-size:12px;">Editar plano de pagamento</button>` : '';
  const receiveBtn = contractId
    ? `<button type="button" data-register-receipt="${contractId}" class="btn-primary" style="padding:7px 14px;font-size:12px;">Registrar recebimento</button>` : '';
  const header = `<div class="flex items-center justify-between flex-wrap gap-2 mb-1"><p class="text-sm text-white/50">Financeiro</p><div class="flex items-center gap-3 flex-wrap">${receiveBtn}${editPlanBtn}</div></div>`;
  if (!lines.length) {
    return card(`${header}<p class="text-sm mt-3" style="color:var(--muted);">Nenhuma parcela do plano de pagamento assinado ainda.</p>`, 'mb-6');
  }

  const sections = groupLinesByMethod(lines);
  const sectionsHtml = sections.map((section) => {
    if (section.lines.length === 1) {
      const l = section.lines[0];
      return financeiroLineRow(l, paymentByLine.get(l.id), contractId);
    }
    return methodBlockRow(section, paymentByLine, contractId);
  }).join('');

  const hasPix = lines.some((l) => l.method === 'pix');

  return card(`
    ${header}
    ${hasPix ? pixKeyBlock(finState) : ''}
    ${reconciliationLine(contract, lines, finState.receipts || [])}
    <div class="mt-2">${sectionsHtml}</div>
    ${receiptsBlock(finState.receipts || [])}
  `, 'mb-6');
}

// Real gap found: markHublaAccessGranted (shared/hubla-model.js) has
// worked correctly this whole time from the assistant's Cadastros queue —
// but the moment a client activates and moves out of Cadastros into
// Clientes, there was nowhere left to grant it from at all. Same real
// function, no second implementation — just also reachable from her real
// workspace now, since a client can need this granted well after she's
// already active.
function hublaAccessCard(c) {
  const granted = c.hubla_access_status === 'granted';
  return card(`
    <div class="flex items-center justify-between flex-wrap gap-3">
      <div>
        <p class="text-sm text-white/50 mb-1">Acesso Hubla</p>
        <p class="text-xs" style="color:var(--muted);">${granted ? `Concedido${c.hubla_access_granted_at ? ` em ${formatDate(c.hubla_access_granted_at)}` : ''}.` : 'Ainda não concedido. Faça isso manualmente e confirme aqui.'}</p>
      </div>
      ${granted
        ? '<span class="badge badge-completed">Concedido</span>'
        : '<button type="button" id="mark-hubla-granted" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Marcar como concedido</button>'}
    </div>
  `, 'mb-6');
}

// Projeto de Imagem — the part of the program the assistant is actually
// responsible for (E3's own real purpose text names exactly these:
// Cartela de Cores, Guia de Produções, Ferramentas para Nova Imagem —
// encounter_defs, unchanged), plus Kit Digital and Ensaio Fotográfico.
// Real tables (image_guides free-form-by-slug + digital_kits, one row per
// client) already existed and already worked on the client's own side
// (client/images.js's renderDeliveredMaterials) — nothing here ever wrote
// to them in production. delivered_at is the exact same "client can see
// it" gate that page already reads; a DB trigger (not just this UI) now
// enforces that only admin can set/clear it — see the
// admin_only_notes_and_deliverable_approval migration — so "assistant
// prepares, admin approves" is a real boundary, not a hidden button.
// E3 = what Nay chose for this student (shared/image-guides.js);
// Ensaio Fotográfico belongs to E4.
const e3Items = (ip) => e3Slugs(ip?.plan, ip?.guideBySlug).map((slug) => ({ slug, label: guideLabel(slug, ip?.guideBySlug?.[slug]) }));

async function loadImageProject() {
  const [{ data: guides }, { data: kit }, { data: plan }] = await Promise.all([
    supabase.from('image_guides').select('*').eq('client_id', clientId),
    supabase.from('digital_kits').select('*').eq('client_id', clientId).maybeSingle(),
    supabase.from('client_encounter_plans').select('*').eq('client_id', clientId).maybeSingle(),
  ]);
  // Uploaded files open through a short-lived signed link (private bucket).
  const sign = async (row) => {
    if (!row?.file_path) return row;
    const { data } = await supabase.storage.from(MATERIALS_BUCKET).createSignedUrl(row.file_path, 3600);
    return { ...row, signedFileUrl: data?.signedUrl || null };
  };
  const signedGuides = await Promise.all((guides || []).map(sign));
  return { guideBySlug: Object.fromEntries(signedGuides.map((g) => [g.slug, g])), kit: await sign(kit) || null, plan: plan || null };
}

// --- What the student sent (Dez 2026) -----------------------------------
// Her photos (Entregáveis page in her app → images + client-uploads) and
// files attached to her activities (homework_submissions), all in one place
// at the top of Entregáveis, so the assistant can prepare the E3 and take
// them to Canva: open each one, download one or all (.zip).
async function loadStudentUploads() {
  const [{ data: imgs }, { data: tasks }] = await Promise.all([
    supabase.from('images').select('id, file_name, file_url, uploaded_at').eq('client_id', clientId).order('uploaded_at', { ascending: false }),
    supabase.from('homework_tasks').select('id, title').eq('client_id', clientId),
  ]);
  const taskTitle = new Map((tasks || []).map((t) => [t.id, t.title]));
  const { data: subs } = taskTitle.size
    ? await supabase.from('homework_submissions').select('id, homework_task_id, kind, file_name, file_url, uploaded_at').in('homework_task_id', [...taskTitle.keys()]).order('uploaded_at', { ascending: false })
    : { data: [] };
  const files = (subs || []).filter((x) => x.file_url);
  const paths = [...(imgs || []).map((i) => i.file_url), ...files.filter((f) => !isValidHttpUrl(f.file_url)).map((f) => f.file_url)].filter(Boolean);
  const { data: signed } = paths.length ? await supabase.storage.from('client-uploads').createSignedUrls(paths, 3600) : { data: [] };
  const urlByPath = new Map((signed || []).map((x) => [x.path, x.signedUrl]));
  return {
    photos: (imgs || []).map((i) => ({ ...i, url: urlByPath.get(i.file_url) || null })),
    files: files.map((f) => ({ ...f, task: taskTitle.get(f.homework_task_id) || 'Atividade', url: isValidHttpUrl(f.file_url) ? f.file_url : urlByPath.get(f.file_url) || null })),
  };
}
const isImageName = (n) => /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(n || '');
function studentUploadsCard(up, firstName) {
  if (!up) return '';
  const photos = up.photos;
  const grid = photos.length ? `
    <div class="os-up-grid">${photos.map((ph) => `
      <figure class="os-up-item">
        ${ph.url ? `<a href="${escHtml(ph.url)}" target="_blank" rel="noopener" title="Abrir ${escHtml(ph.file_name)}"><img src="${escHtml(ph.url)}" alt="${escHtml(ph.file_name)}" loading="lazy" /></a>` : '<div class="os-up-missing">sem arquivo</div>'}
        <figcaption><span title="${escHtml(ph.file_name)}">${escHtml(ph.file_name)}</span>
          ${ph.url ? `<button type="button" class="os-up-dl" data-up-download="${escHtml(ph.file_url)}" data-up-name="${escHtml(ph.file_name)}" title="Baixar">${icon('download', 15)}</button>` : ''}</figcaption>
      </figure>`).join('')}</div>`
    : `<p class="text-sm" style="color:var(--muted);">${firstName} ainda não enviou fotos pelo app.</p>`;
  const files = up.files.length ? `
    <p class="os-section-label" style="margin-top:22px;">Arquivos das atividades</p>
    <div class="space-y-1">${up.files.map((f) => `
      <div class="flex items-center justify-between gap-2 flex-wrap py-1.5" style="border-bottom:1px solid var(--line);">
        <span class="text-sm min-w-0">${escHtml(f.file_name || 'Arquivo')} <span class="text-xs" style="color:var(--muted);">· ${escHtml(f.task)} · ${formatDate(f.uploaded_at)}</span></span>
        ${f.url ? `<a href="${escHtml(f.url)}" target="_blank" rel="noopener" class="btn-text">Abrir ↗</a>` : ''}
      </div>`).join('')}</div>` : '';
  return card(`
    <div class="flex items-start justify-between gap-3 flex-wrap mb-4">
      <div>
        <p class="text-sm text-white/50 mb-1">Fotos e arquivos enviados por ${firstName}</p>
        <p class="text-xs" style="color:var(--muted);">${photos.length} foto${photos.length === 1 ? '' : 's'}${photos[0] ? ` · última enviada em ${formatDateTime(photos[0].uploaded_at)}` : ''}. Toque numa foto para abrir em tamanho real.</p>
      </div>
      <div class="flex gap-2 flex-wrap">
        ${photos.some((p) => p.url) ? `<button type="button" class="btn-primary" data-up-zip style="padding:8px 16px;font-size:12.5px;display:inline-flex;align-items:center;gap:6px;">${icon('download', 15)} Baixar todas (.zip)</button>` : ''}
        <a href="https://www.canva.com/" target="_blank" rel="noopener" class="btn-ghost" style="padding:8px 16px;font-size:12.5px;">Abrir o Canva ↗</a>
      </div>
    </div>
    ${grid}
    ${photos.length ? `<div class="os-up-canva">
      <p class="text-sm" style="font-weight:500;">Para editar no Canva</p>
      <p class="text-xs" style="color:var(--muted);">1. Toque em <b>Baixar todas</b> e abra o .zip. 2. Em <b>Abrir o Canva</b>, entre com a sua conta, abra o design e vá em <b>Uploads → Enviar arquivos</b> (ou arraste as fotos para lá). 3. Quando o material estiver pronto, cole o link do Canva na entrega abaixo (Editar → link do Canva).</p>
    </div>` : ''}
    ${files}
  `, 'mb-6');
}
function wireStudentUploads(root, up, firstName) {
  if (!up) return;
  root.querySelectorAll('[data-up-download]').forEach((b) => b.addEventListener('click', async () => {
    const { data } = await supabase.storage.from('client-uploads').createSignedUrl(b.dataset.upDownload, 600, { download: b.dataset.upName || true });
    if (data?.signedUrl) { const a = document.createElement('a'); a.href = data.signedUrl; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
  }));
  root.querySelector('[data-up-zip]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; const label = btn.innerHTML;
    btn.disabled = true; btn.textContent = 'Preparando…';
    try {
      if (!window.JSZip) await new Promise((ok, ko) => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'; sc.onload = ok; sc.onerror = ko; document.head.appendChild(sc); });
      const zip = new window.JSZip(); const used = new Set();
      let n = 0;
      for (const ph of up.photos.filter((p) => p.url)) {
        const res = await fetch(ph.url); if (!res.ok) continue;
        let name = ph.file_name || `foto-${n + 1}.jpg`; let k = 2;
        while (used.has(name)) name = name.replace(/(\.[^.]+)?$/, `-${k++}$1`);
        used.add(name); zip.file(name, await res.blob()); n++;
        btn.textContent = `Baixando ${n}/${up.photos.length}…`;
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `fotos-${(currentClient.full_name || 'aluna').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.zip`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast(`${n} foto${n === 1 ? '' : 's'} baixada${n === 1 ? '' : 's'}.`);
    } catch (err) { toast(`Não foi possível baixar: ${err.message || err}`, { tone: 'error' }); }
    btn.disabled = false; btn.innerHTML = label;
  });
}

function deliverableStatus(row, isKit = false) {
  if (row?.delivered_at) return { label: 'Entregue', cls: 'badge-completed' };
  if (row?.file_url || row?.canva_url || row?.file_path || row?.pinterest_url) return { label: isKit ? 'Aguardando aprovação' : 'Pronto para entregar', cls: 'badge-progress' };
  return { label: 'Não iniciado', cls: 'badge-locked' };
}

// Projeto de Imagem materials (E3 + Ensaio) need no approval: whoever
// prepared them — Nay or the assistant — delivers (Dez 2026; database
// trigger enforce_staff_delivery). The Kit Digital stays Nay's to approve.
function imageDeliverableRow({ key, label, row, isKit }) {
  const status = deliverableStatus(row, isKit);
  const canDeliver = !isAssistant || !isKit;
  const hasContent = !!(row?.file_url || row?.canva_url || row?.file_path || row?.pinterest_url);
  return `
    <div class="py-3 border-b border-white/5 last:border-0">
      <div class="flex items-center justify-between flex-wrap gap-2 mb-1">
        <p class="text-sm font-medium">${label}</p>
        <span class="badge ${status.cls}">${status.label}</span>
      </div>
      ${row?.summary ? `<p class="text-xs text-white/30 mb-2">${row.summary}</p>` : ''}
      <div class="flex items-center gap-2 flex-wrap">
        <button type="button" data-edit-deliverable="${key}" data-is-kit="${isKit ? '1' : '0'}" class="btn-ghost">Editar</button>
        ${row?.signedFileUrl ? `<a ${externalLinkAttrs(row.signedFileUrl)} class="btn-text">📄 ${escHtml(row.file_name || 'Arquivo')} ↗</a>` : ''}
        ${isValidHttpUrl(row?.file_url) ? `<a ${externalLinkAttrs(row.file_url)} class="btn-text">Ver link ↗</a>` : ''}
        ${isValidHttpUrl(row?.canva_url) ? `<a ${externalLinkAttrs(row.canva_url)} class="btn-text">Abrir no Canva ↗</a>` : ''}
        ${isValidHttpUrl(row?.pinterest_url) ? `<a ${externalLinkAttrs(row.pinterest_url)} class="btn-text">Pinterest ↗</a>` : ''}
        ${canDeliver && hasContent && !row?.delivered_at ? `<button type="button" data-approve-deliverable="${key}" data-is-kit="${isKit ? '1' : '0'}" class="btn-primary" style="padding:6px 14px;font-size:12px;">${isKit ? 'Aprovar e Entregar' : 'Entregar para a aluna'}</button>` : ''}
        ${canDeliver && row?.delivered_at ? `<button type="button" data-revert-deliverable="${key}" data-is-kit="${isKit ? '1' : '0'}" class="btn-text" style="color:var(--terracotta);">Reverter entrega</button>` : ''}
      </div>
    </div>
  `;
}

// E3 (Imagem e Estratégia, led by the assistant) — its materials are the
// Projeto de Imagem guides. Shown under E3 in Encontros → Materiais dos
// encontros and in Jornada, so Nath finds them at the encounter itself.
let currentImageProject = null;
function e3MaterialsHtml(imageProject) {
  if (!imageProject) return '';
  return `
    <div class="mt-3 rounded" style="padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
      <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
        <p class="text-xs uppercase" style="color:var(--gold);letter-spacing:.14em;">E3 · Projeto de Imagem</p>
        <span class="text-xs text-white/30">conduzido pela assistente</span>
      </div>
      <p class="text-xs text-white/40 mb-1">${isAssistant ? 'Envie aqui o que você preparou (arquivo, link ou Canva) e toque em “Entregar para a aluna” quando estiver pronto.' : 'Materiais que a assistente prepara e entrega no E3.'}</p>
      ${e3Items(imageProject).map((d) => imageDeliverableRow({ key: d.slug, label: d.label, row: imageProject.guideBySlug[d.slug], isKit: false })).join('') || '<p class="text-xs text-white/30 py-2">Nenhum material escolhido para o E3.</p>'}
      ${!isAssistant ? '<button type="button" data-e3-choose class="btn-text mt-2" style="font-size:12px;">✎ Escolher o que entra no E3</button>' : ''}
    </div>`;
}

// E4 · Ensaio Fotográfico — the assistant can prepare it too: Pinterest
// moodboard, Canva and/or PDF; Nay approves, the student sees what's filled.
function ensaioMaterialsHtml(imageProject) {
  if (!imageProject) return '';
  return `
    <div class="mt-3 rounded" style="padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
      <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
        <p class="text-xs uppercase" style="color:var(--gold);letter-spacing:.14em;">E4 · Ensaio Fotográfico</p>
        <span class="text-xs text-white/30">a assistente pode preparar</span>
      </div>
      <p class="text-xs text-white/40 mb-1">Moodboard no Pinterest, Canva e/ou PDF — o que estiver preenchido aparece para a cliente quando for entregue ("Entregar para a aluna").</p>
      ${imageDeliverableRow({ key: ENSAIO_SLUG, label: GUIDE_LABELS[ENSAIO_SLUG], row: imageProject.guideBySlug[ENSAIO_SLUG], isKit: false })}
    </div>`;
}

// Nay picks what E3 includes for this student (and can add her own items).
function openE3ChooserModal(imageProject) {
  const current = new Set(e3Slugs(imageProject.plan, imageProject.guideBySlug));
  const customs = Object.values(imageProject.guideBySlug).filter((g) => g.slug.startsWith('custom_'));
  const opt = (slug, label) => `<label class="flex items-center gap-2 text-sm py-1.5"><input type="checkbox" name="item" value="${escHtml(slug)}" ${current.has(slug) ? 'checked' : ''}/> ${escHtml(label)}</label>`;
  const { el, close } = openModal({
    title: 'O que entra no E3',
    bodyHtml: `
      <form id="e3-form">
        <p class="text-xs text-white/40 mb-2">Marque os materiais deste E3. Só os marcados aparecem para a equipe preparar e para a cliente.</p>
        ${E3_OPTIONS.map((slug) => opt(slug, GUIDE_LABELS[slug])).join('')}
        ${customs.map((g) => opt(g.slug, guideLabel(g.slug, g))).join('')}
        <div class="flex gap-2 mt-3">
          <input name="new_item" class="field text-sm" placeholder="Adicionar outro material (ex.: Guia de Acessórios)" />
        </div>
        <div class="flex justify-end pt-4"><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar</button></div>
      </form>`,
  });
  el.querySelector('#e3-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const items = fd.getAll('item');
    const newLabel = String(fd.get('new_item') || '').trim();
    if (newLabel) {
      const slug = `custom_${crypto.randomUUID().slice(0, 8)}`;
      const { error } = await supabase.from('image_guides').insert({ client_id: clientId, slug, label: newLabel.slice(0, 120) });
      if (error) { toast('Não foi possível adicionar agora.', { tone: 'error' }); return; }
      items.push(slug);
    }
    const { error } = await supabase.from('client_encounter_plans').upsert({ client_id: clientId, e3_items: items, updated_by: profile.id, updated_at: new Date().toISOString() }, { onConflict: 'client_id' });
    if (error) { toast('Não foi possível salvar agora.', { tone: 'error' }); return; }
    close();
    toast('E3 atualizado.');
    render();
  });
}

function imageProjectCard(imageProject) {
  const { guideBySlug, kit } = imageProject;
  return card(`
    <p class="text-sm text-white/50 mb-1">Projeto de Imagem</p>
    <p class="text-xs text-white/20 mb-4">${isAssistant ? 'Prepare cada material abaixo — a Nay revisa e aprova antes de aparecer no app.' : 'Revise e aprove cada material preparado pela assistente antes de aparecer no app.'}</p>
    <p class="text-xs uppercase mt-2" style="color:var(--gold);letter-spacing:.14em;">E3</p>
    ${e3Items(imageProject).map((d) => imageDeliverableRow({ key: d.slug, label: d.label, row: guideBySlug[d.slug], isKit: false })).join('') || '<p class="text-xs text-white/30 py-2">Nenhum material escolhido para o E3.</p>'}
    ${!isAssistant ? '<button type="button" data-e3-choose class="btn-text mt-2" style="font-size:12px;">✎ Escolher o que entra no E3</button>' : ''}
    <p class="text-xs uppercase mt-5" style="color:var(--gold);letter-spacing:.14em;">E4</p>
    ${imageDeliverableRow({ key: ENSAIO_SLUG, label: GUIDE_LABELS[ENSAIO_SLUG], row: guideBySlug[ENSAIO_SLUG], isKit: false })}
    ${imageDeliverableRow({ key: 'kit_digital', label: 'Kit Digital', row: kit, isKit: true })}
  `, 'mb-6');
}

function openDeliverableModal({ key, label, row, isKit }) {
  const data = row || {};
  const isEnsaio = key === ENSAIO_SLUG;
  const { el, close } = openModal({
    title: `Editar — ${label}`,
    bodyHtml: `
      <form id="deliverable-form" class="space-y-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">Resumo <span class="text-white/20">(opcional)</span></label>
          <textarea name="summary" rows="2" class="field text-sm">${data.summary || ''}</textarea>
        </div>
        ${isKit ? `
        <div>
          <label class="text-xs text-white/40 block mb-1">Link do Kit Digital</label>
          <input name="file_url" class="field text-sm" value="${escHtml(data.file_url || '')}" placeholder="https://www.canva.com/…" />
          <p class="text-xs text-white/30 mt-1">O Kit Digital é entregue como link — é este link que abre no app. Confira se ele abre sem pedir login.</p>
        </div>
        <details>
          <summary class="text-xs text-white/40 cursor-pointer">Ou enviar um arquivo (opcional)</summary>
          <div class="mt-2">` : '<div>'}
          <label class="text-xs text-white/40 block mb-1">${isEnsaio ? 'PDF' : 'Arquivo'} <span class="text-white/20">(${isEnsaio ? 'opcional' : 'PDF, imagem, apresentação, vídeo'} — até ${SHARED_MAX_MB} MB; abre direto na plataforma)</span></label>
          ${data.file_path ? `<div class="flex items-center gap-3 flex-wrap mb-2 text-sm">
            ${data.signedFileUrl ? `<a ${externalLinkAttrs(data.signedFileUrl)} class="btn-text" style="display:inline;">📄 ${escHtml(data.file_name || 'Arquivo')} ↗</a>` : `<span>📄 ${escHtml(data.file_name || 'Arquivo')}</span>`}
            <label class="text-xs text-white/50 flex items-center gap-1"><input type="checkbox" name="remove_file" /> Remover arquivo</label>
          </div>` : ''}
          <input type="file" name="file" accept="image/*,.pdf,.ppt,.pptx,.key,.doc,.docx,.xls,.xlsx,.zip" class="field text-sm" />
          ${data.file_path ? '<p class="text-xs text-white/30 mt-1">Escolher um novo arquivo substitui o atual.</p>' : ''}
        ${isKit ? '</div></details>' : '</div>'}
        ${isEnsaio ? `
        <div>
          <label class="text-xs text-white/40 block mb-1">Moodboard no Pinterest <span class="text-white/20">(opcional)</span></label>
          <input name="pinterest_url" class="field text-sm" value="${escHtml(data.pinterest_url || '')}" placeholder="https://pinterest.com/…" />
        </div>` : ''}
        ${!isKit && !isEnsaio ? `
        <div>
          <label class="text-xs text-white/40 block mb-1">Link <span class="text-white/20">(opcional — use só se o material não puder ser enviado como arquivo)</span></label>
          <input name="file_url" class="field text-sm" value="${data.file_url || ''}" placeholder="https://..." />
        </div>` : ''}
        <div>
          <label class="text-xs text-white/40 block mb-1">Link do Canva <span class="text-white/20">(opcional)</span></label>
          <input name="canva_url" class="field text-sm" value="${data.canva_url || ''}" placeholder="https://canva.com/..." />
        </div>
        ${!isKit ? `
        <div>
          <label class="text-xs text-white/40 block mb-1">Nota <span class="text-white/20">(opcional)</span></label>
          <textarea name="note" rows="2" class="field text-sm">${data.note || ''}</textarea>
        </div>
        ` : ''}
        <div class="flex justify-end pt-2">
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar</button>
        </div>
      </form>
    `,
  });
  el.querySelector('#deliverable-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = { summary: fd.get('summary') || null, canva_url: fd.get('canva_url') || null };
    if (fd.has('file_url')) payload.file_url = fd.get('file_url') || null;
    if (isEnsaio) payload.pinterest_url = fd.get('pinterest_url') || null;
    for (const [k, v] of [['canva_url', payload.canva_url], ['pinterest_url', payload.pinterest_url]]) {
      if (v && !isValidHttpUrl(v)) { toast(k === 'canva_url' ? 'O link do Canva precisa começar com https://' : 'O link do Pinterest precisa começar com https://', { tone: 'error' }); return; }
    }
    const saveBtn = e.target.querySelector('[type=submit]');
    saveBtn.disabled = true; saveBtn.textContent = 'Salvando…';
    const fail = (msg) => { toast(msg, { tone: 'error' }); saveBtn.disabled = false; saveBtn.textContent = 'Salvar'; };
    // New file → upload first, then point the row at it; the old file is
    // removed only after the row is saved, so a failure never loses either.
    const file = fd.get('file');
    const oldPath = data.file_path || null;
    let newPath = null;
    if (file && file.size) {
      if (file.size > SHARED_MAX_MB * 1024 * 1024) { fail(`${file.name} passa de ${SHARED_MAX_MB} MB.`); return; }
      const ext = (file.name.match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
      newPath = `${clientId}/materials/${isKit ? 'kit' : key}-${crypto.randomUUID()}${ext}`;
      const { error: upErr } = await supabase.storage.from(MATERIALS_BUCKET).upload(newPath, file, { contentType: file.type || undefined, upsert: false });
      if (upErr) { fail(uploadErrorMessage(upErr, file.name)); return; }
      payload.file_path = newPath; payload.file_name = file.name.slice(0, 200);
    } else if (fd.get('remove_file')) {
      payload.file_path = null; payload.file_name = null;
    } else if (isKit && payload.file_url && data.file_path) {
      // Kit Digital is delivered as a link: a link replaces the old file
      // (the student would otherwise keep seeing the file).
      payload.file_path = null; payload.file_name = null;
    }
    if (payload.file_url && !isValidHttpUrl(payload.file_url)) { fail('Cole um link completo, começando com https://'); if (newPath) await supabase.storage.from(MATERIALS_BUCKET).remove([newPath]); return; }
    let error;
    if (isKit) {
      ({ error } = await supabase.from('digital_kits').upsert({ client_id: clientId, ...payload }, { onConflict: 'client_id' }));
    } else {
      payload.note = fd.get('note') || null;
      ({ error } = await supabase.from('image_guides').upsert({ client_id: clientId, slug: key, ...payload }, { onConflict: 'client_id,slug' }));
    }
    if (error) {
      if (newPath) await supabase.storage.from(MATERIALS_BUCKET).remove([newPath]);
      fail('Não foi possível salvar agora — se você é assistente, lembre-se que só a Nay pode aprovar/entregar.');
      return;
    }
    if (oldPath && (newPath || payload.file_path === null)) await supabase.storage.from(MATERIALS_BUCKET).remove([oldPath]);
    close();
    toast(newPath ? 'Arquivo enviado.' : 'Material atualizado.');
    render();
  });
}

async function setDeliveryStatus({ key, isKit, delivered }) {
  const table = isKit ? 'digital_kits' : 'image_guides';
  let q = supabase.from(table).update({ delivered_at: delivered ? new Date().toISOString() : null }).eq('client_id', clientId);
  if (!isKit) q = q.eq('slug', key);
  return (await q).error;
}

// Admin-only, matching delete-client's own role check — this is more
// destructive than anything else on this page (real login, contrato,
// pagamentos, cadastro, tudo) so it gets a tighter bar than the
// admin/assistant-shared actions above.
function dangerZoneCard() {
  if (profile.role !== 'admin') return '';
  return card(`
    <div class="flex items-center justify-between flex-wrap gap-3">
      <div>
        <p class="text-sm" style="color:var(--terracotta);">Zona de Risco</p>
        <p class="text-xs mt-1" style="color:var(--muted);">Exclui permanentemente esta cliente e todos os dados relacionados (contrato, pagamentos, cadastro, acesso, questionários, tarefas, imagens, direção de marca, análise de valor). Não pode ser desfeito.</p>
      </div>
      <button id="delete-client" class="btn-ghost" style="border-color:var(--error); color:var(--error);">Excluir Cliente</button>
    </div>
  `, 'mb-6');
}

function openDeleteClientModal(client) {
  const { el, close } = openModal({
    title: 'Excluir Cliente — Ação Irreversível',
    bodyHtml: `
      <p class="text-sm text-white/70 mb-3">Você está prestes a excluir <strong>${client.full_name}</strong> permanentemente.</p>
      <p class="text-sm text-white/50 mb-4">Isto remove definitivamente: contrato, pagamentos, cadastro, acesso de login (se existir), questionários, tarefas, imagens, direção de marca, análise de valor e todo o restante ligado a esta cliente. Não há como desfazer esta ação.</p>
      <label class="text-xs text-white/40 block mb-1">Digite <strong>DELETE</strong> para confirmar</label>
      <input id="delete-confirm-input" class="field" autocomplete="off" />
      <div class="flex justify-end gap-3 pt-4">
        <button type="button" id="cancel-delete" class="btn-ghost">Cancelar</button>
        <button type="button" id="confirm-delete" class="btn-primary" style="background:var(--error); border-color:var(--error);" disabled>Excluir Permanentemente</button>
      </div>
    `,
  });
  const input = el.querySelector('#delete-confirm-input');
  const confirmBtn = el.querySelector('#confirm-delete');
  input.addEventListener('input', () => { confirmBtn.disabled = input.value !== 'DELETE'; });
  el.querySelector('#cancel-delete').addEventListener('click', close);
  confirmBtn.addEventListener('click', async () => {
    if (input.value !== 'DELETE') return;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Excluindo…';
    const { data, error } = await supabase.functions.invoke('delete-client', { body: { client_id: clientId, confirm: 'DELETE' } });
    if (error || data?.error) {
      toast(data?.error || 'Não foi possível excluir agora.', { tone: 'error' });
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Excluir Permanentemente';
      return;
    }
    close();
    toast(`${data.deleted_full_name} foi excluída permanentemente.`);
    location.href = 'crm.html';
  });
}

// Encontros — her recordings plus every meeting scheduled with her.
// Recordings are linked to the client from the Gravações page; she sees
// them as soon as they're linked. Filing one on a specific past meeting is
// optional — it then shows on that meeting's card instead of the general
// Gravações list. Upcoming meetings never take a recording.
const ENC_MEETING_TYPES = ['class', 'individual_meeting', 'checkpoint', 'group_meeting', 'online_event', 'photo_review'];
const ENC_STATUS_LABEL = { upcoming: 'Agendado', completed: 'Realizado', rescheduled: 'Remarcado', cancelled: 'Cancelado' };
const ENC_STATUS_BADGE = { upcoming: 'badge-progress', completed: 'badge-completed', rescheduled: 'badge-locked', cancelled: 'badge-locked' };
const ENC_FILE_LABEL = { recording: '🎥 Gravação', transcript: '📝 Transcrição', unknown: '📁 Pasta da sessão' };

// Combinados do E3 on Entregáveis (Dez 2026): the assistant leads the E3
// and prepares its materials here, so the E3 meeting's combinados (notes,
// links, files — same agenda_items fields and form as in Encontros) sit
// next to them. RLS already lets the assistant write E3 meetings
// (agenda_items_assistant_led_update).
async function loadE3Meetings() {
  const { data } = await supabase.from('agenda_items').select('id, title, type, status, item_date, online_link, assigned_to, related_student_id, shared_notes, shared_links, shared_files, shared_updated_at')
    .eq('related_student_id', clientId).in('type', ENC_MEETING_TYPES).neq('status', 'cancelled').order('item_date', { ascending: false });
  const meetings = (data || []).filter((m) => encounterNumber(m.title) === 3);
  const paths = meetings.flatMap((m) => (m.shared_files || []).map((f) => f.path));
  const fileUrls = {};
  if (paths.length) {
    const { data: signed } = await supabase.storage.from(SHARED_BUCKET).createSignedUrls(paths, 3600);
    (signed || []).forEach((d) => { if (d.signedUrl) fileUrls[d.path] = d.signedUrl; });
  }
  return { meetings, fileUrls, encounterDefs: [], materials: {} };
}
function e3CombinadosCard(e3) {
  if (!e3) return '';
  return card(`
    <p class="text-sm text-white/50 mb-1">Combinados do E3</p>
    <p class="text-xs mb-3" style="color:var(--muted);">O que vocês combinaram no E3, links e arquivos. Aparece para a aluna na página Encontros do app, dentro deste encontro.</p>
    ${e3.meetings.length ? e3.meetings.map((m) => `
      <div class="mb-4">
        <p class="text-sm"><b>${escHtml(m.title)}</b> <span class="text-xs" style="color:var(--muted);">· ${formatDateTime(m.item_date)} · ${ENC_STATUS_LABEL[m.status] || m.status}</span></p>
        ${sharedNotesHtml(m, e3.fileUrls)}
      </div>`).join('')
      : `<p class="text-sm mb-3" style="color:var(--muted);">O E3 ainda não foi agendado. Os combinados ficam no encontro: agende o E3 para registrá-los.</p>
         <button type="button" class="btn-primary" data-e3-schedule style="padding:8px 16px;font-size:12.5px;">Agendar o E3</button>`}
  `, 'mb-6');
}

async function loadEncontros() {
  const [{ data: meetings }, { artifacts: mine }, { artifacts: unlinked }] = await Promise.all([
    supabase.from('agenda_items').select('id, title, type, status, item_date, online_link, assigned_to, related_student_id, shared_notes, shared_links, shared_files, shared_updated_at').eq('related_student_id', clientId)
      .in('type', ENC_MEETING_TYPES).order('item_date', { ascending: false }),
    loadArtifactsForClient(clientId),
    loadUnlinkedArtifacts(),
  ]);
  // Attach candidates, one per Meet session (recording+transcript+folder
  // share a name prefix): her own files not on a meeting yet, then the
  // still-unclaimed pool from Drive discovery.
  const sessions = new Map();
  [...mine.filter((a) => !a.agenda_item_id), ...unlinked].forEach((a) => {
    const key = sessionKeyFor(a.name);
    if (!sessions.has(key)) sessions.set(key, { key, mine: !!a.client_id });
  });
  // Signed links (1h) for every shared photo/document, to preview and open.
  const filePaths = (meetings || []).flatMap((m) => (m.shared_files || []).map((f) => f.path));
  const fileUrls = {};
  if (filePaths.length) {
    const { data } = await supabase.storage.from(SHARED_BUCKET).createSignedUrls(filePaths, 3600);
    (data || []).forEach((d) => { if (d.signedUrl) fileUrls[d.path] = d.signedUrl; });
  }
  const [materials, { data: encounterDefs }] = await Promise.all([
    loadEncounterMaterials(supabase, clientId),
    supabase.from('encounter_defs').select('number, name, premium_only, phase').order('number'),
  ]);
  return { meetings: meetings || [], artifacts: mine, sessions: [...sessions.values()], fileUrls, materials, encounterDefs: encounterDefs || [] };
}

// During an encounter Nay schedules the next one right from its card
// ("E1" → "Agendar E2 — Posicionamento e Metas"). Same record + optional
// Google Calendar event (with Meet link) as the Agenda's own scheduling.
// Premium-only encounters (E5+) are offered only to Premium clients.
function nextEncounterDef(m, encontros) {
  const n = encounterNumber(m.title);
  if (!n) return null;
  // Her own sequence (tier + skipped phases + the order Nay chose for her):
  // after E2, E4 if Fase 2 is skipped; after E1, E3 if Nay moved E3 up.
  const seq = clientSequence(encontros.encounterDefs, currentClient, encounterCtx?.plan);
  const i = seq.findIndex((d) => d.number === n);
  return i >= 0 ? (seq[i + 1] || null) : (seq.find((d) => d.number > n) || null);
}
function nextEncounterHtml(m, encontros) {
  if (isAssistant || m.status === 'cancelled') return '';
  const next = nextEncounterDef(m, encontros);
  if (!next) return '';
  const already = encontros.meetings.find((x) => encounterNumber(x.title) === next.number && x.status !== 'cancelled');
  if (already) return `<p class="text-xs text-white/40 mt-3">E${next.number} já agendado · ${formatDateTime(already.item_date)}</p>`;
  return `<button type="button" class="btn-ghost mt-3" style="padding:7px 14px;font-size:12px;" data-schedule-next="${next.number}">+ Agendar próximo encontro: E${next.number} — ${escHtml(next.name)}</button>`;
}
// "✓ Concluído" on the student's Encontros tab (Dez 2026): marks the
// encounter as held without going to the agenda. Her upcoming meeting for
// it becomes Realizado; if it was never booked in PERSEA (held elsewhere),
// a Realizado meeting is recorded for today so her journey moves on.
async function markEncounterDone(def) {
  const title = `E${def.number} — ${def.name}`;
  if (!confirm(`Marcar ${title} como concluído para ${currentClient?.full_name || 'a aluna'}?`)) return;
  const { data: open } = await supabase.from('agenda_items').select('id, title, item_date')
    .eq('related_student_id', clientId).eq('type', 'individual_meeting').eq('status', 'upcoming').order('item_date');
  const mine = (open || []).find((m) => encounterNumber(m.title) === def.number);
  const { error } = mine
    ? await supabase.from('agenda_items').update({ status: 'completed' }).eq('id', mine.id)
    : await supabase.from('agenda_items').insert({ title, type: 'individual_meeting', item_date: new Date().toISOString(), status: 'completed', related_student_id: clientId });
  if (error) { toast(`Não foi possível concluir: ${error.message}`, { tone: 'error' }); return; }
  // A manual "encontro atual" pinned on this one would keep her here.
  await supabase.from('client_encounter_plans').update({ current_encounter: null }).eq('client_id', clientId).eq('current_encounter', def.number);
  toast(`${title} concluído.`);
  render();
}

// "✓ Concluído" on a booked meeting (Encontros e combinados and the
// encounter window, Dez 2026): that meeting becomes Realizado and her
// journey moves on.
async function concludeMeeting(id, title) {
  if (!id) return false;
  if (!confirm(`Marcar ${title || 'este encontro'} como concluído para ${currentClient?.full_name || 'a aluna'}?`)) return false;
  const { error } = await supabase.from('agenda_items').update({ status: 'completed' }).eq('id', id);
  if (error) { toast(`Não foi possível concluir: ${error.message}`, { tone: 'error' }); return false; }
  const n = encounterNumber(title);
  if (n) await supabase.from('client_encounter_plans').update({ current_encounter: null }).eq('client_id', clientId).eq('current_encounter', n);
  toast(`${title || 'Encontro'} concluído.`);
  render();
  return true;
}

// Encontros em dupla (Dez 2026): students from the same company who go
// through the same encounters together. Linking (database functions
// link_/unlink_encounter_partner) gives them one shared plan, and every
// meeting booked for one is booked for all, kept in sync by the database.
// "Programa" card (Dez 2026): Nay sets her start date, how many encounters
// she has and her checkpoints, and schedules or records a checkpoint, all in
// one place on the Encontros tab. The assistant sees it and can schedule or
// record checkpoints, and change the start date and the number of
// checkpoints (Dez 2026); the number of encounters is Nay's.
function programSetupCardHtml(c, contract, nEnc, maxEnc, bal) {
  const contractStart = (contract?.signed_file_uploaded_at || contract?.created_at || c.created_at || '').slice(0, 10);
  const startVal = c.program_start_date || contractStart;
  const months = CONTRACT_MONTHS[contract?.duration] || null;
  const endTxt = startVal && months ? (() => { const d = new Date(`${startVal}T12:00:00`); d.setMonth(d.getMonth() + months); return d.toLocaleDateString('pt-BR'); })() : null;
  const left = bal.included == null ? null : Math.max(0, bal.included - bal.used);
  const ro = isAssistant ? 'disabled' : '';
  const first = escHtml(c.full_name.split(' ')[0]);
  return `
    <section class="os-paper mb-6 os-prog">
      <h2 class="os-paper-title">Programa de ${first}</h2>
      <div class="os-prog-grid">
        <form id="prog-start" class="os-prog-item">
          <label>Início do programa</label>
          <input type="date" name="start" class="field" value="${escHtml(startVal)}" />
          <p class="os-prog-note">${c.program_start_date ? 'Definido pela equipe.' : 'Data do contrato.'}${endTxt ? ` Término: ${endTxt} (${months} ${months === 1 ? 'mês' : 'meses'}).` : ''}</p>
          <div class="os-prog-actions"><button type="submit" class="os-paper-btn">Salvar</button>${c.program_start_date ? '<button type="button" class="btn-text" data-prog-start-reset>Usar a data do contrato</button>' : ''}</div>
        </form>
        <form id="prog-enc" class="os-prog-item">
          <label>Número de encontros</label>
          <select name="n" class="field" ${ro}>${Array.from({ length: maxEnc }, (_, i) => i + 1).map((n) => `<option value="${n}" ${n === nEnc ? 'selected' : ''}>${n} encontro${n === 1 ? '' : 's'}</option>`).join('')}</select>
          <p class="os-prog-note">Os encontros e a ordem aparecem no plano abaixo (“+ Incluir”, “✕ Tirar”, ↑ ↓).</p>
          ${isAssistant ? '' : '<div class="os-prog-actions"><button type="submit" class="os-paper-btn">Salvar</button></div>'}
        </form>
        <form id="prog-cp" class="os-prog-item">
          <label>Checkpoints de 30 min</label>
          <input type="number" name="n" min="0" max="50" class="field" value="${bal.included ?? ''}" placeholder="Não definido" />
          <p class="os-prog-note">${bal.used} usado${bal.used === 1 ? '' : 's'}${left == null ? '' : ` · ${left} disponíve${left === 1 ? 'l' : 'is'}`}. Ela vê quantos ainda tem no app.</p>
          <div class="os-prog-actions">
            <button type="submit" class="os-paper-btn">Salvar</button>
            <a class="os-paper-btn" href="agenda.html?client=${escHtml(c.id)}&type=checkpoint">Agendar checkpoint</a>
            <button type="button" class="os-paper-btn" data-prog-cp-done>Registrar realizado</button>
          </div>
        </form>
      </div>
    </section>`;
}
function wireProgramSetupCard(root, c, refs, plan) {
  const done = (msg) => { toast(msg); render(); };
  root.querySelector('#prog-start')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = e.target.start.value;
    if (!v) { toast('Escolha a data de início.', { tone: 'error' }); return; }
    const { error } = await supabase.from('clients').update({ program_start_date: v }).eq('id', c.id);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    done('Data de início atualizada.');
  });
  root.querySelector('[data-prog-start-reset]')?.addEventListener('click', async () => {
    const { error } = await supabase.from('clients').update({ program_start_date: null }).eq('id', c.id);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    done('Voltou a usar a data do contrato.');
  });
  root.querySelector('#prog-enc')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = Number(e.target.n.value);
    const seq = clientSequence(refs.defs, c, plan).map((d) => d.number);
    const rest = refs.defs.map((d) => d.number).filter((x) => !seq.includes(x));
    const next = n <= seq.length ? seq.slice(0, n) : [...seq, ...rest.slice(0, n - seq.length)];
    if (n < seq.length && !confirm(`Tirar ${seq.length - n} encontro${seq.length - n === 1 ? '' : 's'} do fim da jornada dela? (${seq.slice(n).map((x) => `E${x}`).join(', ')})`)) return;
    const { error } = await savePlan(clientId, { encounterOrder: plan?.encounter_order || null, currentEncounter: plan?.current_encounter || null, includedEncounters: next }, profile.id);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    done(`${n} encontro${n === 1 ? '' : 's'} na jornada dela.`);
  });
  root.querySelector('#prog-cp')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = String(e.target.n.value ?? '').trim();
    const n = raw === '' ? null : Number(raw);
    if (n != null && (!Number.isInteger(n) || n < 0 || n > 50)) { toast('Use um número de 0 a 50.', { tone: 'error' }); return; }
    const { error } = await supabase.from('clients').update({ checkpoints_included: n }).eq('id', c.id);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    done('Checkpoints atualizados.');
  });
  root.querySelector('[data-prog-cp-done]')?.addEventListener('click', () => {
    const today = new Date(); const pad = (x) => String(x).padStart(2, '0');
    const local = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}T${pad(today.getHours())}:${pad(today.getMinutes())}`;
    const { el, close } = openModal({
      title: `Registrar checkpoint · ${escHtml(c.full_name)}`,
      bodyHtml: `
        <form id="cp-done-form" class="space-y-3">
          <p class="text-xs" style="color:var(--muted);">Um checkpoint de 30 min que já aconteceu (por exemplo, por WhatsApp ou fora da agenda). Conta como usado.</p>
          <div><label class="text-xs block mb-1" style="color:var(--muted);">Data e horário</label><input type="datetime-local" name="date" class="field" value="${local}" required /></div>
          <div><label class="text-xs block mb-1" style="color:var(--muted);">Sobre o que foi (opcional)</label><textarea name="note" rows="3" class="field text-sm"></textarea></div>
          <div class="flex justify-end gap-2"><button type="button" class="btn-ghost" data-cancel>Cancelar</button><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Registrar</button></div>
        </form>`,
    });
    el.querySelector('[data-cancel]').addEventListener('click', close);
    el.querySelector('#cp-done-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const { error } = await supabase.from('agenda_items').insert({
        type: 'checkpoint', title: 'Checkpoint', status: 'completed', related_student_id: c.id, duration_minutes: 30,
        item_date: new Date(String(fd.get('date'))).toISOString(), general_notes: String(fd.get('note') || '').trim() || null,
      });
      if (error) { toast(`Não foi possível registrar: ${error.message}`, { tone: 'error' }); return; }
      close(); done('Checkpoint registrado.');
    });
  });
}

async function loadPairData(c) {
  const [{ data: all }, partnersRes] = await Promise.all([
    supabase.from('clients').select('id, full_name, status, is_demo, encounter_group_id').order('full_name'),
    c.encounter_group_id ? supabase.from('clients').select('id, full_name').eq('encounter_group_id', c.encounter_group_id).neq('id', c.id) : Promise.resolve({ data: [] }),
  ]);
  const partners = partnersRes.data || [];
  const taken = new Set(partners.map((p) => p.id));
  const options = (all || []).filter((x) => x.id !== c.id && !taken.has(x.id) && !x.is_demo && x.status !== 'archived');
  return { partners, options };
}
function pairCardHtml(c, { partners, options }) {
  const first = escHtml(c.full_name.split(' ')[0]);
  return `
    <section class="os-paper mb-6">
      <h2 class="os-paper-title">Encontros em dupla</h2>
      <p class="os-paper-sub">${partners.length
        ? `${first} faz os encontros junto com <b>${partners.map((p) => escHtml(p.full_name)).join('</b> e <b>')}</b>: um só plano de encontros e cada encontro agendado, concluído ou remarcado vale para todas. O convite do Google vai para todas.`
        : `Se ${first} faz os encontros junto com outra pessoa da mesma empresa, vincule aqui: elas passam a ter um só plano de encontros (o de ${first}) e cada encontro marcado vale para as duas.`}</p>
      ${partners.length ? `<div class="flex gap-2 flex-wrap mt-3">${partners.map((p) => `<a class="os-paper-btn" href="client-onboarding.html?id=${escHtml(p.id)}&tab=encontros">${escHtml(p.full_name)} →</a>`).join('')}<button type="button" class="os-paper-btn" data-pair-unlink>Desfazer dupla de ${first}</button></div>` : ''}
      <form id="pair-form" class="flex items-center gap-2 flex-wrap mt-3">
        <select name="partner" class="field text-sm" style="width:auto;max-width:100%;" required>
          <option value="">${partners.length ? 'Incluir mais alguém…' : 'Escolher a outra aluna…'}</option>
          ${options.map((o) => `<option value="${escHtml(o.id)}">${escHtml(o.full_name)}${o.encounter_group_id ? ' (já em outra dupla)' : ''}</option>`).join('')}
        </select>
        <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Vincular</button>
      </form>
      <p class="os-paper-sub mt-2" style="font-size:12.5px;">Vale para os encontros agendados daqui em diante. Projeto de imagem e materiais pessoais continuam separados.</p>
    </section>`;
}
function wirePairCard(root, c) {
  root.querySelector('#pair-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sel = e.target.partner; const pid = sel.value;
    if (!pid) return;
    const name = sel.options[sel.selectedIndex].text.replace(/ \(já em outra dupla\)$/, '');
    if (!confirm(`Vincular ${name} aos encontros de ${c.full_name}?\n\nO plano de encontros de ${c.full_name.split(' ')[0]} passa a valer para as duas, e os próximos encontros agendados serão juntos.`)) return;
    const { error } = await supabase.rpc('link_encounter_partner', { p_client: c.id, p_partner: pid });
    if (error) { toast(`Não foi possível vincular: ${error.message}`, { tone: 'error' }); return; }
    toast('Dupla criada: os encontros agora são juntos.'); render();
  });
  root.querySelector('[data-pair-unlink]')?.addEventListener('click', async () => {
    if (!confirm(`Desfazer a dupla? ${c.full_name.split(' ')[0]} volta a ter encontros só dela (os já agendados continuam como estão).`)) return;
    const { error } = await supabase.rpc('unlink_encounter_partner', { p_client: c.id });
    if (error) { toast(`Não foi possível desfazer: ${error.message}`, { tone: 'error' }); return; }
    toast('Dupla desfeita.'); render();
  });
}

async function openScheduleNextModal(next) {
  const title = `E${next.number} — ${next.name}`;
  const { el, close } = openModal({
    title: `Agendar ${title}`,
    bodyHtml: `
      <form id="schedule-next-form" class="space-y-4">
        <p class="text-sm text-white/60">${escHtml(currentClient?.full_name || '')}</p>
        <div class="grid sm:grid-cols-2 gap-4">
          <div><label class="text-xs text-white/40 block mb-1">Data e horário</label><input type="datetime-local" name="date" class="field" required /></div>
          <div><label class="text-xs text-white/40 block mb-1">Duração</label>
            <select name="duration" class="field"><option value="60">1 hora</option><option value="90" selected>1h30</option><option value="120">2 horas</option></select></div>
        </div>
        <div id="schedule-next-google"><p class="text-xs text-white/30">Verificando o Google Calendar…</p></div>
        <div><label class="text-xs text-white/40 block mb-1">Link da reunião <span class="text-white/20">(automático se criar no Google)</span></label><input name="onlineLink" class="field" placeholder="https://..." /></div>
        <div class="flex justify-end pt-2"><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Agendar</button></div>
      </form>`,
  });
  const { data: cal } = isAssistant ? { data: null } : await supabase.functions.invoke('google-calendar-status').catch(() => ({ data: null }));
  const connected = !isAssistant && !!cal?.connected && !cal?.error;
  const gbox = el.querySelector('#schedule-next-google');
  if (gbox && isAssistant) gbox.innerHTML = '<p class="text-xs text-white/40">Entra na agenda da Nay no PERSEA. Se precisar de link do Meet, cole abaixo.</p>';
  else if (gbox) gbox.innerHTML = connected
    ? '<label class="flex items-center gap-2 text-sm"><input type="checkbox" name="syncGoogle" checked /> Também criar no Google Calendar (com link do Meet)</label>'
    : '<p class="text-xs text-white/30">Google Calendar não conectado — cole o link da reunião abaixo, se tiver.</p>';
  el.querySelector('#schedule-next-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    const fd = new FormData(e.target);
    const date = fd.get('date');
    if (!date) { toast('Escolha a data e o horário.', { tone: 'error' }); return; }
    btn.disabled = true; btn.textContent = 'Agendando…';
    const durationMinutes = Number(fd.get('duration')) || 90;
    const startIso = new Date(date).toISOString();
    const { data: created, error } = await supabase.from('agenda_items').insert({
      title, type: 'individual_meeting', item_date: startIso, status: 'upcoming',
      related_student_id: clientId, duration_minutes: durationMinutes,
      online_link: (fd.get('onlineLink') || '').trim() || null,
    }).select().single();
    if (error) { toast('Não foi possível agendar agora.', { tone: 'error' }); btn.disabled = false; btn.textContent = 'Agendar'; return; }
    let msg = `${title} agendado.`;
    if (fd.get('syncGoogle') && connected) {
      const endIso = new Date(new Date(date).getTime() + durationMinutes * 60000).toISOString();
      // She is invited (Google e-mails her), so the event is named the way
      // she sees it in the app — "Encontro 2 · …", never the standard name.
      const seq = encounterCtx?.refs ? clientSequence(encounterCtx.refs.defs, currentClient, encounterCtx.plan) : [];
      const pos = seq.findIndex((d) => d.number === next.number) + 1;
      const studentTitle = pos ? studentEncounterLabel(pos, next.number, encounterCtx.refs) : 'Encontro';
      const { data, error: gErr } = await supabase.functions.invoke('google-calendar-create-event', { body: { summary: `${studentTitle} · PERSEA — ${currentClient?.full_name || ''}`.trim(), start: startIso, end: endIso, invite_client_id: clientId } });
      if (gErr || data?.error) msg = `${title} agendado — mas não foi possível criar no Google Calendar.`;
      else {
        await supabase.from('agenda_items').update({ google_event_id: data.event_id, online_link: data.meet_url || created.online_link }).eq('id', created.id);
        msg = `${title} agendado — também no Google Calendar${data.meet_url ? ', com link do Meet' : ''}${data.invited ? `. Convite do Google enviado para ${data.invited}` : ''}.`;
      }
    }
    close();
    toast(`${msg} Use "Avisar pelo WhatsApp" no encontro para mandar a mensagem.`);
    render();
  });
}

// Guia de Posicionamento on the E2 card, Kit Digital on the E4 card: Nay
// (or the assistant) uploads ahead of time; the student sees it only after
// Nay clicks "Liberar para a cliente" (see shared/encounter-materials.js).
function materialSlotHtml(number, materials = {}) {
  const def = ENCOUNTER_MATERIALS[number];
  if (!def) return '';
  const { row, url } = materials[def.key] || {};
  const has = !!(row?.file_path || row?.file_url);
  const released = !!row?.delivered_at;
  const badge = released ? `<span class="badge badge-completed">Liberado em ${formatDateTime(row.delivered_at)}</span>`
    : has ? '<span class="badge badge-progress">Pronto · ainda não liberado</span>'
    : '<span class="badge badge-locked">Ainda não enviado</span>';
  return `
    <div class="mt-3 rounded" style="padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
      <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
        <p class="text-xs uppercase" style="color:var(--gold);letter-spacing:.14em;">E${number} · ${def.label}</p>
        ${badge}
      </div>
      ${has ? `<p class="text-sm mb-3">${url ? `<a ${externalLinkAttrs(url)} class="btn-text" style="display:inline;">📄 ${escHtml(row.file_name || (row.file_path ? 'Arquivo' : 'Abrir link'))} ↗</a>` : escHtml(row.file_name || 'Arquivo')}</p>`
        : `<p class="text-xs text-white/40 mb-3">Envie o ${def.label} antes do encontro; só aparece no app quando você liberar.</p>`}
      <div class="flex items-center gap-2 flex-wrap">
        ${def.key === 'kit' ? `<button type="button" class="btn-ghost" style="padding:7px 14px;font-size:12px;" data-material-link="${def.key}">${row?.file_url && !row?.file_path ? 'Trocar link' : 'Colar link do Kit'}</button>` : ''}
        <label class="${def.key === 'kit' ? 'btn-text' : 'btn-ghost'}" style="${def.key === 'kit' ? 'font-size:12px;' : 'padding:7px 14px;font-size:12px;'}cursor:pointer;" data-material-label="${def.key}">
          ${def.key === 'kit' ? (row?.file_path ? 'ou substituir arquivo' : 'ou enviar arquivo') : has ? 'Substituir arquivo' : 'Enviar arquivo'}
          <input type="file" accept="image/*,.pdf,.ppt,.pptx,.key,.doc,.docx,.zip" data-material-upload="${def.key}" style="display:none;" />
        </label>
        ${isAssistant ? '<span class="text-xs text-white/30">A Nay libera no app.</span>'
          : released ? `<button type="button" class="btn-text" style="color:var(--terracotta);" data-material-unrelease="${def.key}">Recolher</button>`
          : has ? `<button type="button" class="btn-primary" style="padding:7px 14px;font-size:12px;" data-material-release="${def.key}">Liberar no app</button>` : ''}
      </div>
    </div>`;
}

function encontroFileRow(a, pastMeetings = null) {
  return `
    <div class="flex items-center justify-between flex-wrap gap-2 py-1.5">
      <p class="text-sm">${ENC_FILE_LABEL[a.artifact_type] || '📁 Arquivo'} <span class="text-white/30 text-xs">· ${a.name}</span></p>
      <div class="flex items-center gap-3 flex-wrap">
        <a ${externalLinkAttrs(a.web_view_link)} class="btn-text">Abrir ↗</a>
        ${pastMeetings?.length ? `
          <select data-enc-file-meeting="${a.id}" data-session-key="${sessionKeyFor(a.name).replace(/"/g, '&quot;')}" class="field text-sm" style="width:auto;">
            <option value="">Arquivar em um encontro…</option>
            ${pastMeetings.map((m) => `<option value="${m.id}">${m.title} · ${formatDate(m.item_date)}</option>`).join('')}
          </select>
        ` : ''}
        ${a.agenda_item_id ? `<button type="button" data-enc-unfile="${a.id}" class="btn-text">Tirar do encontro</button>` : ''}
        ${a.match_confidence === 'manual' && String(a.google_drive_file_id || '').startsWith('manual:') ? `<button type="button" data-rec-remove="${a.id}" class="btn-text" style="color:var(--terracotta);">Remover</button>` : ''}
        <button type="button" data-enc-unlink="${a.id}" class="btn-text">Desvincular</button>
      </div>
    </div>
  `;
}

function sessionPickerHtml(meetingId, sessions) {
  if (!sessions.length) return '<p class="text-xs text-white/20">Nenhuma gravação disponível para anexar. Busque novas em Agenda → Gravações.</p>';
  return `
    <div class="flex items-center gap-2 flex-wrap">
      <select data-enc-session-select="${meetingId}" class="field text-sm" style="width:auto; max-width:100%;">
        <option value="">Anexar gravação…</option>
        ${sessions.map((x) => `<option value="${x.key.replace(/"/g, '&quot;')}">${x.mine ? '★ ' : ''}${x.key}</option>`).join('')}
      </select>
      <button type="button" data-enc-attach="${meetingId}" class="btn-ghost" style="padding:6px 12px;font-size:12px;">Anexar</button>
    </div>
  `;
}

// "Combinados do encontro": notes + links Nay shares with the student about
// one meeting (what they agreed, what each will do, materials mentioned).
// She sees them on her Encontros page. Editable by whoever can write the
// meeting (admin always; the assistant only on her own meetings — same
// rule as agenda_items' RLS).
// Also the meetings of encounters the assistant leads (E3 — see
// encounter_defs.led_by_role), even when booked on Nay's agenda.
const assistantLedEncounter = (m) => !!encounterCtx?.refs?.defByNumber.get(encounterNumber(m.title))?.led_by_role?.startsWith('assistant');
// Dez 2026: the assistant adds combinados (notes, links, files) to every
// student meeting. On Nay's meetings only those fields — the database
// (agenda_assistant_combinados_guard) keeps date, title and link as they are.
const canEditMeeting = (m) => !isAssistant || !!m.related_student_id || m.assigned_to === 'assistant' || assistantLedEncounter(m);
// Photos and documents for the meeting: private bucket, one folder per
// student and meeting (<client>/<meeting>/...), the student can only read
// her own folder (see migration meeting_shared_files).
const SHARED_BUCKET = 'client-shared-files';
// Files Nay shares with a client (meeting files, deliverables, E2/E4
// materials). The bucket allows up to 500 MB (Pro plan); the project-wide
// limit in Supabase → Storage → Settings must be at least this too.
const SHARED_MAX_MB = 500;
// Storage's own refusal says why (e.g. the project-wide size limit).
const uploadErrorMessage = (err, name) => (/maximum allowed size|too large|413|Payload/i.test(err?.message || '') ? `${name} é maior do que o limite de envio configurado no Supabase (Storage → Settings).` : `Não foi possível enviar ${name}: ${err?.message || 'erro desconhecido'}.`);
const isImageFile = (f) => /^image\//.test(f.type || '') || /\.(jpe?g|png|webp|gif|heic)$/i.test(f.name || '');
function sharedFilesHtml(m, fileUrls, editable) {
  const files = Array.isArray(m.shared_files) ? m.shared_files : [];
  const tile = (f) => {
    const url = fileUrls[f.path];
    const preview = isImageFile(f) && url
      ? `<img src="${url}" alt="" style="width:100%;height:100%;object-fit:cover;">`
      : `<span class="text-xs text-white/50 px-2 text-center break-all">📄 ${escHtml(f.name)}</span>`;
    return `
      <div style="position:relative;width:96px;">
        <a ${url ? externalLinkAttrs(url) : ''} title="${escHtml(f.name)}" style="display:flex;align-items:center;justify-content:center;width:96px;height:96px;border:1px solid var(--line);border-radius:6px;overflow:hidden;background:rgba(255,255,255,.03);">${preview}</a>
        <p class="text-xs text-white/40 mt-1 truncate" title="${escHtml(f.name)}">${escHtml(f.name)}</p>
        ${editable ? `<button type="button" data-remove-file="${escHtml(f.path)}" data-meeting="${m.id}" aria-label="Remover" style="position:absolute;top:4px;right:4px;width:22px;height:22px;border-radius:50%;background:rgba(0,0,0,.7);color:#fff;font-size:13px;line-height:22px;">×</button>` : ''}
      </div>`;
  };
  return `
    <p class="text-xs text-white/40 mt-4 mb-2">Fotos e documentos</p>
    <div class="flex flex-wrap gap-3 items-start">
      ${files.map(tile).join('')}
      ${editable ? `
        <label style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:96px;height:96px;border:1px dashed var(--gold);border-radius:6px;cursor:pointer;color:var(--gold);font-size:11px;text-align:center;" data-upload-label="${m.id}">
          <span style="font-size:22px;line-height:1;">+</span>Enviar arquivo
          <input type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.key,.pages,.numbers" data-upload-files="${m.id}" style="display:none;" />
        </label>` : ''}
    </div>
    ${!files.length && !editable ? '<p class="text-xs text-white/20">Nenhum arquivo.</p>' : ''}`;
}
function sharedLinkInputs(link = {}) {
  return `
    <div class="flex gap-2 flex-wrap mb-2" data-shared-link-row>
      <input class="field text-sm" style="flex:1 1 160px;" placeholder="Nome (ex.: Planilha de preços)" value="${escHtml(link.label || '')}" data-link-label />
      <input class="field text-sm" style="flex:2 1 220px;" placeholder="https://…" value="${escHtml(link.url || '')}" data-link-url />
      <button type="button" class="btn-text" data-remove-link>Remover</button>
    </div>`;
}
function sharedNotesHtml(m, fileUrls = {}) {
  const links = Array.isArray(m.shared_links) ? m.shared_links : [];
  if (!canEditMeeting(m)) {
    if (!m.shared_notes && !links.length && !(m.shared_files || []).length) return '';
    return `
      <div class="pt-3 mt-3" style="border-top:1px solid var(--line);">
        <p class="text-xs uppercase mb-2" style="color:var(--gold);letter-spacing:.14em;">Combinados do encontro</p>
        ${m.shared_notes ? `<p class="text-sm" style="white-space:pre-line;">${escHtml(m.shared_notes)}</p>` : ''}
        ${links.map((l) => `<a ${externalLinkAttrs(l.url)} class="btn-text block mt-1">${escHtml(l.label || l.url)} ↗</a>`).join('')}
        ${(m.shared_files || []).length ? sharedFilesHtml(m, fileUrls, false) : ''}
      </div>`;
  }
  return `
    <form class="mt-3 rounded" style="padding:16px 18px;border:1px solid var(--gold);background:rgba(201,169,110,.06);" data-shared-form="${m.id}">
      <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
        <p class="text-xs uppercase" style="color:var(--gold);letter-spacing:.14em;">Combinados do encontro</p>
        <span class="text-xs text-white/30">${m.shared_updated_at ? `Atualizado ${formatDateTime(m.shared_updated_at)} · ` : ''}aparece na página Encontros do app</span>
      </div>
      <textarea class="field text-sm" rows="4" data-shared-notes placeholder="O que vocês combinaram, o que você vai enviar, os próximos passos…">${escHtml(m.shared_notes || '')}</textarea>
      <p class="text-xs text-white/40 mt-3 mb-2">Links e materiais</p>
      <div data-shared-links>${links.map(sharedLinkInputs).join('')}</div>
      <button type="button" class="btn-text" data-add-link>+ Adicionar link</button>
      ${sharedFilesHtml(m, fileUrls, true)}
      <p class="text-xs text-white/20 mt-1">Fotos e documentos são enviados na hora e já podem ser abertos no app. Até ${SHARED_MAX_MB} MB por arquivo.</p>
      <div class="flex justify-end mt-3">
        <button type="submit" class="btn-primary" style="padding:7px 16px;font-size:12px;">Salvar anotações e links</button>
      </div>
    </form>`;
}

function isPastMeeting(m) {
  return m.status !== 'cancelled' && new Date(m.item_date) <= new Date();
}

function encontrosTabHtml(encontros, imageProject = null) {
  const { meetings, artifacts, sessions, fileUrls, materials } = encontros;
  const unassigned = artifacts.filter((a) => !a.agenda_item_id);
  const pastMeetings = meetings.filter(isPastMeeting);
  // Always shown (not only once an E2/E4 meeting exists), so Nay can
  // upload ahead of time.
  const materialsCard = card(`
    <p class="text-sm text-white/50 mb-1">Materiais dos encontros</p>
    <p class="text-xs text-white/30 mb-1">Envie quando quiser; só aparece no app depois de liberado. ${isAssistant ? 'Os materiais da E3 e o Ensaio Fotográfico você mesma entrega ("Entregar para a aluna"); o Guia de Posicionamento e o Kit Digital a Nay libera.' : 'Use "Liberar no app" / "Entregar para a aluna" — os materiais da E3 e o Ensaio a assistente também pode entregar.'}</p>
    ${[...new Set([...Object.keys(ENCOUNTER_MATERIALS).map(Number), 3])].sort((a, b) => a - b).map((n) => (n === 3 ? e3MaterialsHtml(imageProject) : materialSlotHtml(n, materials) + (n === 4 ? ensaioMaterialsHtml(imageProject) : ''))).join('')}
  `, 'mb-6');
  const recordingsCard = card(`
      <p class="text-sm text-white/50 mb-1">Gravações</p>
      <form id="rec-folder-form" class="rounded mb-4" style="padding:12px 14px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
        <p class="text-xs uppercase mb-1" style="color:var(--gold);letter-spacing:.14em;">Pasta do Drive deste cliente</p>
        <p class="text-xs text-white/40 mb-2">Cole o link da pasta onde ficam as gravações e transcrições. A cliente abre a pasta pelo app, e "Buscar gravações" traz cada arquivo de dentro para cá, sem vincular encontro por encontro. Compartilhe a pasta com o e-mail da cliente no Google Drive.</p>
        <div class="flex gap-2 flex-wrap">
          <input name="folder" class="field text-sm" style="flex:1 1 260px;" placeholder="https://drive.google.com/drive/folders/…" value="${escHtml(currentClient?.recordings_folder_url || '')}" />
          <button type="submit" class="btn-primary" style="padding:8px 14px;font-size:12px;">${currentClient?.recordings_folder_url ? 'Salvar e buscar gravações' : 'Vincular pasta'}</button>
          ${currentClient?.recordings_folder_url ? `<a ${externalLinkAttrs(currentClient.recordings_folder_url)} class="btn-ghost" style="padding:8px 14px;font-size:12px;">Abrir pasta ↗</a>` : ''}
        </div>
      </form>
      <form id="rec-link-form" class="rounded mb-4" style="padding:12px 14px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
        <p class="text-xs uppercase mb-1" style="color:var(--gold);letter-spacing:.14em;">Adicionar gravação por link</p>
        <p class="text-xs text-white/40 mb-2">Para gravações antigas ou que não apareceram na busca (por exemplo, gravadas na conta de outra pessoa). Cole o link do Google Drive; ela vê no app, na página Encontros.</p>
        <div class="grid sm:grid-cols-2 gap-2">
          <input name="video" class="field text-sm" placeholder="Link da gravação (vídeo) *" required />
          <input name="doc" class="field text-sm" placeholder="Link da transcrição (opcional)" />
          <input name="title" class="field text-sm" placeholder="Título (ex.: E2 — Posicionamento e Metas)" maxlength="120" />
          <input name="date" type="date" class="field text-sm" />
          <select name="meeting" class="field text-sm">
            <option value="">Sem encontro (gravação avulsa)</option>
            ${pastMeetings.map((m) => `<option value="${m.id}">${escHtml(m.title)} · ${formatDate(m.item_date)}</option>`).join('')}
          </select>
          <button type="submit" class="btn-primary" style="padding:8px 14px;font-size:12px;">Adicionar gravação</button>
        </div>
      </form>
      <p class="text-xs text-white/30 mb-3">Gravações vinculadas a este cadastro. Todas já aparecem na página Encontros do app. Arquivar em um encontro já realizado é opcional.</p>
      ${unassigned.length ? unassigned.map((a) => encontroFileRow(a, pastMeetings)).join('') : '<p class="text-xs text-white/20">Nenhuma gravação avulsa. Vincule novas em Agenda → Gravações.</p>'}
    `, 'mb-6');
  // Each meeting is a dropdown: date, status and what it has at a glance.
  const meetingsHtml = meetings.length ? meetings.map((m) => {
      const files = artifacts.filter((a) => a.agenda_item_id === m.id);
      const isPast = isPastMeeting(m);
      const hasNotes = !!(m.shared_notes || (m.shared_links || []).length || (m.shared_files || []).length);
      const flags = [hasNotes ? '✦ combinados' : '', files.length ? `🎥 ${files.length} arquivo${files.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      return osFold(`meeting:${m.id}`, `<span class="font-serif">${escHtml(m.title)}</span>`,
        `<span class="os-fold-sub">${formatDateTime(m.item_date)}${flags ? ` · ${flags}` : ''}</span><span class="badge ${ENC_STATUS_BADGE[m.status] || 'badge-locked'}">${ENC_STATUS_LABEL[m.status] || m.status}</span>`, `
        <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
          <p class="text-xs text-white/40">${formatDateTime(m.item_date)}${isValidHttpUrl(m.online_link) ? ` · <a ${externalLinkAttrs(m.online_link)} class="btn-text" style="display:inline;">Meet ↗</a>` : ''}</p>
          ${!isAssistant ? `<a href="agenda.html?item=${m.id}" class="btn-text">Editar na agenda</a>` : ''}
        </div>
        ${m.status === 'upcoming' ? `<button type="button" class="btn-primary mb-2" style="padding:7px 14px;font-size:12px;" data-meeting-done="${m.id}">✓ Concluído</button>` : ''}
        ${m.status === 'upcoming' && new Date(m.item_date) > new Date() ? `<button type="button" class="btn-text" style="font-size:12px;" data-notify-meeting="${m.id}">Avisar pelo WhatsApp →</button>` : ''}
        ${nextEncounterHtml(m, encontros)}
        ${sharedNotesHtml(m, fileUrls)}
        <div class="pt-3 mt-2" style="border-top:1px solid var(--line);">
          ${files.length ? files.map((a) => encontroFileRow(a)).join('') : isPast ? sessionPickerHtml(m.id, sessions) : '<p class="text-xs text-white/20">Encontro ainda não realizado.</p>'}
        </div>`);
    }).join('') : card('<p class="text-sm" style="color:var(--muted);">Nenhum encontro agendado ainda.</p>', 'mb-6');
  return `
    <h3 class="os-tab-h">Encontros e combinados</h3>
    ${meetingsHtml}
    <h3 class="os-tab-h">Materiais e gravações</h3>
    ${materialsCard}
    ${recordingsCard}
  `;
}

// --- Dropdown sections (Nov 2026): every block of the staff tabs folds,
// and stays open/closed across re-renders (saving a form re-renders).
const foldOpen = new Map(); // key -> boolean
function osFold(key, title, meta, inner, { open = false } = {}) {
  const isOpen = foldOpen.has(key) ? foldOpen.get(key) : open;
  return `<details class="os-fold card mb-3" data-fold-key="${escHtml(key)}" ${isOpen ? 'open' : ''}>
    <summary><span class="os-fold-title">${title}</span><span class="os-fold-meta">${meta || ''}</span></summary>
    <div class="os-fold-body">${inner}</div>
  </details>`;
}
// Turns the plain cards of a tab into dropdowns: the card's title becomes
// the summary (its first badge alongside), the rest the body.
function foldCards(root, tab) {
  if (!root) return;
  let i = 0;
  [...root.children].forEach((el) => {
    if (!el.classList.contains('card') || el.classList.contains('os-fold')) return;
    const title = el.querySelector(':scope > p.text-sm.text-white\\/50, :scope > div > p.text-sm.text-white\\/50, :scope > div > div > p.text-sm.text-white\\/50');
    if (!title || !title.textContent.trim()) return;
    const key = `${tab}:${title.textContent.trim()}`;
    const open = foldOpen.has(key) ? foldOpen.get(key) : (i === 0 && tab !== 'encontros');
    i += 1;
    const d = document.createElement('details');
    d.className = `os-fold ${el.className}`;
    d.dataset.foldKey = key;
    if (open) d.open = true;
    const sum = document.createElement('summary');
    const badges = el.querySelectorAll('.badge');
    const badge = badges.length === 1 ? badges[0] : null;
    sum.innerHTML = `<span class="os-fold-title">${escHtml(title.textContent.trim())}</span><span class="os-fold-meta">${badge ? badge.outerHTML : ''}</span>`;
    title.remove();
    const body = document.createElement('div');
    body.className = 'os-fold-body';
    while (el.firstChild) body.appendChild(el.firstChild);
    d.append(sum, body);
    el.replaceWith(d);
  });
}
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (d?.dataset?.foldKey) foldOpen.set(d.dataset.foldKey, d.open);
}, true);

// The Kit Digital is delivered as a link (Canva, Drive…), not a file: the
// link goes in file_url, which is what the student opens (see
// shared/encounter-materials.js). Saving a link replaces an uploaded file.
async function saveMaterialLink(def, materials, url) {
  const old = materials?.[def.key]?.row?.file_path;
  const { error } = await supabase.from(def.table).upsert({ client_id: clientId, file_url: url, file_path: null, file_name: null }, { onConflict: 'client_id' });
  if (error) return error;
  if (old) await supabase.storage.from(MATERIALS_BUCKET).remove([old]);
  return null;
}
function openMaterialLinkModal(def, materials) {
  const row = materials?.[def.key]?.row;
  const { el, close } = openModal({
    title: def.label,
    bodyHtml: `
      <form id="material-link-form" class="space-y-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">Link do ${escHtml(def.label)}</label>
          <input name="url" class="field" required placeholder="https://www.canva.com/…" value="${escHtml(row?.file_url || '')}" />
          <p class="text-xs text-white/30 mt-1">Confira se o link está aberto para quem tiver o link (sem pedir login). ${row?.file_path ? 'Salvar o link substitui o arquivo enviado antes.' : ''}</p>
        </div>
        <div class="flex justify-end"><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar link</button></div>
      </form>`,
  });
  el.querySelector('#material-link-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = String(new FormData(e.target).get('url') || '').trim();
    if (!isValidHttpUrl(url)) { toast('Cole um link completo, começando com https://', { tone: 'error' }); return; }
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const error = await saveMaterialLink(def, materials, url);
    if (error) { btn.disabled = false; toast('Não foi possível salvar o link.', { tone: 'error' }); return; }
    close();
    toast(`Link do ${def.label} salvo.${row?.delivered_at ? '' : ' Só aparece no app quando a Nay liberar.'}`);
    render();
  });
}

function wireMaterialSlots(materials) {
  const matDef = (key) => Object.values(ENCOUNTER_MATERIALS).find((d) => d.key === key);
  content.querySelectorAll('[data-material-link]').forEach((btn) => btn.addEventListener('click', () => {
    const def = matDef(btn.dataset.materialLink);
    if (def) openMaterialLinkModal(def, materials);
  }));
  content.querySelectorAll('[data-material-upload]').forEach((input) => {
    input.addEventListener('change', async () => {
      const def = matDef(input.dataset.materialUpload);
      const f = input.files[0];
      if (!def || !f) return;
      if (f.size > SHARED_MAX_MB * 1024 * 1024) { toast(`${f.name} passa de ${SHARED_MAX_MB} MB.`, { tone: 'error' }); input.value = ''; return; }
      const label = content.querySelector(`[data-material-label="${def.key}"]`);
      if (label) { label.style.opacity = '.5'; label.style.pointerEvents = 'none'; }
      const ext = (f.name.match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
      const path = `${clientId}/materials/${def.key}-${crypto.randomUUID()}${ext}`;
      const { error: upErr } = await supabase.storage.from(MATERIALS_BUCKET).upload(path, f, { contentType: f.type || undefined, upsert: false });
      if (upErr) { toast(uploadErrorMessage(upErr, f.name), { tone: 'error' }); render(); return; }
      const old = materials?.[def.key]?.row?.file_path;
      const { error } = await supabase.from(def.table).upsert({ client_id: clientId, file_path: path, file_name: f.name.slice(0, 200), ...(def.key === 'kit' ? { file_url: null } : {}) }, { onConflict: 'client_id' });
      if (error) { await supabase.storage.from(MATERIALS_BUCKET).remove([path]); toast('Não foi possível salvar o material.', { tone: 'error' }); render(); return; }
      if (old && old !== path) await supabase.storage.from(MATERIALS_BUCKET).remove([old]);
      toast(`${def.label} enviado.${materials?.[def.key]?.row?.delivered_at ? '' : ' Só aparece no app quando você liberar.'}`);
      render();
    });
  });
  content.querySelectorAll('[data-material-release]').forEach((btn) => btn.addEventListener('click', async () => {
    const def = matDef(btn.dataset.materialRelease);
    btn.disabled = true;
    const { error } = await supabase.from(def.table).update({ delivered_at: new Date().toISOString() }).eq('client_id', clientId);
    if (error) { toast('Não foi possível liberar agora.', { tone: 'error' }); btn.disabled = false; return; }
    toast(`${def.label} liberado — já aparece na página Encontros do app.`);
    render();
  }));
  content.querySelectorAll('[data-material-unrelease]').forEach((btn) => btn.addEventListener('click', async () => {
    const def = matDef(btn.dataset.materialUnrelease);
    if (!confirm(`Recolher o ${def.label}? Deixa de aparecer no app até você liberar de novo.`)) return;
    const { error } = await supabase.from(def.table).update({ delivered_at: null }).eq('client_id', clientId);
    if (error) { toast('Não foi possível recolher agora.', { tone: 'error' }); return; }
    toast(`${def.label} recolhido.`);
    render();
  }));
}

function wireEncontrosTab(encontros) {
  const meetingById = new Map(encontros.meetings.map((m) => [m.id, m]));
  content.querySelectorAll('[data-schedule-next]').forEach((btn) => btn.addEventListener('click', () => {
    const next = encontros.encounterDefs.find((d) => d.number === Number(btn.dataset.scheduleNext));
    if (next) openScheduleNextModal(next);
  }));
  content.querySelectorAll('[data-meeting-done]').forEach((btn) => btn.addEventListener('click', () => {
    concludeMeeting(btn.dataset.meetingDone, meetingById.get(btn.dataset.meetingDone)?.title);
  }));
  content.querySelectorAll('[data-notify-meeting]').forEach((btn) => btn.addEventListener('click', () => {
    msgState = { ...msgState, kind: 'meeting', meetingId: btn.dataset.notifyMeeting, draft: null };
    goTab('mensagens');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  content.querySelectorAll('[data-upload-files]').forEach((input) => {
    input.addEventListener('change', async () => {
      const m = meetingById.get(input.dataset.uploadFiles);
      const chosen = [...input.files];
      if (!chosen.length) return;
      const tooBig = chosen.find((f) => f.size > SHARED_MAX_MB * 1024 * 1024);
      if (tooBig) { toast(`${tooBig.name} passa de ${SHARED_MAX_MB} MB.`, { tone: 'error' }); input.value = ''; return; }
      const label = content.querySelector(`[data-upload-label="${m.id}"]`);
      label.style.opacity = '.5'; label.style.pointerEvents = 'none'; label.firstElementChild.textContent = '…';
      const added = [];
      for (const f of chosen) {
        const ext = (f.name.match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
        const path = `${clientId}/${m.id}/${crypto.randomUUID()}${ext}`;
        const { error } = await supabase.storage.from(SHARED_BUCKET).upload(path, f, { contentType: f.type || undefined, upsert: false });
        if (error) { toast(uploadErrorMessage(error, f.name), { tone: 'error' }); continue; }
        added.push({ path, name: f.name.slice(0, 200), type: f.type || '', size: f.size });
      }
      if (added.length) {
        const { data: fresh } = await supabase.from('agenda_items').select('shared_files').eq('id', m.id).maybeSingle();
        const { error } = await supabase.from('agenda_items').update({
          shared_files: [...(fresh?.shared_files || []), ...added], shared_updated_at: new Date().toISOString(),
        }).eq('id', m.id);
        if (error) toast('Arquivo enviado, mas não foi possível anexar ao encontro.', { tone: 'error' });
        else toast(added.length === 1 ? 'Arquivo compartilhado — já pode ser aberto no app.' : `${added.length} arquivos compartilhados.`);
      }
      render();
    });
  });
  content.querySelectorAll('[data-remove-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Remover este arquivo? Ele deixa de aparecer no app.')) return;
      const path = btn.dataset.removeFile;
      const { data: fresh } = await supabase.from('agenda_items').select('shared_files').eq('id', btn.dataset.meeting).maybeSingle();
      const { error } = await supabase.from('agenda_items').update({ shared_files: (fresh?.shared_files || []).filter((f) => f.path !== path) }).eq('id', btn.dataset.meeting);
      if (error) { toast('Erro ao remover.', { tone: 'error' }); return; }
      await supabase.storage.from(SHARED_BUCKET).remove([path]);
      toast('Arquivo removido.');
      render();
    });
  });
  content.querySelectorAll('[data-shared-form]').forEach((form) => {
    const list = form.querySelector('[data-shared-links]');
    form.querySelector('[data-add-link]').addEventListener('click', () => {
      list.insertAdjacentHTML('beforeend', sharedLinkInputs());
      list.lastElementChild.querySelector('[data-link-label]').focus();
    });
    list.addEventListener('click', (e) => { if (e.target.closest('[data-remove-link]')) e.target.closest('[data-shared-link-row]').remove(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const links = [...list.querySelectorAll('[data-shared-link-row]')]
        .map((row) => ({ label: row.querySelector('[data-link-label]').value.trim(), url: row.querySelector('[data-link-url]').value.trim() }))
        .filter((l) => l.url);
      const bad = links.find((l) => !isValidHttpUrl(l.url));
      if (bad) { toast(`Link inválido: ${bad.url} — comece com https://`, { tone: 'error' }); return; }
      const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      const { error } = await supabase.from('agenda_items').update({
        shared_notes: form.querySelector('[data-shared-notes]').value.trim() || null,
        shared_links: links, shared_updated_at: new Date().toISOString(),
      }).eq('id', form.dataset.sharedForm);
      btn.disabled = false;
      if (error) { toast('Erro ao salvar.', { tone: 'error' }); return; }
      toast('Salvo — já aparece na página Encontros do app.');
      render();
    });
  });
  content.querySelectorAll('[data-enc-unlink]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Desvincular este arquivo? Ele volta para a lista de gravações não vinculadas.')) return;
      const { error } = await unlinkArtifact(btn.dataset.encUnlink);
      if (error) { toast('Erro ao desvincular.', { tone: 'error' }); return; }
      toast('Vínculo removido.');
      render();
    });
  });
  content.querySelectorAll('[data-enc-file-meeting]').forEach((select) => {
    select.addEventListener('change', async () => {
      if (!select.value) return;
      const meeting = encontros.meetings.find((m) => m.id === select.value);
      select.disabled = true;
      const profile = await getCurrentProfile();
      const { error } = await linkSessionToMeeting(select.dataset.sessionKey, clientId, meeting, profile.id);
      if (error) { toast('Erro ao arquivar.', { tone: 'error' }); select.disabled = false; return; }
      toast('Gravação arquivada no encontro.');
      render();
    });
  });
  content.querySelectorAll('[data-enc-unfile]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { error } = await detachArtifactFromMeeting(btn.dataset.encUnfile);
      if (error) { toast('Erro ao tirar do encontro.', { tone: 'error' }); return; }
      toast('Gravação voltou para a lista geral.');
      render();
    });
  });
  content.querySelectorAll('[data-enc-attach]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const meetingId = btn.dataset.encAttach;
      const sessionKey = content.querySelector(`[data-enc-session-select="${meetingId}"]`).value;
      if (!sessionKey) { toast('Selecione uma gravação primeiro.', { tone: 'error' }); return; }
      const meeting = encontros.meetings.find((m) => m.id === meetingId);
      btn.disabled = true;
      const profile = await getCurrentProfile();
      const { error } = await linkSessionToMeeting(sessionKey, clientId, meeting, profile.id);
      if (error) { toast('Erro ao anexar.', { tone: 'error' }); btn.disabled = false; return; }
      toast('Gravação anexada ao encontro. Já aparece para assistir na página Encontros do app.');
      render();
    });
  });
}

// Questionários: every questionnaire the student answers, in one place.
// The Diagnóstico Estratégico de Entrada (formerly Extração de Marca) answers are shown in full here (it had no staff view
// in this workspace before — the only one was the legacy MockDB page);
// the others already have their own tab, so this lists their status with
// a jump to that tab, plus a link to open the page exactly as she sees it.
async function loadExtraction() {
  const { data: q } = await supabase.from('questionnaires').select('*').eq('client_id', clientId).maybeSingle();
  if (!q) return null;
  const { data: questions } = await supabase.from('questionnaire_questions').select('*').eq('questionnaire_id', q.id).order('sort_order');
  return { ...q, questions: questions || [] };
}

const viewAsLink = (page, label = 'Ver como aparece no app ↗') => `<a href="/client/${page}?ver_como=${clientId}" target="_blank" rel="noopener" class="btn-text">${label}</a>`;
const escHtml = (v) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// Retrospectivas (Dez 2026): every check-in she sent, newest first, with the
// two 0–10 scores up top so Nay sees at a glance how she feels over time.
async function loadRetrospectives() {
  const { data } = await supabase.from('retrospectives').select('*').eq('client_id', clientId).order('created_at', { ascending: false });
  return data || [];
}
function retrospectivesCard(list) {
  if (!list) return '';
  const sent = list.filter((r) => r.status === 'submitted');
  const open = list.find((r) => r.status === 'in_progress');
  const val = (q, v) => (v == null || (Array.isArray(v) && !v.length) ? '<span class="text-white/30">—</span>'
    : q.type === 'scale' ? `<b style="color:var(--gold);font-size:18px;">${v}</b> <span class="text-white/40">de 10</span>`
    : Array.isArray(v) ? v.map((x) => `<span class="badge badge-progress" style="font-size:11px;margin:0 4px 4px 0;">${escHtml(x)}</span>`).join('') : escHtml(v));
  return card(`
    <p class="text-sm text-white/50 mb-1">Retrospectivas</p>
    <p class="text-xs mb-3" style="color:var(--muted);">Um olhar positivo da aluna sobre a jornada. Para pedir uma, inclua a atividade “Retrospectiva da jornada” em um encontro (Encontros → Personalizar).${open ? ' Há uma retrospectiva em andamento, ainda não enviada.' : ''}</p>
    ${sent.length ? sent.map((r, i) => `
      <details ${i === 0 ? 'open' : ''} class="py-2 border-b border-white/5 last:border-0">
        <summary class="cursor-pointer text-sm flex items-center justify-between gap-3 flex-wrap">
          <span>Enviada em ${formatDate(r.submitted_at)}${r.answers?.palavra ? ` · “${escHtml(r.answers.palavra)}”` : ''}</span>
          <span class="text-xs" style="color:var(--gold);">Preparada ${r.answers?.preparada ?? '—'}/10 · Apoiada ${r.answers?.apoio ?? '—'}/10</span>
        </summary>
        ${RETRO_SECTIONS.map((sec) => `<p class="text-xs uppercase mt-4 mb-2" style="color:var(--terracotta);letter-spacing:.16em;">${escHtml(sec.title)}</p>
          ${sec.questions.map((q) => `<div class="mb-3"><p class="text-xs text-white/40 mb-1">${escHtml(q.label)}</p><p class="text-sm" style="white-space:pre-line;">${val(q, r.answers?.[q.key])}</p></div>`).join('')}`).join('')}
      </details>`).join('') : '<p class="text-sm" style="color:var(--muted);">Nenhuma retrospectiva enviada ainda.</p>'}
  `, 'mb-6');
}

function questionnairesTabHtml({ extraction, archetypeState, surveyState, valueAssessment }) {
  const answered = extraction?.questions.filter((x) => String(x.answer ?? '').trim()).length || 0;
  const extractionBody = !extraction
    ? '<p class="text-xs" style="color:var(--muted);">O Diagnóstico Estratégico de Entrada ainda não foi aberto.</p>'
    : groupBySection(extraction.questions).map((g, gi) => `
        ${g.name ? `<p class="text-xs uppercase mt-6 mb-3" style="color:var(--terracotta);letter-spacing:.2em;">${gi + 1}. ${escHtml(g.name)}</p>` : ''}
        <div class="space-y-4">${g.items.map(({ q: x, n }) => `
          <div class="pb-4 border-b border-white/5 last:border-0 last:pb-0">
            <p class="text-xs text-white/40 mb-1">${n}. ${escHtml(x.question_text)}</p>
            <p class="text-sm" style="white-space:pre-line;">${String(x.answer ?? '').trim()
              ? (x.question_type === 'scale' ? `<span style="color:var(--gold);font-size:18px;">${escHtml(x.answer)}</span> <span class="text-white/40">de 10</span>` : escHtml(x.answer))
              : '<span class="text-white/20">Sem resposta</span>'}</p>
          </div>`).join('')}</div>`).join('');
  const statusPill = (text, done) => `<span class="badge ${done ? 'badge-completed' : 'badge-progress'}" style="font-size:10px;">${text}</span>`;
  const archetypeStatus = archetypeState.status === 'completed' ? statusPill('Concluído', true)
    : archetypeState.status === 'in_progress' ? statusPill(`${archetypeState.answered} de ${archetypeState.total}`, false) : statusPill('Não iniciado', false);
  const surveyStatus = surveyState.survey?.status === 'submitted' ? statusPill('Enviado', true) : surveyState.survey ? statusPill('Em andamento', false) : statusPill('Não iniciado', false);
  const otherRow = (title, status, tabKey, page) => `
    <div class="flex items-center justify-between gap-3 flex-wrap py-3">
      <div class="flex items-center gap-2 flex-wrap"><p class="text-sm">${title}</p>${status}</div>
      <div class="flex items-center gap-3 flex-wrap">
        ${tabKey ? `<button type="button" data-tab="${tabKey}" class="btn-text">Ver respostas →</button>` : ''}
        ${viewAsLink(page)}
      </div>
    </div>`;
  return `
    ${card(`
      <div class="flex items-center justify-between gap-2 flex-wrap mb-4">
        <div class="flex items-center gap-2 flex-wrap">
          <p class="text-sm text-white/50">${escHtml(extraction?.title || DIAGNOSTIC_TITLE)}</p>
          ${extraction ? statusPill(extraction.status === 'submitted' ? 'Enviada' : `${answered} de ${extraction.questions.length} respondidas`, extraction.status === 'submitted') : statusPill('Não iniciada', false)}
        </div>
        ${viewAsLink('questionnaire.html')}
      </div>
      ${extractionBody}
    `, 'mb-6')}
    ${card(`
      <p class="text-sm text-white/50 mb-1">Outros questionários</p>
      <div class="divide-y" style="border-color:var(--line);">
        ${otherRow('Teste de Arquétipos', archetypeStatus, 'arquetipos', 'arquetipos.html')}
        ${otherRow('Questionário de Negócios', surveyStatus, null, 'business-survey.html')}
        ${!isAssistant ? otherRow('Análise de Valor', valueAssessment ? statusPill('Iniciada', !!valueAssessment.publishedDeliverable) : statusPill('Não iniciada', false), null, 'value-analysis.html') : ''}
      </div>
    `, 'mb-6')}
  `;
}

// ===== Mensagens =============================================================
// Ready-made messages the team sends a client (welcome, meeting scheduled /
// reminder, next installment, payment received), filled with her real data,
// editable, sent through WhatsApp or e-mail on the sender's own device. Each
// send is recorded in client_message_log (staff-only) so Nay and the
// assistant can see what already went out. Nay signs as herself; the
// assistant introduces herself as part of Nay's team.
let msgState = { kind: 'welcome', meetingId: '', lineId: '', draft: null, accessLink: null };
const MSG_KINDS = [
  ['contract', 'Contrato no e-mail'], ['access', 'Convite para a plataforma'], ['welcome', 'Boas-vindas'], ['schedule', 'Convite para agendar'], ['meeting', 'Encontro agendado'], ['reminder', 'Lembrete de encontro'],
  ['installment', 'Próxima parcela'], ['paid', 'Pagamento recebido'], ['free', 'Mensagem livre'],
];
const MSG_KIND_LABEL = { ...Object.fromEntries(MSG_KINDS), invite: 'Convite de acesso' };
const fmtDayLong = (iso) => new Date(iso).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtHour = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const brlCents = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dueDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });

async function loadMessagesData() {
  const [{ data: meetings }, { data: log }, { data: access }] = await Promise.all([
    supabase.from('agenda_items').select('id, title, item_date, online_link, status').eq('related_student_id', clientId)
      .eq('status', 'upcoming').gte('item_date', new Date(Date.now() - 2 * 3600e3).toISOString()).order('item_date'),
    supabase.from('client_message_log').select('*').eq('client_id', clientId).order('created_at', { ascending: false }).limit(15),
    supabase.rpc('client_access_state', { p_client_id: clientId }),
  ]);
  return { meetings: meetings || [], log: log || [], access: access || null };
}

function buildMessage(kind, { client, partyInfo, finState, meetings, access }) {
  const first = (partyInfo?.social_name || client.full_name || '').trim().split(/\s+/)[0];
  const isNay = profile.role === 'admin';
  const me = voice(profile);
  const hello = me.hello(first);
  const sign = me.sign;
  const meeting = meetings.find((m) => m.id === msgState.meetingId) || meetings[0];
  const lines = finState?.lines || [];
  const openLines = lines.filter((l) => l.outstanding_cents > 0 && l.method !== 'permuta'); // no payment reminders for a permuta
  const line = openLines.find((l) => l.id === msgState.lineId) || openLines[0];
  const meetingText = (m) => `*${m.title}*, ${fmtDayLong(m.item_date)}, às *${fmtHour(m.item_date)}*`;
  switch (kind) {
    case 'contract': {
      // Sent once the contract went out for signature (Autentique e-mails
      // it): where to find it, and that signing unlocks the PERSEA app.
      const email = partyInfo?.email || client.email;
      const program = PROGRAM_LABEL_BY_SLUG[client.program_slug];
      return [hello, '',
        `O seu contrato${program ? ` do programa *${program}*` : ''} já está no seu e-mail${email ? ` (${email})` : ''}. Ele chega pela *Autentique*, a plataforma de assinatura digital que usamos.`, '',
        'É bem simples: abra o e-mail, confira os dados e assine pelo próprio link, inclusive pelo celular. Se não encontrar, dê uma olhadinha na caixa de spam ou em Promoções.', '',
        'Assim que o contrato for assinado, você recebe o seu acesso à plataforma *PERSEA* (app.naymurta.com), onde vai acompanhar toda a sua jornada: encontros, materiais e atividades.', '',
        'Qualquer dúvida, é só chamar por aqui.', '', sign].join('\n');
    }
    case 'access': {
      // Invite to the platform, by her real access state (client_access_state):
      // password already created → how to log in; otherwise her personal
      // create-password link (generated above the message) or the
      // "Primeiro acesso" steps on the login page.
      const email = client.email;
      const install = 'Para ter o app sempre à mão no celular ou no computador: app.naymurta.com/tutorial-instalar.html';
      if (access?.has_password) {
        return [hello, '', 'Passando para lembrar que a plataforma *PERSEA* está te esperando, com toda a sua jornada: encontros, materiais e atividades.', '',
          `É só entrar em *app.naymurta.com* com o seu e-mail (${email}) e a sua senha. Se não lembrar a senha, toque em *Esqueci minha senha*.`, '',
          install, '', 'Qualquer dúvida, é só chamar por aqui.', '', sign].join('\n');
      }
      const how = msgState.accessLink
        ? ['Toque no link abaixo para criar a sua senha (mínimo de 8 caracteres):', msgState.accessLink, '', 'O link é pessoal e vale por 24 horas.']
        : access?.has_login
          ? ['Para entrar pela primeira vez:', '1. Acesse *app.naymurta.com*', '2. Toque em *Primeiro acesso? Criar minha senha*', `3. Digite o seu e-mail (${email}) e use o link que chegar para criar a sua senha. Se não encontrar, olhe também no spam.`]
          : null;
      if (!how) return null;
      return [hello, '', 'Seu acesso à plataforma *PERSEA* está pronto! Lá você acompanha toda a sua jornada: encontros, materiais e atividades.', '',
        ...how, '', `Depois, é só entrar em *app.naymurta.com* com o seu e-mail (${email}) e a sua senha.`, '', install, '', 'Qualquer dúvida, é só chamar por aqui.', '', sign].join('\n');
    }
    case 'welcome': {
      const access = ['created', 'active'].includes(client.access_status)
        ? `Seu acesso ao app já está liberado: entre em *app.naymurta.com* com o seu e-mail (${client.email}). Se ainda não criou a sua senha, use o link que chegou no seu e-mail ou toque em "Primeiro acesso".`
        : 'Nos próximos dias você recebe o seu acesso ao app *PERSEA*, onde vai acompanhar toda a sua jornada: encontros, materiais e atividades.';
      return [hello, '', `Boas-vindas à *Mentoria PERSEA*! ${isNay ? 'Estou muito feliz' : 'A Nay e toda a equipe estão muito felizes'} por começar essa jornada com você.`, '', access, '', 'Para ter o app sempre à mão no celular ou no computador: app.naymurta.com/tutorial-instalar.html', '', 'Qualquer dúvida, é só chamar por aqui.', '', sign].join('\n');
    }
    case 'schedule':
      // Link straight to her "marcar o próximo encontro" form (client/
      // encontros.js ?solicitar=agendar). She sends her best days/times; it
      // reaches Nay as a request (Agenda → Pedidos das alunas + a tarefa).
      return [hello, '', `Vamos marcar ${isNay ? 'o nosso próximo encontro' : 'o seu próximo encontro com a Nay'}? 💛`, '',
        'É só tocar no link abaixo e me contar quais dias e horários funcionam melhor para você:',
        'https://app.naymurta.com/client/encontros.html?solicitar=agendar', '',
        `Se pedir login, entre com o seu e-mail${client.email ? ` (${client.email})` : ''} e a sua senha. Assim que ${isNay ? 'eu confirmar' : 'confirmarmos'}, o encontro aparece no app e na sua agenda.`, '',
        sign].join('\n');
    case 'meeting':
      if (!meeting) return null;
      return [hello, '', `Seu encontro está confirmado: ${meetingText(meeting)}.`, ...(isValidHttpUrl(meeting.online_link) ? ['', `Link da reunião: ${meeting.online_link}`] : []), '', 'Todos os detalhes também ficam na página *Encontros* do app.', '', 'Até lá!', '', sign].join('\n');
    case 'reminder': {
      if (!meeting) return null;
      const d = new Date(meeting.item_date), today = new Date(), tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
      const when = d.toDateString() === today.toDateString() ? 'hoje' : d.toDateString() === tomorrow.toDateString() ? 'amanhã' : fmtDayLong(meeting.item_date);
      return [hello, '', `Passando para lembrar ${isNay ? 'do nosso encontro' : 'do seu encontro com a Nay'} *${meeting.title}*, ${when}, às *${fmtHour(meeting.item_date)}*.`, ...(isValidHttpUrl(meeting.online_link) ? ['', `Link da reunião: ${meeting.online_link}`] : []), '', isNay ? 'Te espero!' : 'A Nay te espera!', '', sign].join('\n');
    }
    case 'installment': {
      if (!line) return null;
      const pay = finState.paymentByLine?.get(line.id);
      const extra = [];
      if (pay && pay.status === 'pending' && isValidHttpUrl(pay.sumup_link_url)) extra.push(`Link para pagamento: ${pay.sumup_link_url}`);
      else if (line.method === 'pix' && finState.pixKey) extra.push(`Chave PIX: ${finState.pixKey}`);
      if (['transferencia', 'pix'].includes(line.method)) extra.push('Depois de pagar, é só me enviar o comprovante por aqui.');
      const overdue = line.due_date < new Date().toISOString().slice(0, 10);
      return [hello, '', overdue
        ? `Passando para lembrar da parcela de *${brlCents(line.outstanding_cents)}* que venceu em *${dueDay(line.due_date)}* (${FIN_METHOD_LABEL[line.method] || 'forma combinada'}).`
        : `Passando para lembrar da sua próxima parcela: *${brlCents(line.outstanding_cents)}*, com vencimento em *${dueDay(line.due_date)}* (${FIN_METHOD_LABEL[line.method] || 'forma combinada'}).`,
      ...(extra.length ? ['', ...extra] : []), '', 'Qualquer dúvida, estou à disposição.', '', sign].join('\n');
    }
    case 'paid':
      return [hello, '', 'Confirmamos o recebimento do seu pagamento. Muito obrigada! 💛', '', 'Você acompanha todas as parcelas na página *Financeiro* do app.', '', sign].join('\n');
    default:
      return [hello, '', '', sign].join('\n');
  }
}

function messagesTabHtml(ctx, data) {
  const { client, partyInfo, finState } = ctx;
  const phone = (partyInfo?.whatsapp || '').replace(/\D/g, '');
  const openLines = (finState?.lines || []).filter((l) => l.outstanding_cents > 0);
  const needsMeeting = ['meeting', 'reminder'].includes(msgState.kind);
  const generated = buildMessage(msgState.kind, { ...ctx, meetings: data.meetings, access: data.access });
  const body = msgState.draft ?? generated ?? '';
  const acc = data.access;
  const accessNote = msgState.kind !== 'access' ? '' : `
    <div class="flex items-center justify-between gap-3 flex-wrap mb-3 rounded" style="padding:10px 14px;border:1px solid var(--line);">
      <p class="text-sm">${!acc ? 'Não foi possível ver o acesso dela agora.'
        : acc.has_password ? `<span style="color:#8fae8b;">✓ Já criou a senha</span>${acc.last_sign_in_at ? ` · último acesso em ${formatDateTime(acc.last_sign_in_at)}` : ' · ainda não entrou'}`
        : acc.has_login ? `<span style="color:var(--terracotta);">Ainda não criou a senha</span>${acc.invited_at ? ` · convite enviado em ${formatDate(acc.invited_at)}, nunca usado` : ''}`
        : '<span style="color:var(--terracotta);">Ainda não tem acesso criado</span>'}</p>
      ${acc && !acc.has_password ? `<button type="button" data-access-link class="btn-ghost" style="padding:7px 14px;font-size:12px;">${msgState.accessLink ? 'Gerar outro link' : 'Gerar link pessoal de acesso'}</button>` : ''}
    </div>`;
  const missing = msgState.kind === 'access' && !generated && !msgState.draft ? 'Ela ainda não tem acesso: toque em “Gerar link pessoal de acesso” para criar o acesso e colocar o link na mensagem.'
    : needsMeeting && !data.meetings.length ? 'Nenhum encontro agendado. Agende em Agenda e volte aqui.'
    : msgState.kind === 'installment' && !openLines.length ? 'Nenhuma parcela em aberto.' : '';
  return `
    ${card(`
      <p class="text-sm text-white/50 mb-1">Enviar mensagem para ${escHtml(client.full_name.split(' ')[0])}</p>
      <p class="text-xs text-white/30 mb-4">Escolha o tipo: a mensagem já vem preenchida com os dados do cadastro. Ajuste o que quiser e envie pelo WhatsApp ou e-mail.</p>
      <div class="flex flex-wrap gap-2 mb-4">
        ${MSG_KINDS.map(([k, l]) => `<button type="button" data-msg-kind="${k}" class="${msgState.kind === k ? 'btn-primary' : 'btn-ghost'}" style="padding:7px 14px;font-size:12px;">${l}</button>`).join('')}
      </div>
      ${needsMeeting && data.meetings.length > 1 ? `<select data-msg-meeting class="field text-sm mb-3">${data.meetings.map((m) => `<option value="${m.id}" ${m.id === msgState.meetingId ? 'selected' : ''}>${escHtml(m.title)} · ${formatDateTime(m.item_date)}</option>`).join('')}</select>` : ''}
      ${msgState.kind === 'installment' && openLines.length > 1 ? `<select data-msg-line class="field text-sm mb-3">${openLines.map((l) => `<option value="${l.id}" ${l.id === msgState.lineId ? 'selected' : ''}>${brlCents(l.outstanding_cents)} · vence ${formatDate(l.due_date)}</option>`).join('')}</select>` : ''}
      ${accessNote}
      ${missing ? `<p class="text-sm" style="color:var(--muted);">${missing}</p>` : `
      <textarea data-msg-body class="field text-sm" rows="12" style="line-height:1.6;">${escHtml(body)}</textarea>
      <div class="flex items-center gap-2 flex-wrap mt-3">
        ${phone ? '<button type="button" data-msg-send="whatsapp" class="btn-primary" style="padding:8px 16px;font-size:12px;">Enviar no WhatsApp</button>' : '<span class="text-xs" style="color:var(--terracotta);">Sem WhatsApp no cadastro.</span>'}
        ${client.email ? '<button type="button" data-msg-send="email" class="btn-ghost" style="padding:8px 16px;font-size:12px;">Enviar por e-mail</button>' : ''}
        <button type="button" data-msg-send="copy" class="btn-ghost" style="padding:8px 16px;font-size:12px;display:inline-flex;align-items:center;gap:6px;">${icon('clipboard', 15)} Copiar mensagem</button>
        <button type="button" data-edit-signature class="btn-text" style="color:var(--muted);">✍️ Minha assinatura</button>
        ${msgState.draft !== null ? '<button type="button" data-msg-reset class="btn-text">Restaurar texto original</button>' : ''}
      </div>
      <p class="text-xs text-white/20 mt-2">Para: ${phone ? `WhatsApp ${escHtml(partyInfo.whatsapp)}` : ''}${phone && client.email ? ' · ' : ''}${client.email ? escHtml(client.email) : ''}</p>`}
    `, 'mb-6')}
    ${card(`
      <p class="text-sm text-white/50 mb-3">Mensagens enviadas</p>
      ${data.log.length ? data.log.map((m) => `
        <details class="py-2 border-b border-white/5 last:border-0">
          <summary class="cursor-pointer text-sm flex items-center justify-between gap-3 flex-wrap">
            <span>${MSG_KIND_LABEL[m.kind] || m.kind} <span class="text-xs text-white/30">· ${m.channel === 'whatsapp' ? 'WhatsApp' : m.channel === 'email' ? 'E-mail' : 'Copiada'}</span></span>
            <span class="text-xs text-white/30">${escHtml(m.sent_by_name || '')} · ${formatDateTime(m.created_at)}</span>
          </summary>
          <p class="text-xs text-white/50 mt-2" style="white-space:pre-line;">${escHtml(m.body)}</p>
          <button type="button" class="btn-text mt-2" data-copy-sent="${escHtml(m.id)}" style="display:inline-flex;align-items:center;gap:6px;">${icon('clipboard', 14)} Copiar</button>
        </details>`).join('') : '<p class="text-xs text-white/30">Nenhuma mensagem registrada ainda.</p>'}
    `, 'mb-6')}
  `;
}

function wireMessagesTab(ctx) {
  content.querySelector('[data-edit-signature]')?.addEventListener('click', () => openSignatureModal(profile, { onSaved: () => { msgState = { ...msgState, draft: null }; render(); } }));
  content.querySelectorAll('[data-msg-kind]').forEach((b) => b.addEventListener('click', () => { msgState = { ...msgState, kind: b.dataset.msgKind, draft: null }; render(); }));
  content.querySelector('[data-msg-meeting]')?.addEventListener('change', (e) => { msgState = { ...msgState, meetingId: e.target.value, draft: null }; render(); });
  content.querySelector('[data-msg-line]')?.addEventListener('change', (e) => { msgState = { ...msgState, lineId: e.target.value, draft: null }; render(); });
  content.querySelector('[data-msg-reset]')?.addEventListener('click', () => { msgState = { ...msgState, draft: null }; render(); });
  content.querySelectorAll('[data-copy-sent]').forEach((b) => b.addEventListener('click', async () => {
    const m = ctx.log?.find((x) => String(x.id) === b.dataset.copySent);
    if (!m) return;
    try { await navigator.clipboard.writeText(m.body); toast('Mensagem copiada.'); } catch { window.prompt('Copie a mensagem:', m.body); }
  }));
  content.querySelector('[data-access-link]')?.addEventListener('click', async (e) => {
    if (!confirm('Gerar um link pessoal para ela criar a senha? Se um convite foi enviado antes, o link anterior deixa de valer.')) return;
    e.target.disabled = true;
    const { data, error } = await supabase.functions.invoke('invite-client', { body: { client_id: clientId, channel: 'link' } });
    if (error || data?.error || !data?.url) { e.target.disabled = false; toast(await functionErrorMessage(data, error), { tone: 'error' }); return; }
    msgState = { ...msgState, accessLink: data.url, draft: null };
    toast('Link gerado e colocado na mensagem. Ele vale por 24 horas.');
    render();
  });
  const area = content.querySelector('[data-msg-body]');
  area?.addEventListener('input', () => { msgState.draft = area.value; });
  content.querySelectorAll('[data-msg-send]').forEach((b) => b.addEventListener('click', async () => {
    const text = area.value.trim();
    if (!text) { toast('A mensagem está vazia.', { tone: 'error' }); return; }
    const channel = b.dataset.msgSend;
    if (channel === 'whatsapp') {
      const digits = (ctx.partyInfo?.whatsapp || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
      window.open(`https://wa.me/55${digits}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    } else if (channel === 'email') {
      location.href = `mailto:${ctx.client.email}?subject=${encodeURIComponent(`${MSG_KIND_LABEL[msgState.kind] === 'Mensagem livre' ? 'PERSEA' : MSG_KIND_LABEL[msgState.kind]} · PERSEA`)}&body=${encodeURIComponent(text.replace(/\*/g, ''))}`;
    } else {
      try { await navigator.clipboard.writeText(text); toast('Mensagem copiada.'); } catch { window.prompt('Copie a mensagem:', text); }
    }
    const { error } = await supabase.from('client_message_log').insert({
      client_id: clientId, kind: msgState.kind, channel, body: text, sent_by: profile.id, sent_by_name: String(profile.full_name || '').replace(/\(.*?\)/g, '').trim() || null,
    });
    if (!error) { msgState = { ...msgState, draft: null }; setTimeout(render, 400); }
  }));
}

// Redesign (Nov 2026): the four everyday tabs as underlined icons, the
// student's material (questionnaires, deliverables, brand work) as pills.
const TAB_ICON = { jornada: 'map', mensagens: 'message', encontros: 'calendar', financeiro: 'card', questionarios: 'clipboard', 'projeto-imagem': 'layers', 'direcao-marca': 'compass', pesquisa: 'tag', arquetipos: 'sparkle' };
const TAB_LABEL = { questionarios: 'Questionários & Atividades', 'projeto-imagem': 'Entregáveis' };
const PRIMARY_TABS = ['jornada', 'mensagens', 'encontros', 'financeiro'];
function tabBarHtml() {
  const visible = TABS.filter(([key]) => !(key === 'projeto-imagem' && skippedPhaseSet(currentClient).has(IMAGE_PHASE)));
  const btn = ([key, label], pill) => `<button type="button" data-tab="${key}" class="${pill ? 'os-tab-pill' : 'os-tab'} ${activeTab === key ? 'active' : ''}">${icon(TAB_ICON[key] || 'note', 19)}<span>${TAB_LABEL[key] || label}</span></button>`;
  const primary = PRIMARY_TABS.map((k) => visible.find(([key]) => key === k)).filter(Boolean);
  const secondary = ['questionarios', 'projeto-imagem', 'direcao-marca', 'arquetipos'].map((k) => visible.find(([key]) => key === k)).filter(Boolean);
  return `
    <div class="os-tabs">
      <div class="os-tabs-main">${primary.map((t) => btn(t, false)).join('')}</div>
      <span class="os-tabs-sep"></span>
      <div class="os-tabs-pills">${secondary.map((t) => btn(t, true)).join('')}</div>
    </div>
  `;
}

// --- Redesigned header, stats strip and Jornada overview (Nov 2026) -------
const CONTRACT_MONTHS = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 };
const fmtDay = (iso) => { const d = new Date(iso); return `${d.getDate()} ${d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')} ${d.getFullYear()}`; };
function osPhoto(c) {
  if (isValidHttpUrl(c.photo_url)) return `<div class="os-photo"><img src="${escHtml(c.photo_url)}" alt="${escHtml(c.full_name)}" onerror="this.parentNode.classList.add('os-photo-empty');this.remove();" /><span>${escHtml(c.full_name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase())}</span></div>`;
  return `<div class="os-photo os-photo-empty"><span>${escHtml(c.full_name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase())}</span></div>`;
}
function osNextEncounter(journey) {
  return (journey || []).find((e) => ['pending', 'waiting_on_client'].includes(e.status)) || null;
}
function osClientHeader(c, status, contract, journey) {
  const months = CONTRACT_MONTHS[contract?.duration] || null;
  // Nay's own start date wins (clients.program_start_date, Dez 2026); else the contract's.
  const start = c.program_start_date ? `${c.program_start_date}T12:00:00` : contract?.signed_file_uploaded_at || contract?.created_at || c.created_at;
  const live = status.badgeClass === 'badge-completed' || c.access_status === 'active';
  const next = osNextEncounter(journey);
  return `
    <nav class="os-backbar">
      <button type="button" class="os-back" data-os-back aria-label="Voltar">${icon('chevronLeft', 20)}<span>Voltar</span></button>
      ${activeTab !== 'jornada' ? `<button type="button" class="os-back-home" data-tab="jornada">${icon('home', 16)}<span>Início de ${escHtml(c.full_name.split(' ')[0])}</span></button>` : ''}
      <a href="${CLIENT_LIST_HREF}" class="os-back-list">${icon('users', 16)}<span>Clientes</span></a>
    </nav>
    <section class="os-hero">
      ${osPhoto(c)}
      <div class="os-hero-body">
        <h1 class="os-hero-name">${escHtml(c.full_name)}</h1>
        <div class="os-hero-pills">
          ${c.program_slug ? `<span class="os-pill os-pill-gold">${escHtml(PROGRAM_LABEL_BY_SLUG[c.program_slug] || c.program_slug)}</span>` : ''}
          <span class="os-pill ${live ? 'os-pill-green' : 'os-pill-soft'}"><i class="os-dot ${live ? '' : 'os-dot-gold'}"></i>${escHtml(live ? 'Em andamento' : status.label)}</span>
        </div>
        <div class="os-hero-meta">
          <span>${icon('calendar', 17)} Contrato: ${escHtml(contract ? (CONTRACT_STATUS_LABEL[contract.status] || contract.status) : 'não preparado')}</span>
          ${start ? `<span>${icon('calendar', 17)} Início: ${fmtDay(start)}</span>` : ''}
          <span>${icon('hourglass', 17)} Duração: ${months ? `${months} ${months === 1 ? 'mês' : 'meses'}` : 'a definir'}</span>
          <span title="Data de nascimento ${escHtml(birthdayInfo(osPartyInfo?.birth_date)?.full || 'não informada')}">🎂 ${osPartyInfo?.birth_date && birthdayInfo(osPartyInfo.birth_date) ? escHtml(birthdayLabel(osPartyInfo.birth_date)) : 'Aniversário não informado'}</span>
        </div>
        ${socialLinksRow(c)}
      </div>
      <div class="os-hero-actions">
        ${!isAssistant ? (next ? `<button type="button" class="btn-primary os-cta" data-os-schedule="${next.number}">${icon('plus', 18)} Agendar encontro</button>` : `<a href="agenda.html?client=${clientId}" class="btn-primary os-cta">${icon('plus', 18)} Agendar encontro</a>`) : ''}
        <div class="os-kebab">
          <button type="button" class="os-icon-btn" data-os-kebab title="Mais opções">${icon('dots', 20)}</button>
          <div class="os-menu" data-os-kebab-menu>
            <a href="/client/program.html?ver_como=${c.id}" target="_blank" rel="noopener" class="os-menu-item">${icon('eye', 16)} Ver o app como ${escHtml(c.full_name.split(' ')[0])}</a>
            <button type="button" class="os-menu-item" data-os-edit="profile">${icon('edit', 16)} Contato, nascimento, foto e redes</button>
            ${!isAssistant ? `<button type="button" class="os-menu-item" data-os-edit="notes">${icon('note', 16)} Notas internas</button>` : ''}
            ${profile.role === 'admin' ? `<button type="button" class="os-menu-item" data-os-program>${icon('layers', 16)} Mudar programa</button>` : ''}
            ${profile.role === 'admin' ? `<button type="button" class="os-menu-item" data-os-edit="danger" style="color:#e39a8a;">${icon('trash', 16)} Excluir cliente</button>` : ''}
          </div>
        </div>
      </div>
    </section>
    <div class="os-edit-panel" data-os-panel="profile" hidden>${profileEditCard(c, osPartyInfo)}</div>`;
}
// Everything about one encounter of this student, from her journey: the
// meeting(s) (date, link, recordings, combinados), her homework, what the
// team prepares and what she receives — and "Agendar" when it isn't booked.
const ENC_STATUS_TXT = { completed: 'Concluído', scheduled: 'Agendado', pending: 'Pronto para agendar', waiting_on_client: 'Aguardando a cliente', locked: 'Mais adiante', skipped: 'Não se aplica' };
async function openEncounterDetailModal(def) {
  const { el, close } = openModal({ title: `E${def.number} — ${escHtml(def.name)}`, bodyHtml: '<p class="text-sm text-white/40">Carregando…</p>' });
  const { data: rows } = await supabase.from('agenda_items').select('*').eq('related_student_id', clientId).eq('type', 'individual_meeting').order('item_date');
  const meetings = (rows || []).filter((m) => encounterNumber(m.title) === def.number && m.status !== 'cancelled');
  const ids = meetings.map((m) => m.id);
  const [{ data: arts }, { data: recs }] = await Promise.all([
    ids.length ? supabase.from('google_meet_drive_artifacts').select('*').in('agenda_item_id', ids).is('ignored_at', null) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from('meeting_recordings').select('*').in('agenda_item_id', ids) : Promise.resolve({ data: [] }),
  ]);
  const refs = encounterCtx?.refs;
  const detail = refs ? encounterDetailHtml({
    def, homework: homeworkFor(def.number, refs, encounterCtx.activityStatus), deliverables: teamDeliverablesFor(def.number, refs),
    focus: encounterFocus(def.number, refs), bring: encounterBring(def.number, refs), custom: isCustomEncounter(def.number, refs),
    audience: isAssistant ? 'assistant' : 'admin', positionLabel: ENC_STATUS_TXT[def.status] || '',
  }) : '';
  const meetingHtml = meetings.map((m) => {
    const files = [
      ...(recs || []).filter((r) => r.agenda_item_id === m.id).flatMap((r) => [
        isValidHttpUrl(r.recording_url) ? { label: 'Gravação', url: r.recording_url } : null,
        isValidHttpUrl(r.transcript_url) ? { label: 'Transcrição', url: r.transcript_url } : null]).filter(Boolean),
      ...(arts || []).filter((a) => a.agenda_item_id === m.id && isValidHttpUrl(a.web_view_link)).map((a) => ({ label: a.artifact_type === 'recording' ? 'Gravação' : a.artifact_type === 'transcript' ? 'Transcrição' : 'Arquivo', url: a.web_view_link })),
    ];
    const links = (Array.isArray(m.shared_links) ? m.shared_links : []).filter((l) => isValidHttpUrl(l.url));
    return `
      <div class="rounded mb-3" style="padding:14px 16px;border:1px solid var(--line);background:rgba(255,255,255,.03);">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <p class="text-sm">${formatDateTime(m.item_date)}</p>
          <span class="badge ${m.status === 'completed' ? 'badge-completed' : 'badge-progress'}">${m.status === 'completed' ? 'Realizado' : 'Agendado'}${m.confirmation_status === 'confirmed' ? ' · confirmado' : ''}</span>
        </div>
        <div class="flex gap-2 flex-wrap mt-2">
          ${m.status === 'upcoming' ? `<button type="button" class="btn-primary" data-meeting-done="${m.id}" style="padding:6px 12px;font-size:12px;">✓ Concluído</button>` : ''}
          ${m.status === 'upcoming' && isValidHttpUrl(m.online_link) ? `<a ${externalLinkAttrs(m.online_link)} class="btn-ghost" style="padding:6px 12px;font-size:12px;">Entrar na reunião ↗</a>` : ''}
          ${files.map((f) => `<a ${externalLinkAttrs(f.url)} class="btn-ghost" style="padding:6px 12px;font-size:12px;">${f.label} ↗</a>`).join('')}
        </div>
        ${m.shared_notes || links.length ? `<p class="text-xs uppercase mt-3 mb-1" style="color:var(--gold);letter-spacing:.12em;">Combinados</p>
          ${m.shared_notes ? `<p class="text-sm text-white/70" style="white-space:pre-line;">${escHtml(m.shared_notes)}</p>` : ''}
          ${links.map((l) => `<a ${externalLinkAttrs(l.url)} class="btn-text block mt-1">${escHtml(l.label || l.url)} ↗</a>`).join('')}` : ''}
      </div>`;
  }).join('');
  const canSchedule = !meetings.some((m) => m.status === 'upcoming') && def.status !== 'skipped';
  const body = `
    <div class="space-y-4">
      <div>
        <p class="text-xs uppercase mb-2" style="color:var(--muted);letter-spacing:.12em;">${meetings.length ? 'Encontro' : 'Ainda não agendado'}</p>
        ${meetingHtml || '<p class="text-sm text-white/50 mb-2">Este encontro ainda não tem data.</p>'}
        <div class="flex gap-2 flex-wrap">
          ${canSchedule ? `<button type="button" class="btn-primary" data-enc-schedule style="padding:9px 18px;font-size:12.5px;">${meetings.length ? '+ Agendar outra data' : `+ Agendar o E${def.number}`}</button>` : ''}
          <button type="button" class="btn-ghost" data-enc-goto style="padding:9px 18px;font-size:12.5px;">Abrir em Encontros →</button>
          <button type="button" class="btn-ghost" data-enc-edit style="padding:9px 18px;font-size:12.5px;">✎ Personalizar este encontro</button>
        </div>
      </div>
      ${detail}
    </div>`;
  if (!el.isConnected) return;
  el.innerHTML = body;
  el.querySelectorAll('[data-meeting-done]').forEach((b) => b.addEventListener('click', async () => { if (await concludeMeeting(b.dataset.meetingDone, meetings.find((m) => m.id === b.dataset.meetingDone)?.title)) close(); }));
  el.querySelector('[data-enc-schedule]')?.addEventListener('click', () => { close(); openScheduleNextModal(def); });
  el.querySelector('[data-enc-goto]')?.addEventListener('click', () => { close(); goTab('encontros'); });
  el.querySelector('[data-enc-edit]')?.addEventListener('click', () => { close(); openEncounterContentEditor(def.number); });
}

// Nay rewrites one encounter just for this student (Nov 2026): what will be
// worked on, the app activities before it, anything else she must prepare,
// and what Nay hands her there. Saved in client_encounter_plans.
// encounter_custom; "Voltar ao padrão" removes it so the standard program
// content applies again. The student sees her version in the app.
// What she needs from the student / what Nay delivers come from a shared
// list (deliverable_catalog) she ticks per encounter; "Adicionar" creates a
// new item there, so it's offered for every student from then on.
async function loadDeliverableCatalog() {
  const { data } = await supabase.from('deliverable_catalog').select('kind, label, sort_order').eq('archived', false).order('sort_order').order('label');
  const out = { deliver: [], request: [] };
  (data || []).forEach((r) => { if (out[r.kind]) out[r.kind].push(r.label); });
  return out;
}
function catalogPickerHtml(kind, name, options, selected, placeholder) {
  const sel = new Set(selected);
  const all = [...new Set([...options, ...selected])];
  return `
    <div class="space-y-1" data-pick-list="${name}">${all.map((t) => `
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" name="${name}" value="${escHtml(t)}" ${sel.has(t) ? 'checked' : ''}/> ${escHtml(t)}</label>`).join('')
      || `<p class="text-xs" data-pick-empty style="color:var(--muted);">Nenhum item ainda — adicione abaixo.</p>`}</div>
    <div class="flex gap-2 mt-2">
      <input type="text" class="field text-sm" data-pick-new="${name}" data-pick-kind="${kind}" placeholder="${placeholder}" maxlength="200" style="flex:1;min-width:0;" />
      <button type="button" class="btn-ghost" data-pick-add="${name}" style="padding:8px 14px;font-size:12.5px;flex:none;">+ Adicionar</button>
    </div>`;
}

async function openEncounterContentEditor(number) {
  const refs = encounterCtx?.refs;
  if (!refs) return;
  const catalog = await loadDeliverableCatalog();
  const def = refs.defByNumber.get(number);
  const custom = encounterCustom(encounterCtx.plan, number);
  const firstName = escHtml(currentClient.full_name.split(' ')[0]);
  const currentHw = new Set(refs.homeworkByNumber.get(number) || []);
  const herActs = encounterCtx.activityStatus?.size ? [...encounterCtx.activityStatus.keys()] : [...refs.activityBySlug.keys()];
  const acts = [...new Set([...herActs, ...currentHw])].map((slug) => refs.activityBySlug.get(slug) || { slug, title: slug })
    .sort((a, b) => Number(currentHw.has(b.slug)) - Number(currentHw.has(a.slug)) || String(a.title).localeCompare(String(b.title)));
  const released = teamDeliverablesFor(number, refs).released;
  const label = (t, note = '') => `<label class="block text-sm mb-1" style="font-weight:500;">${t}</label>${note ? `<p class="text-xs mb-2" style="color:var(--muted);">${note}</p>` : ''}`;
  const { el, close } = openModal({
    title: `E${number} — ${escHtml(def?.standardName || def?.name || '')} · para ${firstName}`,
    bodyHtml: `
      <form id="enc-content-form" class="space-y-5">
        <p class="text-xs" style="color:var(--muted);">${custom ? 'Este encontro já está personalizado para ela.' : 'Hoje este encontro segue o programa padrão.'} O que você salvar aqui vale só para ${firstName}; os outros alunos continuam no padrão. Ela vê esse conteúdo no app (sem o nome do encontro).</p>
        <div>${label('Nome do encontro para ela (opcional)', `Ela vê “Encontro N · nome”. Em branco, ela vê só “Encontro N”. Nome padrão: ${escHtml(def?.standardName || def?.name || '')}.`)}
          <input name="title" class="field text-sm" maxlength="80" value="${escHtml(refs.titleByNumber?.get(number) || '')}" placeholder="Ex.: Sua nova imagem" /></div>
        <div>${label('O que vamos trabalhar neste encontro')}
          <textarea name="focus" class="field text-sm" rows="4">${escHtml(encounterFocus(number, refs))}</textarea></div>
        <div>${label('Atividades do app — ela conclui antes', 'Marque as atividades que ela precisa fazer antes deste encontro.')}
          <div class="space-y-1">${acts.map((a) => `
            <label class="flex items-center gap-2 text-sm"><input type="checkbox" name="hw" value="${escHtml(a.slug)}" ${currentHw.has(a.slug) ? 'checked' : ''}/> ${escHtml(a.title)}</label>`).join('') || '<p class="text-xs" style="color:var(--muted);">Nenhuma atividade do app neste programa.</p>'}</div></div>
        <div>${label('O que você precisa receber dela', 'Marque o que ela deve preparar ou enviar antes deste encontro. Não achou? Adicione um item novo — ele fica disponível para as outras alunas também.')}
          ${catalogPickerHtml('request', 'bring', catalog.request, encounterBring(number, refs), 'Ex.: Fotos de 5 looks que usa para atender')}</div>
        <div>${label('O que você entrega para ela neste encontro', 'Marque as entregas deste encontro ou adicione uma nova. Os links reais continuam sendo liberados em Encontros/Entregáveis.')}
          ${catalogPickerHtml('deliver', 'released', catalog.deliver, released, 'Ex.: Lista de compras curada')}</div>
        <div class="flex justify-between gap-2 flex-wrap">
          ${custom ? '<button type="button" class="btn-ghost" data-enc-reset style="padding:9px 18px;font-size:12.5px;">Voltar ao padrão do programa</button>' : '<span></span>'}
          <div class="flex gap-2">
            <button type="button" class="btn-ghost" data-enc-cancel style="padding:9px 18px;font-size:12.5px;">Cancelar</button>
            <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar para ${firstName}</button>
          </div>
        </div>
      </form>`,
  });
  const form = el.querySelector('#enc-content-form');
  // "+ Adicionar": save the new item in the shared list, then tick it here.
  form.querySelectorAll('[data-pick-add]').forEach((btn) => {
    const name = btn.dataset.pickAdd;
    const input = form.querySelector(`[data-pick-new="${name}"]`);
    const add = async () => {
      const text = input.value.trim().replace(/\s+/g, ' ');
      if (!text) { input.focus(); return; }
      const list = form.querySelector(`[data-pick-list="${name}"]`);
      const existing = [...list.querySelectorAll('input')].find((i) => i.value.toLowerCase() === text.toLowerCase());
      if (existing) { existing.checked = true; input.value = ''; return; }
      btn.disabled = true;
      const { error } = await supabase.from('deliverable_catalog').insert({ kind: input.dataset.pickKind, label: text, created_by: profile.id });
      btn.disabled = false;
      if (error && error.code !== '23505') { toast(`Não foi possível adicionar: ${error.message}`, { tone: 'error' }); return; }
      list.querySelector('[data-pick-empty]')?.remove();
      list.insertAdjacentHTML('beforeend', `<label class="flex items-center gap-2 text-sm"><input type="checkbox" name="${name}" value="${escHtml(text)}" checked/> ${escHtml(text)}</label>`);
      input.value = '';
    };
    btn.addEventListener('click', add);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  });
  const save = async (content, msg) => {
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    const { error } = await saveEncounterCustom(clientId, encounterCtx.plan, number, content, profile.id);
    if (error) { form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    close(); toast(msg); render();
  };
  el.querySelector('[data-enc-cancel]').addEventListener('click', close);
  el.querySelector('[data-enc-reset]')?.addEventListener('click', () => save(null, 'Encontro de volta ao padrão do programa.'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    save({
      title: String(fd.get('title') || '').trim(),
      focus: String(fd.get('focus') || '').trim(),
      homework: fd.getAll('hw').map(String),
      bring: fd.getAll('bring').map(String),
      released: fd.getAll('released').map(String),
    }, `E${number} personalizado para ${currentClient.full_name.split(' ')[0]} — já aparece assim no app dela.`);
  });
}

// Nay moves a student between programs (Essencial ↔ Premium ↔ Ascensão).
// What she can open in the app follows program_activity_access for the new
// program; her answers, meetings and materials stay as they are.
let osPartyInfo = null;
const PROGRAM_OPTIONS = [
  { key: 'persea-essential', tier: 'essential', label: 'Persea Essencial', note: 'Encontros E1–E4.' },
  { key: 'persea-premium', tier: 'premium', label: 'Persea Premium', note: 'Inclui os encontros Premium (E5 em diante).' },
  { key: 'ascensao-marca', tier: 'essential', label: 'Ascensão da Marca', note: 'Programa à parte, sem a linha de encontros Persea.' },
];
function openProgramChangeModal(c) {
  const { el, close } = openModal({
    title: `Programa de ${escHtml(c.full_name.split(' ')[0])}`,
    bodyHtml: `
      <form id="program-form" class="space-y-3">
        ${PROGRAM_OPTIONS.map((o) => `
          <label class="flex items-start gap-3 rounded" style="padding:12px 14px;border:1px solid var(--line);cursor:pointer;">
            <input type="radio" name="program" value="${o.key}" ${c.program_slug === o.key ? 'checked' : ''} style="margin-top:4px;" />
            <span><span class="block text-sm">${o.label}${c.program_slug === o.key ? ' <span class="text-xs" style="color:var(--gold);">· atual</span>' : ''}</span><span class="block text-xs text-white/40">${o.note}</span></span>
          </label>`).join('')}
        <p class="text-xs text-white/40">As respostas, encontros, materiais e o contrato dela continuam como estão. O que ela vê no app passa a seguir o novo programa. O contrato não muda sozinho.</p>
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="btn-ghost" data-cancel>Cancelar</button>
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar</button>
        </div>
      </form>`,
  });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('#program-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const opt = PROGRAM_OPTIONS.find((o) => o.key === new FormData(e.target).get('program'));
    if (!opt || opt.key === c.program_slug) { close(); return; }
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const { error } = await supabase.from('clients').update({ program_slug: opt.key, tier: opt.tier }).eq('id', clientId);
    if (error) { btn.disabled = false; toast(`Não foi possível mudar o programa: ${error.message}`, { tone: 'error' }); return; }
    close();
    toast(`${c.full_name.split(' ')[0]} agora está no ${opt.label}.`);
    render();
  });
}

function profileEditCard(c, partyInfo) {
  return card(`
    <p class="text-sm text-white/50 mb-3">Contato</p>
    <form id="contact-form" class="flex items-center gap-2 flex-wrap">
      <input name="email" type="email" class="field text-sm" style="max-width:300px;" placeholder="E-mail" value="${escHtml(c.email || partyInfo?.email || '')}" />
      <input name="whatsapp" class="field text-sm" style="max-width:220px;" placeholder="WhatsApp com DDD" value="${escHtml(partyInfo?.whatsapp || '')}" />
      <label class="text-xs text-white/50 flex items-center gap-2">Nascimento <input name="birth_date" type="date" class="field text-sm" style="max-width:180px;" value="${escHtml(partyInfo?.birth_date || '')}" /></label>
      <button type="submit" class="btn-ghost">Salvar</button>
    </form>
    <p class="text-xs text-white/30 mt-1 mb-5">Vale para mensagens, convites e cadastro.${c.access_status === 'created' ? ' O e-mail de login no app continua o antigo; se ela precisar entrar com o novo, me avise.' : ''}</p>
    <p class="text-sm text-white/50 mb-3">Foto e redes sociais</p>
    <div class="flex items-center gap-3 flex-wrap mb-2">
      ${isValidHttpUrl(c.photo_url) ? `<img src="${escHtml(c.photo_url)}" alt="" style="width:56px;height:56px;border-radius:50%;object-fit:cover;border:1px solid var(--line);" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'text-xs',style:'color:var(--terracotta)',textContent:'A foto atual não abre (link expirado) — envie de novo.'}))" />` : ''}
      <label class="btn-primary" style="padding:9px 16px;font-size:12.5px;cursor:pointer;">📷 Enviar foto<input type="file" accept="image/*" data-photo-upload hidden /></label>
    </div>
    <form id="photo-form" class="flex items-center gap-2 flex-wrap">
      <input name="photo_url" class="field text-sm" style="max-width:380px;" placeholder="Ou cole o link de uma imagem" value="" />
      <button type="submit" class="btn-ghost">Salvar link</button>
    </form>
    <p class="text-xs text-white/30 mt-1">A foto fica guardada no PERSEA (links do Instagram expiram em poucos dias). Aparece aqui, na lista de clientes e no app dela.</p>
    <form id="social-links-form" class="flex items-center gap-2 mt-3 flex-wrap">
      <input name="instagram_url" class="field text-sm" style="max-width:260px;" placeholder="Link do Instagram" value="${c.instagram_url || ''}" />
      <input name="linkedin_url" class="field text-sm" style="max-width:260px;" placeholder="Link do LinkedIn" value="${c.linkedin_url || ''}" />
      <button type="submit" class="btn-ghost">Salvar</button>
    </form>
  `, 'mb-6');
}
function osStatsStrip({ journey, state, deliverables, nextMeeting }) {
  const enc = (journey || []).filter((e) => e.status !== 'skipped');
  const done = enc.filter((e) => e.status === 'completed').length;
  const pct = enc.length ? Math.round((done / enc.length) * 100) : 0;
  const act = state?.progress || { completedCount: 0, totalIncluded: 0 };
  const actPct = act.totalIncluded ? Math.round((act.completedCount / act.totalIncluded) * 100) : 0;
  const delPct = deliverables.total ? Math.round((deliverables.done / deliverables.total) * 100) : 0;
  const bar = (p) => `<div class="os-bar"><i style="width:${p}%"></i></div>`;
  const conf = nextMeeting?.confirmation_status === 'confirmed' ? 'Confirmada' : 'Agendada';
  return `
    <section class="os-stats">
      <div class="os-stat">${icon('layers', 30)}<div><p class="os-stat-label">Sessões</p><p class="os-stat-value">${done} de ${enc.length || '—'}</p>${bar(pct)}<p class="os-stat-note">${pct}% do processo</p></div></div>
      <div class="os-stat">${icon('checkCircle', 30)}<div><p class="os-stat-label">Atividades</p><p class="os-stat-value">${act.completedCount} de ${act.totalIncluded}</p>${bar(actPct)}</div></div>
      <div class="os-stat">${icon('box', 30)}<div><p class="os-stat-label">Entregáveis</p><p class="os-stat-value">${deliverables.done} de ${deliverables.total}</p>${bar(delPct)}</div></div>
      <div class="os-stat">${icon('calendar', 30)}<div><p class="os-stat-label">Próxima sessão</p>${nextMeeting
        ? `<p class="os-stat-value">${fmtDay(nextMeeting.item_date)}, ${fmtHour(nextMeeting.item_date)}</p><span class="os-pill os-pill-green os-pill-sm">${conf}</span>`
        : '<p class="os-stat-value os-stat-empty">Nenhuma agendada</p>'}</div></div>
    </section>`;
}
// Delivered vs expected: Guia de Posicionamento (E2), the E3 items Nay chose,
// Ensaio Fotográfico and Kit Digital (E4).
function osDeliverables(imageProject, materials) {
  const items = [materials?.guia?.row];
  e3Slugs(imageProject?.plan, imageProject?.guideBySlug).forEach((slug) => items.push(imageProject?.guideBySlug?.[slug]));
  items.push(imageProject?.guideBySlug?.[ENSAIO_SLUG], imageProject?.kit || materials?.kit?.row);
  return { total: items.length, done: items.filter((r) => r?.delivered_at).length };
}
const OS_STEP = { completed: 'done', scheduled: 'current', pending: 'current', waiting_on_client: 'current' };
function osJourneyOverview({ journey, nextMeeting, refs, activityStatus }) {
  const steps = (journey || []).filter((e) => e.status !== 'skipped');
  const currentNo = steps.find((e) => OS_STEP[e.status] === 'current')?.number;
  const list = steps.map((e) => {
    const st = e.status === 'completed' ? 'done' : e.number === currentNo ? 'current' : 'next';
    const badge = st === 'current' ? `<span class="os-step-badge">${e.status === 'scheduled' ? 'Agendado' : e.status === 'waiting_on_client' ? 'Aguardando cliente' : 'Em andamento'}</span>` : st === 'done' ? '<span class="os-step-badge os-step-badge-done">Concluído</span>' : '';
    return `
      <li class="os-step os-step-${st} os-step-click" data-os-enc="${e.number}" tabindex="0" role="button" title="Ver tudo sobre o E${e.number}">
        <span class="os-step-dot">${st === 'done' ? icon('check', 14) : ''}</span>
        <div class="os-step-body">
          <p class="os-step-title">E${e.number} — ${escHtml(e.name)}${e.premium_only ? ' <span class="os-step-prem">Premium</span>' : ''}</p>
          <p class="os-step-sub">${escHtml(e.purpose || '')}</p>
        </div>
        ${badge}
      </li>`;
  }).join('');
  // Pendências: the student's homework not done yet, up to her current encounter.
  const upTo = steps.findIndex((e) => e.number === currentNo);
  const pend = [];
  steps.slice(0, upTo === -1 ? steps.length : upTo + 1).forEach((e) => {
    homeworkFor(e.number, refs, activityStatus).filter((h) => !h.completed).forEach((h) => pend.push({ ...h, enc: e.number }));
  });
  const nm = nextMeeting;
  return `
    <div class="os-overview">
      <section class="os-paper">
        <h2 class="os-paper-title">Jornada do Cliente</h2>
        <p class="os-paper-sub">Toque em um encontro para ver tudo sobre ele e agendar.</p>
        ${steps.length ? `<ol class="os-steps">${list}</ol>` : '<p class="os-paper-sub mt-4">Este programa não usa a linha de encontros.</p>'}
      </section>
      <div class="os-overview-side">
        <section class="os-paper">
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-start gap-3 min-w-0">
              <span class="os-paper-ico">${icon('calendar', 22)}</span>
              <div class="min-w-0">
                <p class="os-paper-kicker">Próximo encontro</p>
                <p class="os-paper-h">${nm ? escHtml(nm.title) : 'Nenhum encontro agendado'}</p>
              </div>
            </div>
            <button type="button" class="os-paper-btn" data-tab="encontros">Ver encontros</button>
          </div>
          ${nm ? `<div class="os-paper-meta">
            <span>${icon('calendar', 18)} ${fmtDay(nm.item_date)}</span>
            <span>${icon('clock', 18)} ${fmtHour(nm.item_date)}</span>
            <span>${icon('video', 18)} ${isValidHttpUrl(nm.online_link) ? `<a ${externalLinkAttrs(nm.online_link)}>Online ↗</a>` : 'Online'}</span>
          </div>` : ''}
        </section>
        <section class="os-paper">
          <div class="flex items-center gap-3 mb-3"><span class="os-paper-ico">${icon('checkCircle', 22)}</span><p class="os-paper-h" style="margin:0;">Pendências</p></div>
          ${pend.length ? `<ul class="os-todo">${pend.slice(0, 6).map((h) => `
            <li><span class="os-todo-box"></span><span class="os-todo-text">${escHtml(h.title)} <small>E${h.enc}</small></span><span class="os-todo-tag">Pendente</span></li>`).join('')}</ul>
            ${pend.length > 6 ? `<p class="os-paper-sub mt-2">+ ${pend.length - 6} outras</p>` : ''}`
            : '<p class="os-paper-sub">Nada pendente da cliente até o encontro atual. ✓</p>'}
        </section>
      </div>
    </div>`;
}

let currentClient = null; // for helpers outside render (scheduling the next encounter)
async function render() {
  const { client, partyInfo, contract, latestToken, tokenActive } = await loadAll();
  currentClient = client;
  osPartyInfo = partyInfo;
  if (!client) { content.innerHTML = card('<p class="text-sm" style="color:var(--terracotta);">Cliente não encontrada.</p>'); return; }

  const [surveyState, brandState, valueAssessment, archetypeState, state, finState, internalProfile, journey, imageProject] = await Promise.all([
    loadBusinessSurvey(),
    loadBrandDirection(),
    !isAssistant ? loadValueAssessment(clientId) : Promise.resolve(null),
    loadArchetypeState(),
    loadProgramState(clientId, client),
    loadFinanceiro(contract),
    loadInternalProfile(),
    loadEncounterJourney(client, clientId),
    loadImageProject(),
  ]);
  currentImageProject = imageProject;
  const [headerMaterials, nextMeeting] = await Promise.all([loadEncounterMaterials(supabase, clientId), loadNextMeeting(clientId)]);
  const programSummaryHtml = await programSummaryCard(client, state);
  // Linha dos encontros: her order + homework status (see encounterTrackCard).
  const [baseEncRefs, encPlan] = await Promise.all([loadEncounterRefs(), loadPlan(clientId)]);
  // Her version of each encounter (Nay's per-student edits) over the standard.
  const encRefs = withPlan(baseEncRefs, encPlan);
  // Her own encounter names (encounter_custom.title) everywhere on this page.
  (journey || []).forEach((e) => { const d = encRefs.defByNumber.get(e.number); if (d?.standardName) e.name = d.name; });
  currentClient._encounter_order = encPlan?.encounter_order || null;
  encounterCtx = { refs: encRefs, plan: encPlan, activityStatus: activityStatusFromProgramState(state), journey };
  const encontros = activeTab === 'encontros' ? await loadEncontros() : null;
  const reqData = encontros ? await Promise.all([loadOpenRequests(clientId), checkpointBalance(client)]).then(([list, bal]) => ({ list, bal })) : null;
  const pairData = encontros ? await loadPairData(client) : null;
  jornadaMaterials = activeTab === 'jornada' ? headerMaterials : null;
  const extraction = activeTab === 'questionarios' ? await loadExtraction() : null;
  const retroList = activeTab === 'questionarios' ? await loadRetrospectives() : null;
  const messagesData = activeTab === 'mensagens' ? await loadMessagesData() : null;
  const studentUploads = activeTab === 'projeto-imagem' ? await loadStudentUploads() : null;
  const e3Meetings = activeTab === 'projeto-imagem' ? await loadE3Meetings() : null;

  const status = deriveClientStatus({
    accessStatus: client.access_status,
    partyInfoSubmitted: !!partyInfo?.submitted,
    contractStatus: contract?.status || null,
  });

  // Only the profile (photo + WHO/WHAT/WHY/HOW + private notes) stays
  // permanently visible — everything else moved into the sub-tabs below,
  // per explicit feedback: the top of this page should show just the
  // client, not a long scroll of every pipeline/program card at once.
  const TAB_CONTENT = {
    jornada: `
      ${osJourneyOverview({ journey, nextMeeting, refs: encRefs, activityStatus: encounterCtx.activityStatus })}
      ${nextActionCard(status.nextAction)}
      <div id="client-team-tasks"></div>
      ${journey?.length ? '' : programSummaryHtml}
    `,
    encontros: encontros ? `${reqData ? programSetupCardHtml(client, contract, clientSequence(encRefs.defs, client, encPlan).length, encRefs.defs.length, reqData.bal) : ''}${pairData ? pairCardHtml(client, pairData) : ''}${reqData ? studentRequestsCardHtml(reqData.list, reqData.bal, { canEditCheckpoints: false }) : ''}${osEncounterPlanHtml(client, encRefs, encPlan, journey)}${encontrosTabHtml(encontros, imageProject)}${journeyControlCard(client, state)}` : '',
    // Pesquisa de Precificação lives here now (Nov 2026 feedback) — the
    // business survey + Análise de Valor answers, admin only, below the
    // other questionnaires instead of in a pill of its own.
    questionarios: `${retrospectivesCard(retroList)}${questionnairesTabHtml({ extraction, archetypeState, surveyState, valueAssessment })}${!isAssistant ? `<p class="os-section-label">Pesquisa de Precificação</p>${businessSurveyCard(surveyState)}${valueAnalysisCard(valueAssessment)}` : ''}`,
    mensagens: messagesData ? messagesTabHtml({ client, partyInfo, finState }, messagesData) : '',
    financeiro: `
      ${!partyInfo?.submitted ? registrationLinkCard({ tokenActive, latestToken }) : ''}
      ${partyInfo?.submitted ? partyInfoSummary(partyInfo) : ''}
      ${card(`
        <div class="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p class="text-sm text-white/50 mb-1">Contrato</p>
            <p class="text-xs" style="color:var(--muted);">${contract ? (CONTRACT_STATUS_LABEL[contract.status] || contract.status) : 'Nenhum contrato preparado ainda.'}</p>
            ${!partyInfo?.submitted && !['signed', 'completed'].includes(contract?.status) ? '<p class="text-xs mt-1" style="color:var(--muted);">Pode preparar e editar o contrato antes do cadastro: os dados entram sozinhos quando o cadastro for preenchido.</p>' : ''}
            ${contract?.body_text && !contract.autentique_document_id && !['signed', 'completed'].includes(contract.status)
              ? (contract.admin_reviewed_at
                ? `<p class="text-xs mt-1" style="color:var(--gold);">✓ Revisado pela Nay em ${formatDateTime(contract.admin_reviewed_at)} — pode enviar para assinatura</p>`
                : '<p class="text-xs mt-1" style="color:var(--terracotta);">Aguardando revisão da Nay</p>')
              : ''}
          </div>
          ${!contract
            ? `<button id="prepare-contract" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Preparar contrato</button>`
            : `<div class="flex gap-2 flex-wrap">
                ${contract.autentique_document_id && !client.is_demo ? `<a href="https://painel.autentique.com.br/documentos/${encodeURIComponent(contract.autentique_document_id)}" target="_blank" rel="noopener" class="btn-ghost">Abrir na Autentique ↗</a>` : ''}
                <a href="contract.html?client_id=${clientId}" class="btn-ghost">${['signed', 'completed'].includes(contract.status) ? 'Ver contrato' : 'Acompanhar contrato'}</a>
              </div>`}
        </div>
      `, 'mb-6')}
      ${status.nextAction === 'send_invite' ? card(`
        <div class="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p class="text-sm text-white/50 mb-1">Acesso</p>
            <p class="text-xs" style="color:var(--muted);">Contrato assinado — envie o convite de acesso real para entrar em app.naymurta.com.</p>
          </div>
          <div class="flex gap-2 flex-wrap">
            <button id="send-invite" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Enviar convite por e-mail</button>
            <button id="send-invite-wa" class="btn-ghost" style="padding:9px 18px;font-size:12.5px;">Enviar convite pelo WhatsApp</button>
          </div>
        </div>
      `, 'mb-6') : ''}
      ${client.access_status === 'created' ? card(`
        <div class="flex items-center justify-between flex-wrap gap-3">
          <div>
            <p class="text-sm text-white/50 mb-1">Acesso</p>
            <p class="text-xs" style="color:var(--muted);">Convite já enviado. Se o link expirou, foi perdido ou nunca chegou (verifique inclusive filtros de segurança do e-mail), você pode reenviar aqui.</p>
          </div>
          <div class="flex gap-2 flex-wrap">
            <button id="resend-invite" class="btn-ghost" style="padding:9px 18px;font-size:12.5px;">Reenviar por e-mail</button>
            <button id="send-invite-wa" class="btn-ghost" style="padding:9px 18px;font-size:12.5px;">Reenviar pelo WhatsApp</button>
          </div>
        </div>
      `, 'mb-6') : ''}
      ${financeiroCard(finState, contract?.id, contract)}
      ${hublaAccessCard(client)}
    `,
    // "Quem é" moved here (both roles — client_profile_summary is
    // staff-all) per explicit feedback: it belongs with the rest of the
    // brand-direction context she's building, not gated to admin-only at
    // the top of the page anymore.
    'direcao-marca': `${profileSummaryCard(client, internalProfile)}${brandDirectionCard(brandState)}`,
    'projeto-imagem': `${studentUploadsCard(studentUploads, escHtml(client.full_name.split(' ')[0]))}${e3CombinadosCard(e3Meetings)}${imageProjectCard(imageProject)}`,
    // Merged per explicit feedback — Precificação (business survey) and
    // Valor (admin-only) are the same commercial-context conversation with
    // the client, so they live together instead of competing for a tab
    // each. valueAnalysisCard is '' for assistant (no RLS policy grants
    // her that data at all — see this file's own header comment) rather
    // than hidden by omission.
    pesquisa: `${businessSurveyCard(surveyState)}${!isAssistant ? valueAnalysisCard(valueAssessment) : ''}`,
    arquetipos: archetypeCard(archetypeState),
  };

  content.innerHTML = `
    ${osClientHeader(client, status, contract, journey)}
    ${!isAssistant ? `<div class="os-edit-panel" data-os-panel="notes" ${internalProfile.note || Object.values(internalProfile.encounterNotes || {}).some((t) => String(t || '').trim()) ? '' : 'hidden'}>${internalNotesCard(internalProfile, clientSequence(encRefs.defs, client, encPlan))}</div>` : ''}
    ${osStatsStrip({ journey, state, deliverables: osDeliverables(imageProject, headerMaterials), nextMeeting })}

    ${tabBarHtml()}
    <div id="tab-content" class="${activeTab === 'mensagens' ? 'os-cream-tab' : ''}">${TAB_CONTENT[activeTab] || ''}</div>

    ${dangerZoneCard()}
  `;
  if (!['jornada', 'mensagens'].includes(activeTab)) foldCards(content.querySelector('#tab-content'), activeTab);

  content.querySelector('#journey-control')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const skips = fd.getAll('skip').map(Number).sort();
    const phaseIndex = Number(fd.get('phase_index'));
    if (skips.includes(phaseIndex)) { toast('A fase atual não pode estar marcada como pulada.', { tone: 'error' }); return; }
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const { error } = await supabase.from('clients').update({ phase_index: phaseIndex, skipped_phases: skips }).eq('id', clientId);
    btn.disabled = false;
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    toast('Jornada atualizada — já aparece assim no app.');
    render();
  });
  content.querySelector('[data-os-back]')?.addEventListener('click', goBack);
  wireStudentUploads(content, studentUploads, client.full_name.split(' ')[0]);
  if (e3Meetings) {
    wireEncontrosTab(e3Meetings); // same combinados form/handlers as in Encontros
    content.querySelector('[data-e3-schedule]')?.addEventListener('click', () => {
      const d = (journey || []).find((x) => x.number === 3) || encRefs.defByNumber.get(3);
      if (d) openScheduleNextModal(d);
    });
  }
  content.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => goTab(btn.dataset.tab));
  });
  // Header: ⋮ menu, edit panels, "Agendar encontro".
  const kebabMenu = content.querySelector('[data-os-kebab-menu]');
  content.querySelector('[data-os-kebab]')?.addEventListener('click', (e) => { e.stopPropagation(); kebabMenu.classList.toggle('open'); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.os-kebab')) kebabMenu?.classList.remove('open'); });
  content.querySelectorAll('[data-os-edit]').forEach((b) => b.addEventListener('click', () => {
    kebabMenu.classList.remove('open');
    const which = b.dataset.osEdit;
    const target = which === 'danger' ? content.querySelector('#delete-client')?.closest('.card') : content.querySelector(`[data-os-panel="${which}"]`);
    if (!target) return;
    if (target.hasAttribute('hidden')) target.removeAttribute('hidden');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  content.querySelectorAll('[data-os-enc]').forEach((li) => {
    const open = () => { const def = (journey || []).find((x) => x.number === Number(li.dataset.osEnc)); if (def) openEncounterDetailModal(def); };
    li.addEventListener('click', open);
    li.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
  });
  content.querySelector('#contact-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const whatsapp = String(fd.get('whatsapp') || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Confira o e-mail.', { tone: 'error' }); return; }
    if (whatsapp && whatsapp.replace(/\D/g, '').length < 10) { toast('Coloque o WhatsApp com DDD.', { tone: 'error' }); return; }
    const birth = String(fd.get('birth_date') || '').trim();
    if (birth && !validBirthDate(birth)) { toast('Confira a data de nascimento.', { tone: 'error' }); return; }
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const { error: cErr } = await supabase.from('clients').update({ email: email || null }).eq('id', clientId);
    const { error: pErr } = partyInfo
      ? await supabase.from('party_info').update({ email: email || null, whatsapp: whatsapp || null, birth_date: birth || null }).eq('client_id', clientId)
      : await supabase.from('party_info').insert({ client_id: clientId, submitted: false, full_name: client.full_name, email: email || null, whatsapp: whatsapp || null, birth_date: birth || null });
    btn.disabled = false;
    if (cErr || pErr) { toast(`Não foi possível salvar: ${(cErr || pErr).message}`, { tone: 'error' }); return; }
    toast('Dados atualizados.');
    render();
  });
  content.querySelector('[data-os-program]')?.addEventListener('click', () => { kebabMenu.classList.remove('open'); openProgramChangeModal(client); });
  content.querySelector('[data-os-schedule]')?.addEventListener('click', (e) => {
    const def = (journey || []).find((x) => x.number === Number(e.currentTarget.dataset.osSchedule));
    if (def) openScheduleNextModal(def);
  });
  if (activeTab === 'jornada') {
    wireEncounterTrack(content);
    mountClientTasks(content.querySelector('#client-team-tasks'), profile, clientId).catch(() => {});
  }
  if (encontros) {
    wireEncontrosTab(encontros); wireMaterialSlots(encontros.materials);
    wireEncounterTrack(content);
    const setIncluded = async (numbers, msg) => {
      const plan = encounterCtx?.plan || null;
      const { error } = await savePlan(clientId, { encounterOrder: plan?.encounter_order || null, currentEncounter: plan?.current_encounter || null, includedEncounters: numbers }, profile.id);
      if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
      toast(msg); render();
    };
    const currentSeq = () => clientSequence(encRefs.defs, client, encounterCtx?.plan).map((d) => d.number);
    content.querySelectorAll('[data-plan-include]').forEach((b) => b.addEventListener('click', () => {
      const n = Number(b.dataset.planInclude);
      setIncluded([...currentSeq(), n], `E${n} incluído na jornada dela.`);
    }));
    content.querySelectorAll('[data-plan-remove]').forEach((b) => b.addEventListener('click', () => {
      const n = Number(b.dataset.planRemove);
      if (!confirm(`Tirar E${n} da jornada de ${client.full_name.split(' ')[0]}? Dá para incluir de volta depois.`)) return;
      setIncluded(currentSeq().filter((x) => x !== n), `E${n} saiu da jornada dela.`);
    }));
    content.querySelector('[data-plan-included-reset]')?.addEventListener('click', () => setIncluded(null, 'Encontros de volta ao padrão do programa.'));
    if (reqData) wireRequests(content, reqData.list, () => render(), { clientId });
    if (pairData) wirePairCard(content, client);
    if (reqData) wireProgramSetupCard(content, client, encRefs, encPlan);
    content.querySelectorAll('[data-plan-done]').forEach((b) => b.addEventListener('click', () => { const d = (journey || []).find((x) => x.number === Number(b.dataset.planDone)) || encRefs.defByNumber.get(Number(b.dataset.planDone)); if (d) markEncounterDone(d); }));
    content.querySelectorAll('[data-plan-schedule]').forEach((b) => b.addEventListener('click', () => { const d = (journey || []).find((x) => x.number === Number(b.dataset.planSchedule)) || encRefs.defByNumber.get(Number(b.dataset.planSchedule)); if (d) openScheduleNextModal(d); }));
    content.querySelectorAll('[data-plan-edit]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); openEncounterContentEditor(Number(b.dataset.planEdit)); }));
    content.querySelectorAll('[data-plan-open]').forEach((b) => b.addEventListener('click', () => { const d = (journey || []).find((x) => x.number === Number(b.dataset.planOpen)) || encRefs.defByNumber.get(Number(b.dataset.planOpen)); if (d) openEncounterDetailModal(d); }));
  }
  if (jornadaMaterials) wireMaterialSlots(jornadaMaterials);
  if (messagesData) wireMessagesTab({ client, partyInfo, finState, log: messagesData.log });
  if (activeTab === 'direcao-marca' && isAssistant && isValidHttpUrl(brandState.bdRow?.pinterest_url)) {
    mountPinterestBoard(document.getElementById('bd-board-area'), brandState.bdRow.pinterest_url);
  }

  content.querySelector('#generate-link')?.addEventListener('click', generateLink);
  content.querySelector('#regenerate-link')?.addEventListener('click', generateLink);
  content.querySelector('#prepare-contract')?.addEventListener('click', (e) => prepareContract(client, e.target));
  content.querySelector('#send-invite')?.addEventListener('click', sendInvite);
  content.querySelector('#resend-invite')?.addEventListener('click', sendInvite);
  content.querySelector('#send-invite-wa')?.addEventListener('click', () => sendInviteWhatsApp(client, partyInfo));
  content.querySelector('#mark-hubla-granted')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const { error } = await markHublaAccessGranted(clientId);
    if (error) { toast('Não foi possível marcar agora.', { tone: 'error' }); e.target.disabled = false; return; }
    toast('Acesso Hubla marcado como concedido.');
    render();
  });
  // "Adicionar gravação por link" (Dez 2026): older recordings, or ones the
  // Drive search can't see (another person's Drive), pasted by hand. Saved
  // as this student's files (match 'manual'), on a meeting if one is chosen.
  content.querySelector('#rec-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const video = String(fd.get('video') || '').trim();
    const doc = String(fd.get('doc') || '').trim();
    if (!isValidHttpUrl(video)) { toast('Cole o link completo da gravação (https://…).', { tone: 'error' }); return; }
    if (doc && !isValidHttpUrl(doc)) { toast('Confira o link da transcrição.', { tone: 'error' }); return; }
    const meetingId = String(fd.get('meeting') || '') || null;
    const meeting = meetingId ? (encontros?.meetings || []).find((m) => m.id === meetingId) : null;
    const date = String(fd.get('date') || '') || (meeting ? meeting.item_date.slice(0, 10) : '');
    const title = String(fd.get('title') || '').trim() || meeting?.title || `Gravação${date ? ` · ${date.split('-').reverse().join('/')}` : ''}`;
    const driveId = (u) => (u.match(/\/(?:file|document)\/d\/([\w-]{10,})/) || u.match(/[?&]id=([\w-]{10,})/) || [])[1] || null;
    const now = new Date().toISOString();
    const row = (url, type) => ({
      google_drive_file_id: driveId(url) || `manual:${crypto.randomUUID()}`, artifact_type: type,
      name: `${title} - ${type === 'recording' ? 'Recording' : 'Anotações do Gemini'}`, web_view_link: url,
      mime_type: type === 'recording' ? 'video/mp4' : 'application/vnd.google-apps.document',
      drive_created_time: date ? new Date(`${date}T12:00:00`).toISOString() : now,
      client_id: clientId, agenda_item_id: meetingId, match_confidence: 'manual', matched_at: now, matched_by: profile.id,
      discovered_by: profile.id, discovered_at: now, ignored_at: null, updated_at: now,
    });
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const rows = [row(video, 'recording'), ...(doc ? [row(doc, 'transcript')] : [])];
    const { error } = await supabase.from('google_meet_drive_artifacts').upsert(rows, { onConflict: 'google_drive_file_id' });
    btn.disabled = false;
    if (error) { toast(`Não foi possível adicionar: ${error.message}`, { tone: 'error' }); return; }
    toast(meeting ? `Gravação adicionada em ${meeting.title}.` : 'Gravação adicionada. Ela já aparece no app.');
    render();
  });
  content.querySelectorAll('[data-rec-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remover esta gravação adicionada por link? Ela some do app da aluna.')) return;
    const { error } = await supabase.from('google_meet_drive_artifacts').delete().eq('id', b.dataset.recRemove);
    if (error) { toast(`Não foi possível remover: ${error.message}`, { tone: 'error' }); return; }
    toast('Gravação removida.'); render();
  }));
  content.querySelector('#rec-folder-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = String(new FormData(e.target).get('folder') || '').trim();
    if (url && !/^https:\/\/drive\.google\.com\//i.test(url)) { toast('Cole o link de uma pasta do Google Drive (https://drive.google.com/…).', { tone: 'error' }); return; }
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Salvando…';
    const { error } = await supabase.from('clients').update({ recordings_folder_url: url || null }).eq('id', clientId);
    if (error) { toast('Não foi possível salvar a pasta.', { tone: 'error' }); btn.disabled = false; btn.textContent = 'Vincular pasta'; return; }
    if (!url) { toast('Pasta removida.'); render(); return; }
    btn.textContent = 'Buscando gravações…';
    const { data, error: fnErr } = await supabase.functions.invoke('google-drive-meet-files', { body: { action: 'folder', client_id: clientId, folder_url: url } });
    if (fnErr || !data || data.error) {
      toast(`Pasta salva — a cliente já consegue abrir. ${await functionErrorMessage(data, fnErr)}`, { tone: 'error' });
    } else {
      toast(data.found ? `Pasta vinculada: ${data.found} gravaç${data.found === 1 ? 'ão/transcrição' : 'ões/transcrições'} encontrada${data.found === 1 ? '' : 's'}${data.added ? ` (${data.added} nova${data.added === 1 ? '' : 's'})` : ''}.${data.skipped_other_client ? ` ${data.skipped_other_client} já estava${data.skipped_other_client === 1 ? '' : 'm'} em outro cliente e ficou${data.skipped_other_client === 1 ? '' : 'ram'} lá.` : ''}`
        : 'Pasta vinculada. Nenhuma gravação do Meet encontrada dentro dela ainda — a cliente abre a pasta pelo app.');
    }
    render();
  });
  content.querySelectorAll('[data-edit-deliverable]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.editDeliverable;
      const isKit = btn.dataset.isKit === '1';
      openDeliverableModal({ key, label: isKit ? 'Kit Digital' : guideLabel(key, imageProject.guideBySlug[key]), row: isKit ? imageProject.kit : imageProject.guideBySlug[key], isKit });
    });
  });
  content.querySelectorAll('[data-e3-choose]').forEach((btn) => btn.addEventListener('click', () => openE3ChooserModal(imageProject)));
  content.querySelectorAll('[data-approve-deliverable]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const error = await setDeliveryStatus({ key: btn.dataset.approveDeliverable, isKit: btn.dataset.isKit === '1', delivered: true });
      if (error) { toast('Não foi possível entregar agora.', { tone: 'error' }); return; }
      toast('Material entregue — já aparece no app dela.');
      render();
    });
  });
  content.querySelectorAll('[data-revert-deliverable]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const error = await setDeliveryStatus({ key: btn.dataset.revertDeliverable, isKit: btn.dataset.isKit === '1', delivered: false });
      if (error) { toast('Não foi possível reverter agora.', { tone: 'error' }); return; }
      toast('Entrega revertida.');
      render();
    });
  });
  // Profile photo (Dez 2026): stored on PERSEA's own storage (client-photos),
  // never as an Instagram link — those expire and phones refuse to show them.
  content.querySelector('[data-photo-upload]')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('Escolha um arquivo de imagem.', { tone: 'error' }); return; }
    if (file.size > 5 * 1024 * 1024) { toast('A foto passa de 5 MB.', { tone: 'error' }); return; }
    const ext = ((file.name.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || 'jpg').toLowerCase();
    const path = `${clientId}/${crypto.randomUUID()}.${ext}`;
    toast('Enviando foto…');
    const { error: upErr } = await supabase.storage.from('client-photos').upload(path, file, { contentType: file.type, upsert: false });
    if (upErr) { toast(`Não foi possível enviar: ${upErr.message}`, { tone: 'error' }); return; }
    const { data: pub } = supabase.storage.from('client-photos').getPublicUrl(path);
    const { error } = await supabase.from('clients').update({ photo_url: pub.publicUrl }).eq('id', clientId);
    if (error) { toast('Foto enviada, mas não foi possível salvar no cadastro.', { tone: 'error' }); return; }
    toast('Foto atualizada.');
    render();
  });
  content.querySelector('#photo-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = String(new FormData(e.target).get('photo_url') || '').trim();
    if (!url) return;
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const { data, error } = await supabase.functions.invoke('client-photo-import', { body: { client_id: clientId, url } });
    btn.disabled = false;
    if (error || data?.error) { toast(`Não foi possível usar esse link: ${await functionErrorMessage(data, error)}. Baixe a foto e use "Enviar foto".`, { tone: 'error' }); return; }
    toast('Foto atualizada.');
    render();
  });
  content.querySelector('#social-links-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const instagram_url = fd.get('instagram_url').trim();
    const linkedin_url = fd.get('linkedin_url').trim();
    const { error } = await supabase.from('clients').update({ instagram_url: instagram_url || null, linkedin_url: linkedin_url || null }).eq('id', clientId);
    if (error) { toast('Não foi possível salvar as redes sociais.', { tone: 'error' }); return; }
    toast('Redes sociais atualizadas.');
    render();
  });
  content.querySelectorAll('[data-note-tab]').forEach((b) => b.addEventListener('click', () => {
    notesTab = b.dataset.noteTab;
    content.querySelectorAll('[data-note-tab]').forEach((x) => x.classList.toggle('on', x === b));
    content.querySelectorAll('[data-note-pane]').forEach((t) => { t.hidden = t.dataset.notePane !== notesTab; });
  }));
  content.querySelector('#internal-notes-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const note = String(fd.get('note_geral') || '');
    const encounterNotes = {};
    for (const [k, v] of fd.entries()) { const m = k.match(/^note_(\d+)$/); if (m && String(v).trim()) encounterNotes[m[1]] = String(v); }
    const error = await saveInternalNote(note, encounterNotes);
    if (error) { toast('Não foi possível salvar as notas.', { tone: 'error' }); return; }
    toast('Notas internas salvas.');
  });
  content.querySelector('#summary-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const error = await saveProfileSummary({ who: fd.get('who'), what: fd.get('what'), why: fd.get('why'), how: fd.get('how') });
    if (error) { toast('Não foi possível salvar o resumo.', { tone: 'error' }); return; }
    toast('Resumo salvo.');
    render();
  });
  content.querySelector('#delete-client')?.addEventListener('click', () => openDeleteClientModal(client));
  content.querySelector('#bd-form')?.addEventListener('submit', saveBrandDirection);
  content.querySelector('#value-publish-form')?.addEventListener('submit', (e) => publishValueDeliverable(e, valueAssessment.id));
  content.querySelectorAll('[data-generate-checkout]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const original = btn.textContent;
      btn.disabled = true; btn.textContent = 'Gerando…';
      const { data, error } = await supabase.functions.invoke('sumup-create-checkout', {
        body: { payment_line_id: btn.dataset.generateCheckout, use_outstanding_balance: true },
      });
      if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); btn.disabled = false; btn.textContent = original; return; }
      toast(data.mock ? 'Link gerado (ambiente de teste — cliente demo).' : data.reused ? 'Já existia um link ativo para esta parcela — reaproveitado.' : 'Link de pagamento gerado.');
      render();
    });
  });
  content.querySelectorAll('[data-copy-link]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(btn.dataset.copyLink); toast('Link copiado.'); }
      catch { toast('Não foi possível copiar automaticamente. Selecione o link manualmente.', { tone: 'error' }); }
    });
  });
  content.querySelectorAll('[data-verify-payment]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const original = btn.textContent;
      btn.disabled = true; btn.textContent = 'Verificando…';
      const { data, error } = await supabase.functions.invoke('sumup-verify', { body: { payment_id: btn.dataset.verifyPayment } });
      if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); btn.disabled = false; btn.textContent = original; return; }
      toast(data.status === 'paid' ? 'Pagamento confirmado — obrigado!' : `Ainda não confirmado (status: ${data.status}).`);
      render();
    });
  });
  content.querySelectorAll('[data-nf-upload]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const res = await attachInvoice(input.dataset.nfUpload, file);
      if (res.error) { toast(res.error, { tone: 'error' }); e.target.value = ''; return; }
      toast('Nota fiscal enviada — disponível no Financeiro do app.');
      render();
    });
  });
  // A card charge that went through (SumUp link, maquininha or the client's
  // card on file): record it as received on the day it was charged and
  // attach its nota fiscal in the same step, since every card sale needs one.
  content.querySelectorAll('[data-card-charged]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const line = finState.lines.find((l) => l.id === btn.dataset.cardCharged);
      if (!line) return;
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const modal = openModal({
        title: 'Cobrança no cartão + nota fiscal',
        bodyHtml: `
          <p class="text-sm mb-1">${brl(line.amount_cents / 100)} <span class="text-white/40">· Cartão de crédito</span></p>
          <p class="text-xs text-white/40 mb-4">${escHtml(line.label || 'Parcela')}</p>
          <label class="text-xs text-white/50 block mb-1" for="card-date">Data em que foi cobrado no cartão</label>
          <input type="date" id="card-date" class="field text-sm mb-4" value="${today}" max="${today}" />
          <label class="text-xs text-white/50 block mb-1" for="card-nf">Nota fiscal (PDF, imagem ou XML)</label>
          <input type="file" id="card-nf" accept="application/pdf,image/*,.xml" class="field text-sm mb-1" />
          <p class="text-xs text-white/30 mb-5">Toda venda no cartão precisa de nota fiscal. Se ainda não tiver o arquivo, registre a cobrança agora e envie a nota depois pelo botão "Enviar nota fiscal".</p>
          <div class="flex justify-end gap-2">
            <button type="button" id="card-cancel" class="btn-text">Cancelar</button>
            <button type="button" id="card-confirm" class="btn-primary" style="padding:8px 16px;font-size:12px;">Registrar</button>
          </div>`,
      });
      modal.el.querySelector('#card-cancel').addEventListener('click', () => modal.close());
      modal.el.querySelector('#card-confirm').addEventListener('click', async (ev) => {
        const paidDate = modal.el.querySelector('#card-date').value;
        const file = modal.el.querySelector('#card-nf').files[0];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || paidDate > today) { toast('Escolha a data da cobrança.', { tone: 'error' }); return; }
        ev.target.disabled = true; ev.target.textContent = 'Salvando…';
        const res = await markLinesReceived([line], btn.dataset.contractId, paidDate);
        if (res.error) { toast(res.error, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = 'Registrar'; return; }
        if (file) {
          const nfRes = await attachInvoice(res.paymentId, file);
          if (nfRes.error) { modal.close(); toast(`Cobrança registrada. ${nfRes.error}`, { tone: 'error' }); render(); return; }
        }
        modal.close();
        toast(file ? 'Cobrança registrada com a nota fiscal.' : 'Cobrança registrada. Falta enviar a nota fiscal.');
        render();
      });
    });
  });
  const receiptOpts = () => ({ contractCents: contract?.value_cents ?? null, receipts: finState.receipts || [] });
  content.querySelector('[data-register-receipt]')?.addEventListener('click', (e) => openReceiptModal(e.currentTarget.dataset.registerReceipt, finState.lines, receiptOpts()));
  content.querySelectorAll('[data-edit-receipt]').forEach((btn) => btn.addEventListener('click', () => {
    const r = (finState.receipts || []).find((x) => x.id === btn.dataset.editReceipt);
    if (r && contract) openReceiptModal(contract.id, finState.lines, { ...receiptOpts(), editing: r });
  }));
  content.querySelectorAll('[data-delete-receipt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const r = (finState.receipts || []).find((x) => x.id === btn.dataset.deleteReceipt);
      if (!r || !confirm(`Excluir o recebimento de ${brl(r.amount_cents / 100)} de ${r.paid_at ? formatDate(r.paid_at) : '—'}? As parcelas que ele cobria voltam a ficar em aberto.`)) return;
      const { error } = await supabase.from('payments').delete().eq('id', r.id);
      if (error) { toast(error.message, { tone: 'error' }); return; }
      toast('Recebimento excluído.');
      render();
    });
  });
  content.querySelector('[data-edit-plan]')?.addEventListener('click', (e) => openPaymentPlanEditor(e.currentTarget.dataset.editPlan, Number(e.currentTarget.dataset.contractValue) || 0, finState.lines));
  content.querySelectorAll('[data-edit-line]').forEach((btn) => {
    btn.addEventListener('click', () => { editingLineId = btn.dataset.editLine; render(); });
  });
  content.querySelector('[data-cancel-edit-line]')?.addEventListener('click', () => { editingLineId = null; render(); });
  content.querySelector('[data-save-edit-line]')?.addEventListener('click', async (e) => {
    const btn = e.target;
    const lineId = btn.dataset.saveEditLine;
    const contractIdForEdit = btn.dataset.contractId;
    const input = content.querySelector('[data-edit-line-input]');
    const dateInput = content.querySelector('[data-edit-line-date]');
    const newReais = parseFloat(input.value.replace(',', '.'));
    if (!Number.isFinite(newReais) || newReais < 0) { toast('Valor inválido.', { tone: 'error' }); return; }
    if (!dateInput.value) { toast('Vencimento inválido.', { tone: 'error' }); return; }
    const newCents = Math.round(newReais * 100);

    const currentLines = finState.lines;
    const newLines = currentLines.map((l) => ({
      seq: l.seq, method: l.method, label: l.label,
      due_date: l.id === lineId ? dateInput.value : l.due_date,
      amount_cents: l.id === lineId ? newCents : l.amount_cents,
    }));

    btn.disabled = true; btn.textContent = 'Salvando…';
    const { error } = await supabase.rpc('renegotiate_payment_plan', {
      p_contract_id: contractIdForEdit, p_new_lines: newLines, p_reason: 'Ajuste manual de valor/vencimento de uma parcela',
    });
    if (error) { toast(error.message, { tone: 'error' }); btn.disabled = false; btn.textContent = 'Salvar'; return; }
    editingLineId = null;
    toast('Valor da parcela atualizado.');
    render();
  });
  content.querySelectorAll('[data-toggle-block]').forEach((btn) => {
    btn.addEventListener('click', () => { expandedBlockKey = expandedBlockKey === btn.dataset.toggleBlock ? null : btn.dataset.toggleBlock; render(); });
  });
  content.querySelectorAll('[data-mark-received]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const lineIds = btn.dataset.markReceived.split(',');
      const linesToMark = finState.lines.filter((l) => lineIds.includes(l.id));
      if (!linesToMark.length) return;
      const total = linesToMark.reduce((s, l) => s + l.amount_cents, 0);
      const methods = [...new Set(linesToMark.map((l) => FIN_METHOD_LABEL[l.method] || l.method || 'A combinar'))].join(', ');
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const modal = openModal({
        title: 'Registrar recebimento',
        bodyHtml: `
          <p class="text-sm mb-1">${brl(total / 100)} <span class="text-white/40">· ${methods}</span></p>
          <p class="text-xs text-white/40 mb-4">${linesToMark.length > 1 ? `${linesToMark.length} parcelas` : (linesToMark[0].label || 'Parcela')}${linesToMark[0].due_date ? ` · vencimento ${formatDate(`${linesToMark.map((l) => l.due_date).filter(Boolean).sort()[0]}T12:00:00`)}` : ''}</p>
          <label class="text-xs text-white/50 block mb-1" for="received-date">Data em que o pagamento foi feito</label>
          <input type="date" id="received-date" class="field text-sm mb-1" value="${today}" max="${today}" />
          <p class="text-xs text-white/30 mb-5">Use a data da transferência / do Pix no extrato — é ela que entra no financeiro e nos relatórios.</p>
          <div class="flex justify-end gap-2">
            <button type="button" id="received-cancel" class="btn-text">Cancelar</button>
            <button type="button" id="received-confirm" class="btn-primary" style="padding:8px 16px;font-size:12px;">Confirmar recebimento</button>
          </div>`,
      });
      modal.el.querySelector('#received-cancel').addEventListener('click', () => modal.close());
      modal.el.querySelector('#received-confirm').addEventListener('click', async (ev) => {
        const paidDate = modal.el.querySelector('#received-date').value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) { toast('Escolha a data do pagamento.', { tone: 'error' }); return; }
        if (paidDate > today) { toast('A data não pode ser no futuro.', { tone: 'error' }); return; }
        ev.target.disabled = true; ev.target.textContent = 'Salvando…';
        const { error } = await markLinesReceived(linesToMark, btn.dataset.contractId, paidDate);
        if (error) { toast(error, { tone: 'error' }); ev.target.disabled = false; ev.target.textContent = 'Confirmar recebimento'; return; }
        modal.close();
        toast(`Recebimento registrado em ${formatDate(`${paidDate}T12:00:00`)}.`);
        render();
      });
    });
  });
  content.querySelector('[data-edit-pix-key]')?.addEventListener('click', () => { editingPixKey = true; render(); });
  content.querySelector('[data-cancel-pix-key]')?.addEventListener('click', () => { editingPixKey = false; render(); });
  content.querySelector('[data-save-pix-key]')?.addEventListener('click', async (e) => {
    const btn = e.target;
    const pixKey = content.querySelector('[data-pix-key-input]').value.trim();
    const pixQrUrl = content.querySelector('[data-pix-qr-input]').value.trim();
    btn.disabled = true;
    const { error } = await supabase.from('tenant_settings').update({ pix_key: pixKey || null, pix_qr_code_url: pixQrUrl || null }).eq('id', 1);
    if (error) { toast(error.message, { tone: 'error' }); btn.disabled = false; return; }
    editingPixKey = false;
    toast('Chave Pix atualizada.');
    render();
  });

}

render();
