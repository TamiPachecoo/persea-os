// Inteligência da turma (Dez 2026, preview — not in the menu yet; reached by
// its link). Shows the latest analysis turma-insights made from the Meet
// transcripts and the team's notes, and lets the team (admin or assistant)
// start a new one. The analysis runs in the background on the server; this
// page polls public.turma_insights until it finishes.
import { supabase } from '../shared/supabase-client.js';
import { getCurrentProfile } from '../shared/supabase-auth.js';
import { renderShell, formatDateTime, toast } from '../shared/ui.js';

const profile = await getCurrentProfile();
if (!profile || !['admin', 'assistant'].includes(profile.role)) {
  location.href = `../login.html?next=${encodeURIComponent(location.pathname)}`;
  throw new Error('not authorized');
}
document.body.innerHTML = renderShell({ role: profile.role, active: 'inteligencia.html', title: 'Inteligência da turma' });
const content = document.getElementById('app-content');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LV = { alta: 'Atenção alta', media: 'Atenção média', baixa: 'Em dia' };
const lv = (x) => (['alta', 'media', 'baixa'].includes(x) ? x : 'media');
const ORDER = { alta: 0, media: 1, baixa: 2 };

let latest = null; // last finished analysis
let current = null; // newest run of any status
let tab = 'atencao';
let pollTimer = null;
let transcriptStats = { total: 0, withText: 0 };

const names = () => Object.fromEntries((latest?.sources || []).map((s) => [s.id, s.nome]));
const first = (id) => String(names()[id] || '').split(' ')[0];

async function load() {
  const [{ data: runs }, tAll, tText] = await Promise.all([
    supabase.from('turma_insights').select('*').order('created_at', { ascending: false }).limit(10),
    supabase.from('google_meet_drive_artifacts').select('id', { count: 'exact', head: true }).eq('artifact_type', 'transcript').is('ignored_at', null).not('client_id', 'is', null),
    supabase.from('google_meet_drive_artifacts').select('id', { count: 'exact', head: true }).eq('artifact_type', 'transcript').is('ignored_at', null).not('client_id', 'is', null).not('transcript_text', 'is', null),
  ]);
  current = runs?.[0] || null;
  latest = (runs || []).find((r) => r.status === 'done') || null;
  transcriptStats = { total: tAll.count || 0, withText: tText.count || 0 };
  render();
  clearTimeout(pollTimer);
  if (current?.status === 'running') pollTimer = setTimeout(load, 8000);
}

function statusLine() {
  const t = transcriptStats;
  const tr = t.total ? `${t.withText} de ${t.total} transcrições vinculadas já copiadas para o PERSEA.` : '';
  if (current?.status === 'running') return `A IA está lendo os encontros… isso leva alguns minutos. ${tr}`;
  if (current?.status === 'error') return `A última análise não terminou: ${esc(current.error || 'erro desconhecido')}. ${tr}`;
  if (latest) return `Análise de ${esc(formatDateTime(latest.finished_at || latest.created_at))}. ${tr}`;
  return tr || 'Nenhuma análise ainda.';
}

function render() {
  const r = latest?.result;
  const running = current?.status === 'running';
  content.innerHTML = `
    <div class="ti-head">
      <div><span class="ti-pill">Prévia · só a equipe vê</span>
        <h1 class="ti-h1">Inteligência da turma</h1>
        <p class="ti-sub">A IA lê as transcrições dos encontros e as anotações da equipe e mostra onde colocar atenção: o que cada participante precisa e quer, temas para o grupo e padrões que se repetem. A IA sugere; a decisão é da Nay.</p></div>
      <div><button class="btn-primary" id="ti-run" ${running ? 'disabled' : ''}>${running ? 'Analisando…' : latest ? 'Gerar nova análise' : 'Gerar a primeira análise'}</button>
        <div class="ti-status">${statusLine()}</div></div>
    </div>
    ${r ? `
      <section class="os-paper ti-sum">
        <div><h2 class="os-paper-title">Resumo</h2><p class="os-paper-sub" style="font-size:15px;color:#4a3a2e">${esc(r.resumo)}</p></div>
        <div class="ti-counts">${['alta', 'media', 'baixa'].map((k) => `<div><b style="color:${k === 'alta' ? '#b4513e' : k === 'media' ? '#a87a2a' : '#4f7a3c'}">${(r.alunas || []).filter((a) => lv(a.atencao) === k).length}</b><small>${k === 'baixa' ? 'em dia' : `atenção ${k === 'alta' ? 'alta' : 'média'}`}</small></div>`).join('')}</div>
      </section>
      <div class="ti-tabs" role="tablist">
        ${[['atencao', 'Atenção por participante'], ['necessidades', 'Necessidades e desejos'], ['conteudo', 'Ideias de conteúdo'], ['padroes', 'Padrões da turma'], ['fontes', 'Fontes']].map(([k, l]) => `<button class="ti-tab" role="tab" data-t="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}
      </div>
      <section id="ti-view">${view(r)}</section>`
    : `<section class="os-paper ti-empty"><h2 class="os-paper-title">Ainda não há análise</h2>
        <p class="os-paper-sub" style="max-width:52ch;margin:8px auto 0">${transcriptStats.withText ? 'As transcrições já estão no PERSEA. Clique em "Gerar a primeira análise".' : 'Assim que a Nay reconectar o Google na Agenda (botão "Reconectar Google"), as transcrições são copiadas a cada 15 minutos. Depois disso, gere a primeira análise.'}</p></section>`}
  `;
  content.querySelector('#ti-run')?.addEventListener('click', start);
  content.querySelectorAll('.ti-tab').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.t; render(); }));
}

function view(r) {
  if (tab === 'atencao') {
    const rows = [...(r.alunas || [])].sort((x, y) => ORDER[lv(x.atencao)] - ORDER[lv(y.atencao)]);
    return `<div class="ti-grid">${rows.map((a) => `
      <article class="os-paper ti-card ${lv(a.atencao)}">
        <div class="ti-row"><a class="ti-name" href="client-onboarding.html?id=${encodeURIComponent(a.id)}">${esc(names()[a.id] || 'Participante')}</a><span class="ti-lvl ${lv(a.atencao)}">${LV[lv(a.atencao)]}</span></div>
        <p style="margin:0;font-size:14px">${esc(a.motivo)}</p>
        ${a.citacao ? `<p class="ti-q">“${esc(a.citacao)}”</p>` : ''}
        <div class="ti-next"><span class="ti-lab">Próximo passo sugerido</span><br>${esc(a.proximo_passo)}</div>
      </article>`).join('')}</div>`;
  }
  if (tab === 'necessidades') {
    return `<div class="os-paper" style="overflow-x:auto"><table class="ti-table"><thead><tr><th>Participante</th><th>O que precisa</th><th>O que quer</th></tr></thead><tbody>
      ${(r.alunas || []).map((a) => `<tr><td><b>${esc(names()[a.id] || '')}</b><br><span class="ti-lvl ${lv(a.atencao)}">${LV[lv(a.atencao)]}</span></td>
        <td><div class="ti-tags">${(a.necessidades || []).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div></td>
        <td><div class="ti-tags">${(a.desejos || []).map((n) => `<span class="ti-tag w">${esc(n)}</span>`).join('')}</div></td></tr>`).join('')}
    </tbody></table></div>`;
  }
  if (tab === 'conteudo') {
    return `<div class="ti-grid">${(r.conteudos || []).map((c) => `
      <article class="os-paper" style="display:grid;gap:8px"><div class="ti-row"><h3 class="os-paper-h" style="margin:0">${esc(c.titulo)}</h3><span class="ti-fmt">${esc(c.formato)}</span></div>
        <p style="margin:0;font-size:14px">${esc(c.por_que)}</p>
        <div class="ti-tags">${(c.alunas || []).map(first).filter(Boolean).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div></article>`).join('')}</div>`;
  }
  if (tab === 'padroes') {
    return `<div style="display:grid;gap:14px">${(r.padroes || []).map((p) => `
      <article class="os-paper" style="display:grid;gap:8px"><div class="ti-row"><h3 class="os-paper-h" style="margin:0">${esc(p.padrao)}</h3><span class="ti-fmt">${(p.alunas || []).length} participantes</span></div>
        <div class="ti-tags">${(p.alunas || []).map(first).filter(Boolean).map((n) => `<span class="ti-tag">${esc(n)}</span>`).join('')}</div>
        <p style="margin:0;font-size:14px"><span class="ti-lab">Sugestão para o programa</span><br>${esc(p.sugestao)}</p></article>`).join('')}</div>`;
  }
  return `<div class="os-paper" style="overflow-x:auto"><p class="os-paper-sub" style="margin:0 0 10px">Material que a IA leu nesta análise.</p><table class="ti-table"><thead><tr><th>Participante</th><th>Transcrições</th><th>Anotações</th></tr></thead><tbody>
    ${(latest.sources || []).map((s) => `<tr><td>${esc(s.nome)}</td><td>${Number(s.transcricoes) || 0}</td><td>${Number(s.anotacoes) || 0}</td></tr>`).join('')}
  </tbody></table></div>`;
}

async function start(e) {
  e.target.disabled = true; e.target.textContent = 'Iniciando…';
  const { data, error } = await supabase.functions.invoke('turma-insights', { body: { action: 'run' } });
  if (error || data?.error) {
    let msg = data?.error;
    if (!msg && error?.context?.json) { try { msg = (await error.context.json()).error; } catch { /* ignore */ } }
    toast(msg || error?.message || 'Não foi possível iniciar a análise.', { tone: 'error' });
    e.target.disabled = false; e.target.textContent = 'Gerar nova análise';
    return;
  }
  toast('Análise iniciada. Ela leva alguns minutos; esta página atualiza sozinha.');
  load();
}

load();
