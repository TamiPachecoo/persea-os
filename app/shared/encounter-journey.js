// Linha dos encontros (E1–E8) — one shared definition used by the admin
// overview (admin/crm.js), the student's page for the team
// (admin/client-onboarding.js, both admin and assistant) and the student's
// own app (client/encontros.js, client/program.js).
//
// Real data only:
//   - encounter_defs                 — E1–E8, name, phase, purpose, premium_only
//   - encounter_homework_defs        — "lição de casa": the app activities the
//                                      student finishes BEFORE that encounter
//                                      (a checklist — never a lock)
//   - encounter_prep_checklist_items — what Nay/the team has ready before it
//   - ENCOUNTER_MATERIALS            — what is released to her AT it
//                                      (Guia de Posicionamento E2, Kit Digital E4)
//   - client_encounter_plans         — per-student order chosen by Nay
//                                      (encounter_order) and a manual
//                                      "she is at E3 now" (current_encounter)
//
// Position is automatic (completed individual meetings, the same count
// shared/team-action-model.js has always used) unless Nay overrides it.
// The homework travels with its encounter when the order changes, because
// it is attached to the encounter number, not to a position.
import { supabase } from './supabase-client.js';
import { ENCOUNTER_MATERIALS } from './encounter-materials.js';
import { applicableEncounters, hasEncounterOverride } from './journey-skips.js';
import { E3_DEFAULT, GUIDE_LABELS, ENSAIO_SLUG } from './image-guides.js';

export const usesPerseaJourney = (client) => !!client?.program_slug?.startsWith('persea');

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let refsPromise = null;
// After editing an encounter (text, homework, checklist), reload it.
export function resetEncounterRefs() { refsPromise = null; }
// Reference data, identical for every student — loaded once per page.
export function loadEncounterRefs() {
  if (!refsPromise) {
    refsPromise = Promise.all([
      supabase.from('encounter_defs').select('*').order('number'),
      supabase.from('encounter_homework_defs').select('encounter_number, activity_slug, sort_order').order('sort_order'),
      supabase.from('encounter_prep_checklist_items').select('encounter_number, label, sort_order').order('sort_order'),
      supabase.from('program_activities').select('slug, title, description, route'),
    ]).then(([{ data: defs }, { data: hw }, { data: prep }, { data: acts }]) => {
      const homeworkByNumber = new Map();
      (hw || []).forEach((h) => { (homeworkByNumber.get(h.encounter_number) || homeworkByNumber.set(h.encounter_number, []).get(h.encounter_number)).push(h.activity_slug); });
      const prepByNumber = new Map();
      (prep || []).forEach((p) => { (prepByNumber.get(p.encounter_number) || prepByNumber.set(p.encounter_number, []).get(p.encounter_number)).push(p.label); });
      return {
        defs: defs || [],
        defByNumber: new Map((defs || []).map((d) => [d.number, d])),
        homeworkByNumber,
        prepByNumber,
        activityBySlug: new Map((acts || []).map((a) => [a.slug, a])),
      };
    });
  }
  return refsPromise;
}

// --- Per-student plan ---------------------------------------------------
export async function loadPlan(clientId) {
  const { data } = await supabase.from('client_encounter_plans').select('*').eq('client_id', clientId).maybeSingle();
  return data || null;
}
export async function loadPlans(clientIds) {
  if (!clientIds.length) return new Map();
  const { data } = await supabase.from('client_encounter_plans').select('*').in('client_id', clientIds);
  return new Map((data || []).map((p) => [p.client_id, p]));
}
// includedEncounters: undefined = leave as is; null/[] = back to the program
// standard; [n…] = exactly these encounters for her.
export async function savePlan(clientId, { encounterOrder, currentEncounter, includedEncounters }, profileId) {
  return supabase.from('client_encounter_plans').upsert({
    client_id: clientId,
    encounter_order: encounterOrder && encounterOrder.length ? encounterOrder : null,
    current_encounter: currentEncounter || null,
    ...(includedEncounters !== undefined ? { included_encounters: includedEncounters?.length ? includedEncounters : null } : {}),
    updated_by: profileId || null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'client_id' });
}

// --- Per-student content (Nov 2026) ------------------------------------
// Each student has different needs, so Nay can rewrite any encounter just
// for her (client_encounter_plans.encounter_custom, keyed by number):
//   focus    — what will be worked on in it (replaces the standard purpose)
//   homework — app activities she finishes before it (slugs)
//   bring    — anything else she must prepare/bring (free text lines)
//   released — what Nay hands her there (free text lines)
//   title    — her own name for the encounter (Dez 2026): the team sees it
//              in place of the standard name; the student sees
//              "Encontro 2 · <title>" (standard names stay hidden from her)
// A missing key means the standard program content. withPlan(refs, plan)
// returns refs with her overrides applied, so every reader of refs
// (homeworkFor, teamDeliverablesFor, the timelines) follows her version.
export function encounterCustom(plan, number) {
  const c = plan?.encounter_custom?.[String(number)];
  return c && typeof c === 'object' ? c : null;
}
export function withPlan(refs, plan) {
  const custom = plan?.encounter_custom || {};
  const keys = Object.keys(custom).filter((k) => custom[k] && typeof custom[k] === 'object');
  if (!refs || !keys.length) return refs;
  const homeworkByNumber = new Map(refs.homeworkByNumber);
  const releasedByNumber = new Map();
  const focusByNumber = new Map();
  const bringByNumber = new Map();
  const titleByNumber = new Map();
  keys.forEach((k) => {
    const n = Number(k); const c = custom[k];
    if (String(c.title || '').trim()) titleByNumber.set(n, String(c.title).trim());
    if (Array.isArray(c.homework)) homeworkByNumber.set(n, c.homework);
    if (Array.isArray(c.released)) releasedByNumber.set(n, c.released.filter(Boolean));
    if (Array.isArray(c.bring)) bringByNumber.set(n, c.bring.filter(Boolean));
    if (String(c.focus || '').trim()) focusByNumber.set(n, String(c.focus).trim());
  });
  const named = (d) => (titleByNumber.has(d.number) ? { ...d, name: titleByNumber.get(d.number), standardName: d.name } : d);
  const defs = refs.defs.map(named);
  return { ...refs, defs, defByNumber: new Map(defs.map((d) => [d.number, d])), homeworkByNumber, releasedByNumber, focusByNumber, bringByNumber, titleByNumber, customNumbers: new Set(keys.map(Number)) };
}
export const isCustomEncounter = (number, refs) => !!refs?.customNumbers?.has(number);
// What the student reads: "Encontro 2", or "Encontro 2 · <Nay's name>".
export const studentEncounterLabel = (pos, number, refs) => {
  const t = refs?.titleByNumber?.get(number);
  return t ? `Encontro ${pos} · ${t}` : `Encontro ${pos}`;
};
export const encounterFocus = (number, refs) => refs?.focusByNumber?.get(number) || refs?.defByNumber?.get(number)?.purpose || '';
export const encounterBring = (number, refs) => refs?.bringByNumber?.get(number) || [];
export async function saveEncounterCustom(clientId, plan, number, content, profileId) {
  const next = { ...(plan?.encounter_custom || {}) };
  if (content) next[String(number)] = content; else delete next[String(number)];
  return supabase.from('client_encounter_plans').upsert({
    client_id: clientId, encounter_custom: next, updated_by: profileId || null, updated_at: new Date().toISOString(),
  }, { onConflict: 'client_id' });
}

// Sorts defs by a custom order; anything not named keeps its default place
// after the named ones.
export function orderDefs(defs, order) {
  if (!order?.length) return [...defs];
  const idx = new Map(order.map((n, i) => [Number(n), i]));
  return [...defs].sort((a, b) => (idx.has(a.number) ? idx.get(a.number) : 100 + a.number) - (idx.has(b.number) ? idx.get(b.number) : 100 + b.number));
}

// Her encounters, in her order. Persea: tier + skipped phases (see
// journey-skips.js). Other programs (Ascensão) have no premium encounters.
// Her client row + her plan's choices, as applicableEncounters reads them.
export const planClient = (client, plan) => ({ ...client, _encounter_order: plan?.encounter_order, _included_encounters: plan?.included_encounters });
export function clientSequence(defs, client, plan) {
  const c = planClient(client, plan);
  const base = usesPerseaJourney(client) || hasEncounterOverride(c)
    ? applicableEncounters(defs, c)
    : (defs || []).filter((d) => !d.premium_only);
  return orderDefs(base, plan?.encounter_order);
}

// Where she is: index into her sequence + that encounter (null = all done).
export function positionOf(sequence, completedCount, plan) {
  if (plan?.current_encounter) {
    const i = sequence.findIndex((d) => d.number === plan.current_encounter);
    if (i >= 0) return { index: i, def: sequence[i], overridden: true };
  }
  const i = Math.min(completedCount, sequence.length);
  return { index: i, def: sequence[i] || null, overridden: false };
}

// Completed individual meetings per client — one query for many students.
export async function loadCompletedCounts(clientIds) {
  const out = new Map(clientIds.map((id) => [id, 0]));
  if (!clientIds.length) return out;
  const { data } = await supabase.from('agenda_items').select('related_student_id')
    .eq('type', 'individual_meeting').eq('status', 'completed').in('related_student_id', clientIds);
  (data || []).forEach((r) => out.set(r.related_student_id, (out.get(r.related_student_id) || 0) + 1));
  return out;
}
// Next upcoming individual meeting per client.
export async function loadUpcomingMeetings(clientIds) {
  const out = new Map();
  if (!clientIds.length) return out;
  const { data } = await supabase.from('agenda_items').select('related_student_id, item_date, title')
    .eq('type', 'individual_meeting').eq('status', 'upcoming').in('related_student_id', clientIds)
    .gte('item_date', new Date(Date.now() - 6 * 3600e3).toISOString()).order('item_date');
  (data || []).forEach((r) => { if (!out.has(r.related_student_id)) out.set(r.related_student_id, r); });
  return out;
}

// --- Homework & deliverables -------------------------------------------
// activityStatus: Map slug → activity from loadProgramState (only the
// activities included in HER program and not skipped). Without it, every
// mapped activity is listed with no status (the reference view).
export function activityStatusFromProgramState(state) {
  const m = new Map();
  (state?.phases || []).forEach((ph) => (ph.includedActivities || []).forEach((a) => m.set(a.slug, a)));
  (state?.floatingActivities || []).forEach((a) => m.set(a.slug, a)); // e.g. Retrospectiva, only where assigned
  return m;
}
export function homeworkFor(number, refs, activityStatus = null) {
  const slugs = refs.homeworkByNumber.get(number) || [];
  return slugs
    .filter((slug) => !activityStatus || activityStatus.has(slug))
    .map((slug) => {
      const def = refs.activityBySlug.get(slug) || { slug, title: slug };
      const st = activityStatus?.get(slug);
      return {
        slug, title: def.title, description: def.description, route: def.route,
        status: st?.status || null, statusLabel: st?.statusLabel || null, badgeClass: st?.badgeClass || 'badge-locked',
        completed: !!st?.completed,
      };
    });
}
export function teamDeliverablesFor(number, refs) {
  const material = ENCOUNTER_MATERIALS[number];
  if (refs.releasedByNumber?.has(number)) {
    return { prep: refs.prepByNumber.get(number) || [], released: refs.releasedByNumber.get(number) };
  }
  return {
    prep: refs.prepByNumber.get(number) || [],
    // E3's materials are the Projeto de Imagem guides Nay chooses per
    // student (default listed here); E4 adds the Ensaio Fotográfico.
    released: number === 3 ? E3_DEFAULT.map((s) => GUIDE_LABELS[s])
      : number === 4 ? [material.label, GUIDE_LABELS[ENSAIO_SLUG]]
      : material ? [material.label] : [],
  };
}
export function homeworkProgress(list) {
  return { done: list.filter((h) => h.completed).length, total: list.length };
}

// --- Rendering ---------------------------------------------------------
// The detail for one encounter. audience: 'admin' | 'assistant' | 'client'.
// The student sees her homework and what she receives; the team also sees
// what must be ready on their side.
export function encounterDetailHtml({ def, homework, deliverables, audience = 'admin', activityHref = null, positionLabel = '', focus = null, bring = [], custom = false }) {
  const isClient = audience === 'client';
  const hwDone = homework.filter((h) => h.completed).length;
  const hwRows = homework.length ? homework.map((h) => {
    const href = activityHref ? activityHref(h) : null;
    const mark = h.status == null ? '•' : h.completed ? '✓' : '○';
    return `
      <li class="flex items-start justify-between gap-3 py-2 border-b border-white/5 last:border-0">
        <div class="flex items-start gap-2 min-w-0">
          <span style="color:${h.completed ? '#8fae8b' : 'var(--muted)'};width:14px;flex:none;">${mark}</span>
          <div class="min-w-0">
            <p class="text-sm">${href ? `<a href="${href}" style="color:var(--cream);text-decoration:underline;text-underline-offset:3px;">${esc(h.title)}</a>` : esc(h.title)}</p>
            ${h.description && isClient ? `<p class="text-xs text-white/30">${esc(h.description)}</p>` : ''}
          </div>
        </div>
        ${h.statusLabel ? `<span class="badge ${h.badgeClass}" style="flex:none;">${esc(h.statusLabel)}</span>` : ''}
      </li>`;
  }).join('') : '';
  // Color = who acts: blue = the student does it, gold = Nay/team
  // prepares it, green = what the student receives. Same colors everywhere.
  const section = (title, note, inner, tone, who) => `
    <div class="enc-sec enc-sec-${tone} mb-4">
      <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
        <p class="enc-sec-title">${title}</p>
        ${who ? `<span class="enc-sec-who">${who}</span>` : ''}
      </div>
      ${note ? `<p class="text-xs mb-2" style="color:var(--muted);">${note}</p>` : ''}
      ${inner}
    </div>`;
  const list = (items) => `<ul>${items.map((t) => `<li class="text-sm py-1.5 border-b border-white/5 last:border-0 flex gap-2"><span style="color:var(--muted);">•</span><span>${esc(t)}</span></li>`).join('')}</ul>`;
  return `
    <div>
      <div class="flex items-center gap-2 flex-wrap mb-2">
        <span class="badge" style="background:var(--terracotta);color:#16100a;border-color:var(--terracotta);font-weight:700;">E${def.number}</span>
        <p class="font-serif text-lg">${esc(def.name)}</p>
        ${def.premium_only ? '<span class="premium-badge" style="font-size:10px;">Premium</span>' : ''}
        ${positionLabel ? `<span class="text-xs" style="color:var(--gold);">${esc(positionLabel)}</span>` : ''}
        ${!isClient && def.led_by_role === 'assistant' ? '<span class="badge badge-progress" style="font-size:10px;">Conduzido pela assistente</span>' : ''}
      </div>
      ${!isClient && custom ? '<p class="text-xs mb-2" style="color:var(--gold);">✎ Personalizado para esta cliente</p>' : ''}
      <p class="text-sm text-white/50 mb-5" style="white-space:pre-line;">${esc(focus ?? def.purpose)}</p>
      ${section(
        isClient ? 'Sua lição de casa — conclua antes deste encontro' : 'Lição de casa — antes do encontro',
        homework.length ? (homework[0].status == null ? 'Atividades do app a concluir antes deste encontro.' : `${hwDone} de ${homework.length} concluída${homework.length === 1 ? '' : 's'}. Não bloqueia o encontro, mas é importante chegar com tudo feito.`) : '',
        (homework.length ? `<ul>${hwRows}</ul>` : '') + (bring.length ? list(bring) : '') || `<p class="text-sm" style="color:var(--muted);">${isClient ? 'Nenhuma atividade obrigatória antes deste encontro. É só comparecer!' : 'Sem atividade do app antes deste encontro.'}</p>`,
        'student', isClient ? 'Você faz' : 'Cliente faz',
      )}
      ${!isClient ? section(
        'Entregas da Nay e da equipe — prontas antes do encontro',
        '',
        deliverables.prep.length ? list(deliverables.prep) : '<p class="text-sm" style="color:var(--muted);">Nada específico a preparar.</p>',
        'team', 'Nay e equipe fazem',
      ) : ''}
      ${deliverables.released.length ? section(
        isClient ? 'O que você recebe neste encontro' : 'Liberado no app neste encontro',
        '',
        list(deliverables.released),
        'release', isClient ? 'Você recebe' : 'Cliente recebe',
      ) : ''}
    </div>`;
}

// One student's horizontal track (her own order). nodes: [{def, state,
// hw:{done,total}}], state ∈ done|current|upcoming.
export function studentTrackHtml(nodes, { title = 'Linha dos encontros', subtitle = '', student = false, refs = null } = {}) {
  if (!nodes.length) return '';
  const cur = nodes.findIndex((n) => n.state === 'current');
  const fill = nodes.length > 1 ? (Math.max(0, cur === -1 ? nodes.length - 1 : cur) / (nodes.length - 1)) * 88 : 0;
  return `
    <div class="phase-tracker-card mb-6 enc-track-card">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <span class="phase-tier-label">${esc(title)}</span>
        ${subtitle ? `<span class="text-xs" style="color:var(--muted);">${subtitle}</span>` : ''}
      </div>
      <div class="phase-tracker">
        <div class="phase-line"></div>
        <div class="phase-line-fill" style="width:${fill}%;"></div>
        ${nodes.map((n) => {
          const cls = n.state === 'done' ? 'phase-done' : n.state === 'current' ? 'phase-current' : 'phase-locked';
          const hw = n.hw && n.hw.total ? `<span class="enc-hw ${n.hw.done === n.hw.total ? 'enc-hw-done' : ''}">${n.hw.done}/${n.hw.total} lição</span>` : '';
          return `
            <button type="button" data-encounter-open="${n.def.number}" class="phase-node ${cls}" style="cursor:pointer;">
              <div class="phase-dot" style="${n.state === 'upcoming' ? 'opacity:.8;' : ''}">${n.state === 'done' ? '&#10003;' : student ? nodes.indexOf(n) + 1 : `E${n.def.number}`}</div>
              <div class="phase-label">${student ? esc(studentEncounterLabel(nodes.indexOf(n) + 1, n.def.number, refs)) : esc(n.def.name)}${hw ? `<br/>${hw}` : ''}</div>
            </button>`;
        }).join('')}
      </div>
      <p class="text-xs text-white/30 mt-3">Toque em um encontro para ver a lição de casa e as entregas.</p>
    </div>`;
}

// --- Student-facing names ---------------------------------------------
// Nay arranges each student's encounters her own way, so the student sees
// them only as "Encontro 1, 2, 3…" in HER order — never E-numbers or names.
// studentTitler(nodes) rewrites a meeting title such as "E3 — Imagem e
// Estratégia" to "Encontro 2" when E3 is her second encounter.
export function studentTitler(nodes, refs = null) {
  const pos = new Map((nodes || []).map((n, i) => [n.def.number, i + 1]));
  return (title) => {
    const t = String(title || '');
    const m = t.match(/^\s*E(\d+)\b(\s*[—–-][^·|]*)?/i);
    if (!m) return t;
    const p = pos.get(Number(m[1]));
    return t.replace(m[0], p ? studentEncounterLabel(p, Number(m[1]), refs) : 'Encontro').trim();
  };
}

// --- The student's own timeline (client app) ---------------------------
// Same data the team sees for this student: her encounters in her order,
// where she is now and, under EACH encounter, the homework to finish
// before it (a checklist, never a lock) and what she receives there.
// Used on her home (program.js) and on Encontros (encontros.js).
export async function loadStudentTimeline(clientId, client, { programState = null, completedCount = null } = {}) {
  // Persea, and Ascensão da Marca (its encounters are chosen per student).
  if (!usesPerseaJourney(client) && client?.program_slug !== 'ascensao-marca') return null;
  try {
    const { loadProgramState } = await import('./program-model.js');
    const [baseRefs, plan, state, counts] = await Promise.all([
      loadEncounterRefs(), loadPlan(clientId),
      programState ? Promise.resolve(programState) : loadProgramState(clientId, client),
      completedCount == null ? loadCompletedCounts([clientId]) : Promise.resolve(null),
    ]);
    const refs = withPlan(baseRefs, plan);
    const seq = clientSequence(refs.defs, client, plan);
    const done = completedCount == null ? (counts.get(clientId) || 0) : completedCount;
    const pos = positionOf(seq, done, plan);
    const activityStatus = activityStatusFromProgramState(state);
    const nodes = seq.map((def, i) => {
      const homework = homeworkFor(def.number, refs, activityStatus);
      return { def, state: i < pos.index ? 'done' : i === pos.index ? 'current' : 'upcoming', homework, hw: homeworkProgress(homework) };
    });
    return { refs, activityStatus, nodes, pos };
  } catch {
    return null; // the rest of the page still renders
  }
}

const STATE_LABEL = { done: 'Concluído', current: 'Seu próximo encontro', upcoming: 'Mais adiante' };
// extra (optional, from the Encontros page): { meeting, released, more,
// flags } — HTML for her meeting(s) of this encounter (date, link,
// recording + transcription), the materials with their real links, and the
// extra material Nay shared; flags = short markers for the summary line.
function timelineItemHtml(n, refs, extra = null, pos = null) {
  const released = teamDeliverablesFor(n.def.number, refs).released;
  const focus = refs.focusByNumber?.get(n.def.number) || '';
  const bring = encounterBring(n.def.number, refs);
  const pending = n.homework.filter((h) => !h.completed).length;
  const hwHtml = n.homework.length
    ? `<ul class="mt-2">${n.homework.map((h) => `
        <li class="flex items-center justify-between gap-3 py-1.5 border-b border-white/5 last:border-0">
          <a href="${esc(h.route || '#')}" class="text-sm min-w-0" style="color:${h.completed ? 'var(--muted)' : 'var(--cream)'};${h.completed ? 'text-decoration:line-through;' : 'text-decoration:underline;text-underline-offset:3px;'}">${h.completed ? '✓' : '○'} ${esc(h.title)}</a>
          ${h.statusLabel ? `<span class="badge ${h.badgeClass}" style="flex:none;">${esc(h.statusLabel)}</span>` : ''}
        </li>`).join('')}</ul>`
    : bring.length ? '' : '<p class="text-xs mt-1" style="color:var(--muted);">Nenhuma atividade antes deste encontro. É só comparecer!</p>';
  const bringHtml = bring.length ? `<ul class="mt-2">${bring.map((t) => `<li class="text-sm py-1.5 border-b border-white/5 last:border-0">• ${esc(t)}</li>`).join('')}</ul>` : '';
  const summary = n.homework.length
    ? (pending ? `Lição de casa: ${n.homework.length - pending}/${n.homework.length}` : '✓ Lição de casa concluída')
    : 'Sem lição de casa';
  const isCurrent = n.state === 'current';
  const sec = (tone, title, who, inner) => `<div class="enc-sec enc-sec-${tone} mt-3"><div class="flex items-center justify-between gap-2 flex-wrap"><p class="enc-sec-title">${title}</p><span class="enc-sec-who">${who}</span></div>${inner}</div>`;
  const releasedInner = extra?.released || (released.length ? `<p class="text-sm mt-1">${released.map(esc).join(' · ')}</p>` : '');
  return `
    <details class="enc-tl-item enc-tl-${n.state}" ${isCurrent ? 'open' : ''}>
      <summary class="flex items-center justify-between gap-3 flex-wrap" style="cursor:pointer;list-style:none;">
        <div class="flex items-center gap-2 min-w-0">
          <span class="enc-tl-dot">${n.state === 'done' ? '✓' : pos}</span>
          <div class="min-w-0">
            <p class="text-sm font-medium">${esc(studentEncounterLabel(pos, n.def.number, refs))}</p>
            <p class="text-xs" style="color:${isCurrent ? 'var(--gold)' : 'var(--muted)'};">${STATE_LABEL[n.state]} · ${summary}${extra?.flags?.length ? ` · ${extra.flags.join(' · ')}` : ''}</p>
          </div>
        </div>
        ${n.def.premium_only ? '<span class="premium-badge" style="font-size:10px;">Premium</span>' : ''}
      </summary>
      <div class="enc-tl-body">
        ${focus ? sec('team', 'O que vamos trabalhar', 'Com a Nay', `<p class="text-sm mt-1" style="white-space:pre-line;">${esc(focus)}</p>`) : ''}
        ${extra?.meeting ? sec('team', 'Seu encontro', 'Com a Nay', extra.meeting) : ''}
        ${extra?.more ? sec('release', 'Combinados do encontro', 'Da Nay para você', extra.more) : ''}
        ${sec('student', n.homework.length ? `Atividades — ${n.homework.length - pending} de ${n.homework.length} concluída${n.homework.length === 1 ? '' : 's'}` : 'Atividades', 'Você faz', hwHtml + bringHtml)}
        ${releasedInner ? sec('release', 'Suas entregas deste encontro', 'Você recebe', releasedInner) : ''}
      </div>
    </details>`;
}

// Strip + "before your next encounter" + the full list, one per encounter.
export function studentTimelineHtml(track, { title = 'Sua linha de encontros', extras = null, paper = false } = {}) {
  if (!track?.nodes.length) return '';
  const cur = track.nodes.find((n) => n.state === 'current');
  const curPos = cur ? track.nodes.indexOf(cur) + 1 : null;
  const pending = cur ? cur.homework.filter((h) => !h.completed) : [];
  const nextNote = !cur ? '<p class="text-sm" style="color:#8fae8b;">✓ Todos os encontros concluídos.</p>'
    : !cur.homework.length ? `<p class="text-sm text-white/60">Nada a concluir antes do Encontro ${curPos}. É só comparecer!</p>`
    : pending.length ? `<p class="text-sm text-white/60">Para o <b>Encontro ${curPos}</b>, falta concluir: ${pending.map((h) => `<a href="${esc(h.route || '#')}" style="color:var(--cream);text-decoration:underline;text-underline-offset:3px;">${esc(h.title)}</a>`).join(', ')}.</p>`
    : `<p class="text-sm" style="color:#8fae8b;">✓ Lição de casa do Encontro ${curPos} concluída. Tudo pronto para o encontro!</p>`;
  if (paper) {
    // Redesigned student pages: just the encounter list, on a cream panel.
    return `
    <section class="os-paper os-enc-paper enc-timeline">
      <h2 class="os-paper-title os-serif">Seus encontros</h2>
      <p class="os-paper-sub">Atividades, entregas, combinados e gravações de cada encontro.</p>
      <div class="os-enc-next">${nextNote}</div>
      <div class="enc-tl-list">${track.nodes.map((n, i) => timelineItemHtml(n, track.refs, extras?.get(n.def.number), i + 1)).join('')}</div>
    </section>`;
  }
  return `
    ${studentTrackHtml(track.nodes.map(({ def, state, hw }) => ({ def, state, hw })), { title, student: true, refs: track.refs, subtitle: cur ? `Agora: Encontro ${curPos} de ${track.nodes.length}` : 'Todos os encontros concluídos' })}
    <div class="card mb-6 enc-timeline">
      <p class="text-xs uppercase mb-2" style="color:var(--gold);letter-spacing:.1em;">Antes do seu próximo encontro</p>
      ${nextNote}
      <p class="text-xs uppercase mt-6 mb-2" style="color:var(--muted);letter-spacing:.1em;">Seus encontros — atividades, entregas, materiais e gravações</p>
      <div class="enc-tl-list">${track.nodes.map((n, i) => timelineItemHtml(n, track.refs, extras?.get(n.def.number), i + 1)).join('')}</div>
    </div>`;
}

// Tapping a node of the strip opens that encounter in the list below.
export function wireStudentTimeline(root) {
  root.querySelectorAll('[data-encounter-open]').forEach((btn) => btn.addEventListener('click', () => {
    const items = [...root.querySelectorAll('.enc-tl-item')];
    const idx = [...root.querySelectorAll('[data-encounter-open]')].indexOf(btn);
    const item = items[idx];
    if (!item) return;
    item.open = true;
    item.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
}
