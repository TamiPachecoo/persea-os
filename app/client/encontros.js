// Seus Encontros — every meeting/class scheduled with this client, upcoming
// and past. Production Data Migration — Batch 1: this page is fully
// converted off MockDB onto real Supabase tables (see
// shared/client-context.js's PRODUCTION_READY_PAGES). Real tables used:
// agenda_items (the meetings themselves, related_student_id = this client),
// meeting_recordings + google_meet_drive_artifacts (recording/transcript,
// both already RLS-scoped to her own client_id), meeting_requests
// (free-form "Precisa tirar uma dúvida?"), encounter_requests +
// encounter_request_proposed_times (the structured E1-E8 time-picking
// flow). AGENDA_TYPE_LABEL/AGENDA_STATUS_LABEL below are static
// presentation-only dictionaries (identical in demo and production, not
// per-client data) — kept as plain JS constants rather than an extra
// round-trip; encounter_defs is queried for the labels that do vary
// (name/purpose) instead of duplicating that content.
import { AGENDA_TYPE_LABEL, AGENDA_STATUS_LABEL } from '../shared/mock-db.js';
import { getCurrentClientContext } from '../shared/client-context.js';
import { supabase } from '../shared/supabase-client.js';
import { sessionKeyFor } from '../shared/drive-artifacts-model.js';
import { renderShell, card, formatDateTime, formatDate, toast, initClientSwitcher, isValidHttpUrl, externalLinkAttrs, renderClientRecordingBlock, openModal } from '../shared/ui.js';
import { ENCOUNTER_MATERIALS, encounterNumber, loadEncounterMaterials } from '../shared/encounter-materials.js';
import { applicableEncounters } from '../shared/journey-skips.js';
import { GUIDE_LABELS, ENSAIO_SLUG, e3Slugs, guideLabel, guideLinks } from '../shared/image-guides.js';
import { loadProgramState } from '../shared/program-model.js';
import {
  loadStudentTimeline, studentTimelineHtml, wireStudentTimeline, studentTitler, studentEncounterLabel,
} from '../shared/encounter-journey.js';

// Sua linha de encontros: shared with her home page (program.js) — see
// loadStudentTimeline / studentTimelineHtml in shared/encounter-journey.js.
async function loadStudentTrack(items) {
  const completedCount = items.filter((it) => it.type === 'individual_meeting' && it.status === 'completed').length;
  return loadStudentTimeline(clientId, __clientCtx.client, { completedCount });
}
// Student-facing title: "E3 — Imagem…" → "Encontro 2" in HER order.
let tt = (t) => t;
const studentTrackSection = (track, extras) => studentTimelineHtml(track, { extras, paper: true });
import { icon } from '../shared/icons.js';
const fmtDayShort = (iso) => { const d = new Date(iso); return `${d.getDate()} ${d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}. ${d.getFullYear()}`; };
const fmtHourShort = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
// Summary strip + cream journey track (Nov 2026 redesign).
function encStripHtml(track, items, upcoming) {
  const held = track ? track.nodes.filter((n) => n.state === 'done').length : items.filter((it) => it.type === 'individual_meeting' && it.status === 'completed').length;
  const total = track ? track.nodes.length : 0;
  const pct = total ? Math.round((held / total) * 100) : 0;
  const groups = items.filter((it) => it.type === 'group_meeting' && it.status === 'completed').length;
  const next = upcoming[0];
  const r = 34; const c = 2 * Math.PI * r;
  return `
    <section class="os-cstats">
      <div class="os-cstat"><div class="os-ring"><svg width="84" height="84" viewBox="0 0 84 84"><circle cx="42" cy="42" r="${r}" stroke="rgba(255,236,210,.1)" stroke-width="7" fill="none"/><circle cx="42" cy="42" r="${r}" stroke="#e2b677" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}" transform="rotate(-90 42 42)"/></svg><span>${total ? `${held}/${total}` : held}</span></div>
        <div class="min-w-0"><p class="os-cstat-h">Encontros individuais</p><p class="os-cstat-sub">${total ? `${held} de ${total} realizados` : `${held} realizado${held === 1 ? '' : 's'}`}</p></div></div>
      <div class="os-cstat">${icon('calendar', 34)}<div class="min-w-0"><p class="os-cstat-sub">Próximo encontro</p>${next
        ? `<p class="os-cstat-h">${escText(tt(next.title))}</p><p class="os-cstat-gold">${fmtDayShort(next.item_date)} • ${fmtHourShort(next.item_date)}${isValidHttpUrl(next.online_link) ? ` • <a ${externalLinkAttrs(next.online_link)} style="color:inherit;text-decoration:underline;">Entrar</a>` : ''}</p>`
        : '<p class="os-cstat-h">Ainda não agendado</p><p class="os-cstat-sub">A Nay avisa assim que marcar.</p>'}</div></div>
      <div class="os-cstat">${icon('users', 32)}<div class="min-w-0"><p class="os-cstat-h">Encontros em grupo</p><p class="os-cstat-sub">${groups} realizado${groups === 1 ? '' : 's'} · ilimitados no programa</p></div></div>
    </section>`;
}
function encTrackHtml(track, items) {
  if (!track?.nodes.length) return '';
  const dateFor = (n) => {
    const m = items.filter((it) => it.type === 'individual_meeting' && it.status !== 'cancelled' && encounterNumber(it.title) === n.def.number).sort((a, b) => new Date(b.item_date) - new Date(a.item_date))[0];
    return m && (n.state === 'done' || m.status === 'upcoming') ? fmtDayShort(m.item_date) : '';
  };
  return `
    <section class="os-paper os-ctrack">
      <h2 class="os-paper-title os-serif">Sua jornada na PERSEA</h2>
      <div class="os-ctrack-row">
        ${track.nodes.map((n, i) => `
          <button type="button" data-encounter-open="${n.def.number}" class="os-cnode os-cnode-${n.state}" style="background:none;border:0;cursor:pointer;">
            <span class="os-cnode-dot">${n.state === 'done' ? icon('check', 20) : i + 1}</span>
            <span class="os-cnode-name">${escText(studentEncounterLabel(i + 1, n.def.number, track.refs))}</span>
            ${dateFor(n) ? `<span class="os-cnode-date">${dateFor(n)}</span>` : ''}
          </button>`).join('')}
      </div>
    </section>`;
}

// Under each encounter of her timeline: the meeting itself (date, link,
// recording + transcription), the deliverables with their real links and
// the extra material Nay shared on that meeting.
// Delivered Projeto de Imagem guides (the database only returns them once
// Nay delivered) with every link each one has, plus Nay's E3 choice.
async function loadGuides() {
  const [{ data }, { data: plan }] = await Promise.all([
    supabase.from('image_guides').select('*').eq('client_id', clientId).not('delivered_at', 'is', null),
    supabase.from('client_encounter_plans').select('e3_items').eq('client_id', clientId).maybeSingle(),
  ]);
  const bySlug = {};
  await Promise.all((data || []).map(async (g) => {
    let signed = null;
    if (g.file_path) {
      const { data: s } = await supabase.storage.from('client-shared-files').createSignedUrl(g.file_path, 3600);
      signed = s?.signedUrl || null;
    }
    const links = guideLinks(g, signed);
    if (links.length) bySlug[g.slug] = { row: g, label: guideLabel(g.slug, g), links };
  }));
  return { bySlug, e3: e3Slugs(plan, Object.fromEntries(Object.entries(bySlug).map(([k, v]) => [k, v.row]))) };
}
// One guide: a single link → one button named after it; several (Ensaio:
// Pinterest + Canva + PDF) → the name, then one button per link.
function guideHtml(g) {
  if (g.links.length === 1) return linkBtn(g.links[0].url, g.label);
  return `<div class="w-full mt-1"><p class="text-sm mb-1">${escText(g.label)}</p><div class="flex flex-wrap gap-2">${g.links.map((l) => linkBtn(l.url, l.label)).join('')}</div></div>`;
}
const linkBtn = (url, label, primary = false) => `<a ${externalLinkAttrs(url)} class="${primary ? 'btn-primary' : 'btn-ghost'}" style="padding:7px 14px;font-size:12px;">${escText(label)} ↗</a>`;
function buildEncounterExtras(track, items, recordingByAgendaId, driveArtifacts, guides) {
  const extras = new Map();
  if (!track) return extras;
  const now = new Date();
  track.nodes.forEach((n) => {
    const num = n.def.number;
    const meetings = items.filter((it) => it.type === 'individual_meeting' && it.status !== 'cancelled' && encounterNumber(it.title) === num)
      .sort((a, b) => new Date(a.item_date) - new Date(b.item_date));
    const flags = [];
    const meetingHtml = meetings.map((it) => {
      const shape = recordingShapeFor(it, recordingByAgendaId.get(it.id), driveArtifacts);
      const upcoming = stillOn(it, now);
      const rec = shape.recording;
      if (rec?.recordingStatus === 'disponivel' && rec.recordingUrl) flags.push('🎥 gravação');
      if (rec?.transcriptStatus === 'disponivel' && rec.transcriptUrl) flags.push('📝 transcrição');
      if (upcoming) flags.unshift(`📅 ${formatDateTime(it.item_date)}`);
      return `
        <div class="mt-2">
          <p class="text-sm">${formatDateTime(it.item_date)} <span class="badge ${AGENDA_STATUS_BADGE[it.status] || 'badge-locked'}" style="margin-left:6px;">${AGENDA_STATUS_LABEL[it.status] || it.status}</span></p>
          ${upcoming && isValidHttpUrl(it.online_link) ? `<div class="mt-2">${linkBtn(it.online_link, 'Entrar na Reunião', true)}</div>` : ''}
          ${rec ? `<div class="mt-3">${renderClientRecordingBlock(shape)}</div>` : ''}
        </div>`;
    }).join('');
    // Deliverables: real links once Nay releases them; before that, the name.
    const def = ENCOUNTER_MATERIALS[num];
    const mat = def && encounterMaterials[def.key];
    let released = '';
    const later = (labels) => `<p class="text-sm mt-1">${labels.map(escText).join(' · ')} <span class="text-xs" style="color:var(--muted);">— ${labels.length > 1 ? 'liberados' : 'liberado'} aqui depois do encontro</span></p>`;
    const guideBlock = (slugs) => {
      const ready = slugs.map((sl) => guides.bySlug[sl]).filter(Boolean);
      const waiting = slugs.filter((sl) => !guides.bySlug[sl]).map((sl) => GUIDE_LABELS[sl]).filter(Boolean);
      if (ready.length) flags.push('📎 entregas');
      return `${ready.length ? `<div class="flex flex-wrap gap-2 mt-2">${ready.map(guideHtml).join('')}</div>` : ''}${waiting.length ? later(waiting) : ''}`;
    };
    if (num === 3) {
      released = guideBlock(guides.e3);
    } else if (def) {
      released = mat?.row?.delivered_at && mat.url
        ? `<div class="mt-2">${linkBtn(mat.url, `Abrir ${def.label}`, true)}</div>`
        : later([def.label]);
      if (mat?.row?.delivered_at && mat.url) flags.push('📎 entrega');
      if (num === 4) released += guideBlock([ENSAIO_SLUG]);
    }
    // Nay rewrote what she receives here (encounter_custom): her list,
    // plus any standard material links that were already released.
    const customReleased = track.refs.releasedByNumber?.get(num);
    if (customReleased) {
      const links = released.match(/<a [^>]*>.*?<\/a>/g) || [];
      released = `${customReleased.length ? `<ul class="mt-1">${customReleased.map((t) => `<li class="text-sm py-1">• ${escText(t)}</li>`).join('')}</ul>` : ''}${links.length ? `<div class="flex flex-wrap gap-2 mt-2">${links.join('')}</div>` : ''}`;
    }
    const more = meetings.map((it) => sharedNotesBlock(it, { bare: true })).join('');
    if (more) flags.push('✦ combinados');
    extras.set(num, { meeting: meetingHtml, released, more, flags });
  });
  return extras;
}
const wireStudentTrack = (root, track) => { if (track) wireStudentTimeline(root); };

const AGENDA_TYPE_ICON = {
  class: '🎓', individual_meeting: '👤', checkpoint: '☎️', group_meeting: '👥', online_event: '🌐', photo_review: '📸',
};
// A booked meeting stays joinable (link visible, listed as "próximo") until
// 30 minutes after it should end, so a student who opens the app at the
// start time, or a little late, still finds the "Entrar" button (Dez 2026:
// it vanished at the exact start time).
const stillOn = (it, now = new Date()) => it.status === 'upcoming'
  && new Date(it.item_date).getTime() + ((Number(it.duration_minutes) || 90) + 30) * 60e3 >= now.getTime();
const AGENDA_STATUS_BADGE = { upcoming: 'badge-progress', completed: 'badge-completed', rescheduled: 'badge-locked', cancelled: 'badge-locked' };
const MEETING_STATUS_LABEL = {
  pending: ['Aguardando triagem', 'badge-locked'],
  assigned: ['Reunião agendada', 'badge-progress'],
  done: ['Concluída', 'badge-completed'],
};
// Only meeting-like types belong here — admin_task/deadline are Nay's
// internal operational items, never meant for the client to see.
const MEETING_TYPES = new Set(['class', 'individual_meeting', 'checkpoint', 'group_meeting', 'online_event', 'photo_review']);


const __clientCtx = await getCurrentClientContext('../login.html', { page: 'encontros' });
if (!__clientCtx) throw new Error('not authorized');
const clientId = __clientCtx.clientId;
const isAscensaoMarca = __clientCtx.client?.program_slug === 'ascensao-marca';
document.body.innerHTML = renderShell({ role: 'client', program: __clientCtx?.client?.program_slug, active: 'encontros.html', title: 'Encontros' });
initClientSwitcher();
const content = document.getElementById('app-content');

// planned: the E1-E8 encounters her program includes (encounter_defs filtered
// by tier and skipped phases), so the count reads "1 de 4" for Essencial even
// before E3/E4 are booked, with the ones still to schedule listed by name.
function usageSummary(items, planned) {
  const encounters = items.filter((it) => it.type === 'individual_meeting');
  const checkpoints = items.filter((it) => it.type === 'checkpoint');
  const groupMeetings = items.filter((it) => it.type === 'group_meeting');
  if (!encounters.length && !checkpoints.length && !groupMeetings.length && !planned.length) return '';
  const booked = new Set(encounters.filter((it) => !['cancelled', 'rescheduled'].includes(it.status)).map((it) => encounterNumber(it.title)).filter(Boolean));
  const toSchedule = planned.filter((d) => !booked.has(d.number));
  const total = Math.max(planned.length, encounters.filter((it) => !['cancelled', 'rescheduled'].includes(it.status)).length);
  const completed = (arr) => arr.filter((it) => it.status === 'completed').length;
  const upcomingCount = checkpoints.filter((it) => it.status === 'upcoming').length;
  return card(`
    <p class="text-sm text-white/50 mb-4">Seus Encontros na Jornada</p>
    <div class="grid sm:grid-cols-3 gap-6">
      <div>
        <p class="text-xs text-white/30 mb-1">Encontros Individuais</p>
        <p class="text-2xl font-serif">${completed(encounters)} <span class="text-sm text-white/30">de ${total}</span></p>
        ${toSchedule.length ? `<p class="text-xs mt-1" style="color:var(--muted);">Faltam agendar: ${toSchedule.length} encontro${toSchedule.length === 1 ? '' : 's'}</p>` : ''}
      </div>
      ${checkpoints.length ? `
        <div>
          <p class="text-xs text-white/30 mb-1">Check-ins (30min)</p>
          <p class="text-2xl font-serif">${completed(checkpoints)} <span class="text-sm text-white/30">de ${checkpoints.length}</span></p>
          ${upcomingCount ? `<p class="text-xs mt-1" style="color:var(--gold);">${upcomingCount} agendado${upcomingCount === 1 ? '' : 's'}</p>` : ''}
        </div>
      ` : ''}
      <div>
        <p class="text-xs text-white/30 mb-1">Encontros em Grupo</p>
        <p class="text-2xl font-serif">${completed(groupMeetings)} <span class="text-sm text-white/30">realizados</span></p>
        <p class="text-xs text-white/20 mt-1">Ilimitados durante o programa</p>
      </div>
    </div>
  `, 'mb-8');
}

function recordingShapeFor(it, recordingRow, driveArtifacts) {
  // renderClientRecordingBlock expects {recording, lifecycleStatus}. A
  // completed meeting with either a real meeting_recordings row (Meet
  // auto-sync) or a manually-linked google_meet_drive_artifacts file
  // counts as having a recording; anything else shows the calm
  // "sem gravação" / "sendo preparada" copy that function already has.
  const lifecycleStatus = it.status === 'completed' ? 'finalizada' : 'em_andamento';
  if (recordingRow) {
    return {
      lifecycleStatus,
      recording: {
        recordingStatus: recordingRow.recording_status,
        transcriptStatus: recordingRow.transcript_status,
        recordingUrl: recordingRow.recording_url,
        transcriptUrl: recordingRow.transcript_url,
      },
    };
  }
  const linked = driveArtifacts.filter((a) => a.agenda_item_id === it.id);
  const video = linked.find((a) => a.artifact_type === 'recording');
  const doc = linked.find((a) => a.artifact_type === 'transcript');
  if (video || doc) {
    // A file staff attached to this meeting means it already happened —
    // show it even if nobody flipped the meeting's status to "completed".
    return {
      lifecycleStatus: 'finalizada',
      recording: {
        recordingStatus: video ? 'disponivel' : 'sem_gravacao',
        transcriptStatus: doc ? 'disponivel' : 'nao_disponivel',
        recordingUrl: video?.web_view_link,
        transcriptUrl: doc?.web_view_link,
      },
    };
  }
  return { lifecycleStatus, recording: lifecycleStatus === 'finalizada' ? { recordingStatus: 'sem_gravacao' } : null };
}

// "Combinados do encontro": notes and links Nay shared about this meeting
// (written in her client workspace, agenda_items.shared_notes/shared_links).
const escText = (v) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
// Photos/documents Nay shared (private bucket client-shared-files, read via
// short-lived signed links made in render()).
let sharedFileUrls = {};
const isImageFile = (f) => /^image\//.test(f.type || '') || /\.(jpe?g|png|webp|gif|heic)$/i.test(f.name || '');
function sharedFilesBlock(files) {
  if (!files.length) return '';
  return `<div class="flex flex-wrap gap-3 mt-3">${files.map((f) => {
    const url = sharedFileUrls[f.path];
    if (!url) return '';
    return isImageFile(f)
      ? `<a ${externalLinkAttrs(url)} title="${escText(f.name)}" style="display:block;width:110px;height:110px;border-radius:6px;overflow:hidden;border:1px solid var(--line);"><img src="${url}" alt="${escText(f.name)}" style="width:100%;height:100%;object-fit:cover;"></a>`
      : `<a ${externalLinkAttrs(url)} class="btn-ghost" style="padding:7px 14px;font-size:12px;">📄 ${escText(f.name)} ↗</a>`;
  }).join('')}</div>`;
}
function sharedNotesBlock(it, { bare = false } = {}) {
  const links = (Array.isArray(it.shared_links) ? it.shared_links : []).filter((l) => isValidHttpUrl(l.url));
  const files = Array.isArray(it.shared_files) ? it.shared_files : [];
  if (!it.shared_notes && !links.length && !files.length) return '';
  if (bare) {
    return `<div class="mt-2">
      ${it.shared_notes ? `<p class="text-sm" style="white-space:pre-line;line-height:1.65;">${escText(it.shared_notes)}</p>` : ''}
      ${links.length ? `<div class="flex flex-wrap gap-2 mt-2">${links.map((l) => linkBtn(l.url, l.label || 'Abrir link')).join('')}</div>` : ''}
      ${sharedFilesBlock(files)}
    </div>`;
  }
  return `
    <div class="mt-4 pt-4" style="border-top:1px solid var(--line);">
      <p class="text-xs uppercase mb-2" style="color:var(--gold);letter-spacing:.14em;">Combinados do encontro</p>
      ${it.shared_notes ? `<p class="text-sm" style="white-space:pre-line;line-height:1.65;">${escText(it.shared_notes)}</p>` : ''}
      ${links.length ? `<div class="flex flex-wrap gap-2 mt-3">${links.map((l) => `<a ${externalLinkAttrs(l.url)} class="btn-ghost" style="padding:7px 14px;font-size:12px;">${escText(l.label || 'Abrir link')} ↗</a>`).join('')}</div>` : ''}
      ${sharedFilesBlock(files)}
    </div>`;
}

// Guia de Posicionamento (E2) / Kit Digital (E4) — only once Nay releases
// it (before that the database doesn't even return the row to her).
let encounterMaterials = {};
function materialBlock(it) {
  const def = ENCOUNTER_MATERIALS[encounterNumber(it.title)];
  const mat = def && encounterMaterials[def.key];
  if (!mat?.row?.delivered_at || !mat.url) return '';
  return `
    <div class="mt-4 pt-4" style="border-top:1px solid var(--line);">
      <p class="text-xs uppercase mb-2" style="color:var(--gold);letter-spacing:.14em;">Material do encontro</p>
      <a ${externalLinkAttrs(mat.url)} class="btn-primary inline-block" style="padding:9px 18px;font-size:12.5px;">Abrir ${def.label} ↗</a>
    </div>`;
}

// The latest meeting's agreements, first thing on the page (they used to
// sit at the very bottom of each meeting).
function latestCombinadosCard(items) {
  const now = new Date();
  const withNotes = items.filter((it) => it.status !== 'cancelled' && new Date(it.item_date) <= now && sharedNotesBlock(it, { bare: true }))
    .sort((a, b) => new Date(b.item_date) - new Date(a.item_date));
  const it = withNotes[0];
  if (!it) return '';
  return card(`
    <div class="flex items-baseline justify-between gap-2 flex-wrap mb-1">
      <p class="text-xs uppercase" style="color:var(--gold);letter-spacing:.14em;">Combinados do último encontro</p>
      <span class="text-xs" style="color:var(--muted);">${escText(tt(it.title))} · ${formatDate(it.item_date)}</span>
    </div>
    ${sharedNotesBlock(it, { bare: true })}
  `, 'mb-6');
}

function meetingCard(it, recordingByAgendaId, driveArtifacts) {
  const linkOk = it.status === 'upcoming' && isValidHttpUrl(it.online_link);
  const meetingShape = recordingShapeFor(it, recordingByAgendaId.get(it.id), driveArtifacts);
  return card(`
    <div class="flex items-start justify-between flex-wrap gap-2 mb-2">
      <div class="min-w-0">
        <p class="text-xs" style="color:var(--terracotta);">${AGENDA_TYPE_ICON[it.type] || ''} ${AGENDA_TYPE_LABEL[it.type] || it.type}</p>
        <p class="text-lg font-serif mt-1 break-words">${escText(tt(it.title))}</p>
      </div>
      <span class="badge ${AGENDA_STATUS_BADGE[it.status] || 'badge-locked'} shrink-0">${AGENDA_STATUS_LABEL[it.status] || it.status}</span>
    </div>
    <p class="text-sm text-white/40 mb-1">${formatDateTime(it.item_date)}</p>
    ${it.topic ? `<p class="text-sm text-white/50 mb-4 max-w-xl break-words">${it.topic}</p>` : '<div class="mb-4"></div>'}
    ${linkOk ? `<a ${externalLinkAttrs(it.online_link)} class="btn-primary inline-block" style="padding:9px 18px;font-size:12.5px;">Entrar na Reunião ↗</a>` : ''}
    ${sharedNotesBlock(it)}
    ${meetingShape.recording ? `<div class="mt-4 pt-4" style="border-top:1px solid var(--line);">${renderClientRecordingBlock(meetingShape)}</div>` : ''}
    ${materialBlock(it)}
  `, 'mb-5');
}

// Recordings Nay linked to her without filing them on a specific meeting —
// one card per Meet session (recording + transcript share a name prefix).
// Her Drive folder with every recording/transcript (linked once by the team).
function recordingsFolderCard() {
  const url = __clientCtx.client?.recordings_folder_url;
  if (!url || !isValidHttpUrl(url)) return '';
  return card(`
    <div class="flex items-center justify-between gap-3 flex-wrap">
      <div>
        <p class="text-sm" style="color:var(--gold);">Suas gravações e transcrições</p>
        <p class="text-xs mt-1" style="color:var(--muted);">Todas as gravações dos seus encontros ficam nesta pasta.</p>
      </div>
      <a ${externalLinkAttrs(url)} class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Abrir pasta ↗</a>
    </div>
  `, 'mb-6');
}

function recordingsCard(files) {
  const sessions = new Map();
  files.forEach((a) => {
    const key = sessionKeyFor(a.name);
    if (!sessions.has(key)) sessions.set(key, { key, discoveredAt: a.discovered_at });
    const s = sessions.get(key);
    if (a.artifact_type === 'recording') s.video = a;
    if (a.artifact_type === 'transcript') s.doc = a;
  });
  const list = [...sessions.values()].filter((s) => s.video || s.doc);
  if (!list.length) return '';
  return `
    <p class="text-xs uppercase mb-4 mt-10" style="color:var(--muted); letter-spacing:.12em;">Gravações</p>
    ${list.map((s) => card(`
      <p class="text-lg font-serif mb-3 break-words">${s.key}</p>
      <div class="flex flex-wrap items-center gap-2">
        ${s.video ? `<a ${externalLinkAttrs(s.video.web_view_link)} class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Assistir gravação ↗</a>` : ''}
        ${s.doc ? `<a ${externalLinkAttrs(s.doc.web_view_link)} class="btn-ghost">Abrir transcrição ↗</a>` : ''}
      </div>
    `, 'mb-5')).join('')}
  `;
}

async function loadMeetingRequests() {
  const { data } = await supabase.from('meeting_requests').select('*').eq('client_id', clientId).order('created_at', { ascending: false });
  return data || [];
}

// "Solicitar encontro" (Dez 2026). Two paths:
//  - Checkpoint rápido (30 min): counts against the checkpoints in her
//    contract (clients.checkpoints_included; used = her checkpoint meetings).
//  - Encontro mais longo: technically one of her encounters, so she explains
//    what is going on and Nay decides (adapt an encounter, or suggest another
//    way); Nay's answer shows here.
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A link can open the request directly (Dez 2026), e.g. the "Convite para
// agendar" message Nay sends: encontros.html?solicitar=agendar (her next
// encounter: just the best days/times), =encontro or =checkpoint. A query
// parameter, not a #hash, because the login page keeps it (?next=).
const SOLICITAR = new URLSearchParams(location.search).get('solicitar');
let requestKind = { agendar: 'schedule', encontro: 'encounter', checkpoint: 'checkpoint' }[SOLICITAR] || null; // null | 'schedule' | 'checkpoint' | 'encounter'
const REQ_STATUS = { pending: ['Recebido · em análise', 'badge-locked'], assigned: ['Agendado', 'badge-progress'], done: ['Respondido', 'badge-completed'] };
const REQ_KIND = { checkpoint: '☎️ Checkpoint rápido', encounter: '👤 Encontro mais longo', other: 'Pedido' };

async function loadCheckpointBalance() {
  const { count } = await supabase.from('agenda_items').select('id', { count: 'exact', head: true })
    .eq('related_student_id', clientId).eq('type', 'checkpoint').in('status', ['upcoming', 'completed']);
  const included = __clientCtx.client?.checkpoints_included;
  const used = count || 0;
  return { included: included == null ? null : Number(included), used, left: included == null ? null : Math.max(0, Number(included) - used) };
}

async function renderMeetingRequestCard() {
  const mount = document.getElementById('meeting-request-card');
  if (!mount) return;
  const [requests, bal] = await Promise.all([loadMeetingRequests(), loadCheckpointBalance()]);
  const viewOnly = !!__clientCtx.viewAs;
  const noCheckpoints = bal.left === 0;
  const balLine = bal.included == null
    ? 'Conforme o seu contrato.'
    : `${bal.left} de ${bal.included} disponíve${bal.included === 1 ? 'l' : 'is'}`;
  const timesField = `<label class="os-req-label">Melhores dias e horários para você <span>(opcional)</span></label>
        <input id="req-times" class="field" maxlength="200" placeholder="Ex.: terças à tarde, ou quinta de manhã" />`;
  mount.innerHTML = `
    <section class="os-paper os-req" id="solicitar">
      <h2 class="os-paper-title os-serif">${requestKind === 'schedule' ? 'Vamos marcar o seu próximo encontro' : 'Precisa de um encontro?'}</h2>
      <p class="os-paper-sub">${requestKind === 'schedule' ? 'Conte quais dias e horários funcionam melhor para você. A Nay confirma o horário e o encontro aparece aqui no app.' : 'Escolha o que combina melhor com o que você precisa agora.'}</p>
      ${viewOnly ? '<p class="os-req-note">Visualização da equipe: só a aluna pode enviar pedidos.</p>' : ''}
      ${requestKind === 'schedule' ? `
        <div class="os-req-form">
          <label class="os-req-label" for="req-times">Melhores dias e horários para você</label>
          <textarea id="req-times" rows="3" class="field" maxlength="300" placeholder="Ex.: terça ou quinta à tarde, depois das 14h" ${viewOnly ? 'disabled' : ''}></textarea>
          <label class="os-req-label" for="req-text">Quer contar algo para a Nay antes do encontro? <span>(opcional)</span></label>
          <textarea id="req-text" rows="3" class="field" maxlength="2000" ${viewOnly ? 'disabled' : ''}></textarea>
          ${viewOnly ? '' : '<div class="os-req-actions"><button type="button" class="btn-primary" id="req-send">Enviar meus horários</button><button type="button" class="btn-text" id="req-cancel">Outro tipo de pedido</button></div>'}
        </div>` : ''}
      <div class="os-req-choices" ${requestKind === 'schedule' ? 'hidden' : ''}>
        <button type="button" class="os-req-choice ${requestKind === 'checkpoint' ? 'is-on' : ''}" data-req-kind="checkpoint" ${viewOnly || noCheckpoints ? 'disabled' : ''}>
          <span class="os-req-ico">☎️</span>
          <span class="os-req-t">Checkpoint rápido</span>
          <span class="os-req-d">30 minutos para tirar uma dúvida, validar algo ou destravar um ponto.</span>
          <span class="os-req-bal">${noCheckpoints ? 'Você já usou todos os seus checkpoints' : `Checkpoints: ${balLine}`}</span>
        </button>
        <button type="button" class="os-req-choice ${requestKind === 'encounter' ? 'is-on' : ''}" data-req-kind="encounter" ${viewOnly ? 'disabled' : ''}>
          <span class="os-req-ico">👤</span>
          <span class="os-req-t">Um encontro mais longo</span>
          <span class="os-req-d">Para algo que pede mais tempo. Conta como um dos seus encontros: a Nay analisa e te responde com a melhor forma de te ajudar.</span>
        </button>
      </div>
      ${requestKind === 'checkpoint' ? `
        <div class="os-req-form">
          <label class="os-req-label" for="req-text">Sobre o que você quer falar?</label>
          <textarea id="req-text" rows="3" class="field" maxlength="1500" placeholder="Em poucas palavras: a dúvida ou o ponto que você quer validar."></textarea>
          ${timesField}
          <div class="os-req-actions"><button type="button" class="btn-primary" id="req-send">Pedir checkpoint</button><button type="button" class="btn-text" id="req-cancel">Cancelar</button></div>
        </div>` : ''}
      ${requestKind === 'encounter' ? `
        <div class="os-req-form">
          <label class="os-req-label" for="req-text">Conte o que está acontecendo</label>
          <p class="os-req-help">Qual é a situação, o que você já tentou e o que você gostaria de sair sabendo. Quanto mais contexto, melhor a Nay consegue preparar a resposta.</p>
          <textarea id="req-text" rows="6" class="field" maxlength="4000"></textarea>
          ${timesField}
          <div class="os-req-actions"><button type="button" class="btn-primary" id="req-send">Enviar para a Nay</button><button type="button" class="btn-text" id="req-cancel">Cancelar</button></div>
        </div>` : ''}
      ${requests.length ? `
        <p class="os-req-label" style="margin-top:22px;">Seus pedidos</p>
        <div class="os-req-list">
          ${requests.map((r) => {
            const [label, badgeClass] = REQ_STATUS[r.status] || ['—', 'badge-locked'];
            return `
            <div class="os-req-item">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <p class="os-req-kind">${REQ_KIND[r.kind] || 'Pedido'} · ${formatDate(r.created_at)}</p>
                <span class="badge ${badgeClass}">${label}</span>
              </div>
              <p class="os-req-text">${escHtml(r.reason)}</p>
              ${r.resolution ? `<div class="os-req-answer"><b>Resposta da equipe:</b> ${escHtml(r.resolution)}</div>` : ''}
            </div>`;
          }).join('')}
        </div>` : ''}
    </section>`;

  if ((location.hash === '#solicitar' || SOLICITAR) && !renderMeetingRequestCard.scrolled) { renderMeetingRequestCard.scrolled = true; mount.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  mount.querySelectorAll('[data-req-kind]').forEach((b) => b.addEventListener('click', () => {
    requestKind = requestKind === b.dataset.reqKind ? null : b.dataset.reqKind;
    renderMeetingRequestCard().then(() => mount.querySelector('#req-text')?.focus());
  }));
  mount.querySelector('#req-cancel')?.addEventListener('click', () => { requestKind = null; renderMeetingRequestCard(); });
  mount.querySelector('#req-send')?.addEventListener('click', async (e) => {
    if (requestKind === 'schedule') {
      const times = mount.querySelector('#req-times').value.trim();
      if (times.length < 3) { toast('Conte quais dias e horários funcionam para você.', { tone: 'error' }); return; }
      const note = mount.querySelector('#req-text').value.trim();
      e.target.disabled = true;
      const { error } = await supabase.from('meeting_requests').insert({ client_id: clientId, kind: 'encounter', reason: `Quero marcar o meu próximo encontro.${note ? `\n\n${note}` : ''}`, preferred_times: times });
      if (error) { e.target.disabled = false; toast('Não foi possível enviar agora. Tente de novo.', { tone: 'error' }); return; }
      toast('Enviado! A Nay vai confirmar o horário com você.');
      requestKind = null;
      renderMeetingRequestCard();
      return;
    }
    const text = mount.querySelector('#req-text').value.trim();
    const min = requestKind === 'encounter' ? 30 : 5;
    if (text.length < min) { toast(requestKind === 'encounter' ? 'Conte um pouco mais sobre a situação, para a Nay entender o que você precisa.' : 'Escreva em poucas palavras sobre o que é.', { tone: 'error' }); return; }
    e.target.disabled = true;
    const times = mount.querySelector('#req-times')?.value.trim() || null;
    const { error } = await supabase.from('meeting_requests').insert({ client_id: clientId, kind: requestKind, reason: text, preferred_times: times });
    if (error) { e.target.disabled = false; toast('Não foi possível enviar seu pedido agora. Tente de novo.', { tone: 'error' }); return; }
    toast(requestKind === 'encounter' ? 'Enviado! A Nay vai analisar e te responder por aqui.' : 'Pedido de checkpoint enviado! A equipe vai te chamar para marcar.');
    requestKind = null;
    renderMeetingRequestCard();
  });
}

// ---- structured E1-E8 encounter-scheduling requests (encounter_requests) ----
async function loadEncounterRequests() {
  const { data: requests } = await supabase.from('encounter_requests').select('*')
    .eq('client_id', clientId).not('status', 'in', '(confirmed,cancelled)');
  if (!requests || !requests.length) return [];

  const ids = requests.map((r) => r.id);
  const [{ data: times }, { data: defs }] = await Promise.all([
    supabase.from('encounter_request_proposed_times').select('*').in('encounter_request_id', ids).order('sort_order'),
    supabase.from('encounter_defs').select('number, name').in('number', requests.map((r) => r.encounter_number)),
  ]);
  const timesByRequest = new Map();
  (times || []).forEach((t) => {
    if (!timesByRequest.has(t.encounter_request_id)) timesByRequest.set(t.encounter_request_id, []);
    timesByRequest.get(t.encounter_request_id).push(t.proposed_time);
  });
  const nameByNumber = new Map((defs || []).map((d) => [d.number, d.name]));

  return requests.map((r) => ({ ...r, proposedTimes: timesByRequest.get(r.id) || [], encounterName: nameByNumber.get(r.encounter_number) || `Encontro ${r.encounter_number}` }));
}

async function renderEncounterRequestsCardReal() {
  const requests = await loadEncounterRequests();
  if (!requests.length) return '';
  return card(`
    <p class="text-sm mb-1" style="color:var(--gold);">Solicitações de Agendamento</p>
    <div class="divide-y mt-3" style="border-color:var(--line);">
      ${requests.map((r) => {
        const label = tt(`E${r.encounter_number}`);
        if (r.status === 'awaiting_nay_confirmation') {
          return `
            <div class="py-4">
              <p class="text-sm font-medium mb-1">${label}</p>
              <p class="text-xs text-white/30">Horário escolhido: ${formatDateTime(r.selected_time)} — aguardando confirmação.</p>
            </div>
          `;
        }
        if (r.status === 'client_unavailable') {
          return `
            <div class="py-4">
              <p class="text-sm font-medium mb-1">${label}</p>
              <p class="text-xs text-white/30">Observação enviada — aguardando novas opções de horário.</p>
            </div>
          `;
        }
        return `
          <div class="py-4">
            <p class="text-sm font-medium mb-2">${label}</p>
            <div class="space-y-2 mb-3">
              ${r.proposedTimes.map((t) => `
                <label class="flex items-center gap-2 text-sm">
                  <input type="radio" name="time-${r.id}" value="${t}" />
                  ${formatDateTime(t)}
                </label>
              `).join('')}
            </div>
            <div class="flex items-center gap-3 flex-wrap mb-3">
              <button type="button" data-select-time="${r.id}" class="btn-primary" style="padding:8px 16px;font-size:12.5px;">Confirmar Horário</button>
              <button type="button" data-toggle-decline="${r.id}" class="btn-text">Nenhum horário funciona</button>
            </div>
            <div class="hidden" data-decline-form="${r.id}">
              <textarea data-decline-note="${r.id}" rows="2" class="field text-sm" placeholder="Quando você costuma estar disponível?"></textarea>
              <button type="button" data-send-decline="${r.id}" class="btn-ghost mt-2">Enviar Observação</button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `, 'mb-8');
}

function wireEncounterRequestFormsReal(root, onDone) {
  root.querySelectorAll('[data-select-time]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.selectTime;
      const picked = root.querySelector(`input[name="time-${id}"]:checked`);
      if (!picked) { toast('Escolha um horário antes de confirmar.', { tone: 'error' }); return; }
      const { error } = await supabase.from('encounter_requests').update({
        status: 'awaiting_nay_confirmation', selected_time: picked.value, responded_at: new Date().toISOString(),
      }).eq('id', id);
      if (error) { toast('Não foi possível enviar agora.', { tone: 'error' }); return; }
      toast('Horário enviado — aguardando confirmação.');
      onDone();
    });
  });
  root.querySelectorAll('[data-toggle-decline]').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelector(`[data-decline-form="${btn.dataset.toggleDecline}"]`)?.classList.toggle('hidden');
    });
  });
  root.querySelectorAll('[data-send-decline]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.sendDecline;
      const note = root.querySelector(`[data-decline-note="${id}"]`)?.value || '';
      const { error } = await supabase.from('encounter_requests').update({
        status: 'client_unavailable', client_note: note.trim(), responded_at: new Date().toISOString(),
      }).eq('id', id);
      if (error) { toast('Não foi possível enviar agora.', { tone: 'error' }); return; }
      toast('Observação enviada.');
      onDone();
    });
  });
}

async function render() {
  const { data: itemsRaw } = await supabase.from('agenda_items').select('*').eq('related_student_id', clientId).order('item_date');
  const items = (itemsRaw || []).filter((it) => MEETING_TYPES.has(it.type));
  const ids = items.map((it) => it.id);

  const usesJourney = !!__clientCtx.client?.program_slug?.startsWith('persea') || __clientCtx.client?.program_slug === 'ascensao-marca';
  const [{ data: recordingRows }, { data: driveArtifactsRaw }, { data: looseFiles }, { data: encounterDefs }] = await Promise.all([
    ids.length ? supabase.from('meeting_recordings').select('*').in('agenda_item_id', ids) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from('google_meet_drive_artifacts').select('*').in('agenda_item_id', ids).is('ignored_at', null) : Promise.resolve({ data: [] }),
    supabase.from('google_meet_drive_artifacts').select('*').eq('client_id', clientId).is('agenda_item_id', null).is('ignored_at', null).order('discovered_at', { ascending: false }),
    usesJourney ? supabase.from('encounter_defs').select('number, name, phase, premium_only').order('number') : Promise.resolve({ data: [] }),
  ]);
  const track = await loadStudentTrack(items);
  if (track) tt = studentTitler(track.nodes, track.refs);
  const encounterRequestsHtml = await renderEncounterRequestsCardReal();
  // Her encounters as Nay set them (order + which ones are included).
  const { data: myPlan } = await supabase.from('client_encounter_plans').select('encounter_order, included_encounters').eq('client_id', clientId).maybeSingle();
  const planned = applicableEncounters(encounterDefs || [], { ...__clientCtx.client, _encounter_order: myPlan?.encounter_order, _included_encounters: myPlan?.included_encounters });
  const recordingByAgendaId = new Map((recordingRows || []).map((r) => [r.agenda_item_id, r]));
  encounterMaterials = await loadEncounterMaterials(supabase, clientId);
  const sharedPaths = items.flatMap((it) => (it.shared_files || []).map((f) => f.path));
  sharedFileUrls = {};
  if (sharedPaths.length) {
    const { data: signed } = await supabase.storage.from('client-shared-files').createSignedUrls(sharedPaths, 3600);
    (signed || []).forEach((d) => { if (d.signedUrl) sharedFileUrls[d.path] = d.signedUrl; });
  }
  const driveArtifacts = driveArtifactsRaw || [];
  const guides = track ? await loadGuides() : { bySlug: {}, e3: [] };
  const extras = buildEncounterExtras(track, items, recordingByAgendaId, driveArtifacts, guides);
  // Encounter meetings already live under their encounter in the timeline;
  // "Anteriores" keeps the rest (check-ins, group meetings, unmatched).
  const inTimeline = (it) => track && it.type === 'individual_meeting' && extras.has(encounterNumber(it.title));

  const now = new Date();
  const upcoming = items.filter((it) => stillOn(it, now)).sort((a, b) => new Date(a.item_date) - new Date(b.item_date));
  const past = items.filter((it) => !stillOn(it, now) && !inTimeline(it)).sort((a, b) => new Date(b.item_date) - new Date(a.item_date));

  const nonTimelineUpcoming = upcoming.filter((it) => !inTimeline(it));
  content.innerHTML = `
    <header class="os-chero">
      <p class="os-chero-kicker">Encontros</p>
      <h1 class="os-chero-title">Seus Encontros</h1>
      <p class="os-chero-desc">Tudo o que já combinamos, o que vem a seguir e as gravações de cada encontro.</p>
    </header>
    ${encStripHtml(track, items, upcoming)}
    <div id="meeting-request-card" class="mb-8"></div>
    ${isAscensaoMarca ? card(`
      <p class="text-sm mb-2" style="color:var(--gold);">Como seus encontros são marcados</p>
      <p class="text-sm mb-2" style="color:var(--muted);">O Encontro E1 (Diagnóstico) é realizado depois que a equipe analisa o material que você preencheu.</p>
      <p class="text-sm" style="color:var(--muted);">O Encontro E3 é marcado com a equipe depois do envio das imagens solicitadas na Análise da Imagem Atual.</p>
    `, 'mb-6') : ''}
    ${encounterRequestsHtml}
    ${track ? encTrackHtml(track, items) : ''}
    ${latestCombinadosCard(items)}
    ${recordingsFolderCard()}
    ${track ? studentTrackSection(track, extras) : ''}
    ${track ? '' : usageSummary(items, planned)}
    ${track
      ? (nonTimelineUpcoming.length ? `<h2 class="os-section-h mt-8">Próximos encontros em grupo e check-ins</h2>${nonTimelineUpcoming.map((it) => meetingCard(it, recordingByAgendaId, driveArtifacts)).join('')}` : '')
      : `<p class="text-xs uppercase mb-4" style="color:var(--muted); letter-spacing:.12em;">Próximos</p>
        ${upcoming.length ? upcoming.map((it) => meetingCard(it, recordingByAgendaId, driveArtifacts)).join('') : card('<p class="text-sm" style="color:var(--muted);">Nenhum encontro agendado no momento — Nay avisa por aqui assim que marcar o próximo.</p>', 'mb-5')}`}

    ${recordingsCard(looseFiles || [])}

    ${past.length ? `
      <p class="text-xs uppercase mb-4 mt-10" style="color:var(--muted); letter-spacing:.12em;">${track ? 'Outros encontros anteriores' : 'Anteriores'}</p>
      ${past.map((it) => meetingCard(it, recordingByAgendaId, driveArtifacts)).join('')}
    ` : ''}
  `;

  wireEncounterRequestFormsReal(content, render);
  wireStudentTrack(content, track);
  renderMeetingRequestCard();
}

render();
