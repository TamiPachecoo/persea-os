// Student meeting requests, team side (Dez 2026). Students ask from their
// Encontros page (client/encontros.js): a "Checkpoint rápido" (30 min,
// counted against clients.checkpoints_included) or an "Encontro mais longo"
// (she explains the situation; Nay decides: adapt one of her encounters, or
// suggest another way). Shown on Nay's agenda and on each student's page.
import { supabase } from '../shared/supabase-client.js';
import { card, toast, openModal, formatDate } from '../shared/ui.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND = { checkpoint: ['☎️', 'Checkpoint rápido (30 min)'], encounter: ['👤', 'Encontro mais longo'], other: ['💬', 'Pedido de reunião'] };
const STATUS = { pending: 'Aguardando você', assigned: 'Agendado', done: 'Respondido' };

export async function loadOpenRequests(clientId = null) {
  let q = supabase.from('meeting_requests').select('*').order('created_at', { ascending: false });
  if (clientId) q = q.eq('client_id', clientId); else q = q.neq('status', 'done');
  const { data } = await q;
  return data || [];
}

export async function checkpointBalance(client) {
  const { count } = await supabase.from('agenda_items').select('id', { count: 'exact', head: true })
    .eq('related_student_id', client.id).eq('type', 'checkpoint').in('status', ['upcoming', 'completed']);
  const included = client.checkpoints_included;
  return { included: included == null ? null : Number(included), used: count || 0 };
}

function requestRow(r, studentName) {
  const [ico, label] = KIND[r.kind] || KIND.other;
  return `
    <div class="py-3" style="border-top:1px solid var(--line);" data-req-row="${esc(r.id)}">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <p class="text-sm" style="font-weight:500;">${ico} ${studentName ? `${esc(studentName)} · ` : ''}${label}</p>
        <span class="text-xs" style="color:${r.status === 'done' ? 'var(--muted)' : 'var(--gold)'};">${STATUS[r.status] || r.status} · ${formatDate(r.created_at)}</span>
      </div>
      <p class="text-sm mt-1" style="white-space:pre-line;overflow-wrap:anywhere;">${esc(r.reason)}</p>
      ${r.preferred_times ? `<p class="text-xs mt-1" style="color:var(--muted);">Melhores horários: ${esc(r.preferred_times)}</p>` : ''}
      ${r.resolution ? `<p class="text-xs mt-2" style="color:var(--muted);white-space:pre-line;"><b>Sua resposta:</b> ${esc(r.resolution)}</p>` : ''}
      ${r.status !== 'done' ? `
        <div class="flex gap-2 flex-wrap mt-2">
          <a class="btn-primary" style="padding:7px 14px;font-size:12px;" href="${r.kind === 'checkpoint' ? `agenda.html?client=${esc(r.client_id)}&type=checkpoint` : `agenda.html?client=${esc(r.client_id)}`}" data-req-schedule="${esc(r.id)}">Agendar</a>
          <button type="button" class="btn-ghost" style="padding:7px 14px;font-size:12px;" data-req-answer="${esc(r.id)}">Responder</button>
        </div>` : ''}
    </div>`;
}

// For Nay's agenda: every open request, with the student's name.
export function openRequestsCardHtml(list, names) {
  if (!list.length) return '';
  return card(`
    <p class="text-sm mb-1" style="font-weight:500;">Pedidos das alunas</p>
    <p class="text-xs mb-1" style="color:var(--muted);">Checkpoints rápidos e pedidos de encontro mais longo. Agende, ou responda com a sua sugestão (ela vê a resposta no app).</p>
    ${list.map((r) => requestRow(r, names.get(r.client_id) || 'Aluna')).join('')}`, 'mb-6');
}

// For the student's page: her requests + her checkpoints.
export function studentRequestsCardHtml(list, bal, { canEditCheckpoints }) {
  const left = bal.included == null ? null : Math.max(0, bal.included - bal.used);
  return card(`
    <div class="flex items-center justify-between gap-3 flex-wrap mb-1">
      <p class="text-sm" style="font-weight:500;">Pedidos de encontro e checkpoints</p>
      <p class="text-xs" style="color:var(--muted);">Checkpoints: ${bal.used} usado${bal.used === 1 ? '' : 's'}${bal.included == null ? ' · quantidade não definida' : ` de ${bal.included} · ${left} disponíve${left === 1 ? 'l' : 'is'}`}</p>
    </div>
    ${canEditCheckpoints ? `
      <form id="checkpoints-form" class="flex items-center gap-2 flex-wrap mt-2">
        <label class="text-xs" style="color:var(--muted);">Checkpoints de 30 min no contrato dela</label>
        <input name="n" type="number" min="0" max="50" class="field text-sm" style="width:90px;" value="${bal.included ?? ''}" placeholder="—" />
        <button type="submit" class="btn-ghost" style="padding:7px 14px;font-size:12px;">Salvar</button>
      </form>` : ''}
    ${list.length ? list.map((r) => requestRow(r, null)).join('') : '<p class="text-xs mt-3" style="color:var(--muted);">Nenhum pedido até agora.</p>'}`, 'mb-6');
}

export function wireRequests(root, list, onChange, { clientId = null } = {}) {
  const byId = new Map(list.map((r) => [r.id, r]));
  root.querySelectorAll('[data-req-answer]').forEach((b) => b.addEventListener('click', () => {
    const r = byId.get(b.dataset.reqAnswer);
    if (!r) return;
    const { el, close } = openModal({
      title: 'Responder pedido',
      bodyHtml: `
        <form id="req-answer-form" class="space-y-3">
          <p class="text-sm" style="white-space:pre-line;">${esc(r.reason)}</p>
          <label class="text-xs block" style="color:var(--muted);">Sua resposta (ela vê no app)</label>
          <textarea name="resolution" rows="5" class="field text-sm" required placeholder="${r.kind === 'encounter' ? 'Ex.: Vamos adaptar o seu próximo encontro para isso. Já te mando os horários.' : 'Ex.: Te chamo no WhatsApp para marcarmos.'}"></textarea>
          <div class="flex justify-end gap-2"><button type="button" class="btn-ghost" data-cancel>Cancelar</button><button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Enviar resposta</button></div>
        </form>`,
    });
    el.querySelector('[data-cancel]').addEventListener('click', close);
    el.querySelector('#req-answer-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = String(new FormData(e.target).get('resolution') || '').trim();
      if (!text) return;
      const { data: { user } } = await supabase.auth.getUser();
      const { error } = await supabase.from('meeting_requests').update({ resolution: text, status: 'done', resolved_at: new Date().toISOString(), resolved_by: user?.id || null }).eq('id', r.id);
      if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
      close(); toast('Resposta enviada — ela vê no app.'); onChange();
    });
  }));
  // Scheduling from a request marks it Agendado (the agenda opens with her preselected).
  root.querySelectorAll('[data-req-schedule]').forEach((a) => a.addEventListener('click', () => {
    supabase.from('meeting_requests').update({ status: 'assigned' }).eq('id', a.dataset.reqSchedule).then(() => {});
  }));
  root.querySelector('#checkpoints-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = String(new FormData(e.target).get('n') ?? '').trim();
    const n = raw === '' ? null : Number(raw);
    if (n != null && (!Number.isInteger(n) || n < 0 || n > 50)) { toast('Use um número de 0 a 50.', { tone: 'error' }); return; }
    const { error } = await supabase.from('clients').update({ checkpoints_included: n }).eq('id', clientId);
    if (error) { toast(`Não foi possível salvar: ${error.message}`, { tone: 'error' }); return; }
    toast('Checkpoints atualizados.'); onChange();
  });
}
