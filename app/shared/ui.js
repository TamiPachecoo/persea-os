// Minimal shared UI helpers — stand-in for agency-framework/ui/components/*.
// Visual language matches the PERSEA brand deck: dark ground, terracotta/gold
// accents, Playfair Display headline type over Poppins body type.

import { MockDB, getActiveClientId, setActiveClientId, PREMIUM_ONLY_PHASE_INDEX, ENCOUNTER_DEFS, ENCOUNTER_LABEL } from './mock-db.js';
import { isLocalDevelopment, isDemoEnvironment, isProductionEnvironment, isNonProduction } from './environment.js';
import { signOut } from './supabase-auth.js';
import { icon, PERSEA_EMBLEM } from './icons.js';

// Phone bottom tab bar vs. iOS Safari (Dez 2026). After the keyboard closes,
// or the toolbar collapses mid-scroll, iOS can leave a position:fixed bar
// stranded mid-screen (about a keyboard's height up). Two guards:
//  - while the keyboard is open the bar is hidden (it only covers the form);
//  - whenever the visible area changes, the bar is re-laid out so iOS
//    positions it against the current screen again.
if (typeof window !== 'undefined' && window.visualViewport) {
  const vv = window.visualViewport;
  let t = 0;
  const repin = () => {
    const bar = document.querySelector('.mobile-tab-bar');
    if (!bar) return;
    const kbOpen = vv.scale < 1.05 && window.innerHeight - vv.height > 150;
    document.documentElement.classList.toggle('is-kb-open', kbOpen);
    bar.style.display = 'none'; void bar.offsetHeight; bar.style.display = '';
  };
  const soon = () => { clearTimeout(t); t = setTimeout(repin, 120); };
  vv.addEventListener('resize', soon);
  window.addEventListener('focusout', () => setTimeout(repin, 350));
  window.addEventListener('orientationchange', soon);
  window.addEventListener('pageshow', soon);
  let scrollT = 0;
  window.addEventListener('scroll', () => { clearTimeout(scrollT); scrollT = setTimeout(repin, 180); }, { passive: true });
}

export { isDemoEnvironment, isProductionEnvironment, isNonProduction };

// Registers the minimal service worker (see /sw.js) from every page — this
// module is imported by all 44 admin/assistant/client/login entry files,
// so this is the one place that reaches every page without editing each
// HTML file individually. Root-scoped ('/'), so registering from any page
// covers the whole app once installed. Silently no-ops on browsers without
// serviceWorker support (older Safari, some in-app browsers) — this is
// pure installability/update-hygiene polish, never required for the app
// to function.
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}

// The Content-Security-Policy (see _headers) blocks inline onclick/onerror
// attributes, so the few small behaviors they carried live here instead:
// data-autoselect (select a read-only link on click), data-reload, and
// data-fallback-next="block|flex" (broken photo → show the next sibling).
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.hasAttribute('data-autoselect')) t.select();
    if (t instanceof Element && t.closest('[data-reload]')) location.reload();
  });
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.hasAttribute('data-fallback-next')) return;
    img.style.display = 'none';
    if (img.nextElementSibling) img.nextElementSibling.style.display = img.dataset.fallbackNext || 'block';
  }, true);
}

// Kept as its original name/behavior (real auth is what actually protects a
// page — this only decides whether a *convenience* shortcut renders at
// all) for the handful of things that must stay local-only specifically:
// a destructive action (app/index.html's "reset sample data" button) has
// no place on a shared demo link even though demo otherwise welcomes
// exploration. For state-simulator convenience controls that SHOULD also
// render on the shared demo/staging URL (the whole point of staging is a
// rich, explorable mock experience — see shared/environment.js), use
// isNonProduction() instead, imported directly from shared/environment.js.
export function isLocalDev() {
  return isLocalDevelopment();
}

// Production Audit Remediation Pass (Low — second registration link):
// admin/lead-detail.js and admin/crm.js both build the client-facing
// cadastro link, but only lead-detail.js had the localhost-HTTPS fix (a
// local dev server run over http still needs http in the generated link,
// or the client page's own fetches/redirects can mismatch); crm.js
// reimplemented the same thing without it. One shared helper now, used by
// both, so this can't drift apart again. `currentPathname` is
// location.pathname from whichever admin page is calling this, e.g.
// '/admin/crm.html' or '/admin/lead-detail.html'.
//
// Live-testing bug fix: Cloudflare's static-asset serving is configured
// with html_handling: "auto-trailing-slash" — it 307-redirects
// /admin/lead-detail.html to /admin/lead-detail, so on the hosted site
// location.pathname never actually contains ".html" once the page has
// loaded. The old regex required a literal ".html" and silently failed to
// match there, leaving the "copied" link pointing at the admin page itself
// (token stuck on as a harmless, ignored query param) instead of the
// public cadastro form — which is exactly why opening it prompted a login:
// it was never actually the registration page. ".html" is now optional in
// the match, so this works whether the browser's current pathname has the
// extension (localhost) or not (the hosted, redirected form).
export function buildRegistrationLink(token, currentPathname) {
  const origin = isLocalDev() ? `http://${location.host}` : location.origin;
  const path = currentPathname.replace(/admin\/(crm|lead-detail)(\.html)?\/?$/, 'client/registration.html');
  return `${origin}${path}?token=${token}`;
}

// Production Audit Remediation Pass (Low — currency formatting): the
// pattern `` `R$ ${n.toLocaleString('pt-BR')}` `` doesn't force two decimal
// places — a whole-number amount like 500 renders as "R$ 500", not
// "R$ 500,00", inconsistent with every other amount on the same screen.
// One shared formatter (style:'currency' always shows exactly two
// decimals) instead of every file defining its own — several already had
// their own local `brl` const with this exact bug baked in. Takes a plain
// reais number (500, 1250.5), not cents — display formatting only, kept
// separate from how amounts are actually stored/computed.
export function brl(n) {
  return (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// A bare 'YYYY-MM-DD' (due dates, contract dates) is a calendar day, not a
// moment: new Date('2026-10-08') is UTC midnight, which in Brazil (UTC-3)
// is still 7 Oct — every due date showed one day early. Read it at local noon.
export function formatDate(iso) {
  if (!iso) return '—';
  const d = typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return d.toLocaleDateString('pt-BR', { month: 'long', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString('pt-BR', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Storage paths only accept a safe subset of characters: "[assinado]",
// accents, parentheses etc. make the upload fail (Dez 2026: a signed
// contract "… (Anual) … [assinado].pdf" was rejected). The ORIGINAL name is
// kept wherever it is shown; only the storage path uses this version.
export function safeStorageFileName(name, fallback = 'arquivo') {
  const n = String(name || '');
  const dot = n.lastIndexOf('.');
  const ext = dot > 0 ? n.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 10) : '';
  const base = (dot > 0 ? n.slice(0, dot) : n)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || fallback}${ext}`;
}

export function toast(message, { tone = 'success' } = {}) {
  const el = document.createElement('div');
  el.className = 'toast';
  if (tone === 'error') el.style.borderColor = 'var(--error)';
  el.style.opacity = '0';
  el.textContent = message;
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, 2600);
}

export function statusBadge(status) {
  const map = {
    completed: ['Concluído', 'badge-completed'],
    published: ['Publicado', 'badge-completed'],
    in_progress: ['Em Andamento', 'badge-progress'],
    draft: ['Rascunho', 'badge-progress'],
    available: ['Disponível', 'badge-progress'],
    locked: ['Bloqueado', 'badge-locked'],
    not_started: ['Não Iniciado', 'badge-locked'],
    pending: ['Pendente', 'badge-locked'],
    onboarding: ['Onboarding', 'badge-progress'],
  };
  const [label, cls] = map[status] || [status, 'badge-locked'];
  return `<span class="badge ${cls}">${label}</span>`;
}

// Consolidated around the Program Hub: the client's whole mentoring journey
// (onboarding, extraction, archetype test, guide, images, brand direction,
// pitch, content, business) now lives inside program.html, not as separate
// nav pages — see the Program Hub redesign notes. Their routes/data all
// still exist and are reachable via links from Painel/the Hub; they're just
// no longer top-level nav items. The Program Hub's own label is dynamic
// (the client's actual enrolled program name), computed in renderShell.
// Client Painel removal: "Resumo" (dashboard.html) is gone — Minha Jornada
// is her landing page now (see login.js/set-password.js), so there's no
// separate "home" nav entry to keep.
function clientNav() {
  // MockDB is a demo-only fixture store — in production its `clients` seed
  // is deliberately empty (see productionEmptySeed in mock-db.js), so
  // calling MockDB.needsOnboardingCompletion(getActiveClientId()) here for
  // a real client (getActiveClientId() falls back to the MockDB demo seed
  // id 'client-1', which doesn't exist in production) throws — crashing
  // renderShell() before any page content renders (black screen on every
  // client page). Production's real onboarding/contract gate is handled
  // upstream (client-context.js / clients.status), not here.
  const gated = isProductionEnvironment() ? false : MockDB.needsOnboardingCompletion(getActiveClientId());
  const lock = gated ? '🔒 ' : '';
  return [
    ['program.html', `${lock}Minha Jornada`],
    ['encontros.html', 'Encontros'],
    ['financial.html', 'Financeiro'],
  ];
}

// Real mobile E2E test found: below md (768px) the desktop nav above just
// vanishes (`hidden md:flex`) with nothing replacing it — no persistent
// nav at all on a phone. This is the client-only replacement: a fixed
// bottom tab bar for the four routes she actually needs at a glance
// (Início doubles as the Program Hub — no separate "Programa" entry, since
// that would be the exact same destination), plus a "Mais" sheet for
// everything else. Secondary routes below are real, already-shipped client
// pages (client-onboarding.js's own workspace links here for the exact
// same routes) — this is a navigation convenience, not a new access
// boundary: each destination still enforces its own real
// program_activity_access/RLS gating the moment it loads (see
// shared/program-model.js), exactly as clicking through from the Program
// Hub already does today. Content/labels only — see mobile-tab-bar in
// theme.css for the fixed-position/safe-area handling.
// Hand-drawn, not an icon font/library — kept to the same restrained
// stroke language throughout (1.6px round-joined line, no fill except the
// "Mais" glyph's own dots) so they read as one considered set rather than
// mismatched clip-art. currentColor everywhere, so .mobile-tab-link/.active
// (theme.css) alone drives the muted->gold state change already used for
// every other active-nav treatment in this app — no separate icon palette.
const MOBILE_TAB_ICON = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.5 12 4.5l8 7"/><path d="M6 10.5V19a1 1 0 0 0 1 1h3.5v-5.5h3V20H17a1 1 0 0 0 1-1v-8.5"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.75" y="5.25" width="16.5" height="15" rx="2.25"/><path d="M8 3.5v3.5M16 3.5v3.5M3.75 9.75h16.5"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6.5" width="18" height="12" rx="2.25"/><path d="M3 10.25h18"/><path d="M6.75 14.5h3.5"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><path d="M3.5 19.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/><path d="M15.5 5.5c1.4.4 2.4 1.6 2.4 3s-1 2.6-2.4 3"/><path d="M16 14.6c2 .5 3.5 2.1 3.5 4.4"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.75" y="3.75" width="16.5" height="16.5" rx="3"/><path d="m8 12.2 2.7 2.7L16.2 9"/></svg>',
  clipboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4.5" width="14" height="17" rx="2"/><rect x="9" y="3" width="6" height="3" rx="1"/><path d="M8.5 12h7M8.5 15.5h7"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></svg>',
  content: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19a1 1 0 0 1 1 1v15.5a1 1 0 0 1-1 1H6.5A2.5 2.5 0 0 1 4 18Z"/><path d="M4 18a2.5 2.5 0 0 1 2.5-2.5H20"/></svg>',
};

// Real feedback: the fixed bottom nav was scoped to client only when
// first built ("for CLIENT ROLE ONLY" was the explicit brief at the
// time) — admin and assistant got the exact same "no nav at all below
// 768px" problem the client had, since they go through this same
// renderShell(). Generalized below instead of writing two more
// near-duplicate nav builders: one config per role (primary tabs +
// secondary "Mais" routes), one shared render function. Primary tabs
// picked from each role's own existing top-nav priority order — never a
// second, conflicting IA — capped at 3 (+ Mais) so the bar never gets
// cramped; everything else already in that role's ADMIN_NAV/
// ASSISTANT_NAV/client nav lands in "Mais" instead of being invented here.
const MOBILE_NAV_CONFIG = {
  client: {
    // Conteúdos gets the fixed bottom-bar spot — she uses it far more
    // often day-to-day than Financeiro, which only really matters once
    // in a while (checking a parcela). Financeiro is demoted into "Mais",
    // not removed.
    tabs: [
      ['program.html', 'Início', MOBILE_TAB_ICON.home],
      ['encontros.html', 'Encontros', MOBILE_TAB_ICON.calendar],
      ['images.html', 'Entregáveis', MOBILE_TAB_ICON.content],
    ],
    mais: [
      ['program.html#pendencias', 'Pendências'],
      ['financial.html', 'Financeiro'],
      ['questionnaire.html', 'Diagnóstico Estratégico de Entrada'],
      ['arquetipos.html', 'Arquétipos'],
      ['business-survey.html', 'Negócios'],
      ['activity-guide.html', 'Guia Imagético'],
    ],
  },
  admin: {
    // Clientes first: it is Nay's landing page now (E1–E8 timeline).
    tabs: [
      ['crm.html', 'Clientes', MOBILE_TAB_ICON.people],
      ['agenda.html', 'Agenda', MOBILE_TAB_ICON.calendar],
      ['financial.html', 'Financeiro', MOBILE_TAB_ICON.wallet],
    ],
    mais: [
      ['tarefas.html', 'Tarefas'],
      ['reports.html', 'Relatórios'],
    ],
  },
  assistant: {
    // Tarefas (what Nay delegated, with deadlines) in the bar; Cadastros
    // moved to "Mais".
    tabs: [
      ['agenda.html', 'Agenda', MOBILE_TAB_ICON.calendar],
      ['tarefas.html', 'Tarefas', MOBILE_TAB_ICON.check],
      ['clients.html', 'Clientes', MOBILE_TAB_ICON.people],
    ],
    mais: [
      ['leads.html', 'Cadastros'],
      ['financial.html', 'Financeiro'],
    ],
  },
};

function mobileRoleNav(role, active, dir, program) {
  const { tabs } = MOBILE_NAV_CONFIG[role];
  const { mais } = MOBILE_NAV_CONFIG[role];
  const maisActive = mais.some(([href]) => href === active);
  const tabsHtml = tabs.map(([href, label, icon]) => `
    <a href="${dir}${href}" class="mobile-tab-link ${active === href ? 'active' : ''}">
      <span class="mobile-tab-icon" aria-hidden="true">${icon}</span>
      <span>${label}</span>
    </a>
  `).join('');
  const sheetLinksHtml = mais.map(([href, label]) => `
    <a href="${dir}${href}" class="mobile-nav-panel-link ${active === href ? 'active' : ''}">${label}</a>
  `).join('');
  return `
    <nav class="mobile-tab-bar" aria-label="Navegação principal">
      ${tabsHtml}
      <button type="button" data-mobile-nav-toggle class="mobile-tab-link ${maisActive ? 'active' : ''}" aria-haspopup="true" aria-controls="mobile-nav-sheet">
        <span class="mobile-tab-icon" aria-hidden="true">${MOBILE_TAB_ICON.more}</span>
        <span>Mais</span>
      </button>
    </nav>
    <div class="mobile-nav-sheet" id="mobile-nav-sheet">
      <div class="mobile-nav-scrim" data-mobile-nav-scrim></div>
      <div class="mobile-nav-panel" role="dialog" aria-modal="true" aria-label="Mais opções">
        <div class="mobile-nav-panel-header">
          <span class="mobile-nav-panel-title">Mais</span>
          <button type="button" data-mobile-nav-close class="btn-text">Fechar</button>
        </div>
        ${sheetLinksHtml}
        ${role === 'admin' || role === 'assistant' ? insightsLink('mobile-nav-panel-link', active) : ''}
        <a href="/index.html" class="mobile-nav-panel-link mobile-logout-link">Sair</a>
      </div>
    </div>
  `;
}

// The one onboarding-completion prompt, shown at the top of every
// client-facing page's content (see renderShell) whenever the signed
// contract isn't archived yet — Seu Programa/Conteúdos themselves also hard
// -block their real content behind the same check (see program.js/
// content.js), this banner is just what makes the restriction visible
// everywhere else too. Suppressed on onboarding.html itself (no point
// telling her to go where she already is). Now also shown on program.html
// (Minha Jornada, her landing page since the Painel was removed) — it used
// to be excluded there in favor of dashboard.js's own more finely-staged
// banner, which no longer exists; program.js's lockedStateCard still
// handles the real content block underneath.
function onboardingGateBanner(active) {
  if (active === 'onboarding.html') return '';
  // Same MockDB-in-production hazard as clientNav() above: this banner is a
  // pre-Phase-1 demo/MockDB concept (contract not yet archived). Production
  // clients only ever reach a client-role page once clients.status/access
  // already clears them (see client-context.js), so there's nothing for
  // this banner to say there — and calling MockDB here for a real client
  // would throw (empty production seed), not just render wrong.
  if (isProductionEnvironment()) return '';
  const activeId = getActiveClientId();
  if (!MockDB.needsOnboardingCompletion(activeId)) return '';
  const stage = MockDB.getOnboarding(activeId).contract.status;
  const message = stage === 'info_pending' || stage === 'info_received'
    ? 'Complete suas informações de cadastro para prepararmos seu contrato.'
    : stage === 'signed'
      ? 'Contrato assinado recebido — nossa equipe está finalizando o arquivamento. Você já poderá acessar seu Programa e Conteúdos assim que isso for concluído.'
      : 'Falta assinar seu contrato para liberar seu Programa e os Conteúdos da mentoria.';
  return `
    <div class="gate-banner">
      <span class="gate-banner-icon" aria-hidden="true">🔒</span>
      <p class="gate-banner-text">${message}</p>
      <a href="onboarding.html" class="btn-primary gate-banner-cta" style="padding:8px 16px;font-size:12px;">Completar Onboarding</a>
    </div>
  `;
}

// Painel removed — Agenda is Nay's landing page now: today's schedule,
// pendências, and meeting requests (previously the Painel's one genuinely
// unique piece) all live there (see admin/agenda.js's renderRequestsCard).
// The rest of the old Painel was redundant with pages already in this nav
// (clients awaiting info -> CRM, overdue payments -> Financeiro).
const ADMIN_NAV = [
  ['agenda.html', 'Agenda'],
  ['crm.html', 'Clientes'],
  ['tarefas.html', 'Tarefas'],
  ['financial.html', 'Financeiro'],
  ['reports.html', 'Relatórios'],
];

// The assistant's own mirror of Nay's admin nav — same shape (Agenda,
// Clientes, Financeiro), scoped to her actual duties. Deliberately not the
// full admin CRM: no Leads, no business-wide revenue/Relatórios —
// Templates replaces those with her real day-to-day: the Canva source
// material she works from, per client-workspace, before uploading what she
// builds straight onto that client's own profile (no separate "delivered
// projects" library to browse — the client's CRM record is that record now).
// Painel removed — Agenda is her landing page now (meeting requests
// assigned to her, pendências, and her schedule all live there).
const ASSISTANT_NAV = [
  ['agenda.html', 'Agenda'],
  ['tarefas.html', 'Tarefas'],
  ['leads.html', 'Cadastros'],
  ['clients.html', 'Clientes'],
  ['financial.html', 'Financeiro'],
];

export function renderParticles(count = 16) {
  let html = '<div class="particles">';
  for (let i = 0; i < count; i++) {
    const size = (Math.random() * 3 + 1.5).toFixed(1);
    const left = (Math.random() * 100).toFixed(1);
    const duration = (Math.random() * 30 + 55).toFixed(1);
    const delay = (Math.random() * -80).toFixed(1);
    const drift = (Math.random() * 40 - 20).toFixed(0);
    html += `<div class="particle" style="width:${size}px;height:${size}px;left:${left}%;--drift:${drift}px;animation-duration:${duration}s;animation-delay:${delay}s;"></div>`;
  }
  return html + '</div>';
}

function renderClientSwitcher() {
  const activeId = getActiveClientId();
  const clients = MockDB.listClients();
  return `
    <select id="client-switcher" class="field" style="width:auto; padding:6px 10px; font-size:12px;">
      ${clients.map((c) => `<option value="${c.id}" ${c.id === activeId ? 'selected' : ''}>${c.fullName}</option>`).join('')}
    </select>
  `;
}

// Call once after inserting renderShell's HTML into the page — wires the
// client-switcher <select> so picking a different client reloads the page
// acting as them. Only relevant on client-role pages.
export function initClientSwitcher() {
  document.getElementById('client-switcher')?.addEventListener('change', (e) => {
    setActiveClientId(e.target.value);
    location.reload();
  });
}

const ROLE_LABEL = { admin: 'Admin', assistant: 'Assistente', client: 'Cliente' };

// Root-relative rather than bare filenames — every page that calls
// renderShell already lives one level under its own role's directory, so
// this changes nothing for them (/admin/x.html's own nav still resolves
// identically). It matters for the handful of pages reached across roles
// (e.g. admin/contract.js, opened by both /admin/ and /assistant/ — there
// is no separate assistant/contract.html): a bare 'agenda.html' link would
// resolve relative to whichever directory the current page physically
// lives in, sending an assistant standing on /admin/contract.html to
// Nay's admin agenda instead of her own.
const ROLE_DIR = { admin: '/admin/', assistant: '/assistant/', client: '/client/' };

// `title` is accepted but intentionally unused below — every page already
// builds its own eyebrow+<h1> header inside its own content (confirmed by
// checking every page's render(): all ~30 already do this), so the shell
// used to also draw a second, bigger "pg-title" heading (with its own
// divider) right above that — a real, literal duplicate header on every
// single page ("Financeiro" / "Financeiro" / "Seu Contrato e Pagamentos",
// "Onboarding" / "Onboarding" / "<nome da cliente>", etc.). Removed rather
// than fixed page-by-page, since the redundancy was structural (the shell
// itself), not a per-page mistake — kept the parameter so none of the ~40
// renderShell({..., title: '...'}) call sites need editing; it's just
// inert now. The browser tab title is unaffected — that's each page's own
// <title> tag in its .html file's <head>, unrelated to this.
// The client a client page is showing, set by shared/client-context.js
// before the page calls renderShell (every client page resolves its client
// first). Drives the student's own photo in the header, and the "Ver como
// cliente" banner when staff are viewing as her.
let shellClient = null;
let shellViewAs = false;
export function setShellClient(client, { viewAs = false } = {}) { shellClient = client; shellViewAs = viewAs; }
export function isViewingAsClient() { return shellViewAs; }

function shellAvatar(c, size = 32) {
  if (!c) return '';
  const photo = isValidHttpUrl(c.photo_url)
    ? `<span style="width:${size}px;height:${size}px;position:relative;display:inline-block;flex-shrink:0;">
        <img src="${c.photo_url}" alt="" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;border:1px solid var(--line);" data-fallback-next="block" />
        <span style="display:none;">${initialsAvatar(c.full_name, size)}</span>
      </span>`
    : initialsAvatar(c.full_name, size);
  const first = String(c.full_name || '').trim().split(/\s+/)[0];
  return `<span class="flex items-center gap-2" title="${String(c.full_name || '').replace(/"/g, '&quot;')}">${photo}<span class="hidden sm:inline text-sm" style="color:var(--cream);">${first}</span></span>`;
}

function viewAsBanner(c) {
  return `
    <div class="view-as-banner" style="position:sticky;top:0;z-index:60;background:var(--gold);color:#16100a;font-size:12.5px;padding:8px 16px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;text-align:center;">
      <span>Você está vendo o app como <b>${c.full_name}</b>. O que você alterar aqui fica salvo nessa conta.</span>
      <a href="/admin/client-onboarding.html?id=${c.id}" id="exit-view-as" style="color:#16100a;text-decoration:underline;font-weight:600;">Sair da visualização</a>
    </div>`;
}
// Leaving the view clears this tab's "ver como" choice (same key as
// shared/client-context.js) before going back to her client page.
document.addEventListener('click', (e) => {
  if (!e.target.closest('#exit-view-as')) return;
  try { sessionStorage.removeItem('persea_view_as_client'); } catch { /* nothing stored */ }
});

// Staff OS shell (Nov 2026 redesign, admin + assistant): a top bar (emblem,
// sections, search, notifications, avatar) and, on desktop, a left column
// with every student grouped by program (shared/staff-sidebar.js). Pages
// keep rendering into #app-content exactly as before.
function staffShell({ role, active, nav, dir }) {
  document.body.classList.add('os-staff');
  let collapsed = false;
  try { collapsed = localStorage.getItem('persea.osSideCollapsed') === '1'; } catch { /* storage blocked */ }
  const withSidebar = isProductionEnvironment();
  if (withSidebar) {
    setTimeout(() => {
      import('./staff-sidebar.js').then((m) => m.mountStaffSidebar(document.getElementById('os-sidebar'), {
        role, clientHref: (id) => `/admin/client-onboarding.html?id=${id}`,
      })).catch(() => {});
      import('./supabase-auth.js').then((m) => m.getCurrentProfile?.()).then((p) => {
        const el = document.querySelector('[data-os-avatar-initial]');
        const name = String(p?.full_name || '').replace(/\(.*?\)/g, '').trim() || String(p?.full_name || '').match(/\((.*?)\)/)?.[1] || '';
        if (el && name) { el.textContent = name[0].toUpperCase(); el.closest('[data-os-avatar]').title = name; }
        const nm = document.querySelector('[data-os-avatar-name]'); if (nm && name) nm.textContent = name;
      }).catch(() => {});
    }, 0);
  }
  const navHtml = nav.map(([href, label]) => `<a href="${dir}${href}" class="os-nav-link nav-link ${active === href ? 'active' : ''}">${label}</a>`).join('') + insightsLink('os-nav-link nav-link', active);
  return `
    <div class="os-bg"></div>
    <div class="app-shell os-shell ${withSidebar ? 'os-has-side' : ''} ${collapsed ? 'os-side-collapsed' : ''}">
      <header class="os-top">
        <a href="${dir}${nav[0]?.[0] || ''}" class="os-brand">${PERSEA_EMBLEM}<span>PERSEA</span></a>
        <nav class="os-nav">${navHtml}</nav>
        <div class="os-top-actions">
          ${withSidebar ? `<button type="button" class="os-icon-btn os-search-btn" data-os-search-focus title="Buscar cliente">${icon('search', 20)}</button>` : ''}
          <a href="${dir}tarefas.html" class="os-icon-btn os-bell" title="Tarefas">${icon('bell', 20)}</a>
          <div class="os-avatar-wrap">
            <button type="button" class="os-me" data-os-avatar title="${ROLE_LABEL[role] || ''}"><span data-os-avatar-initial>${role === 'admin' ? 'N' : 'A'}</span></button>
            <div class="os-menu" data-os-menu>
              <p class="os-menu-name" data-os-avatar-name>${ROLE_LABEL[role] || ''}</p>
              <p class="os-menu-role">Visão ${ROLE_LABEL[role] || role}</p>
              <a href="../index.html" id="logout-link" class="os-menu-item">${icon('logout', 16)} Sair</a>
            </div>
          </div>
        </div>
      </header>
      ${withSidebar ? `
        <aside class="os-side" id="os-sidebar"><div class="os-side-loading"></div></aside>
        <button type="button" class="os-side-toggle" data-os-side-toggle title="Mostrar/ocultar clientes">${icon(collapsed ? 'chevronRight' : 'chevronLeft', 16)}</button>` : ''}
      <main class="os-main has-mobile-tab-bar">
        <div id="app-content"></div>
      </main>
      ${mobileRoleNav(role, active, dir)}
    </div>
  `;
}
document.addEventListener('click', (e) => {
  if (!document.body.classList.contains('os-staff')) return;
  const shell = document.querySelector('.os-shell');
  if (e.target.closest('[data-os-side-toggle]')) {
    const c = shell.classList.toggle('os-side-collapsed');
    try { localStorage.setItem('persea.osSideCollapsed', c ? '1' : '0'); } catch { /* storage blocked */ }
    e.target.closest('[data-os-side-toggle]').innerHTML = icon(c ? 'chevronRight' : 'chevronLeft', 16);
    return;
  }
  if (e.target.closest('[data-os-search-focus]')) {
    shell.classList.remove('os-side-collapsed');
    document.querySelector('[data-os-search]')?.focus();
    return;
  }
  const menu = document.querySelector('[data-os-menu]');
  if (e.target.closest('[data-os-avatar]')) { menu?.classList.toggle('open'); return; }
  if (menu && !e.target.closest('[data-os-menu]')) menu.classList.remove('open');
});

// Student OS shell (Nov 2026 redesign, production): a left column with the
// PERSEA mark, her photo and name, and the app's sections with icons; bell
// and her initial top right. Same tokens as the staff OS (body.os-staff),
// with the serif kept italic for her side. Phones keep the bottom tab bar.
const CLIENT_OS_NAV = [
  ['program.html', 'Minha Jornada', 'home'],
  ['encontros.html', 'Encontros', 'calendar'],
  ['images.html', 'Entregáveis', 'box'],
  ['program.html#pendencias', 'Pendências', 'checkSquare'],
  ['financial.html', 'Financeiro', 'card'],
];
function clientOsShell({ active, program }) {
  document.body.classList.add('os-staff', 'os-client');
  const c = shellClient;
  const first = String(c?.full_name || '').trim().split(/\s+/)[0] || '';
  const ini = String(c?.full_name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const photo = c && isValidHttpUrl(c.photo_url)
    ? `<span class="os-avatar" style="width:64px;height:64px;"><img src="${c.photo_url}" alt="" onerror="this.parentNode.textContent='${ini}'"></span>`
    : `<span class="os-avatar" style="width:64px;height:64px;font-size:22px;">${ini}</span>`;
  // She can change her own photo by tapping it (not while the team views as her).
  const canPhoto = c && !shellViewAs;
  const photoPick = (inner, extra = '') => (canPhoto ? `<label class="os-photo-pick ${extra}" title="Trocar minha foto">${inner}<input type="file" accept="image/*" data-my-photo hidden></label>` : inner);
  const isActive = (href) => (href.includes('#') ? false : active === href);
  setTimeout(() => {
    // Pendências badge: her homework still open up to her current encounter.
    if (!c) return;
    import('./encounter-journey.js').then((m) => m.loadStudentTimeline(c.id, c)).then((t) => {
      if (!t) return;
      const idx = t.nodes.findIndex((n) => n.state === 'current');
      const upto = idx === -1 ? t.nodes : t.nodes.slice(0, idx + 1);
      const n = upto.reduce((acc, node) => acc + node.homework.filter((h) => !h.completed).length, 0);
      if (!n) return;
      document.querySelectorAll('[data-os-pend-badge]').forEach((el) => { el.textContent = n; el.hidden = false; });
    }).catch(() => {});
  }, 300);
  return `
    <div class="os-bg"></div>
    <div class="app-shell os-client-shell">
      <aside class="os-side os-cside">
        <a href="program.html" class="os-cbrand">${PERSEA_EMBLEM}<span>PERSEA</span></a>
        ${c ? `<div class="os-cprofile">${photoPick(`${photo}<span class="os-photo-cam" aria-hidden="true">📷</span>`)}<div class="min-w-0"><p class="os-cprofile-name">${String(c.full_name || '').replace(/</g, '&lt;')}</p><p class="os-cprofile-sub">Meu Espaço PERSEA</p></div></div>` : ''}
        <nav class="os-cnav">
          ${CLIENT_OS_NAV.map(([href, label, ic]) => `
            <a href="${href}" class="os-cnav-link ${isActive(href) ? 'active' : ''}">${icon(ic, 21)}<span>${label}</span>${ic === 'checkSquare' ? '<b class="os-cnav-badge" data-os-pend-badge hidden></b>' : ''}</a>`).join('')}
        </nav>
        ${shellViewAs ? '' : `<a href="../index.html" id="logout-link" class="os-cnav-link os-cnav-out">${icon('logout', 20)}<span>Sair</span></a>`}
      </aside>
      <div class="os-cmain">
        ${shellViewAs && c ? viewAsBanner(c) : ''}
        <div class="os-ctop">
          <a href="program.html" class="os-cbrand os-cbrand-mobile">${PERSEA_EMBLEM.replaceAll('persea-mark-g', 'persea-mark-g2')}<span>PERSEA</span></a>
          <div class="os-top-actions">
            <a href="program.html#pendencias" class="os-icon-btn os-bell" title="Suas pendências">${icon('bell', 21)}<i class="os-bell-dot" data-os-pend-badge hidden></i></a>
            ${photoPick(c && isValidHttpUrl(c.photo_url)
              ? `<span class="os-me" title="Trocar minha foto" style="padding:0;overflow:hidden;"><img src="${c.photo_url}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" onerror="this.replaceWith('${first ? first[0].toUpperCase() : ''}')"></span>`
              : `<span class="os-me" title="${String(c?.full_name || '').replace(/"/g, '&quot;')}">${first ? first[0].toUpperCase() : ''}</span>`)}
          </div>
        </div>
        <main class="os-main os-cmain-in has-mobile-tab-bar">
          ${onboardingGateBanner(active)}
          <div id="app-content"></div>
        </main>
      </div>
      ${mobileRoleNav('client', active, '/client/', program)}
    </div>
  `;
}

// "Análise AI" (Inteligência da turma): built into the staff menu hidden,
// shown once the database confirms this person is on insights_viewers (Nay,
// Tami). Part of the shell's own HTML, so pages that redraw keep it; the
// answer is remembered for the session so it shows at once on later pages.
let insightsOk = (() => { try { return sessionStorage.getItem('persea.insightsNav') === '1'; } catch { return false; } })();
let insightsChecked = false;
const insightsLink = (cls, active) => `<a href="/admin/inteligencia.html" data-insights-nav class="${cls} ${active === 'inteligencia.html' ? 'active' : ''}" ${insightsOk ? '' : 'hidden'}>Análise AI</a>`;
async function checkInsightsNav() {
  if (insightsChecked) { revealInsightsNav(); return; }
  insightsChecked = true;
  const { supabase } = await import('./supabase-client.js');
  const { data } = await supabase.rpc('can_view_insights');
  insightsOk = data === true;
  try { sessionStorage.setItem('persea.insightsNav', insightsOk ? '1' : '0'); } catch { /* storage blocked */ }
  revealInsightsNav();
}
function revealInsightsNav() {
  document.querySelectorAll('[data-insights-nav]').forEach((el) => { el.hidden = !insightsOk; });
}

export function renderShell({ role, active, tenantName = 'PERSEA', title, program }) {
  if (role === 'client' && isProductionEnvironment()) return clientOsShell({ active, program });
  const nav = role === 'admin' ? ADMIN_NAV : role === 'assistant' ? ASSISTANT_NAV : clientNav();
  // Staff: a small count on "Tarefas" (new, due within 24h or late) once
  // the page has rendered. Loaded lazily so it never slows the page.
  if ((role === 'admin' || role === 'assistant') && isProductionEnvironment()) {
    setTimeout(() => { import('./team-tasks.js').then((m) => m.decorateTaskNav(role)).catch(() => {}); }, 400);
    setTimeout(() => { checkInsightsNav().catch(() => {}); }, 0);
  }
  const dir = ROLE_DIR[role] || '';
  if (role === 'admin' || role === 'assistant') return staffShell({ role, active, nav, dir });
  const navHtml = nav.map(([href, label]) => `
    <a href="${dir}${href}" class="nav-link ${active === href ? 'active' : ''}">${label}</a>
  `).join('');

  return `
    <div class="ambient"></div>
    <div class="grain"></div>
    ${renderParticles(role === 'client' ? 14 : 8)}
    <div class="app-shell">
      ${role === 'client' && shellViewAs && shellClient ? viewAsBanner(shellClient) : ''}
      <header class="app-header">
        <div class="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div class="flex items-center gap-8">
            <span class="brand-mark">${tenantName}</span>
            <nav class="hidden md:flex items-center gap-1">${navHtml}</nav>
          </div>
          <div class="flex items-center gap-4">
            ${role === 'client' && isNonProduction() ? renderClientSwitcher() : ''}
            ${role === 'client' && shellClient
              ? shellAvatar(shellClient)
              : `<span class="text-[10px] uppercase tracking-[.2em]" style="color:var(--muted);">Visão ${ROLE_LABEL[role] || role}</span>`}
            ${role === 'client' && shellViewAs ? '' : '<a href="../index.html" id="logout-link" class="btn-text">Sair</a>'}
          </div>
        </div>
      </header>
      <main class="max-w-6xl mx-auto px-6 py-12 has-mobile-tab-bar">
        ${role === 'client' ? onboardingGateBanner(active) : ''}
        <div id="app-content"></div>
      </main>
      ${mobileRoleNav(role, active, dir, program)}
    </div>
  `;
}

// "Sair" was previously just a plain link to index.html — with an active
// Supabase session, that page (via login.js's own already-signed-in check)
// bounced straight back into the app instead of actually logging out,
// leaving no way to end a session from inside the app at all. Delegated on
// `document` (rather than queried right after renderShell returns) because
// renderShell only returns an HTML string — the #logout-link element
// doesn't exist in the DOM yet at that point, and every page that calls
// renderShell also does its own separate `content.innerHTML` render pass
// afterward, so there's no single shared "mounted" moment to hook a normal
// listener into. This runs once per page load (ui.js is imported fresh by
// every page script) and doesn't touch demo mode's localStorage-only
// client session — supabase.auth.signOut() is a harmless no-op when
// there's no real session to clear.
document.addEventListener('click', (e) => {
  const link = e.target.closest('#logout-link, .mobile-logout-link');
  if (!link) return;
  e.preventDefault();
  // Viewing as a student, "Sair" leaves the view, not Nay's own session.
  if (shellViewAs && shellClient) {
    try { sessionStorage.removeItem('persea_view_as_client'); } catch { /* nothing stored */ }
    location.href = `/admin/client-onboarding.html?id=${shellClient.id}`;
    return;
  }
  signOut().finally(() => { location.href = link.href; });
});

// Same delegated-on-`document` reasoning as #logout-link above: the
// mobile "Mais" sheet's markup (mobileRoleNav) doesn't exist in the DOM
// until renderShell's returned string is inserted, so every page (any
// role) gets this open/close wiring for free just by importing ui.js — no
// per-page init call needed (unlike initClientSwitcher, which stays
// opt-in since it's demo-only). Toggling `.open` (not display) is what
// lets the CSS slide-up transition in theme.css actually animate.
document.addEventListener('click', (e) => {
  const sheet = document.getElementById('mobile-nav-sheet');
  if (!sheet) return;
  if (e.target.closest('[data-mobile-nav-toggle]')) { sheet.classList.add('open'); return; }
  if (e.target.closest('[data-mobile-nav-close]') || e.target.closest('[data-mobile-nav-scrim]')) { sheet.classList.remove('open'); return; }
  // Picking a destination (or Sair, handled by the listener above) should
  // also close the sheet — otherwise it's still open underneath after the
  // page navigates away, visible for one frame on the next page's first
  // paint (a fixed-position element, so it would survive naive re-renders).
  if (e.target.closest('.mobile-nav-panel-link')) sheet.classList.remove('open');
});

// Every Edge Function call in this app follows the same `{ data, error } =
// await supabase.functions.invoke(...)` shape and checks `data?.error ||
// error.message` for the toast text — but supabase-js sets `data` to null
// whenever the function responds with a non-2xx status, so that `{error:
// "..."}` body every function returns on failure never actually reaches
// `data`. The caller only ever saw error.message's generic
// "Edge Function returned a non-2xx status code" instead of the real
// reason (confirmed live: an invite-client 502 for "email already
// registered" showed only the generic message). This reads the real body
// back out of the FunctionsHttpError's own Response object instead.
export async function functionErrorMessage(data, error) {
  if (data?.error) return data.error;
  if (error?.context && typeof error.context.json === 'function') {
    try {
      const body = await error.context.clone().json();
      if (body?.error) return body.error;
    } catch {
      // Response wasn't JSON, or already consumed — fall through.
    }
  }
  return error?.message || 'Erro desconhecido.';
}

export function card(innerHtml, extraClass = '') {
  return `<div class="card ${extraClass}">${innerHtml}</div>`;
}

// Hard-blocks a page's real content behind the onboarding gate (see
// onboardingGateBanner) — used by program.js and content.js, the two pages
// explicitly restricted until the signed contract is archived. Other client
// pages stay reachable; they just carry the banner above.
export function lockedStateCard(title) {
  return card(`
    <div class="lock-state">
      <p class="lock-state-icon" aria-hidden="true">🔒</p>
      <p class="text-lg font-serif mb-2">${title}</p>
      <p class="text-sm text-white/40 max-w-sm mx-auto mb-6">Isso libera assim que seu onboarding for concluído — inclusive a assinatura do seu contrato.</p>
      <a href="onboarding.html" class="btn-primary inline-block" style="padding:10px 22px;font-size:13px;">Completar Onboarding</a>
    </div>
  `);
}

// --- Modal — detail/edit dialog (agenda items, resources, etc.) ---
// One at a time; caller supplies the body HTML and wires its own listeners
// against the returned `.el` after the modal is in the DOM.
export function openModal({ title = '', bodyHtml = '', onClose } = {}) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'active-modal';
  backdrop.innerHTML = `
    <div class="modal-panel" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="modal-head">
        <p class="modal-title">${title}</p>
        <button type="button" class="modal-close" aria-label="Fechar">&times;</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </div>
  `;
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));

  function escHandler(e) { if (e.key === 'Escape') close(); }
  function close() {
    backdrop.classList.remove('open');
    document.removeEventListener('keydown', escHandler);
    setTimeout(() => backdrop.remove(), 200);
    if (onClose) onClose();
  }
  document.addEventListener('keydown', escHandler);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector('.modal-close').addEventListener('click', close);

  return { el: backdrop.querySelector('.modal-body'), close };
}
export function closeModal() {
  document.getElementById('active-modal')?.remove();
}

// --- External-link safety ---
// Used before treating any admin-entered URL (Pinterest board, Hubla class
// link, online-meeting link) as clickable/embeddable.
export function isValidHttpUrl(value) {
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
// href+target+rel attribute string for a validated external link, or ''
// (renders as a disabled-looking, non-navigating element) when invalid.
export function externalLinkAttrs(url) {
  return isValidHttpUrl(url) ? `href="${url}" target="_blank" rel="noopener noreferrer"` : '';
}

// Product decision: PERSEA does not duplicate Hubla's own course/content
// delivery — every content/course/class access action hands off to Hubla,
// never to a fake internal page pretending to host it. Every client-facing
// Hubla CTA sends her to the sign-in page rather than a specific
// per-category/per-resource deep link — a client who isn't already logged
// into Hubla needs to sign in before any deep link works anyway, so
// signin is the one destination guaranteed to always go somewhere real.
// See client/content.js, client/images.js, client/onboarding.js.
export const HUBLA_SIGNIN_URL = 'https://app.hub.la/signin';
export function hublaHref() {
  return HUBLA_SIGNIN_URL;
}

// A src/href is "usable" either as an admin-entered http(s)/data URL
// (isValidHttpUrl) or as a bundled local asset path shipped with the app
// itself (e.g. '../shared/assets/analise-da-imagem-atual.pdf') — same trust level
// as book.coverImage. Use this instead of isValidHttpUrl for any field that
// may hold either kind of source (content-category covers, the Guia de
// Atividades PDF, etc).
export function isValidAssetSrc(value) {
  const src = value || '';
  return isValidHttpUrl(src) || src.startsWith('data:') || src.startsWith('.');
}
// href+target+rel attributes for a usable asset src (see isValidAssetSrc),
// local or external — unlike externalLinkAttrs this doesn't reject bundled
// local paths.
export function assetLinkAttrs(url) {
  return isValidAssetSrc(url) ? `href="${url}" target="_blank" rel="noopener noreferrer"` : '';
}

// --- Meeting recordings & transcripts (Google Meet prototype) — reusable
// display pieces shared by admin, assistant and client screens. Data
// always comes from MockDB's meeting-recording methods (see mock-db.js);
// these are presentation-only, so the same visual language can't drift
// between the three roles' pages.

// Generic status badge from any of the label/class map pairs mock-db.js
// exports (RECORDING_STATUS_LABEL+BADGE_CLASS, TRANSCRIPT_..., etc.) —
// avoids a bespoke badge function per status vocabulary.
export function badgeFromMaps(value, labelMap, classMap) {
  return `<span class="badge ${classMap[value] || 'badge-locked'}">${labelMap[value] || value}</span>`;
}

// Deterministic (same name -> same tone) initials avatar — stands in for a
// client photo, since no real photo upload exists in this prototype.
// One color per program phase (Fase 1 = index 0), so the journey reads at a
// glance in Clientes (list chip) and in each client's Jornada tab. Muted
// tones that sit on the dark theme; a program with more phases wraps around.
export const PHASE_COLORS = ['#c9a96e', '#c4785c', '#8fae8b', '#7fa3c4', '#a88bc0', '#c98aa0', '#d1a04f', '#6fb0a6'];
export const phaseColor = (index) => PHASE_COLORS[((index % PHASE_COLORS.length) + PHASE_COLORS.length) % PHASE_COLORS.length];
export function phaseChip(index, label = `Fase ${index + 1}`) {
  const c = phaseColor(index);
  return `<span class="badge" style="background:${c};color:#16100a;border-color:${c};font-weight:600;">${label}</span>`;
}

// Catches a mistyped e-mail domain before it is saved or used (real case:
// "…@hotmailm.com" — the Autentique contract went to an address that does
// not exist). Returns the corrected e-mail when the domain is one or two
// letters away from a common provider, else null.
const COMMON_EMAIL_DOMAINS = ['gmail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.com.br', 'icloud.com', 'me.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br'];
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
export function emailTypoSuggestion(email) {
  const m = String(email || '').trim().toLowerCase().match(/^([^\s@]+)@([^\s@]+)$/);
  if (!m) return null;
  const [, local, domain] = m;
  if (COMMON_EMAIL_DOMAINS.includes(domain)) return null;
  let best = null;
  for (const d of COMMON_EMAIL_DOMAINS) {
    const dist = editDistance(domain, d);
    if (dist > 0 && dist <= 2 && (!best || dist < best.dist)) best = { d, dist };
  }
  return best ? `${local}@${best.d}` : null;
}
// Asks once; returns the e-mail to use (fixed or as typed).
export function confirmEmailTypo(email) {
  const fix = emailTypoSuggestion(email);
  if (!fix) return String(email || '').trim();
  return window.confirm(`O e-mail "${String(email).trim()}" parece ter um erro de digitação.\n\nVocê quis dizer: ${fix} ?\n\nOK = usar ${fix}\nCancelar = manter como foi digitado`) ? fix : String(email).trim();
}

export function initialsAvatar(fullName, size = 36) {
  const initials = (fullName || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return `<div class="avatar-initials" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;">${initials}</div>`;
}

// The recording/transcript block — same component whether it's rendered on
// the admin detail page, the assistant's view, or the client's Encontros
// page. `showCopyLink` is the only thing that varies by audience (clients
// don't need it); everything else reads directly off the meeting's own
// `recording` bundle so it can never say something the badges next to it
// don't already agree with.
export function renderRecordingBlock(meeting, { showCopyLink = false } = {}) {
  const r = meeting.recording;
  if (!r) return '';
  const lifecycle = meeting.lifecycleStatus;

  if (lifecycle !== 'finalizada') {
    return `<p class="text-sm" style="color:var(--muted);">A gravação será disponibilizada após a reunião.</p>`;
  }
  if (r.recordingStatus === 'sem_gravacao') {
    return `<p class="text-sm" style="color:var(--muted);">Este encontro não possui gravação.</p>`;
  }
  if (r.requiresAttention || r.recordingStatus === 'erro') {
    return `
      <p class="text-sm mb-1" style="color:var(--terracotta);">Não foi possível localizar os arquivos automaticamente.</p>
      ${r.attentionNote ? `<p class="text-xs text-white/30">${r.attentionNote}</p>` : ''}
    `;
  }
  if (r.recordingStatus === 'aguardando' || r.recordingStatus === 'processando') {
    return `<p class="text-sm" style="color:var(--muted);">O Google ainda está preparando esta gravação.</p>`;
  }

  // recordingStatus === 'disponivel' from here on.
  const rows = [];
  rows.push(`
    <div class="flex items-center justify-between flex-wrap gap-2 py-2">
      <span class="text-sm">Gravação disponível.</span>
      <div class="flex items-center gap-2">
        <a ${externalLinkAttrs(r.recordingUrl)} class="btn-primary" style="padding:8px 16px;font-size:12px;">Assistir gravação ↗</a>
        ${showCopyLink ? `<button type="button" data-copy-link="${r.recordingUrl}" class="btn-ghost" style="padding:8px 14px;font-size:12px;">Copiar link</button>` : ''}
      </div>
    </div>
  `);
  if (r.transcriptStatus === 'disponivel') {
    rows.push(`
      <div class="flex items-center justify-between flex-wrap gap-2 py-2">
        <span class="text-sm">Transcrição disponível.</span>
        <div class="flex items-center gap-2">
          <a ${externalLinkAttrs(r.transcriptUrl)} class="btn-ghost" style="padding:8px 16px;font-size:12px;">Abrir transcrição ↗</a>
          ${showCopyLink ? `<button type="button" data-copy-link="${r.transcriptUrl}" class="btn-ghost" style="padding:8px 14px;font-size:12px;">Copiar link</button>` : ''}
        </div>
      </div>
    `);
  } else if (r.transcriptStatus === 'aguardando') {
    rows.push(`<p class="text-sm mt-1" style="color:var(--muted);">Transcrição pendente — o Google ainda está gerando o texto.</p>`);
  }
  return `<div class="divide-y" style="border-color:var(--line);">${rows.join('')}</div>`;
}

// The client-facing "processing" copy is worded slightly warmer than the
// admin/assistant one (spec calls this out as its own exact string) — kept
// as a separate small helper rather than a branch inside renderRecordingBlock
// so neither copy has to compromise for the other's audience.
export function renderClientRecordingBlock(meeting) {
  const r = meeting.recording;
  if (!r) return '';
  if (meeting.lifecycleStatus !== 'finalizada') return '';
  if (r.recordingStatus === 'sem_gravacao') {
    return `<p class="text-sm" style="color:var(--muted);">Este encontro não possui gravação.</p>`;
  }
  if (r.recordingStatus === 'disponivel') {
    return `
      <div class="flex flex-wrap items-center gap-2">
        <a ${externalLinkAttrs(r.recordingUrl)} class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Assistir gravação ↗</a>
        ${r.transcriptStatus === 'disponivel' ? `<a ${externalLinkAttrs(r.transcriptUrl)} class="btn-ghost">Abrir transcrição ↗</a>` : ''}
      </div>
    `;
  }
  // aguardando / processando / erro — the client only ever needs one calm
  // message; the distinction between "still processing" and "we hit an
  // error" is Nay's problem to solve, not something to alarm the client with.
  return `<p class="text-sm" style="color:var(--muted);">Sua gravação está sendo preparada. Assim que estiver disponível, ela aparecerá aqui.</p>`;
}

// Delegated click handler for every `[data-copy-link]` button inside a
// container — one implementation shared by every page that renders
// renderRecordingBlock with showCopyLink:true.
export function wireCopyLinkButtons(container) {
  container.querySelectorAll('[data-copy-link]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyLink);
        toast('Link copiado.');
      } catch {
        toast('Não foi possível copiar o link.', { tone: 'error' });
      }
    });
  });
}

// Manual fallback — paste/edit/remove recording+transcript links by hand,
// or mark the meeting as never having had one. Shared by admin and
// assistant (both are allowed to do this); the assistant's own screen just
// never links to the fuller admin detail page this also gets used from.
export function openRecordingLinksModal(meeting, { onSaved } = {}) {
  const r = meeting.recording;
  const { el, close } = openModal({
    title: 'Editar Links da Gravação',
    bodyHtml: `
      <form id="recording-links-form" class="space-y-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">Link da Gravação (Google Drive)</label>
          <input name="recordingUrl" class="field" placeholder="https://drive.google.com/..." value="${r.recordingUrl || ''}" />
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Link da Transcrição (Google Docs)</label>
          <input name="transcriptUrl" class="field" placeholder="https://docs.google.com/..." value="${r.transcriptUrl || ''}" />
        </div>
        <div class="flex items-center justify-between pt-2" style="border-top:1px solid var(--line);">
          <button type="button" id="mark-no-recording" class="btn-text">Marcar como sem gravação</button>
          <button type="submit" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Salvar</button>
        </div>
      </form>
    `,
  });
  el.querySelector('#recording-links-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    MockDB.setRecordingLinks(meeting.id, { recordingUrl: fd.get('recordingUrl').trim(), transcriptUrl: fd.get('transcriptUrl').trim() });
    close();
    toast('Links salvos.');
    onSaved?.();
  });
  el.querySelector('#mark-no-recording').addEventListener('click', () => {
    MockDB.markMeetingNoRecording(meeting.id);
    close();
    toast('Reunião marcada como sem gravação.');
    onSaved?.();
  });
}

// --- Teste de Arquétipos — reusable display pieces shared by the client
// quiz/results pages and Nay's admin Arquétipos tab. Data always comes from
// MockDB.calcArchetypeScores/getArchetypeResults (see mock-db.js); these are
// presentation-only, same split as the meeting-recording components above.

// 12-axis radar/spider chart, pure inline SVG (no charting library in this
// project) — one polygon tracing all 12 raw scores (0-20 scale) so nothing
// is ever visually hidden, per "everyone carries all 12" archetypes.
export function renderArchetypeRadar(scores, { size = 340 } = {}) {
  const n = scores.length;
  const cx = size / 2; const cy = size / 2;
  const maxR = size / 2 - 56; // leaves room for axis labels
  const angleFor = (i) => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pointFor = (i, value) => {
    const r = (value / 20) * maxR;
    const a = angleFor(i);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const ringLevels = [0.25, 0.5, 0.75, 1];
  const rings = ringLevels.map((level) => {
    const pts = scores.map((_, i) => pointFor(i, level * 20).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="rgba(242,236,224,.08)" stroke-width="1" />`;
  }).join('');
  const axes = scores.map((_, i) => {
    const [x, y] = pointFor(i, 20);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="rgba(242,236,224,.08)" stroke-width="1" />`;
  }).join('');
  const dataPts = scores.map((s, i) => pointFor(i, s.rawScore).join(',')).join(' ');
  const dots = scores.map((s, i) => {
    const [x, y] = pointFor(i, s.rawScore);
    return `<circle cx="${x}" cy="${y}" r="3.5" fill="var(--gold)" />`;
  }).join('');
  const labels = scores.map((s, i) => {
    const [x, y] = pointFor(i, 20 * 1.16);
    const anchor = Math.abs(x - cx) < 4 ? 'middle' : (x > cx ? 'start' : 'end');
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="middle" font-size="11" fill="var(--muted)">${s.name}</text>`;
  }).join('');
  return `
    <svg viewBox="0 0 ${size} ${size}" style="width:100%; height:auto; max-width:${size}px;" role="img" aria-label="Mapa dos 12 arquétipos">
      ${rings}
      ${axes}
      <polygon points="${dataPts}" fill="rgba(184,134,58,.22)" stroke="var(--terracotta)" stroke-width="1.5" />
      ${dots}
      ${labels}
    </svg>
  `;
}

// Portrait or a graceful placeholder when the real asset isn't wired up yet
// (femaleImage/maleImage start null until the real files are dropped into
// app/assets/archetypes/ — see docs/13-archetype-quiz.md). Never distorts a
// real photo: object-fit:cover inside a fixed-ratio frame.
export function archetypePortrait(item, { size = 96 } = {}) {
  if (item.image) {
    return `<img src="${item.image}" alt="${item.name}" style="width:${size}px;height:${size}px;object-fit:cover;border-radius:8px;display:block;" />`;
  }
  return `<div style="width:${size}px;height:${size}px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg, rgba(184,134,58,.35), rgba(220,199,168,.15)); border:1px solid rgba(220,199,168,.25);">
    <span style="font-family:'Playfair Display', serif; font-size:${Math.round(size * 0.32)}px; color:var(--cream);">${(item.name || '?')[0]}</span>
  </div>`;
}

// A single archetype's intensity as a bar — used alongside the percentage
// so scores are never communicated by color alone (accessibility).
export function archetypeIntensityBar(pct) {
  return `<div class="progress-track" style="height:6px;"><div class="progress-fill" style="width:${pct}%;"></div></div>`;
}

// Shared social-links display — same shape used by both leads and clients
// (see SOCIAL_PLATFORMS in mock-db.js), so profiles are one click away from
// Instagram/TikTok/LinkedIn/Facebook wherever they're shown.
const SOCIAL_ICON = { instagram: '📷', tiktok: '🎵', linkedin: '💼', facebook: '📘' };
const SOCIAL_LABEL = { instagram: 'Instagram', tiktok: 'TikTok', linkedin: 'LinkedIn', facebook: 'Facebook' };
export function renderSocialLinks(links, { emptyText = 'Nenhuma rede social cadastrada.' } = {}) {
  const entries = Object.entries(links || {}).filter(([, url]) => isValidHttpUrl(url));
  if (!entries.length) return `<p class="text-xs" style="color:var(--muted);">${emptyText}</p>`;
  return `
    <div class="flex items-center gap-2 flex-wrap">
      ${entries.map(([platform, url]) => `
        <a ${externalLinkAttrs(url)} class="btn-ghost" style="padding:6px 12px; font-size:12px;">${SOCIAL_ICON[platform] || ''} ${SOCIAL_LABEL[platform] || platform}</a>
      `).join('')}
    </div>
  `;
}

// --- Conteúdos gateway cards — shared between the client-facing gateway
// (card = clickable <a> to Hubla) and the admin "Gerenciar conteúdos" panel
// (card = same visual, wrapped in a management toolbar instead of a link).
// A card without a real coverImage falls back to one of a small set of
// tasteful gradient tones (never a hotlinked third-party image).
const CONTENT_CARD_TONES = [
  'linear-gradient(165deg, rgba(66,46,32,.95), rgba(18,14,12,.98))',
  'linear-gradient(165deg, rgba(34,46,56,.95), rgba(15,18,21,.98))',
  'linear-gradient(165deg, rgba(50,41,33,.95), rgba(19,15,12,.98))',
  'linear-gradient(165deg, rgba(46,32,29,.95), rgba(17,13,11,.98))',
];
export function contentCardCoverStyle(cat) {
  if (isValidAssetSrc(cat.coverImage)) {
    return `background-image:linear-gradient(180deg, rgba(12,10,9,.1) 0%, rgba(12,10,9,.4) 55%, rgba(12,10,9,.92) 100%), url('${cat.coverImage}');`;
  }
  return `background-image:${CONTENT_CARD_TONES[(cat.coverTone || 0) % CONTENT_CARD_TONES.length]};`;
}
// Inner visual only (cover + title + description + CTA) — callers supply the
// clickable/interactive wrapper (an <a> for clients, a management div for
// admin) so this stays a single source of truth for the card's look.
export function contentCardInner(cat, ctaLabel = 'Acessar na Hubla') {
  const hasImage = isValidAssetSrc(cat.coverImage);
  return `
    <div class="content-card-cover" style="${contentCardCoverStyle(cat)}">
      ${!hasImage ? '<div class="content-card-emblem" aria-hidden="true">❦</div>' : ''}
      <div class="content-card-overlay">
        <p class="content-card-title">${cat.title || 'Sem título'}</p>
        ${cat.description ? `<p class="content-card-desc">${cat.description}</p>` : ''}
        <span class="content-card-cta">${ctaLabel}<span class="content-card-ext" aria-hidden="true">↗</span></span>
      </div>
    </div>
  `;
}

// --- Pinterest board embed — shared between the client's Direção da Marca
// page (read-only workspace) and the admin's Direção da Marca editor tab
// (so Nay can see the actual board while editing it, not just the URL).
// See client/brand-direction.js's original notes on why the embed target
// is mounted in normal document flow (not hidden/off-screen) — Pinterest's
// widget skips elements it reads as not visible.
export function boardEmptyState() {
  return `
    <div class="board-state">
      <p class="font-serif" style="font-size:1.3rem;">O mural ainda não foi adicionado</p>
      <p class="text-xs text-white/40 max-w-sm">Assim que o board do Pinterest for definido, ele aparece bem aqui.</p>
    </div>
  `;
}
function boardLoadingState() {
  return `
    <div class="board-skeleton"></div>
    <div class="board-state" style="position:relative;">
      <p class="text-xs text-white/30">Carregando mural…</p>
    </div>
  `;
}
function boardErrorState(url, reason) {
  return `
    <div class="board-state">
      <p class="font-serif" style="font-size:1.3rem;">Não foi possível exibir o mural aqui</p>
      <p class="text-xs text-white/40 max-w-sm">${reason}</p>
      <a ${externalLinkAttrs(url)} class="btn-primary" style="padding:11px 22px;font-size:13px;">Abrir no Pinterest</a>
    </div>
  `;
}

// Mounts the Pinterest board into `container` (expected to have the
// `.board-area` class) via Pinterest's own oEmbed-derived iframe endpoint
// (assets.pinterest.com/ext/embed.html) — NOT the `pinit.js` "Save"
// widget/data-pin-do="embedBoard" script. That widget is what this page
// used before, and what most Pinterest widget-builder snippets still hand
// out (including third-party tools) — but it's a tracking-adjacent
// third-party script that ad blockers and browser tracking protection
// (Safari ITP, Brave, uBlock, etc.) commonly block outright, which is why
// boards kept failing to render regardless of the board being public.
// The embed.html endpoint below is what Pinterest's own oEmbed API
// (pinterest.com/oembed.json?url=...) resolves a board URL to — a plain,
// same-purpose-built-for-embedding iframe with no script/CSP/framing
// restrictions, confirmed by inspecting its response headers directly.
// Falls back to a polished card if the URL can't be parsed as a board path
// or the frame never loads (network-level block, offline, etc.).
export function mountPinterestBoard(container, url, { height = 420 } = {}) {
  let boardPath = '';
  try {
    boardPath = new URL(url).pathname.replace(/^\/+|\/+$/g, '');
  } catch {
    boardPath = '';
  }
  if (!boardPath) {
    container.innerHTML = boardErrorState(url, 'O link do Pinterest não parece apontar para um board válido (ex.: https://www.pinterest.com/usuario/nome-do-board/).');
    return;
  }

  const embedSrc = `https://assets.pinterest.com/ext/embed.html?grid=${boardPath}/&src=oembed`;
  container.innerHTML = `
    <div class="pin-embed-wrap">
      <iframe id="pin-embed-frame" src="${embedSrc}" width="100%" height="${height}" frameborder="0" scrolling="no" style="border:0; border-radius:6px; display:block; width:100%;" title="Mural do Pinterest"></iframe>
    </div>
    <div class="board-loading-overlay" id="board-loading-overlay">${boardLoadingState()}</div>
  `;
  const frame = document.getElementById('pin-embed-frame');
  let settled = false;
  // The iframe's `load` fires once its document finishes loading, whatever
  // that document turns out to be (real board grid or Pinterest's own "not
  // found" state for a private/removed board) — we can't inspect cross-origin
  // content, so this only confirms *something* loaded, not that it's the board.
  frame.addEventListener('load', () => {
    settled = true;
    document.getElementById('board-loading-overlay')?.remove();
  });
  setTimeout(() => {
    if (!settled) {
      container.innerHTML = boardErrorState(url, 'O Pinterest não respondeu a tempo — pode estar bloqueado por uma extensão do navegador, ou sem conexão. O link direto abaixo sempre funciona.');
    }
  }, 6000);
}

// --- CSV export — opens straight in Excel/Sheets. `headers` is an array of
// [dataKey, columnLabel] pairs; `rows` an array of plain objects. Values
// are read via headers' dataKey, so callers don't need to pre-shape rows
// beyond mapping any raw fields (booleans, dates) to display strings first.
export function downloadCSV(filename, headers, rows) {
  const escape = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    headers.map(([, label]) => escape(label)).join(','),
    ...rows.map((row) => headers.map(([key]) => escape(row[key])).join(',')),
  ];
  // Leading BOM so Excel opens the accented Portuguese text as UTF-8 instead of guessing wrong.
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function progressBar(pct) {
  return `
    <div class="progress-track">
      <div class="progress-fill" style="width:${pct}%;"></div>
    </div>
  `;
}

const TIER_LABEL = { premium: 'Jornada Premium', essential: 'Jornada Essential' };

export function renderPhaseTracker({ tier, phases, currentIndex }, { id = 'phase-tracker' } = {}) {
  const fillPct = phases.length > 1 ? (currentIndex / (phases.length - 1)) * 88 : 0;
  return `
    <div class="phase-tracker-card mb-10" id="${id}">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <span class="phase-tier-label">${TIER_LABEL[tier] || tier}</span>
        <span class="text-xs" style="color:var(--muted);">Fase ${currentIndex + 1} de ${phases.length} · ${phases[currentIndex]}</span>
      </div>
      <div class="phase-tracker">
        <div class="phase-line"></div>
        <div class="phase-line-fill" style="width:${fillPct}%;"></div>
        ${phases.map((label, i) => {
          // The one phase a non-Premium tier can see but never enter (see
          // PREMIUM_ONLY_PHASE_INDEX) — shown locked with a 🔒, not folded
          // into the ordinary "not reached yet" state, so it reads as
          // "Premium content" rather than "coming up soon for you too".
          const premiumLocked = tier !== 'premium' && i === PREMIUM_ONLY_PHASE_INDEX;
          const state = premiumLocked ? 'premium' : i < currentIndex ? 'done' : i === currentIndex ? 'current' : 'locked';
          return `
            <button type="button" data-phase-index="${i}" data-phase-state="${state}" class="phase-node phase-${state}">
              <div class="phase-dot">${premiumLocked ? '&#128274;' : state === 'done' ? '&#10003;' : i + 1}</div>
              <div class="phase-label">${label}${premiumLocked ? ' <span class="premium-badge" style="font-size:9px; padding:1px 6px; vertical-align:1px;">Premium</span>' : ''}</div>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

// Makes the phase tracker's nodes clickable — a completed phase takes her
// to the playbook/deliverables that were sent during it, the current phase
// to what she still needs to do, an upcoming one to its short preview.
// Each phase section (see client/program.js's renderPhaseSection) carries
// a matching `id="phase-section-<i>"`; if that section already lives in
// `root` (Seu Programa itself), clicking just opens + scrolls to it. If
// not (the Painel's copy of the tracker, which has no sections of its own),
// it follows `hrefBase` into Seu Programa with the phase in the hash.
export function wirePhaseTrackerNav(root, { hrefBase } = {}) {
  root.querySelectorAll('[data-phase-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = root.querySelector(`#phase-section-${btn.dataset.phaseIndex}`);
      if (target) {
        if (target.tagName === 'DETAILS') target.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (hrefBase) {
        location.href = `${hrefBase}#phase-section-${btn.dataset.phaseIndex}`;
      }
    });
  });
}

// Encounter-scheduling requests — shown on Encontros (encontros.js); used to
// also appear on the Painel before it was removed, kept as a shared helper
// so any future page never risks an independently-drifting copy. Covers
// every open status: Nay's offered times to pick from, the
// decline-with-observation path when none work, and the two "waiting on
// Nay now" states, read-only.
export function renderEncounterRequestsCard(clientId) {
  const requests = MockDB.getEncounterRequests(clientId).filter((r) => !['confirmed', 'cancelled'].includes(r.status));
  if (!requests.length) return '';
  return card(`
    <p class="text-sm mb-1" style="color:var(--gold);">Solicitações de Agendamento</p>
    <div class="divide-y mt-3" style="border-color:var(--line);">
      ${requests.map((r) => {
        const def = ENCOUNTER_DEFS[r.encounterNumber - 1];
        const label = ENCOUNTER_LABEL[def.slug];
        if (r.status === 'awaiting_nay_confirmation') {
          return `
            <div class="py-4">
              <p class="text-sm font-medium mb-1">${label}</p>
              <p class="text-xs text-white/30">Horário escolhido: ${formatDateTime(r.selectedTime)} — aguardando confirmação.</p>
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

// Wires the buttons rendered by renderEncounterRequestsCard — call once
// after inserting its HTML. onDone runs after either action succeeds
// (each page decides how to refresh: re-render or reload).
export function wireEncounterRequestForms(root, onDone) {
  root.querySelectorAll('[data-select-time]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.selectTime;
      const picked = root.querySelector(`input[name="time-${id}"]:checked`);
      if (!picked) { toast('Escolha um horário antes de confirmar.', { tone: 'error' }); return; }
      MockDB.selectEncounterMeetingTime(id, picked.value);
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
    btn.addEventListener('click', () => {
      const id = btn.dataset.sendDecline;
      const note = root.querySelector(`[data-decline-note="${id}"]`)?.value || '';
      MockDB.declineEncounterMeetingTimes(id, note.trim());
      toast('Observação enviada.');
      onDone();
    });
  });
}

const MOOD_EMOJIS = [
  { value: 1, emoji: '😞' },
  { value: 2, emoji: '😕' },
  { value: 3, emoji: '😐' },
  { value: 4, emoji: '🙂' },
  { value: 5, emoji: '😄' },
];

// Small floating check-in — deliberately not a modal, so it never blocks the
// client from moving on. onSelect(moodValue) is called, then it dismisses
// itself. Kept UI-only: callers decide what to do with the chosen value
// (ui.js has no data-layer dependency).
export function showMoodPrompt({ label, onSelect }) {
  if (shellViewAs) return; // staff viewing as the student: never log a mood on her behalf
  document.querySelectorAll('.mood-prompt').forEach((el) => el.remove());
  const el = document.createElement('div');
  el.className = 'mood-prompt';
  el.innerHTML = `
    <button class="mood-dismiss" aria-label="Dispensar">&times;</button>
    <p>${label}</p>
    <div class="mood-emoji-row">
      ${MOOD_EMOJIS.map((m) => `<button data-mood="${m.value}">${m.emoji}</button>`).join('')}
    </div>
  `;
  document.body.appendChild(el);
  el.querySelector('.mood-dismiss').addEventListener('click', () => el.remove());
  el.querySelectorAll('[data-mood]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onSelect(Number(btn.dataset.mood));
      el.remove();
      toast('Obrigada por compartilhar como você está se sentindo.');
    });
  });
}

// Numbered section header, e.g. "01 — 06 · PROGRESSO DA ETAPA" — the
// step-through, product-configurator feel from the Euveka reference.
export function stepEyebrow(current, total, label) {
  const pad = (n) => String(n).padStart(2, '0');
  return `
    <p class="eyebrow flex items-center gap-2">
      <span style="color:var(--gold);">${pad(current)} — ${pad(total)}</span>
      <span style="color:var(--terracotta); opacity:.6;">·</span>
      <span>${label}</span>
    </p>
  `;
}

// Scroll-triggered reveal: elements with .reveal-scroll stay hidden until
// they cross into view, then play the same rise-and-fade as the load-time
// .reveal animation. Call once after injecting HTML containing the class.
export function initScrollReveal(root = document) {
  const els = root.querySelectorAll('.reveal-scroll:not(.is-visible)');
  if (!('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('is-visible'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  els.forEach((el) => io.observe(el));
}

// Subtle magnetic/tilt effect on interactive cards — cursor-tracked, eases
// back to neutral on leave. Call once after injecting HTML containing
// .tilt-card elements.
export function enableTilt(root = document) {
  root.querySelectorAll('.tilt-card:not([data-tilt-bound])').forEach((el) => {
    el.setAttribute('data-tilt-bound', '1');
    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      el.style.transform = `perspective(900px) rotateY(${(x * 5).toFixed(2)}deg) rotateX(${(-y * 5).toFixed(2)}deg) translateY(-3px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  });
}

// Counts a number up from 0 with ease-out — used for stat callouts
// (percentages, scores) so the dashboard feels alive rather than static.
export function animateCount(el, target, { duration = 1100, suffix = '' } = {}) {
  const start = performance.now();
  function tick(now) {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(target * eased) + suffix;
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}


// Student changes her own profile photo (Dez 2026): upload to her folder in
// client-photos, then point clients.photo_url at it (the database only lets
// her set a photo from her own folder).
document.addEventListener('change', async (e) => {
  const input = e.target.closest?.('[data-my-photo]');
  if (!input || !shellClient) return;
  const file = input.files?.[0];
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast('Escolha um arquivo de imagem.', { tone: 'error' }); return; }
  if (file.size > 5 * 1024 * 1024) { toast('A foto passa de 5 MB. Escolha uma menor.', { tone: 'error' }); return; }
  const { supabase } = await import('./supabase-client.js');
  const ext = ((file.name.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || 'jpg').toLowerCase();
  const path = `${shellClient.id}/${crypto.randomUUID()}.${ext}`;
  toast('Enviando sua foto…');
  const { error: upErr } = await supabase.storage.from('client-photos').upload(path, file, { contentType: file.type, upsert: false });
  if (upErr) { toast('Não foi possível enviar a foto agora.', { tone: 'error' }); return; }
  const { data: pub } = supabase.storage.from('client-photos').getPublicUrl(path);
  const { error } = await supabase.from('clients').update({ photo_url: pub.publicUrl }).eq('id', shellClient.id);
  if (error) { toast('Não foi possível salvar a foto.', { tone: 'error' }); return; }
  toast('Foto atualizada!');
  setTimeout(() => location.reload(), 700);
});
