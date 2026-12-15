// Inteligência da turma (Dez 2026). Only the people on
// public.insights_viewers (Nay and Tami for now) see it — enforced in the
// database (turma_insights RLS, can_view_insights()) and in turma-insights.
// Pick a period, see how many meetings it covers, then generate: the server
// reads only that period's transcripts and the team's notes, so each run
// costs only what it needs. Past analyses stay listed and can be reopened.
import { supabase } from '../shared/supabase-client.js';
import { getCurrentProfile } from '../shared/supabase-auth.js';
import { renderShell, formatDateTime, toast } from '../shared/ui.js';

const profile = await getCurrentProfile();
const { data: allowed } = profile ? await supabase.rpc('can_view_insights') : { data: false };
if (!profile || !['admin', 'assistant'].includes(profile.role) || allowed !== true) {
  location.href = profile ? 'agenda.html' : `../login.html?next=${encodeURIComponent(location.pathname)}`;
  throw new Error('not authorized');
}
document.body.innerHTML = renderShell({ role: profile.role, active: 'inteligencia.html', title: 'Inteligência da turma' });
const content = document.getElementById('app-content');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LV = { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Prioridade baixa' };
const LVS = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };
const LVD = { alta: 'Risco de desistir, travas que se repetem ou sobrecarga', media: 'Trava clara, mas está avançando', baixa: 'Em dia, segue o plano' };
const lv = (x) => (['alta', 'media', 'baixa'].includes(x) ? x : 'media');
const ORDER = { alta: 0, media: 1, baixa: 2 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const br = (v) => (v ? String(v).slice(0, 10).split('-').reverse().join('/') : '');
const periodOf = (run) => run?.result?.periodo || (run?.period_from && run?.period_to ? `${br(run.period_from)} a ${br(run.period_to)}` : run?.period_from ? `${br(run.period_from)} em diante` : run?.period_to ? `até ${br(run.period_to)}` : 'todo o período');

let runs = [];
let shown = null; // the analysis on screen
let current = null; // newest run of any status
let tab = 'prio';
let pollTimer = null;
let range = { from: '', to: '', quick: 7 };
let estimate = '';

const names = () => Object.fromEntries((shown?.sources || []).map((s) => [s.id, s.nome]));
const first = (id) => String(names()[id] || '').split(' ')[0];

function setQuick(days) {
  range.quick = days;
  if (!days) { range.from = ''; range.to = ''; } else {
    const to = new Date(); const f = new Date(); f.setDate(f.getDate() - days + 1);
    range.from = iso(f); range.to = iso(to);
  }
}

// São Paulo midnight = 03:00 UTC.
async function countPeriod() {
  let q = supabase.from('google_meet_drive_artifacts').select('client_id, drive_created_time')
    .eq('artifact_type', 'transcript').is('ignored_at', null).not('client_id', 'is', null).not('transcript_text', 'is', null);
  if (DATE.test(range.from)) q = q.gte('drive_created_time', `${range.from}T03:00:00Z`);
  if (DATE.test(range.to)) { const d = new Date(`${range.to}T03:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); q = q.lt('drive_created_time', d.toISOString()); }
  const { data, error } = await q;
  if (error) { estimate = '<span class="ti-err">Não foi possível contar os encontros.</span>'; return 0; }
  const n = data.length; const p = new Set(data.map((x) => x.client_id)).size;
  estimate = n
    ? `<b>${n}</b> ${n === 1 ? 'encontro transcrito' : 'encontros transcritos'} de <b>${p}</b> ${p === 1 ? 'participante' : 'participantes'} neste período. A análise lê só esse material, mais as anotações da equipe.`
    : 'Nenhum encontro transcrito neste período. A análise ainda pode usar anotações da agenda e do WhatsApp, se houver.';
  return n;
}

async function load({ keepShown = false } = {}) {
  const { data } = await supabase.from('turma_insights').select('*').order('created_at', { ascending: false }).limit(30);
  runs = data || [];
  current = runs[0] || null;
  const done = runs.filter((r) => r.status === 'done');
  if (!keepShown || !shown) shown = done[0] || null;
  else shown = done.find((r) => r.id === shown.id) || done[0] || null;
  await countPeriod();
  render();
  clearTimeout(pollTimer);
  if (current?.status === 'running') pollTimer = setTimeout(() => load({ keepShown: true }), 8000);
}

function statusLine() {
  if (current?.status === 'running') return `A IA está lendo os encontros de ${esc(periodOf(current))}… leva alguns minutos; esta página atualiza sozinha.`;
  if (current?.status === 'error') return `<span class="ti-err">A última análise não terminou: ${esc(current.error || 'erro desconhecido')}</span>`;
  return '';
}

function render() {
  const r = shown?.result;
  const running = current?.status === 'running';
  const done = runs.filter((x) => x.status === 'done');
  content.innerHTML = `
    <div class="ti-head"><span class="ti-pill">Só Nay e Tami veem esta página</span>
      <h1 class="ti-h1">Inteligência da turma</h1>
      <p class="ti-sub">A IA lê as transcrições dos encontros e as anotações da equipe do período escolhido e mostra as prioridades: quem precisa de atenção agora, o que cada participante precisa e quer, temas para o grupo e padrões que se repetem. A IA sugere; a decisão é da Nay.</p></div>
    <section class="ti-period" aria-labelledby="ti-ph">
      <h2 id="ti-ph">Nova análise · período</h2>
      <div class="ti-prow">
        <label>De<input type="date" id="ti-from" value="${esc(range.from)}"></label>
        <label>Até<input type="date" id="ti-to" value="${esc(range.to)}"></label>
        <div class="ti-quick">${[[7, 'Últimos 7 dias'], [15, '15 dias'], [30, '30 dias'], [0, 'Tudo']].map(([d, l]) => `<button type="button" data-q="${d}" aria-pressed="${range.quick === d}">${l}</button>`).join('')}</div>
      </div>
      <div class="ti-pfoot">
        <p class="ti-est">${estimate}</p>
        <div><button class="btn-primary" id="ti-run" ${running ? 'disabled' : ''}>${running ? 'Analisando…' : 'Gerar análise do período'}</button>
          <div class="ti-status">${statusLine()}</div></div>
      </div>
    </section>
    ${done.length > 1 ? `<div class="ti-prow ti-hist" style="margin-bottom:14px"><label>Análises anteriores<select id="ti-hist">${done.map((x) => `<option value="${x.id}" ${x.id === shown?.id ? 'selected' : ''}>${esc(periodOf(x))} · feita em ${esc(formatDateTime(x.finished_at || x.created_at))}</option>`).join('')}</select></label></div>` : ''}
    ${r ? `
      <section class="os-paper">
        <div class="ti-sumhead"><div><span class="ti-per">${esc(periodOf(shown))}</span><h2 class="os-paper-title" style="margin:0">Resumo da turma</h2></div>
          <span class="ti-lab">Feita em ${esc(formatDateTime(shown.finished_at || shown.created_at))}</span></div>
        <p style="margin:12px 0 0;color:#4a3a2e;font-size:15px;max-width:80ch">${esc(r.resumo)}</p>
        <div class="ti-prio">${['alta', 'media', 'baixa'].map((k) => `<a href="#ti-g-${k}" class="${k}" data-go="${k}"><b>${(r.alunas || []).filter((a) => lv(a.atencao) === k).length}</b><span>${LV[k]}</span><small>${LVD[k]}</small></a>`).join('')}</div>
      </section>
      <div class="ti-tabs" role="tablist">
        ${[['prio', 'Prioridades'], ['necessidades', 'Necessidades e desejos'], ['conteudo', 'Ideias de conteúdo'], ['padroes', 'Padrões da turma'], ['fontes', 'Fontes']].map(([k, l]) => `<button class="ti-tab" role="tab" data-t="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}
      </div>
      <section>${view(r)}</section>`
    : `<section class="os-paper ti-empty"><h2 class="os-paper-title">Ainda não há análise</h2>
        <p class="os-paper-sub" style="max-width:52ch;margin:8px auto 0">Escolha o período acima e clique em "Gerar análise do período".</p></section>`}
  `;
  const onDate = () => { range.from = content.querySelector('#ti-from').value; range.to = content.querySelector('#ti-to').value; range.quick = null; countPeriod().then(render); };
  content.querySelector('#ti-from').addEventListener('change', onDate);
  content.querySelector('#ti-to').addEventListener('change', onDate);
  content.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => { setQuick(Number(b.dataset.q)); countPeriod().then(render); }));
  content.querySelector('#ti-run')?.addEventListener('click', start);
  content.querySelector('#ti-hist')?.addEventListener('change', (e) => { shown = runs.find((x) => x.id === e.target.value) || shown; render(); });
  content.querySelectorAll('.ti-tab').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.t; render(); }));
  content.querySelectorAll('[data-go]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault(); const k = a.dataset.go;
    if (tab !== 'prio') { tab = 'prio'; render(); }
    document.getElementById(`ti-g-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

const sorted = (r) => [...(r.alunas || [])].sort((x, y) => ORDER[lv(x.atencao)] - ORDER[lv(y.atencao)] || String(names()[x.id]).localeCompare(String(names()[y.id])));

function view(r) {
  if (tab === 'prio') {
    return ['alta', 'media', 'baixa'].map((k) => {
      const list = sorted(r).filter((a) => lv(a.atencao) === k);
      return `<div class="ti-group" id="ti-g-${k}"><h2 class="ti-ghead ${k}"><i></i>${LV[k]} <small>· ${list.length} ${list.length === 1 ? 'participante' : 'participantes'}</small></h2>
        ${list.length ? `<div class="ti-grid">${list.map((a) => `
          <article class="os-paper ti-card ${k}">
            <div class="ti-row"><a class="ti-name" href="client-onboarding.html?id=${encodeURIComponent(a.id)}">${esc(names()[a.id] || 'Participante')}</a><span class="ti-lvl ${k}">${LVS[k]}</span></div>
            <p style="margin:0;font-size:14px">${esc(a.motivo)}</p>
            ${a.citacao ? `<p class="ti-q">“${esc(a.citacao)}”</p>` : ''}
            <div class="ti-next"><span class="ti-lab">Próximo passo sugerido</span><br>${esc(a.proximo_passo)}</div>
          </article>`).join('')}</div>` : `<p class="ti-none">Ninguém com ${LV[k].toLowerCase()} neste período.</p>`}</div>`;
    }).join('');
  }
  if (tab === 'necessidades') {
    return `<div class="os-paper" style="overflow-x:auto;margin-top:12px"><table class="ti-table"><thead><tr><th>Participante</th><th>Prioridade</th><th>O que precisa</th><th>O que quer</th></tr></thead><tbody>
      ${sorted(r).map((a) => `<tr><td><b>${esc(names()[a.id] || '')}</b></td><td><span class="ti-lvl ${lv(a.atencao)}">${LVS[lv(a.atencao)]}</span></td>
        <td><div class="ti-tags">${(a.necessidades || []).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div></td>
        <td><div class="ti-tags">${(a.desejos || []).map((n) => `<span class="ti-tag w">${esc(n)}</span>`).join('')}</div></td></tr>`).join('')}
    </tbody></table></div>`;
  }
  if (tab === 'conteudo') {
    return `<div class="ti-grid" style="margin-top:12px">${(r.conteudos || []).map((c) => `
      <article class="os-paper" style="display:grid;gap:8px"><div class="ti-row"><h3 class="os-paper-h" style="margin:0">${esc(c.titulo)}</h3><span class="ti-fmt">${esc(c.formato)}</span></div>
        <p style="margin:0;font-size:14px">${esc(c.por_que)}</p>
        <div class="ti-tags">${(c.alunas || []).map(first).filter(Boolean).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div></article>`).join('')}</div>`;
  }
  if (tab === 'padroes') {
    return `<div style="display:grid;gap:14px;margin-top:12px">${(r.padroes || []).map((p) => `
      <article class="os-paper" style="display:grid;gap:8px"><div class="ti-row"><h3 class="os-paper-h" style="margin:0">${esc(p.padrao)}</h3><span class="ti-fmt">${(p.alunas || []).length} participantes</span></div>
        <div class="ti-tags">${(p.alunas || []).map(first).filter(Boolean).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div>
        <p style="margin:0;font-size:14px"><span class="ti-lab">Sugestão para o programa</span><br>${esc(p.sugestao)}</p></article>`).join('')}</div>`;
  }
  return `<div class="os-paper" style="overflow-x:auto;margin-top:12px"><p class="os-paper-sub" style="margin:0 0 10px">Material que a IA leu nesta análise.</p><table class="ti-table"><thead><tr><th>Participante</th><th>Transcrições</th><th>Anotações</th></tr></thead><tbody>
    ${(shown.sources || []).map((s) => `<tr><td>${esc(s.nome)}</td><td>${s.transcricoes == null ? '—' : Number(s.transcricoes) || 0}</td><td>${s.anotacoes == null ? '—' : Number(s.anotacoes) || 0}</td></tr>`).join('')}
  </tbody></table></div>`;
}

async function start(e) {
  e.target.disabled = true; e.target.textContent = 'Iniciando…';
  const body = { action: 'run' };
  if (DATE.test(range.from)) body.from = range.from;
  if (DATE.test(range.to)) body.to = range.to;
  const { data, error } = await supabase.functions.invoke('turma-insights', { body });
  if (error || data?.error) {
    let msg = data?.error;
    if (!msg && error?.context?.json) { try { msg = (await error.context.json()).error; } catch { /* ignore */ } }
    toast(msg || error?.message || 'Não foi possível iniciar a análise.', { tone: 'error' });
    e.target.disabled = false; e.target.textContent = 'Gerar análise do período';
    return;
  }
  toast(data?.already ? 'Já há uma análise em andamento.' : 'Análise iniciada. Leva alguns minutos; esta página atualiza sozinha.');
  load();
}

setQuick(7);
load();
