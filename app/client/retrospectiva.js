// Retrospectiva da jornada (Dez 2026) — a positive-framed check-in Nay adds
// to any encounter (Encontros → Personalizar → Atividades do app). Each one
// is a row in retrospectives; the unfinished one is saved as she goes, so
// she can stop and come back. Questions: shared/retrospective-questions.js.
import { getCurrentClientContext } from '../shared/client-context.js';
import { supabase } from '../shared/supabase-client.js';
import { renderShell, toast, initClientSwitcher, formatDate } from '../shared/ui.js';
import { RETRO_SECTIONS, RETRO_QUESTIONS, isOptional } from '../shared/retrospective-questions.js';

const ctx = await getCurrentClientContext('../login.html', { page: 'retrospectiva' });
if (!ctx) throw new Error('not authorized');
const clientId = ctx.clientId;
// The team viewing as the student (?ver_como=) only reads: the database lets
// only the student herself start or answer one, so show a read-only preview.
const viewAs = !!ctx.viewAs;
const first = String(ctx.client?.full_name || '').trim().split(/\s+/)[0] || '';
document.body.innerHTML = renderShell({ role: 'client', program: ctx.client?.program_slug, active: 'program.html', title: 'Retrospectiva' });
initClientSwitcher();
const content = document.getElementById('app-content');
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let rows = [];
let current = null; // the retrospective being filled
let starting = false;

async function load() {
  const { data } = await supabase.from('retrospectives').select('*').eq('client_id', clientId).order('created_at', { ascending: false });
  rows = data || [];
  current = rows.find((r) => r.status === 'in_progress') || null;
}

// --- autosave ---------------------------------------------------------------
let saveTimer = null;
function collect(form) {
  const a = {};
  RETRO_QUESTIONS.forEach((q) => {
    if (q.type === 'multi') a[q.key] = [...form.querySelectorAll(`[name="${q.key}"]:checked`)].map((i) => i.value);
    else if (q.type === 'scale' || q.type === 'choice') { const v = form.querySelector(`[name="${q.key}"]:checked`)?.value; if (v != null) a[q.key] = q.type === 'scale' ? Number(v) : v; }
    else { const v = form.querySelector(`[name="${q.key}"]`)?.value.trim(); if (v) a[q.key] = v; }
  });
  return a;
}
function queueSave(form) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    current.answers = collect(form);
    await supabase.from('retrospectives').update({ answers: current.answers, updated_at: new Date().toISOString() }).eq('id', current.id);
    const n = form.querySelector('[data-saved]'); if (n) n.textContent = 'Salvo automaticamente ✓';
  }, 700);
}

// --- views ------------------------------------------------------------------
function questionHtml(q, a) {
  const v = a[q.key];
  const label = `<p class="retro-q">${esc(q.label)}</p>`;
  if (q.type === 'textarea') return `<div class="retro-item">${label}<textarea name="${q.key}" rows="3" class="field" placeholder="${esc(q.placeholder || '')}">${esc(v || '')}</textarea></div>`;
  if (q.type === 'text') return `<div class="retro-item">${label}<input name="${q.key}" class="field" placeholder="${esc(q.placeholder || '')}" value="${esc(v || '')}" maxlength="60"></div>`;
  if (q.type === 'scale') return `<div class="retro-item">${label}<div class="retro-scale">${Array.from({ length: 11 }, (_, i) => `<label><input type="radio" name="${q.key}" value="${i}" ${v === i ? 'checked' : ''}><span>${i}</span></label>`).join('')}</div><div class="retro-ends"><span>${esc(q.low)}</span><span>${esc(q.high)}</span></div></div>`;
  if (q.type === 'choice') return `<div class="retro-item">${label}<div class="retro-chips">${q.options.map((o) => `<label><input type="radio" name="${q.key}" value="${esc(o)}" ${v === o ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div></div>`;
  return `<div class="retro-item">${label}<div class="retro-chips">${q.options.map((o) => `<label><input type="checkbox" name="${q.key}" value="${esc(o)}" ${(v || []).includes(o) ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div></div>`;
}

function formView() {
  const a = current.answers || {};
  content.innerHTML = `
    <a href="program.html" class="btn-text mb-5 inline-block">&larr; Minha Jornada</a>
    <section class="os-paper retro">
      <h1 class="os-paper-title os-serif">Retrospectiva da jornada</h1>
      <p class="os-paper-sub">${first ? `${esc(first)}, este` : 'Este'} é um momento para revisitar a sua jornada e tudo o que você já construiu. Não existe resposta certa: conte como você se sente, com sinceridade. Leva uns 8 minutos e salva sozinha, então você pode parar e voltar depois.</p>
      <form id="retro-form">
        ${RETRO_SECTIONS.map((s, i) => `
          <div class="retro-sec"><p class="retro-step">${i + 1} de ${RETRO_SECTIONS.length}</p><h2 class="os-serif">${esc(s.title)}</h2>${s.intro ? `<p class="retro-intro">${esc(s.intro)}</p>` : ''}
            ${s.questions.map((q) => questionHtml(q, a)).join('')}</div>`).join('')}
        ${viewAs ? '<p class="retro-saved" style="margin-top:14px;">Visualização da equipe: só a aluna pode responder e enviar.</p>' : '<div class="retro-foot"><span data-saved class="retro-saved"></span><button type="submit" class="btn-primary">Enviar minha retrospectiva ✦</button></div>'}
      </form>
    </section>`;
  const form = content.querySelector('#retro-form');
  if (viewAs) { form.querySelectorAll('input, textarea').forEach((i) => { i.disabled = true; }); form.addEventListener('submit', (e) => e.preventDefault()); return; }
  form.addEventListener('input', () => queueSave(form));
  form.addEventListener('change', () => queueSave(form));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const answers = collect(form);
    const missing = RETRO_QUESTIONS.filter((q) => !isOptional(q) && (answers[q.key] == null || (Array.isArray(answers[q.key]) && !answers[q.key].length)));
    if (missing.length) {
      toast(`Falta${missing.length > 1 ? 'm' : ''} ${missing.length} resposta${missing.length > 1 ? 's' : ''} — pode ser curtinho!`, { tone: 'error' });
      const el = form.querySelector(`[name="${missing[0].key}"]`); el?.closest('.retro-item')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    clearTimeout(saveTimer);
    const { error } = await supabase.from('retrospectives').update({ answers, status: 'submitted', submitted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', current.id);
    if (error) { btn.disabled = false; toast('Não foi possível enviar agora. Tente de novo em instantes.', { tone: 'error' }); return; }
    await load(); doneView(true);
  });
}

function doneView(justSent = false) {
  const last = rows.find((r) => r.status === 'submitted');
  const a = last?.answers || {};
  const canStart = !viewAs && (!last || Date.now() - new Date(last.submitted_at).getTime() > 30 * 86400e3);
  content.innerHTML = `
    <a href="program.html" class="btn-text mb-5 inline-block">&larr; Minha Jornada</a>
    <section class="os-paper retro">
      ${last ? `
        <p class="retro-step">${justSent ? 'Retrospectiva recebida' : `Enviada em ${formatDate(last.submitted_at)}`}</p>
        <h1 class="os-paper-title os-serif">${justSent ? `Obrigada${first ? `, ${esc(first)}` : ''}! ✦` : 'Sua retrospectiva'}</h1>
        <p class="os-paper-sub">Estas são as conquistas que você destacou. A Nay vai ler tudo com atenção para seguir ajustando a jornada para você.</p>
        ${(a.mudancas || []).length ? `<p class="retro-q">Mudanças que você já percebe</p><div class="retro-chips is-static">${a.mudancas.map((m) => `<span>${esc(m)}</span>`).join('')}</div>` : ''}
        ${a.orgulho ? `<p class="retro-q">Do que você se orgulha</p><blockquote class="retro-quote">${esc(a.orgulho)}</blockquote>` : ''}
        ${a.proxima_conquista ? `<p class="retro-q">Sua próxima conquista</p><blockquote class="retro-quote">${esc(a.proxima_conquista)}</blockquote>` : ''}
        ${rows.filter((r) => r.status === 'submitted').length > 1 ? `<p class="retro-q">Suas retrospectivas</p><ul class="retro-hist">${rows.filter((r) => r.status === 'submitted').map((r) => `<li>${formatDate(r.submitted_at)}${r.answers?.palavra ? ` · “${esc(r.answers.palavra)}”` : ''}</li>`).join('')}</ul>` : ''}
      ` : `<h1 class="os-paper-title os-serif">Retrospectiva da jornada</h1><p class="os-paper-sub">Revisite a sua jornada: de onde você partiu, suas conquistas até aqui e o que vem pela frente.</p>`}
      ${canStart ? `<button type="button" class="btn-primary" id="start" style="margin-top:14px;">${last ? 'Fazer uma nova retrospectiva' : 'Começar minha retrospectiva'}</button>` : ''}
    </section>`;
  content.querySelector('#start')?.addEventListener('click', start);
}

async function start() {
  if (starting) return; starting = true;
  const { data, error } = await supabase.from('retrospectives').insert({ client_id: clientId, status: 'in_progress', answers: {} }).select('*').single();
  starting = false;
  if (error) { toast('Não foi possível começar agora.', { tone: 'error' }); return; }
  current = data; formView();
}

await load();
if (current) formView();
else if (viewAs && !rows.length) { current = { answers: {} }; formView(); }
else if (!rows.length) await start();
else doneView();
