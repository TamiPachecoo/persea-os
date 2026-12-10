// Contract generation/editing — admin or assistant prepares the real
// contract from the matching template + the client's own commercial terms
// (already gathered at lead activation), makes any minor edits, downloads it
// to run through an external e-signature platform (Autentique/Clicksign/
// DocuSign — whichever Nay uses; signing itself never happens inside this
// app), then uploads the signed file back here once it returns executed.
// Reached cross-directory from both admin/crm.js and assistant/leads.js —
// there is no separate assistant/contract.html — via
// contract.html?client_id=<uuid> (or ?legacy_id=). Previously had no shell
// at all (no nav, no way to log out or navigate elsewhere without hitting
// the browser back button — reported live as "I'm locked in here" once the
// contract step was done). Now renders the real shell using the caller's
// actual profile.role rather than guessing from the URL path (which is
// always /admin/... regardless of who's viewing) — see renderShell's
// role-prefixed nav hrefs for why a guess would have sent an assistant's
// nav clicks to Nay's admin pages instead of her own.
import { supabase } from '../shared/supabase-client.js';
import { getCurrentProfile, signOut } from '../shared/supabase-auth.js';
import { mergeContractTemplate } from '../shared/contract-merge.js';
import { splitInstallments } from '../shared/installments.js';
import { renderContractPrintHtml } from '../shared/contract-print.js';
import { card, toast, functionErrorMessage, renderShell, emailTypoSuggestion, safeStorageFileName } from '../shared/ui.js';
// Reusing the same program/duration/payment-method vocabulary the rest of
// the app already uses (CRM lead conversion, mock onboarding) — just the
// plain constant lists/labels, nothing MockDB-stateful.
import { PROGRAMS, PROGRAM_LABEL, CONTRACT_DURATIONS, CONTRACT_DURATION_LABEL, PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '../shared/mock-db.js';

const params = new URLSearchParams(location.search);
let clientId = params.get('client_id');
const legacyId = params.get('legacy_id');

// Real bug found via live E2E test: Condições Comerciais (program/duration/
// value_cents + payment lines) could only ever be filled in ONCE — the
// instant that first save succeeded, render()'s own termsIncomplete gate
// (below) made the editing form permanently unreachable again, even though
// the write side (wireCommercialTermsForm) already fully supports a second
// edit (superseding the payment_plan_version, never touching frozen lines).
// Reported live: Nay recorded a card down payment first, then the client
// separately arranged 12 Pix installments — with no way back into this
// form, the contract kept the card-only terms from the first save forever.
// This flag is the missing "go back and revise" entry point; see the
// "Editar Condições Comerciais" button in render()'s header.
let editingTerms = false;
// Set by the contract-text view; asks before discarding unsaved text edits.
let confirmLeaveText = () => true;

const STATUS_LABEL = {
  info_pending: 'Aguardando informações', info_received: 'Informações recebidas',
  contract_prepared: 'Contrato preparado — pronto para baixar e assinar externamente',
  sent_for_signature: 'Enviado para assinatura externa', awaiting_signature: 'Aguardando assinatura',
  signed: 'Assinado', completed: 'Concluído',
};

const profile = await getCurrentProfile();
if (profile?.role === 'client') {
  // A student on a staff page (shared computer): her own home, not a sign-out.
  location.href = '/client/program.html';
  throw new Error('not authorized');
}
if (!profile || !['admin', 'assistant'].includes(profile.role)) {
  // Sign out before redirecting — see supabase-auth.js's requireProfile for
  // why: this stops a stale/racing session from bouncing us right back.
  await signOut();
  location.href = `../login.html?next=${encodeURIComponent(location.pathname + location.search)}`;
  throw new Error('not authorized');
}

// Not itself a nav destination (reached only by a link from CRM/Cadastros),
// but highlighting the section she came from — same convention client-
// detail.js already uses — keeps her oriented instead of showing no active
// tab at all.
document.body.innerHTML = renderShell({ role: profile.role, active: profile.role === 'assistant' ? 'leads.html' : 'crm.html', title: 'Contrato' });
const content = document.getElementById('app-content');

// Linked in from the (still mock-based) admin client-detail page, which
// only knows the client's legacy mock id — resolve it here rather than
// teaching that mock page anything about Supabase.
if (!clientId && legacyId) {
  const { data: resolved } = await supabase.from('clients').select('id').eq('legacy_id', legacyId).maybeSingle();
  if (!resolved) {
    content.innerHTML = card(`<p class="text-sm" style="color:var(--terracotta);">Esta cliente ainda não existe no sistema real (Supabase) — apenas nos dados de exemplo.</p>`);
    throw new Error('client not found by legacy_id');
  }
  clientId = resolved.id;
}

if (!clientId) {
  content.innerHTML = card(`<p class="text-sm" style="color:var(--terracotta);">Falta o parâmetro ?client_id= ou ?legacy_id= na URL.</p>`);
  throw new Error('missing client_id');
}

async function load() {
  const [{ data: client }, { data: contract }] = await Promise.all([
    supabase.from('clients').select('id, full_name, email, program_slug, access_status, status, legacy_id, is_demo').eq('id', clientId).maybeSingle(),
    supabase.from('contracts').select('*').eq('client_id', clientId).maybeSingle(),
  ]);
  if (contract) {
    // Scoped to the current ACTIVE version only — once a second edit
    // supersedes a version (see wireCommercialTermsForm), its old lines
    // remain in the table as real history but must never appear back in
    // this editable form alongside the current ones.
    const { data: activeVersion } = await supabase.from('payment_plan_versions').select('id').eq('contract_id', contract.id).eq('status', 'active').maybeSingle();
    const { data: paymentLines } = activeVersion
      ? await supabase.from('contract_payment_lines').select('*').eq('payment_plan_version_id', activeVersion.id).order('seq')
      : { data: [] };
    contract.payment_lines = paymentLines || [];
  }
  return { client, contract };
}

async function findTemplate(program, duration) {
  let query = supabase.from('contract_templates').select('*').eq('program', program);
  query = duration ? query.eq('duration', duration) : query.is('duration', null);
  const { data } = await query.maybeSingle();
  return data;
}

function openPrintableContract(bodyText, clientName) {
  const html = renderContractPrintHtml(bodyText, { title: `Contrato — ${clientName}` });
  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
  // Wired from here: the page's Content-Security-Policy blocks inline onclick.
  win.document.querySelector('[data-print]')?.addEventListener('click', () => win.print());
}

// Everything the payment clause in the contract text is auto-generated
// from (see contract-merge.js's assembleCondicoesPagamento) — entered once,
// here, by whoever closed the deal, so nobody has to hand-type payment
// terms into the contract body afterward. Real deals rarely fit a rigid
// "entrada + N equal installments" shape — an extra Pix deposit between
// card installments, uneven amounts, a renegotiated date — so this is a
// free-form, ordered list: add as many payment lines as were actually
// agreed, each with its own amount/method/optional date, in any order.
// Valor Total is simply the sum of these lines, not a separate input, so
// the contract text and the total can never quietly disagree.
function paymentLineRowHtml(line = {}) {
  return `
    <div class="flex items-center gap-2 py-2 flex-wrap payment-line-row">
      <input type="number" min="0" step="0.01" class="field text-sm" style="width:110px;" data-line-amount placeholder="Valor R$" value="${line.amount_cents ? (line.amount_cents / 100).toFixed(2) : ''}" />
      <select class="field text-sm" style="width:160px;" data-line-method>
        <option value="">Forma —</option>
        ${PAYMENT_METHODS.map((m) => `<option value="${m}" ${line.method === m ? 'selected' : ''}>${PAYMENT_METHOD_LABEL[m]}</option>`).join('')}
      </select>
      <input type="date" class="field text-sm" style="width:150px;" data-line-date value="${line.due_date || ''}" />
      <input type="text" class="field text-sm" style="flex:1; min-width:120px;" data-line-label placeholder="${line.method === 'permuta' ? 'O que será trocado (ex.: sessão de botox)' : 'Nota (opcional — ex.: Entrada)'}" value="${line.label || ''}" />
      <button type="button" class="btn-text" data-remove-line>Remover</button>
    </div>
  `;
}

function renderCommercialTermsForm(contract, isRevision) {
  const lines = contract.payment_lines?.length ? contract.payment_lines : [{}];
  return card(`
    <p class="text-sm text-white/50 mb-1">Condições Comerciais</p>
    <p class="text-xs text-white/20 mb-4">Preencha o que foi acordado com quem contrata — o texto do contrato é gerado automaticamente a partir disso, incluindo a cláusula de pagamento. Registre cada pagamento combinado (entrada, depósitos avulsos, parcelas) em qualquer combinação e ordem — não precisa ser um plano parcelado padrão.</p>
    <form id="terms-form" class="space-y-4">
      <div class="grid sm:grid-cols-2 gap-4">
        <div>
          <label class="text-xs text-white/40 block mb-1">Programa</label>
          <select name="program" class="field">
            <option value="">Selecione...</option>
            ${PROGRAMS.map((p) => `<option value="${p}" ${contract.program === p ? 'selected' : ''}>${PROGRAM_LABEL[p]}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-xs text-white/40 block mb-1">Duração <span class="text-white/20">(Persea)</span></label>
          <select name="duration" class="field" ${contract.program !== 'persea' ? 'disabled' : ''}>
            <option value="">Não aplicável</option>
            ${CONTRACT_DURATIONS.map((d) => `<option value="${d}" ${contract.duration === d ? 'selected' : ''}>${CONTRACT_DURATION_LABEL[d]}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="pt-2" style="border-top:1px solid var(--line);">
        <div class="flex items-center justify-between mb-2">
          <p class="text-xs text-white/40">Pagamentos Acordados</p>
          <p class="text-xs text-white/30">Total: <strong id="lines-total" style="color:var(--gold);">R$ 0,00</strong></p>
        </div>
        <div class="p-3 mb-3" style="border:1px solid var(--line);border-radius:8px;">
          <p class="text-xs text-white/50 mb-2">Dividir em parcelas iguais <span class="text-white/30">— gera as parcelas abaixo; depois ajuste a forma de pagamento de cada uma, se precisar.</span></p>
          <div class="grid gap-2" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));">
            <div><label class="text-xs text-white/40 block mb-1">Valor total (R$)</label><input type="number" min="0" step="0.01" class="field text-sm" id="split-total" /></div>
            <div><label class="text-xs text-white/40 block mb-1">Nº de parcelas</label><input type="number" min="1" max="60" step="1" class="field text-sm" id="split-count" value="12" /></div>
            <div><label class="text-xs text-white/40 block mb-1">1º vencimento</label><input type="date" class="field text-sm" id="split-first" /></div>
            <div><label class="text-xs text-white/40 block mb-1">Forma</label><select class="field text-sm" id="split-method">${PAYMENT_METHODS.map((m) => `<option value="${m}" ${m === 'pix' ? 'selected' : ''}>${PAYMENT_METHOD_LABEL[m]}</option>`).join('')}</select></div>
          </div>
          <p class="text-xs text-white/40 mt-2" id="split-preview"></p>
          <button type="button" id="split-go" class="btn-ghost mt-2" style="padding:7px 14px;font-size:12px;">Gerar parcelas</button>
        </div>
        <div id="payment-lines">${lines.map((l) => paymentLineRowHtml(l)).join('')}</div>
        <div class="flex gap-4 flex-wrap mt-1">
          <button type="button" id="add-line" class="btn-text">+ Adicionar Pagamento</button>
          <button type="button" id="add-permuta" class="btn-text">+ Adicionar permuta</button>
        </div>
        <p class="text-xs text-white/30 mt-1">Permuta: parte do valor paga com um serviço ou produto. Descreva o que será trocado na nota; a data pode ficar em branco se for combinada depois.</p>
      </div>
      <div class="flex justify-end gap-3 pt-2">
        ${isRevision ? `<button type="button" id="cancel-terms-edit" class="btn-ghost">Cancelar</button>` : ''}
        <button type="submit" class="btn-primary">Salvar Condições Comerciais</button>
      </div>
    </form>
  `);
}

function wireCommercialTermsForm(contract, { partyInfo, client, isRevision } = {}) {
  const form = document.getElementById('terms-form');
  document.getElementById('cancel-terms-edit')?.addEventListener('click', () => { editingTerms = false; render(); });
  const linesEl = form.querySelector('#payment-lines');
  const totalEl = form.querySelector('#lines-total');

  function recalcTotal() {
    let cents = 0;
    linesEl.querySelectorAll('[data-line-amount]').forEach((input) => { cents += Math.round((parseFloat(input.value) || 0) * 100); });
    totalEl.textContent = (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  linesEl.addEventListener('input', (e) => { if (e.target.matches('[data-line-amount]')) recalcTotal(); });
  linesEl.addEventListener('click', (e) => {
    if (!e.target.matches('[data-remove-line]')) return;
    const row = e.target.closest('.payment-line-row');
    if (linesEl.children.length > 1) row.remove();
    else row.querySelectorAll('input, select').forEach((el) => { el.value = ''; });
    recalcTotal();
  });
  form.querySelector('#add-line').addEventListener('click', () => {
    linesEl.insertAdjacentHTML('beforeend', paymentLineRowHtml());
  });
  form.querySelector('#add-permuta').addEventListener('click', () => {
    dropEmptyRows();
    linesEl.insertAdjacentHTML('beforeend', paymentLineRowHtml({ method: 'permuta' }));
    linesEl.lastElementChild.querySelector('[data-line-amount]').focus();
  });
  // Rows nobody filled in yet (the blank first row) make way for generated ones.
  function dropEmptyRows() {
    [...linesEl.querySelectorAll('.payment-line-row')].forEach((row) => {
      if (!(parseFloat(row.querySelector('[data-line-amount]').value) > 0)) row.remove();
    });
  }
  // "Dividir em parcelas iguais": total + number of installments → one row
  // per installment, monthly from the first due date, each one editable.
  const splitVals = () => ({
    total: Math.round((parseFloat(form.querySelector('#split-total').value) || 0) * 100),
    count: parseInt(form.querySelector('#split-count').value, 10) || 0,
    first: form.querySelector('#split-first').value,
    method: form.querySelector('#split-method').value,
  });
  const splitPreview = () => {
    const v = splitVals();
    const el = form.querySelector('#split-preview');
    if (!(v.total > 0) || !(v.count >= 1)) { el.textContent = ''; return; }
    const parts = splitInstallments(v.total, v.count);
    const brlC = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    el.textContent = parts[0].amount_cents === parts[parts.length - 1].amount_cents
      ? `${v.count}x de ${brlC(parts[0].amount_cents)}`
      : `${v.count}x de cerca de ${brlC(parts[parts.length - 1].amount_cents)} (os centavos que sobram vão nas primeiras parcelas)`;
  };
  ['#split-total', '#split-count'].forEach((id) => form.querySelector(id).addEventListener('input', splitPreview));
  form.querySelector('#split-go').addEventListener('click', () => {
    const v = splitVals();
    if (!(v.total > 0)) { toast('Informe o valor total a dividir.', { tone: 'error' }); return; }
    if (!(v.count >= 1 && v.count <= 60)) { toast('Informe o número de parcelas (1 a 60).', { tone: 'error' }); return; }
    // Named by position only ("Parcela 2/12"): the method can still change per row.
    const parts = splitInstallments(v.total, v.count, { firstDue: v.first, method: v.method, label: 'Parcela' })
      .map((p) => (v.method === 'permuta' ? { ...p, label: '' } : p)); // a permuta's note says what is traded
    dropEmptyRows();
    linesEl.insertAdjacentHTML('beforeend', parts.map((p) => paymentLineRowHtml(p)).join(''));
    recalcTotal();
    toast(`${parts.length} ${parts.length === 1 ? 'parcela gerada' : 'parcelas geradas'}. Ajuste a forma de cada uma, se precisar.`);
  });
  // Placeholder of the note follows the method (permuta asks what is traded).
  linesEl.addEventListener('change', (e) => {
    if (!e.target.matches('[data-line-method]')) return;
    const note = e.target.closest('.payment-line-row').querySelector('[data-line-label]');
    note.placeholder = e.target.value === 'permuta' ? 'O que será trocado (ex.: sessão de botox)' : 'Nota (opcional — ex.: Entrada)';
  });
  form.querySelector('[name="program"]').addEventListener('change', (e) => {
    form.querySelector('[name="duration"]').disabled = e.target.value !== 'persea';
  });
  recalcTotal();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const program = fd.get('program') || null;
    const isPersea = program === 'persea';
    if (!program) { toast('Selecione o programa.', { tone: 'error' }); return; }
    if (isPersea && !fd.get('duration')) { toast('Selecione a duração para o programa Persea.', { tone: 'error' }); return; }

    const lines = [...linesEl.querySelectorAll('.payment-line-row')].map((row) => ({
      amount_cents: Math.round((parseFloat(row.querySelector('[data-line-amount]').value) || 0) * 100),
      method: row.querySelector('[data-line-method]').value || null,
      due_date: row.querySelector('[data-line-date]').value || null,
      label: row.querySelector('[data-line-label]').value.trim() || null,
    })).filter((l) => l.amount_cents > 0);
    if (!lines.length) { toast('Adicione ao menos um pagamento com valor.', { tone: 'error' }); return; }
    if (lines.some((l) => l.method === 'permuta' && !l.label)) { toast('Descreva na nota o que será trocado em cada permuta.', { tone: 'error' }); return; }
    const valueCents = lines.reduce((s, l) => s + l.amount_cents, 0);

    const { error: cErr } = await supabase.from('contracts').update({
      program, duration: isPersea ? fd.get('duration') : null, value_cents: valueCents,
    }).eq('id', contract.id);
    if (cErr) { toast(cErr.message, { tone: 'error' }); return; }

    // Real bug found via live E2E test: this used to insert
    // contract_payment_lines directly, with no payment_plan_versions row
    // at all — every line's payment_plan_version_id stayed permanently
    // NULL. shared/financial-model.js's loadActiveObligations (the one
    // real "A Receber"/"Em Atraso" source for client/admin Financeiro)
    // requires an INNER JOIN through payment_plan_versions.status='active'
    // — a line with no version is invisible to it, silently: the client
    // and Nay would both see R$0 owed despite a real signed contract
    // value.
    //
    // NOT routed through the existing renegotiate_payment_plan RPC on
    // purpose: that SECURITY DEFINER function hard-codes an admin-only
    // check, but contracts/contract_payment_lines/payment_plan_versions'
    // real RLS (*_staff_all) already grants BOTH admin and assistant write
    // access here, and this page is genuinely reached from assistant/
    // leads.js too — using the RPC would have silently regressed
    // assistant's ability to set commercial terms during onboarding. That
    // RPC is for a real post-signature renegotiation (a different, more
    // sensitive action); this is the initial pre-signature terms entry, so
    // it writes through the same plain, RLS-respecting table calls the
    // rest of this page already uses.
    //
    // Also discovered while fixing this: trg_enforce_frozen_payment_plan_lines
    // blocks any UPDATE/DELETE on a contract_payment_lines row once its
    // version's status isn't 'draft' — including a version freshly created
    // as 'active' (confirmed via the trigger definition, not assumed). So
    // a second edit here must never try to delete/replace the previous
    // version's lines — it supersedes the old active version (if any) and
    // inserts a brand new one instead, mirroring renegotiate_payment_plan's
    // own real behavior without its admin-only gate. Old lines are never
    // touched, only ever superseded — real history, never lost.
    const { data: versions } = await supabase.from('payment_plan_versions').select('id, version_number, status').eq('contract_id', contract.id).order('version_number', { ascending: false });
    const nextVersionNumber = versions?.length ? versions[0].version_number + 1 : 1;
    const currentActive = versions?.find((v) => v.status === 'active');
    if (currentActive) {
      const { error: supErr } = await supabase.from('payment_plan_versions').update({ status: 'superseded' }).eq('id', currentActive.id);
      if (supErr) { toast(supErr.message, { tone: 'error' }); return; }
    }
    const { data: newVersion, error: vErr } = await supabase.from('payment_plan_versions')
      .insert({ contract_id: contract.id, version_number: nextVersionNumber, status: 'active', effective_at: new Date().toISOString() })
      .select().single();
    if (vErr) { toast(vErr.message, { tone: 'error' }); return; }

    const { error: lErr } = await supabase.from('contract_payment_lines').insert(
      lines.map((l, i) => ({ contract_id: contract.id, payment_plan_version_id: newVersion.id, seq: i, ...l })),
    );
    if (lErr) { toast(lErr.message, { tone: 'error' }); return; }

    // This is a revision (not the first-ever fill) and a contract document
    // was already generated from these terms — regenerate it now so the
    // payment clause reflects what was just saved, instead of leaving the
    // stale first-draft wording in place until someone remembers to
    // hand-edit it (the exact gap reported live). Never touches a contract
    // already sent for signature — that text is locked for a reason (see
    // the review screen's own note) — the new terms are still saved for the
    // record, but body_text is left alone and she's told to handle it
    // manually if it truly needs to change post-send.
    if (isRevision && contract.body_text && contract.template_id) {
      if (contract.autentique_document_id || contract.sent_for_signature_at) {
        toast('Condições comerciais salvas — mas o contrato já foi enviado para assinatura, então o texto enviado não foi alterado.', { tone: 'error' });
        editingTerms = false;
        render();
        return;
      }
      const { data: template } = await supabase.from('contract_templates').select('*').eq('id', contract.template_id).maybeSingle();
      if (template) {
        try {
          const body = mergeContractTemplate(template, {
            contract: { ...contract, program, duration: isPersea ? fd.get('duration') : null, value_cents: valueCents, payment_lines: lines },
            partyInfo, clientFullName: client.full_name,
          });
          const { error: bErr } = await supabase.from('contracts').update({ body_text: body }).eq('id', contract.id);
          if (bErr) { toast(bErr.message, { tone: 'error' }); return; }
          toast('Condições comerciais salvas — contrato atualizado automaticamente com o novo texto de pagamento.');
          editingTerms = false;
          render();
          return;
        } catch (e) {
          toast(`Condições salvas, mas não foi possível regenerar o texto automaticamente: ${e.message}`, { tone: 'error' });
          editingTerms = false;
          render();
          return;
        }
      }
    }

    toast('Condições comerciais salvas.');
    editingTerms = false;
    render();
  });
}

// Every view of the page ends with "Acordos e documentos" (any stage).
async function render() {
  await renderMain();
  if (!lastClientFound) return;
  const box = document.createElement('div');
  box.id = 'contract-docs';
  content.appendChild(box);
  mountDocs().catch(() => {});
}
let lastClientFound = false;
async function renderMain() {
  const { client, contract } = await load();
  lastClientFound = !!client;
  if (!client) { content.innerHTML = card(`<p class="text-sm" style="color:var(--terracotta);">Cliente não encontrada.</p>`); return; }
  if (!contract) { content.innerHTML = card(`<p class="text-sm" style="color:var(--terracotta);">Nenhum registro de contrato para esta cliente.</p>`); return; }

  const { data: partyInfo } = await supabase.from('party_info').select('*').eq('client_id', clientId).maybeSingle();

  // Demo/test clients (clients.is_demo — every seeded/test client except
  // Marina) get simulated send/sign buttons further down and skip the real
  // invite e-mail here — every real send/invite counts against a real,
  // shared quota (Autentique's monthly documents, Supabase's hourly email
  // rate limit) or creates a real charge (SumUp, see sumup-create-checkout).
  const isDemo = !!client.is_demo;

  const termsIncomplete = !contract.program || (contract.program === 'persea' && !contract.duration) || contract.value_cents == null;
  // Reachable any time the deal isn't finalized yet — see editingTerms'
  // own comment for why this button needs to exist at all: without it,
  // revising payment terms after the first save (a real Pix installment
  // plan added on top of an initial card down payment, say) had no way
  // back into the editing form.
  const canEditTerms = !termsIncomplete && !['signed', 'completed'].includes(contract.status);

  const header = `
    <div class="mb-8">
      <p class="text-white/40 text-sm mb-1">Contrato</p>
      <div class="flex items-center gap-3 mb-2 flex-wrap">
        <h1 class="text-3xl font-serif">${client.full_name}</h1>
        <span class="badge badge-progress">${STATUS_LABEL[contract.status] || contract.status}</span>
        ${canEditTerms ? `<button id="edit-commercial-terms" class="btn-text underline">Editar Condições Comerciais</button>` : ''}
      </div>
      <label class="flex items-center gap-2 text-xs" style="color:${isDemo ? 'var(--terracotta)' : 'var(--muted)'};">
        <input type="checkbox" id="toggle-is-demo" ${isDemo ? 'checked' : ''} />
        Cliente de demonstração — nunca envia para Autentique ou cria cobrança real no SumUp
      </label>
    </div>
  `;

  if (termsIncomplete || editingTerms) {
    content.innerHTML = header + renderCommercialTermsForm(contract, editingTerms);
    wireCommercialTermsForm(contract, { partyInfo, client, isRevision: editingTerms });
    return;
  }

  if (['signed', 'completed'].includes(contract.status) && contract.signed_file_path) {
    const [{ data: viewUrl }, { data: downloadUrl }] = await Promise.all([
      supabase.storage.from('signed-contracts').createSignedUrl(contract.signed_file_path, 3600),
      supabase.storage.from('signed-contracts').createSignedUrl(contract.signed_file_path, 3600, { download: contract.signed_file_name || true }),
    ]);
    content.innerHTML = header + card(`
      <p class="text-sm mb-4" style="color:var(--gold);">✓ Assinado${contract.signed_file_uploaded_at ? ` — enviado em ${new Date(contract.signed_file_uploaded_at).toLocaleString('pt-BR')}` : ''}</p>
      <div class="flex items-center gap-3">
        ${viewUrl ? `<a href="${viewUrl.signedUrl}" target="_blank" rel="noopener" class="btn-ghost inline-block">Visualizar ↗</a>` : ''}
        ${downloadUrl ? `<a href="${downloadUrl.signedUrl}" class="btn-primary inline-block">Baixar Contrato Assinado</a>` : ''}
      </div>
    `, 'mb-6') + card(`
      <p class="text-sm text-white/50 mb-3">Acesso da Cliente ao Sistema</p>
      ${client.access_status === 'created'
        ? `<p class="text-xs mb-3" style="color:var(--gold);">Convite já enviado.</p><button id="invite-client" class="btn-ghost">Reenviar Convite</button>`
        : `<p class="text-xs text-white/30 mb-3">Ainda não há login real — envie o convite para que crie sua própria senha.</p><button id="invite-client" class="btn-primary">Convidar Cliente para Acesso</button>`}
    `);
    document.getElementById('invite-client')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Enviando...';
      // Demo clients (legacy_id "demo-...") skip the real invite e-mail —
      // invite-client detects this itself, mock:true here is just explicit
      // — since Supabase's built-in sender has a strict per-hour rate limit
      // shared with every real invite.
      const { data, error } = await supabase.functions.invoke('invite-client', { body: { client_id: client.id, mock: isDemo } });
      if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Convidar Cliente para Acesso'; return; }
      toast(data.mock
        ? (data.resent ? 'Acesso (demo) já existia — nada a reenviar.' : 'Acesso criado (demo) — sem e-mail real enviado, mas o login já funciona de verdade.')
        : (data.resent ? 'Convite reenviado.' : 'Convite enviado — chega um e-mail para criar a senha.'));
      render();
    });
    return;
  }

  if (!contract.body_text) {
    const template = await findTemplate(contract.program, contract.duration);
    content.innerHTML = header + card(`
      ${template
        ? `<p class="text-sm text-white/50 mb-4">Modelo encontrado: ${template.name}</p>
           <button id="generate" class="btn-primary">Gerar Contrato</button>`
        : `<p class="text-sm" style="color:var(--terracotta);">Nenhum modelo de contrato cadastrado para ${contract.program}${contract.duration ? ' / ' + contract.duration : ''}.</p>`}
    `);
    document.getElementById('generate')?.addEventListener('click', async () => {
      // Production Audit Remediation Pass (High 6): assembleContratanteLine
      // now throws instead of silently generating PF wording for an
      // incomplete PJ cadastro — surface that here instead of letting it
      // crash the page uncaught.
      let body;
      try {
        body = mergeContractTemplate(template, { contract, partyInfo, clientFullName: client.full_name });
      } catch (e) {
        toast(e.message, { tone: 'error' });
        return;
      }
      const { error } = await supabase.from('contracts').update({ body_text: body, template_id: template.id, status: 'contract_prepared' }).eq('id', contract.id);
      if (error) { toast(error.message, { tone: 'error' }); return; }
      toast('Contrato gerado — revise, baixe e envie para assinatura externa.');
      render();
    });
    return;
  }

  const sentViaAutentique = !!contract.autentique_document_id;
  // Nay edits the text; the assistant sends only after Nay marked it
  // reviewed (admin_reviewed_at — set only by admin and cleared by the
  // database whenever anyone else changes the text). Nay can always send.
  const isAdminUser = profile.role === 'admin';
  const reviewed = !!contract.admin_reviewed_at;
  const canSend = isAdminUser || reviewed;
  // The contract can be prepared and edited before the cadastro; its
  // CONTRATANTE paragraph and signature name are filled in by the database
  // the moment she submits it (fill_contract_from_cadastro). Sending waits
  // for that, so nothing goes out with [CPF]/[ENDEREÇO] placeholders.
  const cadastroDone = !!partyInfo?.submitted;
  const cadastroBanner = cadastroDone || sentViaAutentique ? ''
    : `<div class="mb-4 px-4 py-3 rounded-xl text-sm text-white/70" style="border:1px dashed var(--line);background:rgba(255,255,255,.03);">O cadastro ainda não foi preenchido. Pode editar e revisar o contrato normalmente: quando ele chegar, o parágrafo <b>CONTRATANTE</b> e o nome na assinatura são preenchidos sozinhos com esses dados, sem mexer no resto do texto.</div>`;
  const reviewBanner = sentViaAutentique ? '' : reviewed
    ? `<div class="mb-4 px-4 py-3 rounded-xl text-sm" style="border:1px solid rgba(220,199,168,.35);background:rgba(220,199,168,.08);color:var(--gold);">✓ Revisado pela Nay em ${new Date(contract.admin_reviewed_at).toLocaleString('pt-BR')} — pronto para enviar para assinatura.</div>`
    : isAdminUser
      ? `<div class="mb-4 px-4 py-3 rounded-xl text-sm text-white/70" style="border:1px solid var(--line);background:rgba(255,255,255,.03);">Edite o que precisar e clique em <b>"Salvar e marcar como revisado"</b>: assim a assistente sabe que pode enviar. Você também pode enviar para assinatura você mesma.</div>`
      : `<div class="mb-4 px-4 py-3 rounded-xl text-sm" style="border:1px solid rgba(184,134,58,.4);background:rgba(184,134,58,.08);color:var(--terracotta);">Aguardando a revisão da Nay. Só ela edita o texto do contrato; o envio para assinatura libera assim que ela marcar como revisado.</div>`;

  // Draft ready — edit, then either let Autentique handle the whole
  // send/track/retrieve loop automatically, or fall back to the manual
  // download-and-reupload path (any other e-sign platform, or if the
  // Autentique secret isn't configured yet).
  content.innerHTML = header + card(`
    ${cadastroBanner}
    ${reviewBanner}
    <p class="text-sm text-white/50 mb-1">${isAdminUser ? 'Revise o texto antes de enviar para assinatura.' : 'Texto do contrato'}</p>
    <p class="text-xs text-white/20 mb-3">${isAdminUser ? 'O texto abaixo é totalmente editável — para casos específicos (dispensar multa de cancelamento, ajustar uma cláusula para esta cliente, etc.), edite diretamente aqui. Depois de enviado para assinatura, o texto já enviado não pode mais ser alterado por aqui.' : 'Somente leitura: os ajustes no texto são feitos pela Nay.'}</p>
    <textarea id="body" rows="20" class="field" style="font-family:inherit; font-size:13px; line-height:1.6;" ${isAdminUser && !sentViaAutentique ? '' : 'readonly'}>${escapeHtml(contract.body_text)}</textarea>
    <div class="flex items-center gap-3 mt-4 flex-wrap">
      ${isAdminUser && !sentViaAutentique ? `
        <button id="save" class="btn-ghost">Salvar alterações</button>
        <button id="save-review" class="btn-primary">${reviewed ? 'Salvar e manter como revisado' : 'Salvar e marcar como revisado'}</button>` : ''}
      <button id="download" class="btn-ghost">Baixar Contrato (PDF)</button>
    </div>
  `, 'mb-6') + card(`
    <div class="flex items-center justify-between gap-2 flex-wrap mb-3">
      <p class="text-sm text-white/50">Assinatura via Autentique${isDemo ? ' <span style="color:var(--terracotta);">— Demonstração</span>' : ''}</p>
      <div class="flex gap-2 flex-wrap">
        ${sentViaAutentique && !isDemo ? `<a href="https://painel.autentique.com.br/documentos/${encodeURIComponent(contract.autentique_document_id)}" target="_blank" rel="noopener" class="btn-primary" style="padding:7px 14px;font-size:12px;">Abrir este contrato na Autentique ↗</a>` : ''}
        <a href="https://painel.autentique.com.br/" target="_blank" rel="noopener" class="btn-ghost" style="padding:7px 14px;font-size:12px;">Abrir a Autentique ↗</a>
      </div>
    </div>
    ${isDemo ? `<p class="text-xs mb-3" style="color:var(--terracotta);">⚠ Cliente de demonstração — os botões abaixo simulam o fluxo. Nenhuma chamada real é feita à Autentique, nenhum documento é enviado, nenhuma cota é usada.</p>` : ''}
    ${sentViaAutentique
      ? `<p class="text-xs text-white/30 mb-3">Enviado em ${new Date(contract.sent_for_signature_at).toLocaleString('pt-BR')} — documento Autentique: ${contract.autentique_document_id}</p>
         <div class="flex flex-wrap gap-2">
           <button id="${isDemo ? 'check-autentique-demo' : 'check-autentique'}" class="btn-primary">${isDemo ? 'Simular Assinatura Concluída' : 'Verificar Assinatura'}</button>
           ${isDemo ? '' : '<button id="get-sign-link" class="btn-ghost">Não achou o e-mail? Pegar link de assinatura</button>'}
         </div>
         ${!isDemo && contract.status !== 'completed' ? `
         <div class="mt-4 pt-3" style="border-top:1px solid var(--line);">
           <p class="text-xs text-white/40 mb-2">O texto ou o e-mail mudou depois do envio? Cancele o documento atual e envie o contrato como está agora para ${escapeHtml((client.email || '').trim() || '(sem e-mail)')}.</p>
           ${canSend ? '<button id="resend-autentique" class="btn-ghost">Cancelar e reenviar</button>' : '<p class="text-xs" style="color:var(--terracotta);">Libera quando a Nay marcar o contrato como revisado.</p>'}
         </div>` : ''}
         <div id="sign-link-box" class="mt-4"></div>`
      : !cadastroDone
        ? `<button class="btn-primary" disabled style="opacity:.45;cursor:not-allowed;">Enviar para Assinatura via Autentique</button>
           <p class="text-xs mt-2" style="color:var(--terracotta);">Libera quando o cadastro for preenchido: os dados entram no contrato automaticamente.</p>`
      : canSend
        ? `<button id="${isDemo ? 'send-autentique-demo' : 'send-autentique'}" class="btn-primary">${isDemo ? 'Simular Envio para Assinatura' : 'Enviar para Assinatura via Autentique'}</button>`
        : `<button class="btn-primary" disabled style="opacity:.45;cursor:not-allowed;">Enviar para Assinatura via Autentique</button>
           <p class="text-xs mt-2" style="color:var(--terracotta);">Libera quando a Nay marcar o contrato como revisado.</p>`}
  `, 'mb-6') + card(`
    <p class="text-sm text-white/50 mb-3">Ou registre manualmente (outra plataforma, ou já assinado fisicamente)</p>
    <input type="file" id="signed-file" accept=".pdf,.docx,.doc" class="field mb-3" />
    <button id="upload" class="btn-ghost">Enviar Contrato Assinado</button>
  `);

  // Unsaved edits to the text used to vanish silently on reload or when
  // opening "Editar Condições Comerciais" (reported with Leidiane): warn first.
  const bodyEl = document.getElementById('body');
  let savedBody = bodyEl?.value ?? '';
  const dirty = () => bodyEl && bodyEl.value !== savedBody;
  window.onbeforeunload = (ev) => { if (dirty()) { ev.preventDefault(); ev.returnValue = ''; } };
  confirmLeaveText = () => !dirty() || confirm('Há alterações no texto do contrato que ainda não foram salvas. Sair sem salvar?');
  // An update that matches no row (blocked by a permission rule) returns no
  // error: ask for the row back so "salvo" only shows when it really saved.
  const saveBody = async (fields) => {
    const { data, error } = await supabase.from('contracts').update(fields).eq('id', contract.id).select('id');
    if (error) return error.message;
    if (!data?.length) return 'Não foi possível salvar: o contrato não foi alterado no sistema (permissão ou contrato já enviado). Recarregue a página.';
    savedBody = fields.body_text ?? savedBody;
    return null;
  };
  document.getElementById('save')?.addEventListener('click', async () => {
    const err = await saveBody({ body_text: bodyEl.value });
    if (err) { toast(err, { tone: 'error' }); return; }
    toast('Alterações salvas.');
  });
  document.getElementById('save-review')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const err = await saveBody({ body_text: bodyEl.value, admin_reviewed_at: new Date().toISOString(), admin_reviewed_by: profile.id });
    if (err) { toast(err, { tone: 'error' }); e.target.disabled = false; return; }
    toast('Contrato revisado — a assistente já pode enviar para assinatura.');
    render();
  });
  document.getElementById('download').addEventListener('click', () => {
    openPrintableContract(document.getElementById('body').value, client.full_name);
  });
  document.getElementById('resend-autentique')?.addEventListener('click', async (e) => {
    const to = (client.email || '').trim();
    const fix = emailTypoSuggestion(to);
    if (fix) { toast(`O e-mail cadastrado parece ter um erro (${to} → ${fix}?). Corrija o e-mail no cadastro antes de enviar.`, { tone: 'error' }); return; }
    if (!window.confirm(`O documento atual na Autentique será cancelado e um novo será enviado para:\n\n${to || '(sem e-mail)'}\n\ncom o texto do contrato como está agora. Continuar?`)) return;
    e.target.disabled = true; e.target.textContent = 'Reenviando...';
    const { data, error } = await supabase.functions.invoke('autentique-send', { body: { contract_id: contract.id, replace: true } });
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Cancelar e reenviar'; return; }
    toast(data.old_cancelled === false
      ? 'Novo contrato enviado. Atenção: o documento antigo não foi cancelado na Autentique — exclua-o por lá.'
      : 'Novo contrato enviado e o anterior cancelado na Autentique.', { tone: data.old_cancelled === false ? 'error' : undefined });
    render();
  });
  document.getElementById('send-autentique')?.addEventListener('click', async (e) => {
    // Last look at the recipient before a real (quota-counted) Autentique
    // document goes out — real case: a typo'd "@hotmailm.com" was sent.
    const to = (client.email || '').trim();
    const fix = emailTypoSuggestion(to);
    if (fix) { toast(`O e-mail cadastrado parece ter um erro (${to} → ${fix}?). Corrija o e-mail no cadastro antes de enviar.`, { tone: 'error' }); return; }
    if (!window.confirm(`O contrato será enviado pela Autentique para:\n\n${to || '(sem e-mail)'}\n\nO e-mail está correto?`)) return;
    e.target.disabled = true;
    e.target.textContent = 'Enviando...';
    const { data, error } = await supabase.functions.invoke('autentique-send', { body: { contract_id: contract.id } });
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Enviar para Assinatura via Autentique'; return; }
    toast('Enviado para assinatura via Autentique.');
    render();
  });
  document.getElementById('send-autentique-demo')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Simulando envio...';
    const fakeDocId = `demo-${crypto.randomUUID().slice(0, 8)}`;
    const { error } = await supabase.from('contracts').update({
      autentique_document_id: fakeDocId, status: 'sent_for_signature', sent_for_signature_at: new Date().toISOString(),
    }).eq('id', contract.id);
    if (error) { toast(error.message, { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Simular Envio para Assinatura'; return; }
    toast('Envio simulado — nenhuma chamada real foi feita à Autentique.');
    render();
  });
  document.getElementById('check-autentique-demo')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Simulando assinatura...';
    // Same end state a real signature produces (status completed + a
    // "signed file" in storage) so the rest of the page — including the
    // real "Convidar Cliente para Acesso" invite button — behaves exactly
    // as it would for a genuine signed contract. Only the file content
    // gives away that it's a demo.
    const path = `${clientId}/${Date.now()}-demo-assinado.txt`;
    const demoContent = new Blob([
      `CONTRATO DE DEMONSTRAÇÃO — ${client.full_name}\n\nEste arquivo simula um contrato assinado para fins de treinamento. Nenhum envio ou assinatura real ocorreu via Autentique.`,
    ], { type: 'text/plain' });
    const { error: upErr } = await supabase.storage.from('signed-contracts').upload(path, demoContent);
    if (upErr) { toast(upErr.message, { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Simular Assinatura Concluída'; return; }
    const { error } = await supabase.from('contracts').update({
      status: 'completed', signed_file_path: path, signed_file_name: 'contrato-demo-assinado.txt', signed_file_uploaded_at: new Date().toISOString(),
    }).eq('id', contract.id);
    if (error) { toast(error.message, { tone: 'error' }); return; }
    // Product-flow correction: this used to flip clients.status to
    // 'active' right here, at signature — before any access/invite step.
    // Deliberate handoff now: activation happens together with the real
    // access grant, in invite-client, not at signature (matches the real
    // autentique-status fix — see that function's header comment).
    await supabase.from('client_activity_log').insert({
      client_id: clientId, event_type: 'contract_signed',
      text: 'Contrato assinado (demonstração) — simulação sem envio real à Autentique. Acesso ainda não concedido.', occurred_at: new Date().toISOString(),
    });
    toast('Assinatura simulada — contrato concluído.');
    render();
  });
  // Signing link: when the client can't find Autentique's e-mail (spam,
  // Promoções…), Nay sends her the same personal link by WhatsApp.
  // autentique-status returns it for each required signer, with whether
  // the e-mail was delivered and opened.
  function signLinkBox(data) {
    const box = document.getElementById('sign-link-box');
    if (!box) return;
    const signers = (data.signers || []).filter((s) => !s.signed);
    if (!signers.length) {
      box.innerHTML = `<p class="text-xs" style="color:var(--muted);">${data.signers_error ? 'A Autentique não devolveu o link agora. Abra o documento no painel da Autentique e use "Copiar link" ao lado da assinante.' : 'Nenhuma assinatura pendente.'}</p>`;
      return;
    }
    const first = (client.full_name || '').trim().split(/\s+/)[0] || '';
    const msg = (link) => `Olá, ${first}! Aqui está o link para assinar o seu contrato da Mentoria PERSEA:\n\n${link}\n\nO e-mail da Autentique às vezes cai no Spam ou na aba Promoções, por isso estou enviando por aqui também. Qualquer dúvida, é só me chamar.`;
    const delivery = (s) => s.refused ? `<span style="color:var(--terracotta);">e-mail não entregue${s.refused_reason ? ` (${s.refused_reason})` : ''}</span>`
      : s.opened ? 'e-mail entregue e aberto' : s.delivered ? 'e-mail entregue, ainda não aberto — pode estar no Spam ou em Promoções' : s.sent ? 'e-mail enviado' : 'e-mail ainda não enviado';
    box.innerHTML = signers.map((s) => `
      <div class="p-3 rounded" style="border:1px solid var(--line);background:rgba(255,255,255,.03);">
        <p class="text-sm">${s.email || 'Assinante'} <span class="text-xs text-white/40">· ${delivery(s)}</span></p>
        ${s.link ? `
          <div class="flex flex-wrap gap-2 items-center mt-2">
            <input readonly class="field text-sm" style="flex:1;min-width:220px;" value="${s.link}" data-autoselect />
            <a class="btn-primary" style="padding:8px 14px;font-size:12px;" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg(s.link))}">Enviar no WhatsApp</a>
            <button type="button" class="btn-ghost" style="padding:8px 14px;font-size:12px;" data-copy-sign="${encodeURIComponent(msg(s.link))}">Copiar mensagem</button>
          </div>` : '<p class="text-xs mt-2" style="color:var(--muted);">Link não disponível — abra o documento na Autentique e copie o link da assinante.</p>'}
      </div>`).join('');
    box.querySelectorAll('[data-copy-sign]').forEach((b) => b.addEventListener('click', async () => {
      const text = decodeURIComponent(b.dataset.copySign);
      try { await navigator.clipboard.writeText(text); toast('Mensagem copiada.'); } catch { window.prompt('Copie a mensagem:', text); }
    }));
  }
  document.getElementById('get-sign-link')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const label = e.target.textContent;
    e.target.textContent = 'Buscando...';
    const { data, error } = await supabase.functions.invoke('autentique-status', { body: { contract_id: contract.id } });
    e.target.disabled = false;
    e.target.textContent = label;
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); return; }
    if (data.normalized_status === 'COMPLETED') { toast(data.already_processed ? 'Este contrato já está assinado.' : 'Contrato já assinado! Registrado.'); render(); return; }
    signLinkBox(data);
  });
  document.getElementById('check-autentique')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Verificando...';
    const { data, error } = await supabase.functions.invoke('autentique-status', { body: { contract_id: contract.id } });
    if (error || data?.error) { toast(await functionErrorMessage(data, error), { tone: 'error' }); e.target.disabled = false; e.target.textContent = 'Verificar Assinatura'; return; }
    // Real bug found via live E2E test: this used to check a bare
    // `signed` boolean derived from ALL signature records returned by
    // Autentique, including non-required participants (e.g. the account
    // owner, auto-listed with no signing action) — one such record never
    // being "signed" permanently blocked completion even after the real,
    // only-required signer had genuinely signed. autentique-status now
    // returns a real normalized_status (see that function's
    // classifyDocument) reflecting only actual required signers — this
    // switches on that instead of the old raw boolean, per each real
    // Autentique state rather than a generic "still pending" for every
    // non-signed case.
    const STATUS_MESSAGES = {
      AWAITING_SIGNATURE: 'Ainda aguardando assinatura.',
      AWAITING_APPROVAL: 'Assinatura recebida. Aguardando validação.',
      DELIVERY_FAILED: 'Falha na entrega do convite de assinatura — verifique o e-mail da signatária.',
      REJECTED: 'Assinatura recusada.',
      ERROR: 'Não foi possível determinar o estado da assinatura — verifique diretamente na Autentique.',
    };
    if (data.normalized_status === 'COMPLETED') {
      toast(data.already_processed ? 'Este contrato já estava registrado como assinado.' : 'Assinado! Contrato registrado.');
      render();
      return;
    }
    signLinkBox(data);
    if (data.warning) toast(data.warning, { tone: 'error' });
    else toast(STATUS_MESSAGES[data.normalized_status] || 'Ainda pendente de assinatura.', data.normalized_status === 'REJECTED' || data.normalized_status === 'DELIVERY_FAILED' || data.normalized_status === 'ERROR' ? { tone: 'error' } : undefined);
    e.target.disabled = false;
    e.target.textContent = 'Verificar Assinatura';
  });
  document.getElementById('upload').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const file = document.getElementById('signed-file').files[0];
    if (!file) { toast('Escolha o arquivo assinado antes de enviar.', { tone: 'error' }); return; }
    if (file.size > DOC_MAX_MB * 1024 * 1024) { toast(`O arquivo passa de ${DOC_MAX_MB} MB.`, { tone: 'error' }); return; }
    btn.disabled = true; btn.textContent = 'Enviando…';
    const done = () => { btn.disabled = false; btn.textContent = 'Enviar Contrato Assinado'; };
    // Safe storage name (accents, brackets, parentheses break the upload);
    // the original name is kept as signed_file_name for display/download.
    const path = `${clientId}/${Date.now()}-${safeStorageFileName(file.name, 'contrato')}`;
    const { error: upErr } = await supabase.storage.from('signed-contracts').upload(path, file, { contentType: file.type || 'application/pdf', upsert: false });
    if (upErr) { toast(`Não foi possível enviar o arquivo: ${upErr.message}`, { tone: 'error' }); done(); return; }
    const { error } = await supabase.from('contracts').update({
      status: 'completed', signed_file_path: path, signed_file_name: file.name, signed_file_uploaded_at: new Date().toISOString(),
    }).eq('id', contract.id);
    if (error) { await supabase.storage.from('signed-contracts').remove([path]); toast(`Não foi possível registrar: ${error.message}`, { tone: 'error' }); done(); return; }
    toast('Contrato assinado registrado.');
    render();
  });
}

// --- Acordos e documentos (Dez 2026) ------------------------------------
// Commercial agreements, addenda and any other signed paper for this
// student, uploaded by Nay or the assistant at any stage (also after the
// contract is signed). Stored next to the contract in signed-contracts,
// under <client>/acordos/ (team: read/write; the student: read only).
const DOC_MAX_MB = 25;
const DOC_DIR = () => `${clientId}/acordos`;
// File names keep the original name after a timestamp; the storage-safe
// version is used in the path, the original shown from the object metadata.
async function loadDocs() {
  const { data } = await supabase.storage.from('signed-contracts').list(DOC_DIR(), { limit: 200, sortBy: { column: 'created_at', order: 'desc' } });
  return (data || []).filter((o) => o.name && !o.name.startsWith('.'));
}
const docLabel = (o) => o.metadata?.originalName || decodeURIComponent(o.name.replace(/^\d+-/, '')).replace(/-/g, ' ');
function docsCardHtml(docs) {
  return card(`
    <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
      <p class="text-sm text-white/50">Acordos e documentos</p>
      <span class="text-xs" style="color:var(--muted);">${docs.length} arquivo${docs.length === 1 ? '' : 's'}</span>
    </div>
    <p class="text-xs mb-3" style="color:var(--muted);">Acordos comerciais, aditivos, contrato assinado em outra plataforma… Qualquer PDF ligado a esta aluna. A Nay e a assistente podem enviar.</p>
    ${docs.length ? `<div class="space-y-1 mb-3">${docs.map((o) => `
      <div class="flex items-center justify-between gap-2 flex-wrap py-2" style="border-top:1px solid var(--line);">
        <span class="text-sm" style="overflow-wrap:anywhere;">📄 ${escapeHtml(o.__label)}${o.created_at ? ` <span class="text-xs" style="color:var(--muted);">· ${new Date(o.created_at).toLocaleDateString('pt-BR')}</span>` : ''}</span>
        <span class="flex gap-2">
          <button type="button" class="btn-ghost" style="padding:6px 12px;font-size:12px;" data-doc-open="${escapeHtml(o.name)}">Abrir</button>
          <button type="button" class="btn-text" style="font-size:12px;" data-doc-del="${escapeHtml(o.name)}">Remover</button>
        </span>
      </div>`).join('')}</div>` : ''}
    <div class="flex items-center gap-2 flex-wrap">
      <input type="file" id="doc-files" accept=".pdf,.doc,.docx,image/*" multiple class="field" style="max-width:340px;" />
      <button type="button" id="doc-upload" class="btn-ghost">Enviar documento(s)</button>
    </div>`, 'mb-6');
}
async function mountDocs() {
  const mount = document.getElementById('contract-docs');
  if (!mount) return;
  const docs = await loadDocs();
  // Original names live in a small index file per folder (storage metadata
  // can't be set from the browser upload), falling back to the safe name.
  let names = {};
  try {
    const { data: idx } = await supabase.storage.from('signed-contracts').download(`${DOC_DIR()}/.names.json`);
    if (idx) names = JSON.parse(await idx.text());
  } catch { names = {}; }
  docs.forEach((o) => { o.__label = names[o.name] || docLabel(o); });
  mount.innerHTML = docsCardHtml(docs);
  const saveNames = () => supabase.storage.from('signed-contracts').upload(`${DOC_DIR()}/.names.json`, new Blob([JSON.stringify(names)], { type: 'application/json' }), { upsert: true, contentType: 'application/json' });
  mount.querySelector('#doc-upload').addEventListener('click', async (e) => {
    const files = [...(mount.querySelector('#doc-files').files || [])];
    if (!files.length) { toast('Escolha o arquivo antes de enviar.', { tone: 'error' }); return; }
    const big = files.find((f) => f.size > DOC_MAX_MB * 1024 * 1024);
    if (big) { toast(`"${big.name}" passa de ${DOC_MAX_MB} MB.`, { tone: 'error' }); return; }
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Enviando…';
    let ok = 0;
    for (const f of files) {
      const name = `${Date.now()}-${safeStorageFileName(f.name, 'documento')}`;
      const { error } = await supabase.storage.from('signed-contracts').upload(`${DOC_DIR()}/${name}`, f, { contentType: f.type || 'application/pdf', upsert: false });
      if (error) { toast(`Não foi possível enviar "${f.name}": ${error.message}`, { tone: 'error' }); continue; }
      names[name] = f.name; ok++;
    }
    if (ok) { await saveNames(); toast(ok === 1 ? 'Documento enviado.' : `${ok} documentos enviados.`); }
    mountDocs();
  });
  mount.querySelectorAll('[data-doc-open]').forEach((b) => b.addEventListener('click', async () => {
    const { data, error } = await supabase.storage.from('signed-contracts').createSignedUrl(`${DOC_DIR()}/${b.dataset.docOpen}`, 3600);
    if (error || !data?.signedUrl) { toast('Não foi possível abrir agora.', { tone: 'error' }); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  }));
  mount.querySelectorAll('[data-doc-del]').forEach((b) => b.addEventListener('click', async () => {
    const n = b.dataset.docDel;
    if (!confirm(`Remover "${names[n] || n}"? Isto não pode ser desfeito.`)) return;
    const { error } = await supabase.storage.from('signed-contracts').remove([`${DOC_DIR()}/${n}`]);
    if (error) { toast(`Não foi possível remover: ${error.message}`, { tone: 'error' }); return; }
    delete names[n]; await saveNames(); toast('Documento removido.'); mountDocs();
  }));
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Delegated (not re-attached per render) since #toggle-is-demo lives inside
// `header`, which every branch of render() includes — this way it works
// regardless of which branch actually rendered, with no per-branch wiring.
content.addEventListener('change', async (e) => {
  if (e.target.id !== 'toggle-is-demo') return;
  const checked = e.target.checked;
  const { error } = await supabase.from('clients').update({ is_demo: checked }).eq('id', clientId);
  if (error) { toast(error.message, { tone: 'error' }); e.target.checked = !checked; return; }
  toast(checked ? 'Cadastro marcado como demonstração.' : 'Cadastro marcado como real.');
  render();
});

// Same delegation reasoning as #toggle-is-demo above — #edit-commercial-terms
// lives inside `header`, present on every branch once terms are complete.
content.addEventListener('click', (e) => {
  if (e.target.id !== 'edit-commercial-terms') return;
  if (!confirmLeaveText()) return;
  window.onbeforeunload = null;
  editingTerms = true;
  render();
});

render();
