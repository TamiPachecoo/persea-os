// Agenda — Nay's real calendar (and, since the Painel was removed, her
// landing page), laid out the way Google Calendar's month view is: weekday
// header, a grid of day squares, click a day to add something on it, click
// an item to open it. The difference from Google Calendar: when an item
// here is linked to a client (relatedStudentId), that client sees it on
// her own Encontros page (see MockDB.getUpcomingMeetingForClient), and
// anything typed into the meeting notes while it happens lives in this OS
// instead of staying trapped in Nay's head/inbox.
import {
  MockDB, AGENDA_TYPES, AGENDA_TYPE_LABEL, AGENDA_STATUSES, AGENDA_STATUS_LABEL,
  ASSISTANT_PERSONAS, ASSISTANT_PERSONA_LABEL, ASSIGNEE_LABEL, ENCOUNTER_DEFS, ENCOUNTER_LABEL,
} from '../shared/mock-db.js';
import { renderShell, card, formatDateTime, formatDate, toast, openModal, functionErrorMessage } from '../shared/ui.js';
import { supabase } from '../shared/supabase-client.js';
import { getCurrentProfile, requireProfile } from '../shared/supabase-auth.js';
import { isProductionEnvironment } from '../shared/environment.js';
import { encounterNumber } from '../shared/encounter-materials.js';
import { loadOpenRequests, openRequestsCardHtml, wireRequests } from './meeting-requests.js';

// Real agenda_items status/type vocabulary — same enum the database itself
// enforces (confirmed via a check constraint before writing this, not
// assumed): status in (upcoming, completed, rescheduled, cancelled), type
// in (class, individual_meeting, checkpoint, group_meeting, online_event,
// admin_task, deadline, photo_review). Reusing AGENDA_TYPES/AGENDA_TYPE_LABEL/
// AGENDA_STATUSES/AGENDA_STATUS_LABEL/ENCOUNTER_LABEL from mock-db.js below
// is safe here — they're pure label/vocabulary constants already verified
// to match the real enum and the real encounter_defs content, not MockDB
// data or logic.

const AGENDA_TYPE_ICON = {
  class: '🎓', individual_meeting: '👤', checkpoint: '☎️', group_meeting: '👥',
  online_event: '🌐', admin_task: '🗂️', deadline: '⏰', photo_review: '📸',
};

if (!(await requireProfile('admin'))) throw new Error('not authorized');
document.body.innerHTML = renderShell({ role: 'admin', active: 'agenda.html', title: 'Agenda' });
const content = document.getElementById('app-content');
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WEEKDAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MAX_CHIPS_PER_DAY = 3;

const filters = { type: '', assignedTo: '', showCompleted: false };
// Set fresh on every render() from google-calendar-status — read by
// openQuickScheduleModal to decide whether to offer the "also create on
// Google Calendar" checkbox at all.
let calendarConnected = false;
// Set fresh on every render() from google-calendar-list-events — merged
// into the month grid itself (buildItemsByDay) so what's already on the
// connected Google Calendar shows up in the actual day squares, not just
// in the separate list at the top of the page.
let googleEvents = [];
// Which month the grid is currently showing — always normalized to day 1 so
// setMonth() never overflows into the wrong month on short months.
let viewDate = new Date();
viewDate.setDate(1);
viewDate.setHours(0, 0, 0, 0);

function pad2(n) { return String(n).padStart(2, '0'); }
// A <input type="datetime-local"> value has no timezone — the browser
// reads/writes it as plain local wall-clock time. A stored item_date is a
// real UTC timestamptz string; naively `.slice(0, 16)`-ing it hands the
// input raw UTC digits, which it then displays *as if* they were already
// local — a real bug found via a live E2E test (23:00 shown as 02:00 next
// day, a 3h UTC-3 shift). This instead reads the UTC string into a Date
// and re-extracts LOCAL components, the correct round-trip counterpart to
// `new Date(inputValue).toISOString()` (already used correctly elsewhere
// in this file for the create-meeting form).
function toLocalDatetimeInputValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function dateKey(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function formatTime(iso) { return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }

function monthGridDays(year, month) {
  const firstOfMonth = new Date(year, month, 1);
  const gridStart = new Date(year, month, 1 - firstOfMonth.getDay());
  const days = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    days.push(d);
  }
  // Drop a trailing 6th row if it's entirely spillover into next month —
  // most months only need 5 rows, and a blank row of nothing but "31, 1, 2…"
  // reads as clutter, not information.
  const lastRowAllNextMonth = days.slice(35, 42).every((d) => d.getMonth() !== month);
  return lastRowAllNextMonth ? days.slice(0, 35) : days;
}

function agendaFilterPredicate(it) {
  if (filters.type && it.type !== filters.type) return false;
  if (filters.assignedTo === 'none' && it.assignedTo) return false;
  if (filters.assignedTo && filters.assignedTo !== 'none' && it.assignedTo !== filters.assignedTo) return false;
  if (!filters.showCompleted && it.status !== 'upcoming') return false;
  return true;
}

// All-day Google events carry a bare "YYYY-MM-DD" (no time) — parsing that
// directly with `new Date(...)` reads it as UTC midnight, which lands on
// the previous day once shifted to a negative UTC offset (e.g. Brazil).
// Building the local Date from the parts instead avoids that shift.
function dateKeyForGoogleEvent(e) {
  if (e.all_day) {
    const [y, m, d] = e.start.split('-').map(Number);
    return dateKey(new Date(y, m - 1, d));
  }
  return dateKey(new Date(e.start));
}

function buildItemsByDay() {
  const byDay = {};
  MockDB.getAgendaItems().filter(agendaFilterPredicate).forEach((it) => {
    const key = dateKey(new Date(it.date));
    (byDay[key] || (byDay[key] = [])).push(it);
  });
  // Merged in as plain read-only entries, tagged source:'google' so
  // calChip/openDayListModal render them as links out to Google instead of
  // PERSEA items you can click into and edit.
  googleEvents.forEach((e) => {
    const key = dateKeyForGoogleEvent(e);
    (byDay[key] || (byDay[key] = [])).push({
      id: e.id, source: 'google', title: e.summary, date: e.all_day ? `${e.start}T00:00:00` : e.start,
      all_day: e.all_day, html_link: e.html_link, status: 'upcoming',
    });
  });
  Object.values(byDay).forEach((arr) => arr.sort((a, b) => new Date(a.date) - new Date(b.date)));
  return byDay;
}

// Connection layer only — no sync, no event creation/reading yet. Status
// comes exclusively from google-calendar-status (see that function's
// comment): calendar_connections itself has no client-facing RLS policy at
// all, so this is the only way the UI can ever know whether an account is
// connected.
async function getCalendarStatus() {
  const { data, error } = await supabase.functions.invoke('google-calendar-status');
  if (error || data?.error) return { connected: false };
  return data;
}

// Read-only pull of what's already on the connected calendar — no PERSEA
// agenda item is created from these, just a list shown for reference/
// conflict-checking. Empty array (not an error) when not connected.
async function loadGoogleEvents() {
  if (!calendarConnected) return [];
  // From 4 weeks back (today's earlier meetings and the past days of the
  // month) to 12 weeks ahead — the Dia/Semana card and the month grid.
  const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - 28);
  const to = new Date(from); to.setDate(to.getDate() + 28 + 84);
  const { data, error } = await supabase.functions.invoke('google-calendar-list-events', { body: { time_min: from.toISOString(), time_max: to.toISOString() } });
  if (error || data?.error) return [];
  return data.events || [];
}

// The pulled-in events themselves still show up as chips inside the month
// grid below (see buildItemsByDay/calChip) — this card is just the
// connection status, not a second listing of the same events. A duplicate
// list here was redundant noise once the grid already shows them.
function renderGoogleCalendarCard(status) {
  return card(`
    <div class="flex items-center justify-between flex-wrap gap-3">
      <div>
        <p class="text-sm text-white/50 mb-1">Google Calendar</p>
        ${status.connected
          ? `<p class="text-sm" style="color:var(--gold);">Status: Conectado</p>
             <p class="text-xs text-white/40 mt-0.5">Conta conectada: ${status.google_account_email || '—'}</p>`
          : '<p class="text-xs text-white/30">Nenhuma conta conectada ainda.</p>'}
      </div>
      ${status.connected
        ? '<button id="reconnect-google-calendar" class="btn-ghost">Reconectar Google</button>'
        : '<button id="connect-google-calendar" class="btn-primary">Connect Google Calendar</button>'}
    </div>
  `, 'mb-6');
}

function renderFilters() {
  return card(`
    <div class="flex flex-wrap items-end gap-4">
      <div>
        <p class="text-xs text-white/40 mb-1">Tipo</p>
        <select id="filter-type" class="field text-sm">
          <option value="">Todos os tipos</option>
          ${AGENDA_TYPES.map((t) => `<option value="${t}" ${filters.type === t ? 'selected' : ''}>${AGENDA_TYPE_LABEL[t]}</option>`).join('')}
        </select>
      </div>
      <div>
        <p class="text-xs text-white/40 mb-1">Atribuído a</p>
        <select id="filter-assigned" class="field text-sm">
          <option value="">Todos</option>
          <option value="none" ${filters.assignedTo === 'none' ? 'selected' : ''}>Não atribuído</option>
          ${Object.entries(ASSIGNEE_LABEL).map(([v, label]) => `<option value="${v}" ${filters.assignedTo === v ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </div>
      <label class="flex items-center gap-2 text-sm pb-2">
        <input type="checkbox" id="filter-completed" ${filters.showCompleted ? 'checked' : ''} /> Mostrar concluídos/cancelados
      </label>
      <button id="new-agenda-item" class="btn-primary ml-auto" style="padding:9px 18px;font-size:12.5px;">+ Novo Item</button>
    </div>
  `, 'mb-6');
}

// Admin Painel removal: ported verbatim from admin/dashboard.js's
// renderRequestsCard/encounterRequestRow — meeting requests (free-form
// MockDB.requestMeeting + structured encounter-time-picking) now live on
// Agenda, since that's what they are.
const REQUEST_STATUS_LABEL = {
  pending: ['Aguardando triagem', 'badge-locked'],
  assigned: ['Agendada', 'badge-progress'],
  done: ['Concluída', 'badge-completed'],
};
function encounterRequestRow(r) {
  const client = MockDB.getClient(r.clientId);
  const def = ENCOUNTER_DEFS[r.encounterNumber - 1];
  const detail = r.status === 'awaiting_nay_confirmation'
    ? `Horário escolhido: ${formatDateTime(r.selectedTime)}`
    : r.status === 'client_unavailable' ? 'Nenhum horário ofertado funcionou'
    : 'Aguardando a escolha de um horário';
  const needsNay = r.status !== 'awaiting_client_response';
  return `
    <div class="py-3 border-b border-white/5 last:border-0">
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="font-medium text-sm">${client ? client.fullName : r.clientId}</p>
          <p class="text-sm mt-1">${ENCOUNTER_LABEL[def.slug]} — ${detail}</p>
        </div>
        <span class="badge ${needsNay ? 'badge-progress' : 'badge-locked'}">${needsNay ? 'Aguardando você' : 'Aguardando resposta'}</span>
      </div>
      <div class="flex items-center gap-2 mt-3">
        <a href="client-detail.html?id=${r.clientId}&tab=e${r.encounterNumber}" class="btn-text">Abrir</a>
      </div>
    </div>
  `;
}
function renderRequestsCard() {
  const pending = MockDB.listAllMeetingRequests().filter((r) => r.status !== 'done');
  const encounterPending = MockDB.listAllEncounterRequests().filter((r) => !['confirmed', 'cancelled'].includes(r.status));
  if (!pending.length && !encounterPending.length) return '';
  return card(`
    <div class="flex items-center justify-between mb-4">
      <p class="text-sm text-white/50">Solicitações de Reunião</p>
      <span class="text-xs" style="color:var(--muted);">${pending.length + encounterPending.length} em aberto</span>
    </div>
    <div class="space-y-4">
      ${encounterPending.map(encounterRequestRow).join('')}
      ${pending.map((r) => `
        <div class="py-3 border-b border-white/5 last:border-0">
          <div class="flex items-start justify-between gap-4">
            <div>
              <p class="font-medium text-sm">${r.clientName}</p>
              <p class="text-sm mt-1">${r.reason}</p>
              <p class="text-xs mt-1" style="color:var(--muted);">${formatDate(r.createdAt)}</p>
            </div>
            <span class="badge ${REQUEST_STATUS_LABEL[r.status][1]}">${REQUEST_STATUS_LABEL[r.status][0]}</span>
          </div>
          <div class="flex items-center gap-2 mt-3">
            ${r.status === 'pending' ? `
              <label class="text-xs" style="color:var(--muted);">Responsável</label>
              <select data-assign-select="${r.clientId}:${r.id}" class="field" style="width:auto; padding:5px 10px; font-size:12.5px;">
                <option value="" selected disabled>Escolher…</option>
                <option value="nay">Nay</option>
                <option value="assistant">Assistente</option>
              </select>
            ` : `
              <span class="text-xs" style="color:var(--muted);">Com ${ASSIGNEE_LABEL[r.assignedTo]}</span>
              <button data-resolve="${r.clientId}:${r.id}" class="btn-text">Marcar como concluída</button>
            `}
          </div>
        </div>
      `).join('')}
    </div>
  `, 'mb-6');
}

function renderPendenciasStrip() {
  const buckets = MockDB.getAgendaBuckets(agendaFilterPredicate);
  if (!buckets.pendencias.length) return '';
  return card(`
    <div class="flex items-center justify-between mb-3">
      <p class="text-sm" style="color:var(--terracotta);">⚠ Pendências <span style="color:var(--muted);">(data já passou)</span></p>
      <span class="text-xs" style="color:var(--muted);">${buckets.pendencias.length}</span>
    </div>
    <div class="flex flex-wrap gap-2">
      ${buckets.pendencias.map((it) => `
        <button type="button" data-agenda-item="${it.id}" class="btn-ghost" style="padding:6px 12px; font-size:12px;">${AGENDA_TYPE_ICON[it.type] || ''} ${it.title} · ${formatDateTime(it.date)}</button>
      `).join('')}
    </div>
  `, 'mb-6');
}

function calChip(it) {
  if (it.source === 'google') {
    return `
      <a href="${it.html_link || '#'}" target="_blank" rel="noopener" data-google-event class="cal-chip" style="border-left:3px solid #4285F4; display:block;">
        ${it.all_day ? '' : `<span class="cal-chip-time">${formatTime(it.date)}</span> `}📅 ${it.title}
      </a>
    `;
  }
  return `
    <button type="button" data-agenda-item="${it.id}" class="cal-chip ${it.status !== 'upcoming' ? 'cal-chip-done' : ''}">
      <span class="cal-chip-time">${formatTime(it.date)}</span> ${AGENDA_TYPE_ICON[it.type] || ''} ${it.title}${it.confirmation === 'confirmed' ? ' <span title="Presença confirmada" style="color:#8fae8b;">✓</span>' : it.confirmation === 'reschedule' ? ' <span title="Pediu para remarcar" style="color:#d0705a;">↻</span>' : ''}
    </button>
  `;
}

function renderCalendar() {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const days = monthGridDays(year, month);
  const itemsByDay = buildItemsByDay();
  const todayKey = dateKey(new Date());
  const monthLabel = viewDate.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  return card(`
    <div class="flex items-center justify-between mb-5 flex-wrap gap-3">
      <div class="flex items-center gap-3">
        <button type="button" id="cal-prev" class="btn-ghost" style="padding:6px 12px;" aria-label="Mês anterior">‹</button>
        <p class="text-lg font-serif capitalize" style="min-width:180px;">${monthLabel}</p>
        <button type="button" id="cal-next" class="btn-ghost" style="padding:6px 12px;" aria-label="Próximo mês">›</button>
      </div>
      <button type="button" id="cal-today" class="btn-text">Hoje</button>
    </div>
    <div class="cal-grid">
      ${WEEKDAY_LABELS.map((l) => `<div class="cal-weekday">${l}</div>`).join('')}
      ${days.map((d) => {
        const key = dateKey(d);
        const inMonth = d.getMonth() === month;
        const items = itemsByDay[key] || [];
        const visible = items.slice(0, MAX_CHIPS_PER_DAY);
        const extra = items.length - visible.length;
        return `
          <div class="cal-cell ${inMonth ? '' : 'cal-cell-other-month'} ${key === todayKey ? 'cal-cell-today' : ''}" data-cal-day="${key}">
            <p class="cal-day-num">${d.getDate()}</p>
            <div class="cal-chips">
              ${visible.map(calChip).join('')}
              ${extra > 0 ? `<button type="button" data-cal-more="${key}" class="cal-more">+${extra} mais</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `, 'mb-8');
}

function openDayListModal(key) {
  const items = (buildItemsByDay()[key] || []);
  const [y, m, d] = key.split('-').map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  const { el, close } = openModal({
    title: label,
    bodyHtml: `
      <div class="divide-y" style="border-color:var(--line);">
        ${items.map((it) => it.source === 'google' ? `
          <a href="${it.html_link || '#'}" target="_blank" rel="noopener" class="w-full text-left flex items-center justify-between py-2.5 hover:bg-white/5 -mx-1 px-1 rounded transition-colors" style="display:flex;">
            <div>
              <p class="text-sm">📅 ${it.title}</p>
              <p class="text-xs mt-0.5 text-white/30">${it.all_day ? 'Dia inteiro' : formatDateTime(it.date)} · Google Calendar</p>
            </div>
          </a>
        ` : `
          <button type="button" data-agenda-item="${it.id}" class="w-full text-left flex items-center justify-between py-2.5 hover:bg-white/5 -mx-1 px-1 rounded transition-colors">
            <div>
              <p class="text-sm">${AGENDA_TYPE_ICON[it.type] || ''} ${it.title}</p>
              <p class="text-xs mt-0.5 text-white/30">${formatDateTime(it.date)}</p>
            </div>
            ${it.status !== 'upcoming' ? `<span class="badge badge-locked">${AGENDA_STATUS_LABEL[it.status]}</span>` : ''}
          </button>
        `).join('')}
      </div>
      <div class="flex justify-end pt-4">
        <button type="button" id="day-modal-new" class="btn-ghost">+ Novo Item Neste Dia</button>
      </div>
    `,
  });
  el.querySelectorAll('[data-agenda-item]').forEach((btn) => {
    btn.addEventListener('click', () => { close(); openAgendaModal(btn.dataset.agendaItem); });
  });
  el.querySelector('#day-modal-new').addEventListener('click', () => { close(); openQuickScheduleModal(key); });
}

// Types that make sense with no client attached — individual_meeting and
// checkpoint are always client-specific, so they're never offered here.
// Meetings the student attends: scheduling them on Google also e-mails her the invite.
const STUDENT_MEETING_TYPES = ['individual_meeting', 'checkpoint', 'photo_review'];
const GENERAL_TYPES = ['class', 'group_meeting', 'online_event', 'admin_task', 'deadline', 'photo_review'];

// The "click a day" quick-add flow: pick a client (or none), then pick from
// *what that client actually has available* — her still-unscheduled
// encontros, a checkpoint if she has room left (Premium), or a free
// subject. Choosing an encontro never creates the agendaItem here — it
// hands off to that client's own E-tab (see admin/client-detail.js), where
// the real "Solicitar Agendamento" flow (prep checklist + candidate times)
// lives, so Nay always briefs herself there before proposing a time.
function openQuickScheduleModal(defaultDateKey) {
  const clients = MockDB.listClients();
  const dateValue = defaultDateKey ? `${defaultDateKey}T09:00` : '';

  const { el, close } = openModal({
    title: 'Novo Item da Agenda',
    bodyHtml: `
      <form id="quick-schedule-form" class="space-y-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">Cliente</label>
          <select id="qs-client" name="clientId" class="field">
            <option value="">— Evento geral (sem cliente) —</option>
            ${clients.map((c) => `<option value="${c.id}">${c.fullName}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">O Que Agendar</label>
          <select id="qs-option" name="option" class="field"></select>
        </div>
        <p id="qs-redirect-note" class="text-xs text-white/30" style="display:none;">Você vai para o perfil de quem é cliente para solicitar esse encontro (checklist de preparo + horários).</p>
        <div id="qs-title-wrap">
          <label class="text-xs text-white/40 block mb-1">Assunto</label>
          <input id="qs-title" name="title" class="field" />
        </div>
        <div id="qs-date-wrap">
          <label class="text-xs text-white/40 block mb-1">Data e Hora</label>
          <input type="datetime-local" name="date" class="field" value="${dateValue}" />
        </div>
        ${calendarConnected ? `
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" name="syncGoogle" checked /> Também criar no Google Calendar (com link do Meet)
          </label>
        ` : ''}
        <div class="flex justify-end pt-2">
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Continuar</button>
        </div>
      </form>
    `,
  });

  const optionSelect = el.querySelector('#qs-option');
  const titleWrap = el.querySelector('#qs-title-wrap');
  const dateWrap = el.querySelector('#qs-date-wrap');
  const redirectNote = el.querySelector('#qs-redirect-note');

  function updateFieldVisibility() {
    const isEncounter = optionSelect.value.startsWith('encounter:');
    titleWrap.style.display = isEncounter ? 'none' : '';
    dateWrap.style.display = isEncounter ? 'none' : '';
    redirectNote.style.display = isEncounter ? '' : 'none';
  }
  function populateOptions(clientId) {
    if (!clientId) {
      optionSelect.innerHTML = GENERAL_TYPES.map((t) => `<option value="general:${t}">${AGENDA_TYPE_LABEL[t]}</option>`).join('');
      updateFieldVisibility();
      return;
    }
    const program = MockDB.getClientProgram(clientId);
    const isPremiumProgram = program.slug === 'persea-premium';
    const availableEncounters = MockDB.getEncounterJourney(clientId).filter((e) => e.status === 'not_scheduled' && (!e.premiumOnly || isPremiumProgram));
    const usage = MockDB.getMeetingsUsage(clientId);
    const checkpointRoom = usage.checkpoints && (usage.checkpoints.completed + usage.checkpoints.upcoming) < usage.checkpoints.total;
    optionSelect.innerHTML = `
      ${availableEncounters.length ? `<optgroup label="Encontros">${availableEncounters.map((e) => `<option value="encounter:${e.number}">E${e.number} — ${e.name}</option>`).join('')}</optgroup>` : ''}
      <optgroup label="Outros">
        ${checkpointRoom ? '<option value="checkpoint">Check-in (30min)</option>' : ''}
        <option value="other">Outro assunto</option>
      </optgroup>
    `;
    updateFieldVisibility();
  }

  populateOptions('');
  el.querySelector('#qs-client').addEventListener('change', (e) => populateOptions(e.target.value));
  optionSelect.addEventListener('change', updateFieldVisibility);

  el.querySelector('#quick-schedule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const clientId = fd.get('clientId') || null;
    const option = fd.get('option');

    if (option.startsWith('encounter:')) {
      const n = option.split(':')[1];
      close();
      location.href = `client-detail.html?id=${clientId}&tab=e${n}`;
      return;
    }

    const title = (fd.get('title') || '').trim();
    const date = fd.get('date');
    if (!title || !date) { toast('Preencha o assunto e a data.', { tone: 'error' }); return; }
    let type = 'admin_task';
    if (option === 'checkpoint') type = 'checkpoint';
    else if (option === 'other') type = clientId ? 'individual_meeting' : 'admin_task';
    else if (option.startsWith('general:')) type = option.split(':')[1];

    const startIso = new Date(date).toISOString();
    const item = MockDB.createAgendaItem({ title, type, date: startIso, status: 'upcoming', relatedStudentId: clientId });
    close();

    if (fd.get('syncGoogle') && calendarConnected) {
      const endIso = new Date(new Date(date).getTime() + 60 * 60 * 1000).toISOString(); // default 1h
      const { data, error } = await supabase.functions.invoke('google-calendar-create-event', {
        body: { summary: title, start: startIso, end: endIso },
      });
      if (error || data?.error) {
        toast(`Item adicionado — mas não foi possível criar no Google Calendar: ${data?.error || error.message}`, { tone: 'error' });
      } else {
        MockDB.updateAgendaItem(item.id, { googleEventId: data.event_id, onlineLink: data.meet_url || '' });
        toast('Item adicionado — criado também no Google Calendar, com link do Meet.');
      }
    } else {
      toast('Item adicionado à agenda.');
    }
    render();
  });
}

function openAgendaModal(itemId, defaultDateKey) {
  const item = itemId ? MockDB.getAgendaItem(itemId) : null;
  const isNew = !item;
  const defaultDate = defaultDateKey ? `${defaultDateKey}T09:00:00` : new Date().toISOString();
  const data = item || {
    type: 'individual_meeting', title: '', date: defaultDate, status: 'upcoming',
    relatedStudentId: null, relatedGroupLabel: '', topic: '', prepNotes: '',
    generalNotes: '', onlineLink: '', followUpNotes: '', assignedTo: null, assigneeNotes: '', assistantPersona: 'ju',
  };
  const clients = MockDB.listClients();

  const { el, close } = openModal({
    title: isNew ? 'Novo Item da Agenda' : 'Editar Item da Agenda',
    bodyHtml: `
      <form id="agenda-form" class="space-y-4">
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Título</label>
            <input name="title" class="field" value="${data.title}" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Tipo</label>
            <select name="type" class="field">
              ${AGENDA_TYPES.map((t) => `<option value="${t}" ${data.type === t ? 'selected' : ''}>${AGENDA_TYPE_LABEL[t]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Data e Hora</label>
            <input name="date" type="datetime-local" class="field" value="${(data.date || '').slice(0, 16)}" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Status</label>
            <select name="status" class="field">
              ${AGENDA_STATUSES.map((s) => `<option value="${s}" ${data.status === s ? 'selected' : ''}>${AGENDA_STATUS_LABEL[s]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Cadastro vinculado <span class="text-white/20">(aparece no painel de quem é cliente)</span></label>
            <select name="relatedStudentId" class="field">
              <option value="">— Nenhuma —</option>
              ${clients.map((c) => `<option value="${c.id}" ${data.relatedStudentId === c.id ? 'selected' : ''}>${c.fullName}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Grupo / Turma</label>
            <input name="relatedGroupLabel" class="field" value="${data.relatedGroupLabel || ''}" placeholder="Ex.: Q&amp;A Mensal" />
          </div>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Tópico <span class="text-white/20">(visível para quem é cliente, se houver)</span></label>
          <input name="topic" class="field" value="${data.topic || ''}" />
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Link da Reunião Online <span class="text-white/20">(visível para quem é cliente, se houver)</span></label>
          <input name="onlineLink" class="field" value="${data.onlineLink || ''}" placeholder="https://..." />
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas de Preparação <span class="text-white/20">(interno)</span></label>
          <textarea name="prepNotes" rows="2" class="field">${data.prepNotes || ''}</textarea>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas Gerais / da Reunião <span class="text-white/20">(interno — fica registrado aqui no OS)</span></label>
          <textarea name="generalNotes" rows="2" class="field">${data.generalNotes || ''}</textarea>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas de Follow-up <span class="text-white/20">(interno)</span></label>
          <textarea name="followUpNotes" rows="2" class="field">${data.followUpNotes || ''}</textarea>
        </div>
        <div class="grid sm:grid-cols-2 gap-4 pt-2" style="border-top:1px solid var(--line);">
          <div>
            <label class="text-xs text-white/40 block mb-1">Atribuir a</label>
            <select name="assignedTo" id="agenda-assigned-to" class="field">
              <option value="">— Não atribuído —</option>
              ${Object.entries(ASSIGNEE_LABEL).map(([v, label]) => `<option value="${v}" ${data.assignedTo === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
          <div id="agenda-persona-field" style="${data.assignedTo === 'assistant' ? '' : 'display:none;'}">
            <label class="text-xs text-white/40 block mb-1">Como <span class="text-white/20">(Ju/Nath são a mesma assistente — só o nome muda pelo contexto)</span></label>
            <select name="assistantPersona" class="field">
              ${ASSISTANT_PERSONAS.map((p) => `<option value="${p}" ${data.assistantPersona === p ? 'selected' : ''}>${ASSISTANT_PERSONA_LABEL[p]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas para Quem For Atribuído <span class="text-white/20">(visível para a Nay e para a Assistente)</span></label>
          <textarea name="assigneeNotes" rows="2" class="field" placeholder="O que a pessoa responsável precisa saber para tocar isso.">${data.assigneeNotes || ''}</textarea>
        </div>
        <div class="flex justify-end pt-2">
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">${isNew ? 'Criar Item' : 'Salvar Alterações'}</button>
        </div>
      </form>
    `,
  });

  el.querySelector('#agenda-assigned-to').addEventListener('change', (e) => {
    el.querySelector('#agenda-persona-field').style.display = e.target.value === 'assistant' ? '' : 'none';
  });
  el.querySelector('#agenda-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      title: fd.get('title'), type: fd.get('type'), date: fd.get('date'), status: fd.get('status'),
      relatedStudentId: fd.get('relatedStudentId') || null, relatedGroupLabel: fd.get('relatedGroupLabel') || null,
      topic: fd.get('topic'), onlineLink: fd.get('onlineLink'), prepNotes: fd.get('prepNotes'),
      generalNotes: fd.get('generalNotes'), followUpNotes: fd.get('followUpNotes'),
      assignedTo: fd.get('assignedTo') || null, assigneeNotes: fd.get('assigneeNotes'),
      assistantPersona: fd.get('assignedTo') === 'assistant' ? fd.get('assistantPersona') : null,
    };
    if (isNew) MockDB.createAgendaItem(payload);
    else MockDB.updateAgendaItem(item.id, payload);
    close();
    toast(isNew ? 'Item adicionado à agenda.' : 'Alterações salvas.');
    render();
  });
}

async function render() {
  const calendarStatus = await getCalendarStatus();
  calendarConnected = calendarStatus.connected;
  googleEvents = await loadGoogleEvents();
  content.innerHTML = `
    <div class="flex items-center justify-between flex-wrap gap-3 mb-6">
      <div>
        <p class="text-white/40 text-sm mb-1">Agenda</p>
        <h1 class="text-3xl font-serif">Sua Agenda</h1>
      </div>
      <a href="recordings.html" class="btn-ghost">Gravações e Transcrições →</a>
    </div>
    ${renderGoogleCalendarCard(calendarStatus)}
    ${renderRequestsCard()}
    ${renderFilters()}
    ${renderPendenciasStrip()}
    ${renderCalendar()}
  `;

  content.querySelector('#connect-google-calendar')?.addEventListener('click', async (e) => {
    const profile = await getCurrentProfile();
    if (!profile || !['admin', 'assistant'].includes(profile.role)) {
      toast('Faça login no sistema real (login.html) antes de conectar o Google Calendar.', { tone: 'error' });
      return;
    }
    e.target.disabled = true; e.target.textContent = 'Conectando...';
    const { data, error } = await supabase.functions.invoke('google-calendar-auth-start');
    if (error || data?.error) {
      toast(await functionErrorMessage(data, error), { tone: 'error' });
      e.target.disabled = false; e.target.textContent = 'Connect Google Calendar';
      return;
    }
    window.location.href = data.url;
  });

  // Reconnect = clear this account's own stored Google OAuth credentials
  // (google-calendar-disconnect, scoped to the caller's own row — never
  // another user's, never any other PERSEA data), then run the exact same
  // auth-start flow as a first-time connect. Needed whenever the underlying
  // Google OAuth app/credentials change (e.g. moving off a test project),
  // since the old refresh token belongs to the old app and would otherwise
  // just sit there marked "connected" while silently no longer working.
  content.querySelector('#reconnect-google-calendar')?.addEventListener('click', async (e) => {
    const profile = await getCurrentProfile();
    if (!profile || !['admin', 'assistant'].includes(profile.role)) {
      toast('Faça login no sistema real (login.html) antes de reconectar o Google Calendar.', { tone: 'error' });
      return;
    }
    e.target.disabled = true; e.target.textContent = 'Reconectando...';
    const { data: discData, error: discErr } = await supabase.functions.invoke('google-calendar-disconnect');
    if (discErr || discData?.error) {
      toast(discData?.error || discErr.message, { tone: 'error' });
      e.target.disabled = false; e.target.textContent = 'Reconectar Google';
      return;
    }
    const { data, error } = await supabase.functions.invoke('google-calendar-auth-start');
    if (error || data?.error) {
      toast(await functionErrorMessage(data, error), { tone: 'error' });
      e.target.disabled = false; e.target.textContent = 'Reconectar Google';
      return;
    }
    window.location.href = data.url;
  });

  content.querySelectorAll('[data-assign-select]').forEach((select) => {
    select.addEventListener('change', () => {
      const [clientId, requestId] = select.dataset.assignSelect.split(':');
      const assignee = select.value;
      if (!assignee) return;
      MockDB.assignMeetingRequest(clientId, requestId, assignee);
      toast(`Reunião atribuída a ${ASSIGNEE_LABEL[assignee]}.`);
      render();
    });
  });
  content.querySelectorAll('[data-resolve]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [clientId, requestId] = btn.dataset.resolve.split(':');
      MockDB.resolveMeetingRequest(clientId, requestId);
      toast('Solicitação marcada como concluída.');
      render();
    });
  });

  content.querySelector('#filter-type').addEventListener('change', (e) => { filters.type = e.target.value; render(); });
  content.querySelector('#filter-assigned').addEventListener('change', (e) => { filters.assignedTo = e.target.value; render(); });
  content.querySelector('#filter-completed').addEventListener('change', (e) => { filters.showCompleted = e.target.checked; render(); });
  content.querySelector('#new-agenda-item').addEventListener('click', () => openQuickScheduleModal(dateKey(new Date())));

  content.querySelector('#cal-prev').addEventListener('click', () => { viewDate.setMonth(viewDate.getMonth() - 1); render(); });
  content.querySelector('#cal-next').addEventListener('click', () => { viewDate.setMonth(viewDate.getMonth() + 1); render(); });
  content.querySelector('#cal-today').addEventListener('click', () => {
    viewDate = new Date(); viewDate.setDate(1); viewDate.setHours(0, 0, 0, 0); render();
  });

  content.querySelectorAll('[data-cal-day]').forEach((cell) => {
    cell.addEventListener('click', (e) => {
      if (e.target.closest('[data-agenda-item]') || e.target.closest('[data-cal-more]') || e.target.closest('[data-google-event]')) return;
      openQuickScheduleModal(cell.dataset.calDay);
    });
  });
  content.querySelectorAll('[data-cal-more]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); openDayListModal(btn.dataset.calMore); });
  });
  content.querySelectorAll('[data-agenda-item]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); openAgendaModal(btn.dataset.agendaItem); });
  });
}

// ============================================================================
// PRODUCTION REAL AGENDA — Production Migration: Admin Agenda blocker fix.
// Everything above this line is untouched demo/staging behavior (MockDB),
// exactly as before — see shared/environment.js. This is a parallel,
// self-contained real-data path rather than a data-provider threaded
// through the functions above, so demo/staging can never be affected by a
// bug in this new code, and vice versa. Reuses the environment-agnostic
// pieces that were already real either way: getCalendarStatus/
// loadGoogleEvents (google-calendar-status/-list-events — staff-identity-
// scoped, never client data), monthGridDays/WEEKDAY_LABELS/dateKey/pad2/
// formatTime/dateKeyForGoogleEvent/AGENDA_TYPE_ICON (pure date/UI math, no
// MockDB dependency at all).
//
// google-calendar-create-event (real, already returns a real Meet link —
// confirmed by reading its source, not assumed) is reused unchanged for
// the optional "also create on Google Calendar" checkbox. There is
// deliberately NO google-calendar-update-event or -delete-event function —
// confirmed via list_edge_functions, not assumed — so editing or
// cancelling a PERSEA item that has a linked Google event does NOT attempt
// to touch Google at all; the UI discloses this rather than faking sync
// (see realAgendaModal's warning banner).
let realCalendarStatus = { connected: false };

async function loadRealClients() {
  const { data } = await supabase.from('clients').select('id, full_name').eq('is_demo', false).order('full_name');
  return data || [];
}
async function loadRealEncounterDefs() {
  const { data } = await supabase.from('encounter_defs').select('*').order('number');
  return data || [];
}
async function loadRealAgendaItems() {
  const { data } = await supabase.from('agenda_items').select('*').order('item_date');
  return data || [];
}
async function loadRealAgendaItem(id) {
  const { data } = await supabase.from('agenda_items').select('*').eq('id', id).maybeSingle();
  return data;
}

function buildItemsByDayReal(items) {
  const byDay = {};
  items.forEach((it) => {
    // Remarcado / cancelado: no longer happens on that date (Dez 2026), so it
    // leaves the calendar; remarcados wait in "Aguardando nova data".
    if (['rescheduled', 'cancelled'].includes(it.status)) return;
    const key = dateKey(new Date(it.item_date));
    (byDay[key] || (byDay[key] = [])).push({ id: it.id, date: it.item_date, title: it._together ? `${it.title} · ${it._together}` : it.title, type: it.type, status: it.status, confirmation: it.confirmation_status });
  });
  googleEvents.forEach((e) => {
    const key = dateKeyForGoogleEvent(e);
    (byDay[key] || (byDay[key] = [])).push({
      id: e.id, source: 'google', title: e.summary, date: e.all_day ? `${e.start}T00:00:00` : e.start,
      all_day: e.all_day, html_link: e.html_link, status: 'upcoming',
    });
  });
  Object.values(byDay).forEach((arr) => arr.sort((a, b) => new Date(a.date) - new Date(b.date)));
  return byDay;
}

function renderCalendarReal(itemsByDay) {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const days = monthGridDays(year, month);
  const todayKey = dateKey(new Date());
  const monthLabel = viewDate.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  return card(`
    <div class="flex items-center justify-between mb-5 flex-wrap gap-3">
      <div class="flex items-center gap-3">
        <button type="button" id="cal-prev" class="btn-ghost" style="padding:6px 12px;" aria-label="Mês anterior">‹</button>
        <p class="text-lg font-serif capitalize" style="min-width:180px;">${monthLabel}</p>
        <button type="button" id="cal-next" class="btn-ghost" style="padding:6px 12px;" aria-label="Próximo mês">›</button>
      </div>
      <button type="button" id="cal-today" class="btn-text">Hoje</button>
    </div>
    <div class="cal-grid">
      ${WEEKDAY_LABELS.map((l) => `<div class="cal-weekday">${l}</div>`).join('')}
      ${days.map((d) => {
        const key = dateKey(d);
        const inMonth = d.getMonth() === month;
        const items = itemsByDay[key] || [];
        const visible = items.slice(0, MAX_CHIPS_PER_DAY);
        const extra = items.length - visible.length;
        return `
          <div class="cal-cell ${inMonth ? '' : 'cal-cell-other-month'} ${key === todayKey ? 'cal-cell-today' : ''}" data-cal-day="${key}">
            <p class="cal-day-num">${d.getDate()}</p>
            <div class="cal-chips">
              ${visible.map(calChip).join('')}
              ${extra > 0 ? `<button type="button" data-cal-more="${key}" class="cal-more">+${extra} mais</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `, 'mb-8');
}

// Remarcados still waiting for a new date (Dez 2026): a meeting marked
// "Remarcado" that has no newer meeting for the same student and encounter.
function awaitingReschedule(items) {
  return items.filter((it) => it.status === 'rescheduled').filter((it) => {
    const n = encounterNumber(it.title);
    return !items.some((o) => o.id !== it.id && o.related_student_id === it.related_student_id && ['upcoming', 'completed'].includes(o.status)
      && new Date(o.created_at || o.item_date) > new Date(it.updated_at || it.item_date)
      && (n ? encounterNumber(o.title) === n : o.title === it.title));
  }).sort((a, b) => new Date(a.item_date) - new Date(b.item_date));
}
function awaitingRescheduleCard(list, clients) {
  if (!list.length) return '';
  const names = new Map(clients.map((c) => [c.id, c.full_name]));
  return card(`
    <p class="text-sm mb-1" style="font-weight:500;">↻ Aguardando nova data</p>
    <p class="text-xs mb-3" style="color:var(--muted);">Encontros remarcados que ainda não têm data. Eles saíram do calendário; agende a nova data quando combinar com a aluna.</p>
    <div class="space-y-2">${list.map((it) => `
      <div class="flex items-center justify-between gap-3 flex-wrap py-2" style="border-top:1px solid var(--line);">
        <div style="min-width:0;">
          <p class="text-sm">${escapeHtml(it._together || names.get(it.related_student_id) || 'Sem aluna')} · ${escapeHtml(it.title || 'Encontro')}</p>
          <p class="text-xs" style="color:var(--muted);">Estava marcado para ${formatDateTime(it.item_date)}</p>
        </div>
        <div class="flex gap-2">
          <button type="button" class="btn-primary" style="padding:7px 14px;font-size:12px;" data-resched-new="${escapeHtml(it.related_student_id || '')}">Agendar nova data</button>
          <button type="button" class="btn-ghost" style="padding:7px 14px;font-size:12px;" data-agenda-item="${escapeHtml(it.id)}">Abrir</button>
        </div>
      </div>`).join('')}</div>`, 'mb-6');
}
// A remarcado must not keep its old Google event (Nay's calendar, the
// student's invite). Removes it once, then forgets the event id.
async function dropGoogleEventsOfRescheduled(items) {
  if (!realCalendarStatus.connected) return;
  for (const it of items.filter((x) => ['rescheduled', 'cancelled'].includes(x.status) && x.google_event_id)) {
    const { data, error } = await supabase.functions.invoke('google-calendar-update-event', { body: { event_id: it.google_event_id, status: 'cancelled' } });
    if (!error && !data?.error) await supabase.from('agenda_items').update({ google_event_id: null }).eq('id', it.id);
  }
}

function renderPendenciasStripReal(items) {
  const now = new Date();
  const overdue = items.filter((it) => it.status === 'upcoming' && new Date(it.item_date) < now);
  if (!overdue.length) return '';
  return card(`
    <div class="flex items-center justify-between mb-3">
      <p class="text-sm" style="color:var(--terracotta);">⚠ Pendências <span style="color:var(--muted);">(data já passou)</span></p>
      <span class="text-xs" style="color:var(--muted);">${overdue.length}</span>
    </div>
    <div class="flex flex-wrap gap-2">
      ${overdue.map((it) => `
        <button type="button" data-agenda-item="${it.id}" class="btn-ghost" style="padding:6px 12px; font-size:12px;">${AGENDA_TYPE_ICON[it.type] || ''} ${it.title} · ${formatDateTime(it.item_date)}</button>
      `).join('')}
    </div>
  `, 'mb-6');
}

function openDayListModalReal(key, itemsByDay) {
  const items = itemsByDay[key] || [];
  const [y, m, d] = key.split('-').map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  const { el, close } = openModal({
    title: label,
    bodyHtml: `
      <div class="divide-y" style="border-color:var(--line);">
        ${items.map((it) => it.source === 'google' ? `
          <a href="${it.html_link || '#'}" target="_blank" rel="noopener" class="w-full text-left flex items-center justify-between py-2.5 hover:bg-white/5 -mx-1 px-1 rounded transition-colors" style="display:flex;">
            <div>
              <p class="text-sm">📅 ${it.title}</p>
              <p class="text-xs mt-0.5 text-white/30">${it.all_day ? 'Dia inteiro' : formatDateTime(it.date)} · Google Calendar</p>
            </div>
          </a>
        ` : `
          <button type="button" data-agenda-item="${it.id}" class="w-full text-left flex items-center justify-between py-2.5 hover:bg-white/5 -mx-1 px-1 rounded transition-colors">
            <div>
              <p class="text-sm">${AGENDA_TYPE_ICON[it.type] || ''} ${it.title}</p>
              <p class="text-xs mt-0.5 text-white/30">${formatDateTime(it.date)}</p>
            </div>
            ${it.status !== 'upcoming' ? `<span class="badge badge-locked">${AGENDA_STATUS_LABEL[it.status]}</span>` : ''}
          </button>
        `).join('')}
      </div>
      <div class="flex justify-end pt-4">
        <button type="button" id="day-modal-new" class="btn-ghost">+ Novo Encontro Neste Dia</button>
      </div>
    `,
  });
  el.querySelectorAll('[data-agenda-item]').forEach((btn) => {
    btn.addEventListener('click', () => { close(); openAgendaModalReal(btn.dataset.agendaItem); });
  });
  el.querySelector('#day-modal-new').addEventListener('click', () => { close(); openQuickScheduleModalReal(key); });
}

// Real "Novo encontro" — client selector excludes demo clients entirely
// (is_demo=false), optional real Encontro (E1-E8) prefill from
// encounter_defs (a convenience prefill of the title only — not a foreign
// key/hard link, since agenda_items has no encounter_number column and
// inventing one is out of scope for this fix; title/type is the documented
// acceptable simplification for first-client launch). Google Calendar
// creation reuses the exact same real function the demo path already
// calls — never a second integration.
async function openQuickScheduleModalReal(defaultDateKey, presetClientId, presetType = 'individual_meeting') {
  // Status is fetched here, not read from what renderProductionAgenda last
  // cached: the ?client= shortcut opens this modal on page load, before that
  // render has resolved the status, which hid the "create on Google / Meet"
  // checkbox and silently saved meetings with no Meet link.
  const [clients, encounterDefs, calendarStatus] = await Promise.all([loadRealClients(), loadRealEncounterDefs(), getCalendarStatus()]);
  realCalendarStatus = calendarStatus;
  const dateValue = defaultDateKey ? `${defaultDateKey}T09:00` : '';

  const { el, close } = openModal({
    title: 'Novo Encontro',
    bodyHtml: `
      <form id="quick-schedule-form-real" class="space-y-4">
        ${!clients.length ? '<p class="text-xs" style="color:var(--terracotta);">Nenhum cadastro real de cliente ainda — crie um pelo CRM primeiro, ou agende um evento geral sem cliente.</p>' : ''}
        <div>
          <label class="text-xs text-white/40 block mb-1">Cliente</label>
          <select id="qsr-client" name="clientId" class="field">
            <option value="">— Evento geral (sem cliente) —</option>
            ${clients.map((c) => `<option value="${c.id}" ${presetClientId === c.id ? 'selected' : ''}>${c.full_name}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Encontro (opcional — preenche o assunto)</label>
          <select id="qsr-encounter" class="field">
            <option value="">— Assunto livre —</option>
            ${encounterDefs.map((e) => `<option value="E${e.number} — ${e.name}">E${e.number} — ${e.name}</option>`).join('')}
          </select>
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Assunto</label>
            <input id="qsr-title" name="title" class="field" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Tipo</label>
            <select name="type" class="field">
              ${AGENDA_TYPES.map((t) => `<option value="${t}" ${t === (AGENDA_TYPES.includes(presetType) ? presetType : 'individual_meeting') ? 'selected' : ''}>${AGENDA_TYPE_LABEL[t]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Data e Hora</label>
            <input type="datetime-local" name="date" class="field" value="${dateValue}" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Duração (minutos)</label>
            <input type="number" name="duration" class="field" value="60" min="15" step="5" />
          </div>
        </div>
        ${realCalendarStatus.connected ? `
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" name="syncGoogle" checked /> Também criar no Google Calendar (com link do Meet)
          </label>
        ` : `<p class="text-xs" style="color:var(--muted);">Conecte o Google Calendar para gerar o link do Meet automaticamente, ou adicione o link manualmente abaixo.</p>`}
        <div>
          <label class="text-xs text-white/40 block mb-1">Link da Reunião <span class="text-white/20">(preenchido automaticamente se criar no Google acima)</span></label>
          <input name="onlineLink" class="field" placeholder="https://..." />
        </div>
        <div class="flex justify-end pt-2">
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Agendar</button>
        </div>
      </form>
    `,
  });

  el.querySelector('#qsr-encounter').addEventListener('change', (e) => {
    if (e.target.value) el.querySelector('#qsr-title').value = e.target.value;
  });

  el.querySelector('#quick-schedule-form-real').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Agendando…';
    const fd = new FormData(e.target);
    const title = (fd.get('title') || '').trim();
    const date = fd.get('date');
    const durationMinutes = Number(fd.get('duration')) || 60;
    if (!title || !date) { toast('Preencha o assunto e a data.', { tone: 'error' }); btn.disabled = false; btn.textContent = 'Agendar'; return; }

    const startIso = new Date(date).toISOString();
    const insertPayload = {
      title, type: fd.get('type'), item_date: startIso, status: 'upcoming',
      related_student_id: fd.get('clientId') || null, duration_minutes: durationMinutes,
      online_link: (fd.get('onlineLink') || '').trim() || null,
    };
    const { data: created, error: insertErr } = await supabase.from('agenda_items').insert(insertPayload).select().single();
    if (insertErr) { toast('Não foi possível agendar agora.', { tone: 'error' }); btn.disabled = false; btn.textContent = 'Agendar'; return; }

    if (fd.get('syncGoogle') && realCalendarStatus.connected) {
      const endIso = new Date(new Date(date).getTime() + durationMinutes * 60 * 1000).toISOString();
      // A meeting with a student: Google e-mails her the invite (Dez 2026).
      const inviteClient = insertPayload.related_student_id && STUDENT_MEETING_TYPES.includes(insertPayload.type) ? insertPayload.related_student_id : null;
      const { data, error } = await supabase.functions.invoke('google-calendar-create-event', { body: { summary: title, start: startIso, end: endIso, invite_client_id: inviteClient } });
      if (!error && data?.invited) toast(`Convite do Google enviado para ${data.invited}.`);
      if (error || data?.error) {
        toast(`Encontro agendado — mas não foi possível criar no Google Calendar: ${data?.error || error.message}`, { tone: 'error' });
      } else {
        const { error: linkErr } = await supabase.from('agenda_items').update({ google_event_id: data.event_id, online_link: data.meet_url || insertPayload.online_link }).eq('id', created.id);
        if (linkErr) toast('Encontro criado no Google Calendar, mas o link do Meet não foi salvo no PERSEA — cole o link manualmente no encontro.', { tone: 'error' });
        else if (!data.meet_url) toast('Encontro criado no Google Calendar, mas o Google não retornou link do Meet — cole o link manualmente no encontro.', { tone: 'error' });
        else toast('Encontro agendado — criado também no Google Calendar, com link do Meet.');
      }
    } else {
      toast('Encontro agendado.');
    }
    close();
    renderProductionAgenda();
  });
}

async function openAgendaModalReal(itemId) {
  const item = await loadRealAgendaItem(itemId);
  if (!item) { toast('Não foi possível carregar este item.', { tone: 'error' }); return; }
  const [clients, calendarStatus] = await Promise.all([loadRealClients(), getCalendarStatus()]);
  realCalendarStatus = calendarStatus;

  const { el, close } = openModal({
    title: 'Editar Encontro',
    bodyHtml: `
      ${item.google_event_id ? `<p class="text-xs mb-4" style="color:var(--muted);">Este encontro tem um evento vinculado no Google Calendar. Título, data e cancelamento são sincronizados de volta para lá automaticamente ao salvar.</p>` : ''}
      <form id="agenda-form-real" class="space-y-4">
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Título</label>
            <input name="title" class="field" value="${item.title || ''}" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Tipo</label>
            <select name="type" class="field">
              ${AGENDA_TYPES.map((t) => `<option value="${t}" ${item.type === t ? 'selected' : ''}>${AGENDA_TYPE_LABEL[t]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Data e Hora</label>
            <input name="date" type="datetime-local" class="field" value="${toLocalDatetimeInputValue(item.item_date)}" required />
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Status</label>
            <select name="status" class="field">
              ${AGENDA_STATUSES.map((s) => `<option value="${s}" ${item.status === s ? 'selected' : ''}>${AGENDA_STATUS_LABEL[s]}</option>`).join('')}
            </select>
          </div>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Cadastro vinculado <span class="text-white/20">(aparece em Encontros, no app de quem é cliente)</span></label>
          <select name="relatedStudentId" class="field">
            <option value="">— Nenhuma —</option>
            ${clients.map((c) => `<option value="${c.id}" ${item.related_student_id === c.id ? 'selected' : ''}>${c.full_name}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Tópico <span class="text-white/20">(visível para quem é cliente, se houver)</span></label>
          <input name="topic" class="field" value="${item.topic || ''}" />
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Link da Reunião Online <span class="text-white/20">(visível para quem é cliente, se houver)</span></label>
          <input name="onlineLink" class="field" value="${item.online_link || ''}" placeholder="https://..." />
          ${!item.google_event_id && realCalendarStatus.connected ? `
            <button type="button" id="generate-meet-link" class="btn-ghost mt-2" style="padding:6px 12px; font-size:12px;">Gerar link do Meet</button>
          ` : ''}
        </div>
        <div class="grid sm:grid-cols-2 gap-4">
          <div>
            <label class="text-xs text-white/40 block mb-1">Responsável</label>
            <select name="assignedTo" class="field">
              <option value="nay" ${item.assigned_to !== 'assistant' ? 'selected' : ''}>Nay</option>
              <option value="assistant" ${item.assigned_to === 'assistant' ? 'selected' : ''}>Assistente</option>
            </select>
          </div>
          <div>
            <label class="text-xs text-white/40 block mb-1">Instruções para a assistente <span class="text-white/20">(aparece na Agenda da equipe)</span></label>
            <input name="assigneeNotes" class="field" value="${(item.assignee_notes || '').replace(/"/g, '&quot;')}" placeholder="O que precisa ser feito" />
          </div>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas de Preparação <span class="text-white/20">(interno)</span></label>
          <textarea name="prepNotes" rows="2" class="field">${item.prep_notes || ''}</textarea>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Notas Gerais / da Reunião <span class="text-white/20">(interno)</span></label>
          <textarea name="generalNotes" rows="2" class="field">${item.general_notes || ''}</textarea>
        </div>
        <div class="flex justify-between items-center pt-2">
          <button type="button" id="delete-agenda-item" class="btn-text" style="color:var(--terracotta);">Excluir encontro</button>
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar Alterações</button>
        </div>
      </form>
    `,
  });

  // Creates the Google event (and its Meet link) for an item saved without
  // one, then stores both on the item so the client gets "Entrar na Reunião".
  // Uses the form's current title/date so unsaved edits aren't lost on Google.
  el.querySelector('#generate-meet-link')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const form = el.querySelector('#agenda-form-real');
    const linkInput = form.querySelector('[name="onlineLink"]');
    if (linkInput.value.trim() && !confirm('Este encontro já tem um link. Substituir por um novo link do Meet?')) return;
    btn.disabled = true;
    btn.textContent = 'Gerando…';
    const startIso = new Date(form.querySelector('[name="date"]').value).toISOString();
    const endIso = new Date(new Date(startIso).getTime() + (item.duration_minutes || 60) * 60 * 1000).toISOString();
    const summary = form.querySelector('[name="title"]').value || item.title;
    const inviteClient = item.related_student_id && STUDENT_MEETING_TYPES.includes(item.type) ? item.related_student_id : null;
    const { data, error } = await supabase.functions.invoke('google-calendar-create-event', { body: { summary, start: startIso, end: endIso, invite_client_id: inviteClient } });
    if (!error && data?.invited) toast(`Convite do Google enviado para ${data.invited}.`);
    if (error || data?.error) {
      toast(`Não foi possível criar no Google Calendar: ${data?.error || error.message}`, { tone: 'error' });
      btn.disabled = false; btn.textContent = 'Gerar link do Meet'; return;
    }
    if (!data.meet_url) {
      toast('Evento criado no Google Calendar, mas o Google não retornou link do Meet — cole o link manualmente.', { tone: 'error' });
    }
    const onlineLink = data.meet_url || linkInput.value.trim() || null;
    const { error: saveErr } = await supabase.from('agenda_items').update({ google_event_id: data.event_id, online_link: onlineLink }).eq('id', itemId);
    if (saveErr) {
      toast('Evento criado no Google, mas o link não foi salvo no PERSEA — cole o link manualmente.', { tone: 'error' });
      btn.disabled = false; btn.textContent = 'Gerar link do Meet'; return;
    }
    item.google_event_id = data.event_id;
    linkInput.value = onlineLink || '';
    btn.remove();
    if (data.meet_url) toast('Link do Meet gerado — já dá para entrar pela página Encontros do app.');
  });

  // Hard delete for items booked by mistake (cancelling keeps them in the
  // client's history instead). Removes the linked Google event first, via
  // update-event's cancel path, so nothing is left behind on the calendar.
  el.querySelector('#delete-agenda-item').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const { count: recordingCount } = await supabase.from('meeting_recordings').select('id', { count: 'exact', head: true }).eq('agenda_item_id', itemId);
    const warning = recordingCount
      ? 'Excluir este encontro? A gravação e a transcrição vinculadas também serão apagadas. Isto não pode ser desfeito.'
      : 'Excluir este encontro? Ele some da agenda e da página de quem é cliente. Isto não pode ser desfeito.';
    if (!confirm(warning)) return;
    btn.disabled = true;
    btn.textContent = 'Excluindo…';

    if (item.google_event_id && realCalendarStatus.connected) {
      const { data: gData, error: gErr } = await supabase.functions.invoke('google-calendar-update-event', {
        body: { event_id: item.google_event_id, status: 'cancelled' },
      });
      if ((gErr || gData?.error) && !confirm(`Não foi possível remover o evento do Google Calendar (${gData?.error || gErr.message}). Excluir só no PERSEA mesmo assim?`)) {
        btn.disabled = false; btn.textContent = 'Excluir encontro'; return;
      }
    }

    // encounter_requests.confirmed_agenda_item_id has no ON DELETE action,
    // so a linked request would block the delete — unlink it first.
    await supabase.from('encounter_requests').update({ confirmed_agenda_item_id: null }).eq('confirmed_agenda_item_id', itemId);
    const { error } = await supabase.from('agenda_items').delete().eq('id', itemId);
    if (error) {
      toast('Não foi possível excluir agora.', { tone: 'error' });
      btn.disabled = false; btn.textContent = 'Excluir encontro'; return;
    }
    close();
    toast('Encontro excluído.');
    renderProductionAgenda();
  });

  el.querySelector('#agenda-form-real').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Salvando…';
    const fd = new FormData(e.target);
    const newStartIso = new Date(fd.get('date')).toISOString();
    const newStatus = fd.get('status');
    const payload = {
      title: fd.get('title'), type: fd.get('type'), item_date: newStartIso, status: newStatus,
      related_student_id: fd.get('relatedStudentId') || null, topic: fd.get('topic') || null,
      online_link: (fd.get('onlineLink') || '').trim() || null,
      prep_notes: fd.get('prepNotes') || null, general_notes: fd.get('generalNotes') || null,
      assigned_to: fd.get('assignedTo') || 'nay', assignee_notes: (fd.get('assigneeNotes') || '').trim() || null,
    };
    const { error } = await supabase.from('agenda_items').update(payload).eq('id', itemId);
    if (error) { toast('Não foi possível salvar agora.', { tone: 'error' }); btn.disabled = false; btn.textContent = 'Salvar Alterações'; return; }

    // Real gap found: editing a synced item only ever updated the PERSEA
    // row — no google-calendar-update-event function existed at all, so
    // the real Google event (and anyone looking at it) kept showing the
    // old title/time. Now a real PATCH (or a DELETE on cancel) against the
    // exact same event_id, never a second event. Best-effort: the PERSEA
    // side is already saved above regardless of whether this succeeds.
    if (item.google_event_id && realCalendarStatus.connected) {
      const durationMinutes = item.duration_minutes || 60;
      const newEndIso = new Date(new Date(newStartIso).getTime() + durationMinutes * 60 * 1000).toISOString();
      const { data: gData, error: gErr } = await supabase.functions.invoke('google-calendar-update-event', {
        body: {
          event_id: item.google_event_id, summary: fd.get('title'),
          start: newStartIso, end: newEndIso,
          // Remarcado: the old slot is gone, so the Google event goes too.
          status: newStatus === 'rescheduled' ? 'cancelled' : newStatus,
        },
      });
      if (gErr || gData?.error) {
        toast(`Alterações salvas no PERSEA, mas não sincronizadas ao Google: ${gData?.error || gErr.message}`, { tone: 'error' });
        close(); renderProductionAgenda(); return;
      }
    }
    close();
    toast('Alterações salvas.');
    renderProductionAgenda();
  });
}

// --- Dia / Semana (Nov 2026): Nay's own agenda the way the assistant sees
// it — 7 day tiles with the chosen day's list, or the whole week side by
// side. Her items (not the assistant's) + her Google events; what the
// assistant marked (confirmed, reschedule, personal) shows here too.
let wkMode = (() => { try { return localStorage.getItem('persea.adminAgendaMode') === 'week' ? 'week' : 'day'; } catch { return 'day'; } })();
let wkOffset = 0;
let wkDay = null;
let wkItems = [];
const WK_CONF = { confirmed: ['✓ Confirmado', '#8fae8b'], message_sent: ['Mensagem enviada', 'var(--gold)'], reschedule: ['↻ Remarcar', '#d0705a'] };
async function buildWeekItems(items, clients) {
  const names = new Map(clients.map((c) => [c.id, c.full_name]));
  const linked = new Set(items.map((it) => it.google_event_id).filter(Boolean));
  const mine = items.filter((it) => it.assigned_to !== 'assistant' && !['cancelled', 'rescheduled'].includes(it.status)).map((it) => ({
    key: `i:${it.id}`, id: it.id, title: it.title, date: it.item_date, student: it._together || names.get(it.related_student_id) || null,
    conf: it.confirmation_status || null, done: it.status === 'completed', link: it.online_link,
  }));
  const gev = googleEvents.filter((e) => !e.all_day && e.start && !linked.has(e.id));
  let confs = [];
  if (gev.length) {
    const ids = [...gev.map((e) => e.id), ...new Set(gev.map((e) => e.recurring_event_id).filter(Boolean).map((r) => `series:${r}`))];
    ({ data: confs } = await supabase.from('calendar_event_confirmations').select('*').in('event_id', ids));
  }
  const confBy = new Map((confs || []).map((c) => [c.event_id, c]));
  const g = gev.map((e) => {
    const own = confBy.get(e.id); const series = e.recurring_event_id ? confBy.get(`series:${e.recurring_event_id}`) : null;
    const c = own?.status || own?.client_id ? own : series || own;
    return { key: `g:${e.id}`, google: true, title: e.summary || '(sem título)', date: e.start, html: e.html_link, personal: c?.status === 'personal',
      student: c?.status === 'personal' ? null : names.get(c?.client_id) || null, conf: c?.status && c.status !== 'personal' ? c.status : null,
      link: [e.hangout_link, e.meet_url].find((v) => /^https?:\/\//i.test(v || '')) || null };
  });
  return [...mine, ...g].sort((a, b) => new Date(a.date) - new Date(b.date));
}
function weekCardHtml() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = new Date(today); start.setDate(start.getDate() + wkOffset * 7);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const byDay = new Map(days.map((d) => [d.toDateString(), []]));
  wkItems.forEach((it) => byDay.get(new Date(it.date).toDateString())?.push(it));
  if (!wkDay || !byDay.has(wkDay)) wkDay = (days.find((d) => byDay.get(d.toDateString()).some((it) => !it.personal)) || days[0]).toDateString();
  const fmt = (d) => d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace('.', '');
  const wd = (d) => d.toDateString() === today.toDateString() ? 'Hoje' : d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const openAttr = (it) => it.google ? `data-wk-google="${esc(it.html || '')}"` : `data-wk-item="${it.id}"`;
  const header = `
    <div class="flex items-center justify-between flex-wrap gap-2 mb-1">
      <div class="flex items-center gap-2 flex-wrap">
        <p class="text-sm text-white/50">Sua agenda</p>
        <div class="nay-seg">
          <button type="button" data-wk-mode="day" class="${wkMode === 'day' ? 'on' : ''}">Dia</button>
          <button type="button" data-wk-mode="week" class="${wkMode === 'week' ? 'on' : ''}">Semana</button>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <button type="button" data-wk-shift="-1" class="btn-text" style="font-size:14px;padding:0 6px;" aria-label="Semana anterior">‹</button>
        <span class="text-xs" style="color:var(--muted);white-space:nowrap;">${fmt(days[0])} – ${fmt(days[6])}</span>
        <button type="button" data-wk-shift="1" class="btn-text" style="font-size:14px;padding:0 6px;" aria-label="Próxima semana">›</button>
        ${wkOffset ? '<button type="button" data-wk-today class="btn-text" style="font-size:12px;">Hoje</button>' : ''}
      </div>
    </div>`;
  if (wkMode === 'week') {
    const edge = (it) => it.personal ? 'var(--muted)' : WK_CONF[it.conf]?.[1] || (it.done ? '#8fae8b' : 'rgba(242,236,224,.35)');
    return card(`${header}
      <div class="nay-wgrid mt-3">${days.map((d) => {
        const k = d.toDateString(); const list = byDay.get(k);
        return `<div class="nay-wcol ${k === today.toDateString() ? 'nay-wcol-today' : ''}">
          <button type="button" data-wk-open-day="${k}" class="nay-wcol-head"><span class="nay-day-wd">${wd(d)}</span><span class="nay-wcol-n">${d.getDate()}</span></button>
          ${list.length ? list.map((it) => `<button type="button" ${openAttr(it)} class="nay-wev ${it.personal ? 'nay-wev-personal' : ''}" style="border-left-color:${edge(it)};" title="${esc(it.title)}">
            <span class="nay-wev-t">${formatTime(it.date)}${it.personal ? ' 🌙' : ''}</span><span class="nay-wev-title">${esc(it.title)}</span>${it.student ? `<span class="nay-wev-st">${esc(it.student)}</span>` : ''}</button>`).join('') : '<p class="nay-wev-empty">—</p>'}
        </div>`;
      }).join('')}</div>
      <p class="text-xs mt-3" style="color:var(--muted);">Toque em um dia para ver em detalhe, ou em um encontro para abrir. <span style="color:#8fae8b;">●</span> confirmado · <span style="color:var(--gold);">●</span> mensagem enviada · <span style="color:#d0705a;">●</span> remarcar · 🌙 pessoal</p>
    `, 'mb-6');
  }
  const tiles = days.map((d) => {
    const k = d.toDateString(); const work = byDay.get(k).filter((it) => !it.personal);
    return `<button type="button" data-wk-day="${k}" class="nay-day ${k === wkDay ? 'nay-day-on' : ''} ${work.length ? '' : 'nay-day-empty'}">
      <span class="nay-day-wd">${wd(d)}</span><span class="nay-day-n">${d.getDate()}</span>
      <span class="nay-day-st">${work.length ? `<span class="nay-badge">${work.length}</span>` : '·'}</span></button>`;
  }).join('');
  const list = byDay.get(wkDay) || [];
  const work = list.filter((it) => !it.personal); const personal = list.filter((it) => it.personal);
  const row = (it) => {
    const conf = WK_CONF[it.conf];
    return `<div class="nay-item ${it.conf ? `nay-item-${it.conf}` : ''}" style="cursor:pointer;" ${openAttr(it)}>
      <div class="nay-item-time">${formatTime(it.date)}</div>
      <div class="min-w-0 flex-1"><div class="flex items-start justify-between gap-2 flex-wrap">
        <div class="min-w-0"><p class="text-sm font-medium" style="${it.done ? 'opacity:.55;' : ''}">${esc(it.title)}</p>${it.student ? `<p class="text-xs mt-0.5" style="color:var(--gold);">${esc(it.student)}</p>` : ''}</div>
        <div class="flex items-center gap-2">
          ${conf ? `<span class="nay-pill" style="color:${conf[1]};border-color:${conf[1]};">${conf[0]}</span>` : it.done ? '<span class="nay-pill">Concluído</span>' : ''}
          ${it.link && /^https?:/i.test(it.link) ? `<a href="${esc(it.link)}" target="_blank" rel="noopener" class="btn-ghost" style="padding:5px 12px;font-size:12px;" data-wk-stop>Entrar ↗</a>` : ''}
        </div>
      </div></div></div>`;
  };
  return card(`${header}
    <div class="nay-week mt-3">${tiles}</div>
    <div class="nay-dayview">
      <p class="text-xs uppercase mb-2" style="color:var(--muted);letter-spacing:.1em;">${new Date(wkDay).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
      ${work.length ? work.map(row).join('') : `<p class="text-sm text-white/30 py-3">${personal.length ? 'Só tempo pessoal neste dia.' : 'Nada na sua agenda neste dia.'}</p>`}
      ${personal.length ? `<details class="mt-3"><summary class="text-xs cursor-pointer" style="color:var(--muted);">🌙 Tempo pessoal (${personal.length})</summary>${personal.map((it) => `<p class="py-1.5 text-xs" style="color:var(--muted);">${formatTime(it.date)} · ${esc(it.title)}</p>`).join('')}</details>` : ''}
    </div>
  `, 'mb-6');
}
function wireWeekCard(root) {
  const redraw = () => { const el = root.querySelector('[data-wk-card]'); if (el) { el.innerHTML = weekCardHtml(); wireWeekCard(root); } };
  const setMode = (m) => { wkMode = m; try { localStorage.setItem('persea.adminAgendaMode', m); } catch { /* storage blocked */ } };
  const box = root.querySelector('[data-wk-card]');
  if (!box) return;
  box.querySelectorAll('[data-wk-mode]').forEach((b) => b.addEventListener('click', () => { setMode(b.dataset.wkMode); redraw(); }));
  box.querySelectorAll('[data-wk-shift]').forEach((b) => b.addEventListener('click', () => { wkOffset = Math.max(-4, Math.min(11, wkOffset + Number(b.dataset.wkShift))); wkDay = null; redraw(); }));
  box.querySelector('[data-wk-today]')?.addEventListener('click', () => { wkOffset = 0; wkDay = null; redraw(); });
  box.querySelectorAll('[data-wk-day]').forEach((b) => b.addEventListener('click', () => { wkDay = b.dataset.wkDay; redraw(); }));
  box.querySelectorAll('[data-wk-open-day]').forEach((b) => b.addEventListener('click', () => { wkDay = b.dataset.wkOpenDay; setMode('day'); redraw(); }));
  box.querySelectorAll('[data-wk-item]').forEach((b) => b.addEventListener('click', (e) => { if (e.target.closest('[data-wk-stop]')) return; openAgendaModalReal(b.dataset.wkItem); }));
  box.querySelectorAll('[data-wk-google]').forEach((b) => b.addEventListener('click', (e) => { if (e.target.closest('[data-wk-stop]')) return; if (b.dataset.wkGoogle) window.open(b.dataset.wkGoogle, '_blank', 'noopener'); }));
}

// Encontros em dupla (Dez 2026): one shared meeting is one row per student
// (same shared_meeting_id); the agenda shows it once, with every name.
function dedupeShared(items, clients) {
  const names = new Map(clients.map((c) => [c.id, c.full_name]));
  const seen = new Map();
  const out = [];
  items.forEach((it) => {
    if (!it.shared_meeting_id) { out.push(it); return; }
    const first = seen.get(it.shared_meeting_id);
    if (first) { first._partners.push(it.related_student_id); return; }
    const copy = { ...it, _partners: [] };
    seen.set(it.shared_meeting_id, copy); out.push(copy);
  });
  return out.map((it) => (it._partners?.length
    ? { ...it, _together: [it.related_student_id, ...it._partners].map((id) => (names.get(id) || '').split(' ')[0]).filter(Boolean).join(' + ') }
    : it));
}

async function renderProductionAgenda() {
  const calendarStatus = await getCalendarStatus();
  realCalendarStatus = calendarStatus;
  calendarConnected = calendarStatus.connected;
  googleEvents = await loadGoogleEvents();
  const [allItems, weekClients, openRequests] = await Promise.all([loadRealAgendaItems(), loadRealClients(), loadOpenRequests()]);
  const items = dedupeShared(allItems, weekClients);
  const itemsByDay = buildItemsByDayReal(items);
  wkItems = await buildWeekItems(items, weekClients);

  content.innerHTML = `
    <div class="flex items-center justify-between flex-wrap gap-3 mb-6">
      <div>
        <p class="text-white/40 text-sm mb-1">Agenda</p>
        <h1 class="text-3xl font-serif">Sua Agenda</h1>
      </div>
      <div class="flex items-center gap-2">
        <button type="button" id="new-agenda-item-real" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">+ Novo Encontro</button>
        <a href="recordings.html" class="btn-ghost">Gravações e Transcrições →</a>
      </div>
    </div>
    ${renderGoogleCalendarCard(calendarStatus)}
    <div data-wk-card>${weekCardHtml()}</div>
    ${openRequestsCardHtml(openRequests, new Map(weekClients.map((c) => [c.id, c.full_name])))}
    ${awaitingRescheduleCard(awaitingReschedule(items), weekClients)}
    ${renderPendenciasStripReal(items)}
    <p class="text-xs uppercase mb-3 mt-2" style="color:var(--muted);letter-spacing:.12em;">Mês</p>
    ${renderCalendarReal(itemsByDay)}
  `;
  wireWeekCard(content);

  content.querySelector('#connect-google-calendar')?.addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Conectando...';
    const { data, error } = await supabase.functions.invoke('google-calendar-auth-start');
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Connect Google Calendar'; return; }
    window.location.href = data.url;
  });
  content.querySelector('#reconnect-google-calendar')?.addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Reconectando...';
    const { data: discData, error: discErr } = await supabase.functions.invoke('google-calendar-disconnect');
    if (discErr || discData?.error) { toast(discData?.error || discErr.message, { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Reconectar Google'; return; }
    const { data, error } = await supabase.functions.invoke('google-calendar-auth-start');
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Reconectar Google'; return; }
    window.location.href = data.url;
  });

  content.querySelector('#new-agenda-item-real').addEventListener('click', () => openQuickScheduleModalReal(dateKey(new Date())));
  content.querySelectorAll('[data-resched-new]').forEach((b) => b.addEventListener('click', () => openQuickScheduleModalReal(dateKey(new Date()), b.dataset.reschedNew || undefined)));
  dropGoogleEventsOfRescheduled(items).catch(() => {});
  wireRequests(content, openRequests, () => renderProductionAgenda());
  content.querySelector('#cal-prev').addEventListener('click', () => { viewDate.setMonth(viewDate.getMonth() - 1); renderProductionAgenda(); });
  content.querySelector('#cal-next').addEventListener('click', () => { viewDate.setMonth(viewDate.getMonth() + 1); renderProductionAgenda(); });
  content.querySelector('#cal-today').addEventListener('click', () => { viewDate = new Date(); viewDate.setDate(1); viewDate.setHours(0, 0, 0, 0); renderProductionAgenda(); });
  content.querySelectorAll('[data-cal-day]').forEach((cell) => {
    cell.addEventListener('click', (e) => {
      if (e.target.closest('[data-agenda-item]') || e.target.closest('[data-cal-more]') || e.target.closest('[data-google-event]')) return;
      openQuickScheduleModalReal(cell.dataset.calDay);
    });
  });
  content.querySelectorAll('[data-cal-more]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); openDayListModalReal(btn.dataset.calMore, itemsByDay); });
  });
  content.querySelectorAll('[data-agenda-item]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); openAgendaModalReal(btn.dataset.agendaItem); });
  });
}

if (isProductionEnvironment()) {
  renderProductionAgenda();
  // Real client workspace shortcut (admin/client-onboarding.html's
  // "Agendar encontro" button) — a link with ?client=<uuid>, not a second
  // meeting-creation UI. Pre-opens the same real modal with that client
  // already selected.
  const presetClient = new URLSearchParams(location.search).get('client');
  if (presetClient) openQuickScheduleModalReal(dateKey(new Date()), presetClient, new URLSearchParams(location.search).get('type') || undefined);
} else {
  render();
}

// google-calendar-callback redirects back here with ?calendar=connected|
// denied|error(&reason=...) — surface it once, then scrub the URL so a
// refresh doesn't keep re-showing the toast.
const calendarParam = new URLSearchParams(location.search).get('calendar');
if (calendarParam) {
  const CALENDAR_TOAST = {
    connected: { text: 'Google Calendar conectado com sucesso.' },
    denied: { text: 'Conexão com o Google Calendar cancelada.', tone: 'error' },
    error: { text: 'Não foi possível conectar o Google Calendar.', tone: 'error' },
  };
  const t = CALENDAR_TOAST[calendarParam];
  if (t) toast(t.text, t.tone ? { tone: t.tone } : undefined);
  const cleanUrl = new URL(location.href);
  cleanUrl.searchParams.delete('calendar');
  cleanUrl.searchParams.delete('reason');
  history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search);
}

// Deep-link ("agenda.html?item=<id>") — jump straight into that item's edit
// modal instead of making her hunt for it.
const deepLinkItemId = new URLSearchParams(location.search).get('item');
if (deepLinkItemId) {
  if (isProductionEnvironment()) openAgendaModalReal(deepLinkItemId);
  else openAgendaModal(deepLinkItemId);
}
