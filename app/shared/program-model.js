// Real Supabase Program Hub status model — Production Migration: Program
// Hub (final consolidation batch). Schema mapped before writing any of
// this (information_schema + pg_policies, not assumed): program_defs,
// program_phases, program_activities, program_phase_activities,
// program_phase_deliverables, and program_activity_access all exist as
// real tables mirroring MockDB's PROGRAM_DEFS/PROGRAM_PHASES/
// PROGRAM_ACTIVITIES/PROGRAM_ACTIVITY_ACCESS 1:1 — read-for-authenticated +
// admin-write RLS already correct on every one, zero changes needed. This
// module reads those real tables directly (never the MockDB JS mirrors,
// even though their content currently matches) so an admin edit to
// program_activities/program_activity_access is what production actually
// reflects.
//
// DISCLOSED SIMPLIFICATION vs MockDB: MockDB's deriveActivityStatus gates
// early activities behind `contract.status === 'completed'`. In real
// production this condition is vacuous — a client can only ever reach an
// authenticated session at all once invite-client has already run, which
// itself only ever fires after her contract is signed (see
// shared/client-status.js) — so a logged-in real client's contract is
// always already done. No separate contract-gate check is implemented
// here; access is governed only by program_activity_access.
//
// DISCLOSED GAP: MockDB's "O que estamos preparando para você" mentor-
// deliverable cards (em_preparacao/pronto/entregue) have no real per-client
// status anywhere — program_phase_deliverables only records which
// deliverable *keys* exist per phase (static reference), not a per-client
// completion state. Rather than invent a status, this section is omitted
// from the real production Program Hub — see client/program.js.
import { supabase } from './supabase-client.js';
import { getLatestAttempt as getLatestArchetypeAttempt } from './archetype-model.js';
import { isActivitySkipped, skippedPhaseSet } from './journey-skips.js';

const STATUS_LABEL = {
  locked: 'Próxima etapa', not_started: 'Disponível', in_progress: 'Em andamento', submitted: 'Enviada',
  in_analysis: 'Em análise', feedback_available: 'Devolutiva disponível', completed: 'Concluída', premium_preview: 'Exclusivo Premium',
};
const STATUS_BADGE = {
  locked: 'badge-locked', not_started: 'badge-progress', in_progress: 'badge-progress', submitted: 'badge-progress',
  in_analysis: 'badge-progress', feedback_available: 'badge-completed', completed: 'badge-completed', premium_preview: 'badge-locked',
};

// Upload das Imagens opens only after her E1: the team first meets her,
// then she sends the photos, which the assistant needs before E3. E1/E3
// are her agenda items titled "E1 — …" / "E3 — …" (that's how meetings
// are named). E1 counts as done once marked completed or once its date
// and time have passed — meetings aren't always marked completed
// afterwards. Someone who already started sending keeps access.
export async function loadImagesGate(clientId) {
  const { data } = await supabase.from('agenda_items').select('title, item_date, status')
    .eq('related_student_id', clientId).neq('status', 'cancelled');
  const enc = (n) => (data || [])
    .filter((a) => new RegExp(`^\\s*E${n}\\b`, 'i').test(a.title || '') && a.item_date)
    .sort((a, b) => a.item_date.localeCompare(b.item_date))[0] || null;
  const e1 = enc(1), e3 = enc(3);
  const done = (a) => a.status === 'completed' || new Date(a.item_date) <= new Date();
  const e1Done = !!e1 && done(e1);
  // Real case (Ludmila, Dez 2026): her first encounter was saved as "Check
  // point", not "E1", so the page stayed locked at her E3/E4. Any numbered
  // encounter (E2, E3…) already held means E1 is behind her too.
  const laterDone = (data || []).some((a) => /^\s*E\d+\b/i.test(a.title || '') && a.item_date && done(a));
  return { open: e1Done || laterDone, e1, e3 };
}
const fmtShortDate = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
export function imagesGateNotes(gate) {
  return {
    locked: gate.e1 ? `Libera depois do seu E1 (${fmtShortDate(gate.e1.item_date)})` : 'Libera depois do seu E1',
    deadline: gate.e3 ? `Envie antes do seu E3 (${fmtShortDate(gate.e3.item_date)}) — a equipe precisa das imagens para preparar o encontro.` : 'Envie antes do E3 — a equipe precisa das imagens para preparar o encontro.',
  };
}

// Real per-activity completion, derived from each activity's own real
// underlying table — never a separate progress table, so this can never
// show a number the feature itself would contradict.
async function computeActivityStatus(slug, clientId) {
  switch (slug) {
    case 'brand-extraction': {
      const { data } = await supabase.from('questionnaires').select('status').eq('client_id', clientId).maybeSingle();
      if (!data) return 'not_started';
      return data.status === 'submitted' ? 'completed' : (data.status === 'in_progress' ? 'in_progress' : 'not_started');
    }
    case 'archetype-test': {
      const attempt = await getLatestArchetypeAttempt(clientId);
      if (!attempt) return 'not_started';
      return attempt.status === 'completed' ? 'completed' : 'in_progress';
    }
    case 'business-survey': {
      const { data } = await supabase.from('business_surveys').select('status').eq('client_id', clientId).maybeSingle();
      return data?.status === 'submitted' ? 'completed' : 'not_started';
    }
    case 'activity-guide': {
      const { data } = await supabase.from('clients').select('guide_acknowledged').eq('id', clientId).maybeSingle();
      return data?.guide_acknowledged ? 'completed' : 'not_started';
    }
    case 'initial-images': {
      const { data } = await supabase.from('clients').select('images_status').eq('id', clientId).maybeSingle();
      const map = {
        aguardando_envio: 'not_started', envio_iniciado: 'in_progress', enviado: 'submitted',
        em_analise: 'in_analysis', novas_solicitadas: 'in_progress', aprovado: 'completed',
      };
      return map[data?.images_status] || 'not_started';
    }
    case 'brand-direction': {
      const { data } = await supabase.from('brand_directions').select('pinterest_url, positioning_summary, tone, guidance').eq('client_id', clientId).maybeSingle();
      const hasContent = Boolean(data && (data.pinterest_url || data.positioning_summary || data.tone || data.guidance));
      return hasContent ? 'feedback_available' : 'not_started'; // a strategist deliverable becoming available, not a client "task"
    }
    case 'pitch': {
      const { data } = await supabase.from('pitches').select('client_id').eq('client_id', clientId).maybeSingle();
      return data ? 'completed' : 'not_started';
    }
    case 'content': {
      const { data } = await supabase.from('content_activities').select('status').eq('client_id', clientId).maybeSingle();
      return data?.status || 'not_started';
    }
    // Retrospectiva (Dez 2026): repeatable. Done when one was sent in the
    // last 60 days; an unfinished one counts as in progress.
    case 'retrospective': {
      const { data } = await supabase.from('retrospectives').select('status, submitted_at').eq('client_id', clientId).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!data) return 'not_started';
      if (data.status === 'in_progress') return 'in_progress';
      return data.submitted_at && Date.now() - new Date(data.submitted_at).getTime() < 60 * 86400e3 ? 'completed' : 'not_started';
    }
    case 'business': {
      const { data } = await supabase.from('value_assessments').select('status').eq('client_id', clientId).maybeSingle();
      if (!data) return 'not_started';
      if (data.status === 'published') return 'feedback_available';
      if (data.status === 'in_analysis') return 'in_analysis';
      if (data.status === 'submitted') return 'submitted';
      return 'in_progress';
    }
    default:
      return 'not_started';
  }
}

// Full normalized Program bundle for a real client — one call, everything
// client/program.js and the admin staff summary card both need, so the two
// screens can never drift on what "her status" actually means.
export async function loadProgramState(clientId, client) {
  const programSlug = client.program_slug;

  const [
    { data: programDef },
    { data: phases },
    { data: activityDefs },
    { data: phaseActivities },
    { data: accessRows },
  ] = await Promise.all([
    supabase.from('program_defs').select('*').eq('slug', programSlug).maybeSingle(),
    supabase.from('program_phases').select('*').order('id'),
    supabase.from('program_activities').select('*').order('display_order'),
    supabase.from('program_phase_activities').select('*').order('phase_id, sort_order'),
    supabase.from('program_activity_access').select('activity_slug, access').eq('program_slug', programSlug),
  ]);

  const accessBySlug = Object.fromEntries((accessRows || []).map((r) => [r.activity_slug, r.access]));
  const activityDefBySlug = Object.fromEntries((activityDefs || []).map((a) => [a.slug, a]));

  // Only fetch real status for activities this program actually includes —
  // no point querying a table for an activity the client can't reach.
  // Skipped phases (clients.skipped_phases) and their activities don't apply to her at all.
  const skipped = skippedPhaseSet(client);
  const includedSlugs = (phaseActivities || [])
    .filter((pa) => !isActivitySkipped(client, pa.activity_slug, pa.phase_id))
    .map((pa) => pa.activity_slug).filter((slug) => accessBySlug[slug] === 'included');
  const statusBySlug = Object.fromEntries(
    await Promise.all(includedSlugs.map(async (slug) => [slug, await computeActivityStatus(slug, clientId)])),
  );
  // Upload das Imagens: locked until E1 (see loadImagesGate), with the
  // "before E3" deadline shown while it's still to be sent.
  const notesBySlug = {};
  if (includedSlugs.includes('initial-images')) {
    const gate = await loadImagesGate(clientId);
    const notes = imagesGateNotes(gate);
    if (!gate.open && statusBySlug['initial-images'] === 'not_started') {
      statusBySlug['initial-images'] = 'locked';
      notesBySlug['initial-images'] = { lockedNote: notes.locked };
    } else if (!['completed', 'submitted', 'in_analysis'].includes(statusBySlug['initial-images'])) {
      notesBySlug['initial-images'] = { note: notes.deadline };
    }
  }

  // Real gap found adding a second program (Ascensão da Marca, single-phase,
  // no Persea-Premium upsell concept at all): this used to treat "no access
  // row for this program" identically to the explicit 'premium_preview'
  // value — both fell into the same `!== 'included'` branch, rendering the
  // exact same "✦ Premium — Esta etapa faz parte do acompanhamento
  // aprofundado do Persea Premium" card. That's correct for an activity a
  // Persea Essential client hasn't unlocked yet, but wrong for an activity
  // that isn't part of a completely different program at all — she'd see
  // Persea-Premium upsell language for a product she was never sold.
  // access is now read with no fallback string, and only an *explicit*
  // 'premium_preview' row renders the tease; anything else (no row, or any
  // other value) is treated as "not part of this program" and omitted
  // entirely. Zero behavior change for every existing program/activity
  // combination today — every one of them already has an explicit row (see
  // this migration's own comment) — this only takes effect for the new,
  // deliberately sparse ascensao-marca rows.
  function buildActivity(slug) {
    const def = activityDefBySlug[slug];
    if (!def) return null;
    const access = accessBySlug[slug];
    if (access === 'included') {
      const status = statusBySlug[slug] || 'not_started';
      return {
        slug, title: def.title, description: def.description, route: def.route, access,
        status, statusLabel: STATUS_LABEL[status] || status, badgeClass: STATUS_BADGE[status] || 'badge-locked',
        completed: status === 'completed' || status === 'feedback_available',
        ...(notesBySlug[slug] || {}),
      };
    }
    if (access === 'premium_preview') {
      return { slug, title: def.title, description: def.description, premiumDescription: def.premium_description, route: def.route, access, status: 'premium_preview', statusLabel: STATUS_LABEL.premium_preview, badgeClass: STATUS_BADGE.premium_preview, completed: false };
    }
    return null; // no row (or any other value) — not part of this program
  }

  const phasesOut = (phases || []).map((phase) => {
    const slugsInPhase = (phaseActivities || []).filter((pa) => pa.phase_id === phase.id && !isActivitySkipped(client, pa.activity_slug, phase.id)).map((pa) => pa.activity_slug);
    const activities = slugsInPhase.map(buildActivity).filter(Boolean);
    const includedActivities = activities.filter((a) => a.access === 'included');
    const premiumLocked = activities.length > 0 && includedActivities.length === 0;
    const completedCount = includedActivities.filter((a) => a.completed).length;
    let phaseStatus = 'upcoming';
    if (skipped.has(phase.id)) phaseStatus = 'skipped';
    else if (phase.id < (client.phase_index || 0)) phaseStatus = 'completed';
    else if (phase.id === (client.phase_index || 0)) phaseStatus = 'current';
    return {
      id: phase.id, description: phase.description, premiumLocked, activities, includedActivities,
      status: phaseStatus, progress: { completed: completedCount, total: includedActivities.length },
    };
  // A phase with nothing relevant to this program at all (no included AND
  // no premium-preview activity) never existed for any current program —
  // every phase today has at least one of the two for every program — so
  // this only ever removes phases from a program that genuinely has none
  // of that phase's activities, exactly ascensao-marca's phases 1-3.
  }).filter((phase) => phase.activities.length > 0 || phase.status === 'skipped');

  // Floating activities (Dez 2026): included in the program but in no
  // phase — e.g. the Retrospectiva. They never show in the phase list or
  // the progress; they appear only on the encounters Nay assigns them to
  // (encounter_custom.homework), with their real status.
  const inAnyPhase = new Set((phaseActivities || []).map((pa) => pa.activity_slug));
  const floatingSlugs = Object.keys(accessBySlug).filter((slug) => accessBySlug[slug] === 'included' && !inAnyPhase.has(slug) && activityDefBySlug[slug]);
  await Promise.all(floatingSlugs.map(async (slug) => { statusBySlug[slug] = await computeActivityStatus(slug, clientId); }));
  const floatingActivities = floatingSlugs.map(buildActivity).filter(Boolean);

  const allIncluded = phasesOut.filter((p) => p.status !== 'skipped').flatMap((p) => p.includedActivities);
  const completedCount = allIncluded.filter((a) => a.completed).length;
  const totalIncluded = allIncluded.length;
  const nextActivity = allIncluded.find((a) => !a.completed && a.status !== 'locked') || null;
  const pct = totalIncluded ? Math.round((completedCount / totalIncluded) * 100) : 0;

  return {
    programDef, phases: phasesOut, floatingActivities,
    progress: { pct, completedCount, totalIncluded, nextActivity },
  };
}

// Real next-meeting lookup — agenda_items, client-scoped via RLS
// (agenda_items_client_read). Returns the soonest upcoming item, or null.
export async function loadNextMeeting(clientId) {
  const { data } = await supabase.from('agenda_items').select('*')
    .eq('related_student_id', clientId).eq('status', 'upcoming')
    // Still on (started up to 3h ago) or later — an old one nobody closed
    // doesn't hide the real next meeting.
    .gte('item_date', new Date(Date.now() - 3 * 3600e3).toISOString())
    .order('item_date', { ascending: true }).limit(1).maybeSingle();
  return data || null;
}

