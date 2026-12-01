// Engajamento de quem está ativo no programa (last login / her own
// actions per student). Moved off Nay's Clientes page (Dez 2026): it is
// the tech view's, shown only to TECH_PROFILE_IDS on the assistant's
// Clientes page. Data: client_engagement() (staff-only RPC).
import { card } from './ui.js';
import { supabase } from './supabase-client.js';

// Tami's (tech assistant) profile — the only one who sees this panel.
export const TECH_PROFILE_IDS = new Set(['b22e63e3-938f-46ce-8e0b-bab517e4b6ab']);
export const isTechProfile = (p) => !!p && TECH_PROFILE_IDS.has(p.id);

// clients: the active (logged-in) students to show.
export async function engagementPanelFor(clients) {
  const { data, error } = await supabase.rpc('client_engagement');
  if (error) return '';
  const byId = new Map((data || []).map((e) => [e.client_id, e]));
  return engagementPanel(clients.map((c) => ({ ...c, _eng: engagementOf(byId.get(c.id)) })));
}

// "Interação" = the latest of her last login and her last own action.
// Engajada: up to 7 days · Atenção: 8–21 days · Sem resposta: more than 21
// days or never. Only meaningful once she is active on the platform.
const DAY = 86400000;
const ENG_LEVELS = {
  engajada: { label: 'Engajamento em dia', color: '#8fae8b' },
  atencao: { label: 'Atenção', color: '#d1a04f' },
  sem_resposta: { label: 'Sem resposta', color: '#c4785c' },
};
export function engagementOf(e) {
  const times = [e?.last_login, e?.last_action].filter(Boolean).map((t) => new Date(t).getTime());
  const last = times.length ? Math.max(...times) : null;
  const days = last == null ? null : Math.floor((Date.now() - last) / DAY);
  const level = days == null || days > 21 ? 'sem_resposta' : days > 7 ? 'atencao' : 'engajada';
  return { ...(e || {}), lastInteraction: last, days, level, actions30: e?.actions_30d || 0 };
}
const daysText = (d) => (d == null ? 'nunca interagiu' : d === 0 ? 'interagiu hoje' : d === 1 ? 'há 1 dia' : `há ${d} dias`);
// Top of Clientes: how engaged the active clients are, and how long since
// each one last interacted (sorted: who needs a nudge first).
export function engagementPanel(clients) {
  const active = clients.filter((c) => !c.is_demo && c._eng);
  if (!active.length) return '';
  const counts = Object.fromEntries(Object.keys(ENG_LEVELS).map((k) => [k, active.filter((c) => c._eng.level === k).length]));
  const bar = Object.keys(ENG_LEVELS).filter((k) => counts[k]).map((k) => `<div title="${ENG_LEVELS[k].label}: ${counts[k]}" style="flex:${counts[k]};background:${ENG_LEVELS[k].color};height:10px;"></div>`).join('');
  const sorted = [...active].sort((a, b) => (b._eng.days ?? 9999) - (a._eng.days ?? 9999));
  const max = Math.max(1, ...sorted.map((c) => c._eng.days ?? 0), 30);
  const rows = sorted.map((c) => {
    const d = c._eng.days;
    const w = d == null ? 100 : Math.max(2, Math.round((d / max) * 100));
    return `<a href="/admin/client-onboarding.html?id=${c.id}" class="block hover:bg-white/5 -mx-2 px-2 py-1 rounded" title="${c.full_name}: ${daysText(d)}">
      <div class="flex items-baseline justify-between gap-3 text-sm"><span class="truncate">${c.full_name}</span><span class="text-xs shrink-0" style="color:${ENG_LEVELS[c._eng.level].color};">${d == null ? 'nunca' : `${d} ${d === 1 ? 'dia' : 'dias'}`}</span></div>
      <div style="height:4px;border-radius:4px;background:var(--line);margin-top:4px;"><div style="height:4px;border-radius:4px;width:${w}%;background:${ENG_LEVELS[c._eng.level].color};opacity:${d == null ? 0.45 : 0.9};"></div></div>
    </a>`;
  }).join('');
  return card(`
    <div class="flex items-baseline justify-between flex-wrap gap-2 mb-3">
      <p class="text-sm text-white/50">Engajamento de quem está ativo no programa</p>
      <p class="text-xs text-white/30">Interação = acesso à plataforma ou ação da própria pessoa (fotos, tarefas, questionários, pedidos de encontro)</p>
    </div>
    <div class="grid grid-cols-3 gap-4 mb-3">
      ${Object.entries(ENG_LEVELS).map(([k, v]) => `<div><p class="text-2xl font-serif" style="color:${v.color};">${counts[k]}</p><p class="text-xs text-white/40">${v.label} <span class="text-white/20">${k === 'engajada' ? '(até 7 dias)' : k === 'atencao' ? '(8 a 21 dias)' : '(mais de 21 dias)'}</span></p></div>`).join('')}
    </div>
    <div class="flex rounded overflow-hidden mb-5" style="gap:2px;">${bar}</div>
    <p class="text-xs text-white/40 mb-2">Dias desde a última interação</p>
    <div class="space-y-1">${rows}</div>
  `, 'mb-6');
}

