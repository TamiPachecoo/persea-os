// What should Nay/the team actually DO next for an already-active client —
// the one question the admin has no answer to once a client's status
// simply says "Ativa" (deriveClientStatus in client-status.js stops there
// on purpose: nextAction is null once access is created, since everything
// after that point is program work, not onboarding pipeline). Shared by
// admin/crm.js (the roster-level teaser) and admin/client-onboarding.js
// (the full workspace card) so this is computed exactly once, never a
// second time with slightly different logic.
//
// Grounded entirely in real, already-existing data — no new table, no
// invented content:
//   - encounter_defs: the real E1-E8 reference table, each row's `purpose`
//     already states, in Nay's own words, what she needs walking into that
//     encounter (e.g. e1's purpose literally says she arrives prepared
//     from Extração de Marca + Teste de Arquétipos) — this IS the
//     methodology text, not a paraphrase of it.
//   - agenda_items (type='individual_meeting'): counting COMPLETED ones
//     tells us which encounter number she's on next (count + 1) — the same
//     type filter client/encontros.js's own "Encontros Individuais" stat
//     already uses, not a new definition of what counts as an encounter.
//   - questionnaires.status / the real archetype attempt (via
//     getLatestAttempt) — the two real prerequisites e1's own purpose text
//     names for E1 specifically.
// Deliberately NOT generalized into an arbitrary per-encounter prerequisite
// engine — encounters 2-8 don't have an equivalently explicit, machine-
// checkable dependency recorded anywhere in the schema today. Scoped to the
// one real, concrete gate the data can actually answer; everything past E1
// gets "prepare and schedule" once no meeting is booked, plus that
// encounter's own real purpose text so Nay always knows what it's for.
import { supabase } from './supabase-client.js';
import { getLatestAttempt } from './archetype-model.js';
import { formatDateTime } from './ui.js';
import { applicableEncounters, skippedPhaseSet, hasEncounterOverride } from './journey-skips.js';
import { loadPlan, positionOf } from './encounter-journey.js';
import { encounterNumber } from './encounter-materials.js';

// Real gap found live (Ascensão da Marca): this whole module is built on
// encounter_defs, the Persea-specific E1-E8 methodology table — a
// non-Persea program has no such structured sequence at all. Before this
// check, a non-Persea client still got matched against encounter_defs by
// raw number (there's no program_slug on that table), so her staff card
// read "Encontro 1 (Extração e Essência)" — a real Persea methodology
// name — for a program that was never sold to her.
function usesEncounterJourney(client) {
  return !!client.program_slug?.startsWith('persea');
}

export async function computeTeamNextStep(client, clientId) {
  if (!usesEncounterJourney(client)) {
    return {
      label: 'Acompanhar andamento',
      detail: 'Este programa não usa a jornada estruturada de encontros (E1-E8) da Persea — acompanhe pela aba Jornada e pelos encontros agendados na Agenda.',
      kind: 'other_program',
    };
  }
  const [{ data: completedMeetings }, { data: upcoming }, { data: questionnaire }, archetype, plan] = await Promise.all([
    supabase.from('agenda_items').select('id').eq('related_student_id', clientId).eq('type', 'individual_meeting').eq('status', 'completed'),
    supabase.from('agenda_items').select('item_date').eq('related_student_id', clientId).eq('type', 'individual_meeting').eq('status', 'upcoming').order('item_date', { ascending: true }).limit(1).maybeSingle(),
    supabase.from('questionnaires').select('status').eq('client_id', clientId).maybeSingle(),
    getLatestAttempt(clientId),
    loadPlan(clientId),
  ]);

  // Her own encounter sequence: tier and skipped phases applied (Fase 2
  // skipped → E2 is followed by E4), in the order Nay chose for her
  // (client_encounter_plans), so "next" is the Nth one that applies — or
  // the encounter Nay marked as current.
  const { data: allDefs } = await supabase.from('encounter_defs').select('*').order('number');
  const sequence = applicableEncounters(allDefs, { ...client, _encounter_order: plan?.encounter_order, _included_encounters: plan?.included_encounters });
  const nextDef = positionOf(sequence, (completedMeetings || []).length, plan).def;

  if (!nextDef) {
    return { label: 'Encontros do plano concluídos', detail: 'Nenhum encontro pendente para o plano atual.', kind: 'done' };
  }

  if (upcoming) {
    return {
      label: `Encontro ${nextDef.number} (${nextDef.name}) já agendado`,
      detail: `${formatDateTime(upcoming.item_date)} — ${nextDef.purpose}`,
      kind: 'scheduled',
    };
  }

  if (nextDef.number === 1 && !(questionnaire?.status === 'submitted' && archetype?.status === 'completed')) {
    const missing = [];
    if (questionnaire?.status !== 'submitted') missing.push('Diagnóstico Estratégico de Entrada');
    if (archetype?.status !== 'completed') missing.push('Teste de Arquétipos');
    return {
      label: 'Aguardando resposta',
      detail: `Falta concluir ${missing.join(' e ')} antes de preparar o Encontro 1.`,
      kind: 'waiting',
    };
  }

  return {
    label: `Preparar e agendar o Encontro ${nextDef.number} (${nextDef.name})`,
    detail: nextDef.purpose,
    kind: 'ready',
  };
}

// The full E1-E8 journey (all encounters, not just the next one) — for the
// client profile brought over from the MockDB/demo prototype's
// admin/client-detail.js (its own TABS: E1..E8, always all 8 "for
// familiarity", tier-gated the same way TIER_MAX_PHASE_INDEX did there).
// Same signals as computeTeamNextStep above, generalized across every
// number instead of just the next one: completed-individual-meeting count
// -> everything at or below that number is 'completed'; the one right
// after is 'scheduled' (if an upcoming meeting exists) or 'pending';
// everything further out is 'locked' (not reachable yet). E1's real
// questionnaire/archetype gate is surfaced the same way it is above.
export async function loadEncounterJourney(client, clientId) {
  if (!usesEncounterJourney(client)) return [];
  const [{ data: defs }, { data: completedMeetings }, { data: upcoming }, { data: questionnaire }, archetype, plan] = await Promise.all([
    supabase.from('encounter_defs').select('*').order('number', { ascending: true }),
    supabase.from('agenda_items').select('id, title').eq('related_student_id', clientId).eq('type', 'individual_meeting').eq('status', 'completed'),
    supabase.from('agenda_items').select('id, title, item_date').eq('related_student_id', clientId).eq('type', 'individual_meeting').eq('status', 'upcoming').order('item_date', { ascending: true }),
    supabase.from('questionnaires').select('status').eq('client_id', clientId).maybeSingle(),
    getLatestAttempt(clientId),
    loadPlan(clientId),
  ]);
  const intakeReady = questionnaire?.status === 'submitted' && archetype?.status === 'completed';
  // Position in HER sequence (skipped-phase encounters don't count), in the
  // order Nay chose for her; those skipped are still listed, marked
  // 'skipped', so Nay sees what was left out. A manual "current encounter"
  // (client_encounter_plans.current_encounter) moves the position.
  const pc = { ...client, _encounter_order: plan?.encounter_order, _included_encounters: plan?.included_encounters };
  const applicable = applicableEncounters(defs, pc);
  const chosen = hasEncounterOverride(pc);
  const skipped = skippedPhaseSet(client);
  const rank = (def) => { const i = applicable.findIndex((d) => d.number === def.number); return i === -1 ? 100 + def.number : i; };
  // Dez 2026: each meeting counts for the encounter in its title ("E3 — …"),
  // so an encounter booked ahead of the next one shows as Agendado (with its
  // date and ✓ Concluído) instead of "Mais adiante", and concluding E2
  // before E1 doesn't mark E1 as done. Meetings without an E-number fill the
  // earliest open places, as the plain count always did.
  const done = new Set();
  let untitledDone = 0;
  (completedMeetings || []).forEach((m) => { const n = encounterNumber(m.title); if (n) done.add(n); else untitledDone += 1; });
  applicable.forEach((d) => { if (untitledDone > 0 && !done.has(d.number)) { done.add(d.number); untitledDone -= 1; } });
  // A manual "encontro atual" still wins: everything before it is done.
  const manual = positionOf(applicable, 0, plan);
  if (manual.overridden) applicable.slice(0, manual.index).forEach((d) => done.add(d.number));
  const upcomingByNumber = new Map();
  const untitledUpcoming = [];
  (upcoming || []).forEach((m) => { const n = encounterNumber(m.title); if (!n) untitledUpcoming.push(m); else if (!upcomingByNumber.has(n)) upcomingByNumber.set(n, m); });
  const nextDef = manual.overridden ? manual.def : applicable.find((d) => !done.has(d.number));

  return (defs || [])
    .filter((def) => (chosen ? applicable.some((d) => d.number === def.number) : client.tier === 'premium' || !def.premium_only))
    .sort((a, b) => rank(a) - rank(b))
    .map((def) => {
      if (!chosen && skipped.has(Number(def.phase))) return { ...def, status: 'skipped' };
      const booked = upcomingByNumber.get(def.number);
      if (done.has(def.number) && !booked) return { ...def, status: 'completed' };
      if (booked) return { ...def, status: 'scheduled', scheduledAt: booked.item_date, meetingId: booked.id };
      if (nextDef && def.number === nextDef.number) {
        if (untitledUpcoming[0]) return { ...def, status: 'scheduled', scheduledAt: untitledUpcoming[0].item_date, meetingId: untitledUpcoming[0].id };
        if (def.number === 1 && !intakeReady) return { ...def, status: 'waiting_on_client' };
        return { ...def, status: 'pending' };
      }
      return { ...def, status: 'locked' };
    });
}
