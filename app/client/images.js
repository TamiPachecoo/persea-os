// Production Data Migration — Batch 3, Priority 3: converted off MockDB
// mock-storage (data URLs in localStorage) onto real Supabase Storage +
// the real `images` table.
//   - Uploads go to the private `client-uploads` bucket (RLS added this
//     pass), path `${clientId}/images/${timestamp}-${filename}` — the
//     client_id path segment is exactly what storage RLS checks.
//   - `images` table stores the STORAGE PATH in file_url (not a public
//     URL — the bucket is private), one row per uploaded file.
//   - Since the bucket is private, display uses a short-lived signed URL
//     (createSignedUrl) per thumbnail rather than a public/direct URL.
//   - The overall request status/note (aguardando_envio, novas_solicitadas,
//     etc.) has no separate table — it's real columns directly on
//     `clients` (images_status, images_note), already available via
//     client-context.js's real `client` row.
//   - image_guides/digital_kits have no explicit status column in the real
//     schema; "delivered" is delivered_at IS NOT NULL — the closest honest
//     real-data equivalent of MockDB's status === 'delivered' check.
//   - Hubla access status: clients.hubla_access_status (also already on
//     the real client row).
import { getCurrentClientContext } from '../shared/client-context.js';
import { supabase } from '../shared/supabase-client.js';
import { renderShell, card, toast, initClientSwitcher, formatDateTime, isValidHttpUrl, externalLinkAttrs, hublaHref } from '../shared/ui.js';
import { loadImagesGate, imagesGateNotes } from '../shared/program-model.js';
import { guideLabel, guideLinks } from '../shared/image-guides.js';

const MAX_FILE_MB = 8;
const IMAGE_STATUS_LABEL = {
  aguardando_envio: 'Aguardando Envio', envio_iniciado: 'Envio Iniciado', enviado: 'Enviado',
  em_analise: 'Em Análise', novas_solicitadas: 'Novas Solicitadas', aprovado: 'Aprovado',
};
const IMAGE_STATUS_BADGE = {
  aguardando_envio: 'badge-locked', envio_iniciado: 'badge-progress', enviado: 'badge-progress',
  em_analise: 'badge-progress', novas_solicitadas: 'badge-locked', aprovado: 'badge-completed',
};

const __clientCtx = await getCurrentClientContext('../login.html', { page: 'images' });
if (!__clientCtx) throw new Error('not authorized');
const clientId = __clientCtx.clientId;
const client = __clientCtx.client;
document.body.innerHTML = renderShell({ role: 'client', program: __clientCtx?.client?.program_slug, active: 'images.html', title: 'Entregáveis' });
initClientSwitcher();
const content = document.getElementById('app-content');

let uploadingCount = 0;
const BUCKET = 'client-uploads';

async function loadImages() {
  const { data } = await supabase.from('images').select('*').eq('client_id', clientId).order('uploaded_at', { ascending: false });
  const rows = data || [];
  const signed = await Promise.all(rows.map((r) => supabase.storage.from(BUCKET).createSignedUrl(r.file_url, 3600)));
  return rows.map((r, i) => ({ ...r, signedUrl: signed[i]?.data?.signedUrl || null }));
}

const IMAGE_EXTENSIONS = /\.(jpe?g|png|heic|heif|webp|gif)$/i;

// Real bug found (reproduced live): a real filename like "Tami Pacheco —
// Feed Cosmopolita Editável (24 Post...) substituível.jpeg" — spaces, an
// em dash, accented letters, parentheses — made the Storage upload fail
// outright every time. Supabase Storage object keys are far stricter than
// a normal filesystem filename; the ORIGINAL name is still what's shown
// to her (images.file_name keeps it verbatim) — only the Storage path
// itself uses this sanitized version.
function safeStorageFileName(name) {
  const dot = name.lastIndexOf('.');
  const ext = dot > -1 ? name.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const base = (dot > -1 ? name.slice(0, dot) : name)
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip accents (á -> a)
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'imagem'}${ext}`;
}

async function handleFiles(fileList) {
  const files = Array.from(fileList);
  for (const file of files) {
    // Real gap: some mobile camera-roll pickers (notably iOS HEIC photos
    // in some browser/OS combinations) hand over a File with an empty
    // `type` — the accept="image/*" on the input already limited what
    // could be picked, so an empty type here is a real photo being
    // wrongly rejected, not a real non-image file slipping through.
    const looksLikeImage = file.type ? file.type.startsWith('image/') : IMAGE_EXTENSIONS.test(file.name);
    if (!looksLikeImage) { toast(`"${file.name}" não é uma imagem.`, { tone: 'error' }); continue; }
    if (file.size > MAX_FILE_MB * 1024 * 1024) { toast(`"${file.name}" passa de ${MAX_FILE_MB}MB.`, { tone: 'error' }); continue; }

    uploadingCount++;
    render();
    const path = `${clientId}/images/${Date.now()}-${safeStorageFileName(file.name)}`;
    const { error: uploadErr } = await supabase.storage.from(BUCKET).upload(path, file);
    if (uploadErr) {
      console.error('image upload failed', uploadErr);
      toast(`Não foi possível enviar "${file.name}".`, { tone: 'error' });
      uploadingCount--;
      render();
      continue;
    }
    // Real bug found: images.uploaded_at is NOT NULL with no default (no
    // trigger sets it either, confirmed via pg_trigger) — every insert
    // here was failing outright, so the file landed in Storage but the row
    // that makes it show up anywhere never got created. "Uploaded, but
    // never saved" was the literal, 100%-reproducible symptom.
    const { error: insertErr } = await supabase.from('images').insert({ client_id: clientId, file_name: file.name, file_url: path, uploaded_at: new Date().toISOString() });
    if (insertErr) toast(`"${file.name}" foi enviada, mas houve um erro ao registrá-la.`, { tone: 'error' });
    uploadingCount--;
    render();
  }
  if (files.length) toast('Envio concluído!');
}

// Guides, Digital Kit and Hubla access — the assistant's deliverables built
// from these very photos. Only ever shows what's actually ready.
async function renderDeliveredMaterials() {
  const [{ data: guides }, { data: kitRow }] = await Promise.all([
    supabase.from('image_guides').select('*').eq('client_id', clientId).not('delivered_at', 'is', null),
    supabase.from('digital_kits').select('*').eq('client_id', clientId).maybeSingle(),
  ]);
  // An uploaded Kit Digital file (Nay's E4 upload) opens through a signed link.
  const kit = kitRow ? { ...kitRow } : null;
  if (kit?.file_path) {
    const { data: signed } = await supabase.storage.from('client-shared-files').createSignedUrl(kit.file_path, 3600);
    if (signed?.signedUrl) kit.file_url = signed.signedUrl;
  }
  // An uploaded file wins over a link: it opens straight in the platform
  // (signed link to the private bucket) instead of sending her to Drive.
  const openable = (await Promise.all((guides || []).map(async (g) => {
    let signed = null;
    if (g.file_path) {
      const { data } = await supabase.storage.from('client-shared-files').createSignedUrl(g.file_path, 3600);
      signed = data?.signedUrl || null;
    }
    const links = guideLinks(g, signed);
    return links.length ? { url: links[0].url, links, label: guideLabel(g.slug, g) } : null;
  }))).filter(Boolean);
  const hublaGranted = client.hubla_access_status === 'granted';
  if (!openable.length && !kit?.delivered_at && !hublaGranted) return '';

  return card(`
    <p class="text-sm text-white/50 mb-4">Guias e Materiais da Nay</p>
    <div class="space-y-1">
      ${openable.map((g) => g.links.length === 1 ? `
        <a ${externalLinkAttrs(g.url)} class="flex items-center justify-between py-2 border-b border-white/5 last:border-0 hover:bg-white/5 -mx-2 px-2 rounded transition-colors">
          <span>${g.label}</span>
          <span class="badge badge-completed">Entregue</span>
        </a>` : `
        <div class="py-2 border-b border-white/5 last:border-0">
          <div class="flex items-center justify-between"><span>${g.label}</span><span class="badge badge-completed">Entregue</span></div>
          <div class="flex flex-wrap gap-2 mt-2">${g.links.map((l) => `<a ${externalLinkAttrs(l.url)} class="btn-ghost" style="padding:6px 12px;font-size:12px;">${l.label} ↗</a>`).join('')}</div>
        </div>`).join('')}
      ${kit?.delivered_at && isValidHttpUrl(kit.file_url) ? `
        <a ${externalLinkAttrs(kit.file_url)} class="flex items-center justify-between py-2 border-b border-white/5 last:border-0 hover:bg-white/5 -mx-2 px-2 rounded transition-colors">
          <span>Kit Digital — template editável para o Instagram</span>
          <span class="badge badge-completed">Entregue</span>
        </a>
      ` : ''}
      ${hublaGranted ? `
        <a ${externalLinkAttrs(hublaHref())} class="flex items-center justify-between py-2 hover:bg-white/5 -mx-2 px-2 rounded transition-colors">
          <span>Acesso à plataforma Hubla</span>
          <span class="badge badge-completed">Concedido ↗</span>
        </a>
      ` : ''}
    </div>
  `, 'mb-6');
}

async function loadPhotoReminder() {
  const { data } = await supabase.from('photo_reminders').select('*').eq('client_id', clientId).maybeSingle();
  return data;
}

// Opens after E1 (see program-model.js's loadImagesGate); until then the
// page only explains when it unlocks and points to the guide, so she can
// already prepare. Anyone who has started sending keeps full access.
const imagesGate = await loadImagesGate(clientId);
const gateNotes = imagesGateNotes(imagesGate);

function renderLocked() {
  content.innerHTML = `
    <header class="os-chero">
      <p class="os-chero-kicker">Entregáveis</p>
      <h1 class="os-chero-title">Meus Entregáveis</h1>
      <p class="os-chero-desc">Os materiais que a equipe produziu para você e o envio das suas fotos.</p>
    </header>
    ${card(`
      <p class="text-xs uppercase mb-2" style="color:var(--terracotta);letter-spacing:.24em;">Upload das Imagens</p>
      <p class="text-xl font-serif mb-3">🔒 ${gateNotes.locked}</p>
      <p class="text-sm text-white/60 mb-2 max-w-xl" style="line-height:1.7;">O envio das suas imagens abre logo depois do nosso primeiro encontro. Enquanto isso, você já pode ler a <b>Análise da Imagem Atual</b> para saber como registrar e preparar as fotos.</p>
      <p class="text-sm mb-5 max-w-xl" style="color:var(--gold);">${gateNotes.deadline}</p>
      <a href="activity-guide.html" class="btn-primary" style="padding:9px 18px;font-size:12.5px;">Ver Análise da Imagem Atual</a>
    `)}`;
}

async function render() {
  const status = client.images_status || 'aguardando_envio';
  const note = client.images_note;
  if (!imagesGate.open && status === 'aguardando_envio') { renderLocked(); return; }
  const [images, reminder, deliveredMaterialsHtml] = await Promise.all([loadImages(), loadPhotoReminder(), renderDeliveredMaterials()]);

  content.innerHTML = `
    <header class="os-chero">
      <p class="os-chero-kicker">Entregáveis</p>
      <h1 class="os-chero-title">Meus Entregáveis</h1>
      <p class="os-chero-desc">Os materiais que a equipe produziu para você e o envio das suas fotos.</p>
    </header>
    ${deliveredMaterialsHtml}
    ${reminder?.sent_at && status !== 'aprovado' ? card(`
      <p class="text-sm font-medium mb-1" style="color:var(--terracotta);">🔔 A equipe está aguardando suas fotos</p>
      <p class="text-sm text-white/50">${reminder.note || 'Envie suas fotos para que possamos seguir com o Projeto de Imagem, o Guia de Produções e o Mood Fotográfico.'}</p>
    `, 'mb-6') : ''}
    <div class="flex items-center justify-between flex-wrap gap-3 mb-2">
      <div>
        <p class="text-sm text-white/40 max-w-xl">Envie as imagens solicitadas para que a equipe possa iniciar sua análise.</p>
        ${['aguardando_envio', 'envio_iniciado', 'novas_solicitadas'].includes(status) ? `<p class="text-xs mt-1 max-w-xl" style="color:var(--gold);">${gateNotes.deadline}</p>` : ''}
      </div>
      <span class="badge ${IMAGE_STATUS_BADGE[status]}">${IMAGE_STATUS_LABEL[status]}</span>
    </div>

    ${status === 'novas_solicitadas' ? card(`
      <p class="text-sm font-medium mb-1" style="color:var(--terracotta);">A equipe pediu novas imagens</p>
      <p class="text-sm text-white/50">${note || 'Envie novas fotos seguindo as orientações do guia.'}</p>
    `, 'mb-6') : ''}

    ${card(`
      <div class="flex items-center justify-between mb-3">
        <p class="text-sm text-white/50">Antes de enviar</p>
        <a href="activity-guide.html" class="btn-text">Ver Análise da Imagem Atual</a>
      </div>
      <p class="text-xs text-white/30">O guia mostra como enquadrar, iluminar e preparar as fotos antes do envio.</p>
    `, 'mb-6')}

    ${card(`
      <label id="drop-zone" class="block text-center py-10 rounded cursor-pointer" style="border:1.5px dashed var(--line);">
        <input type="file" id="file-input" accept="image/*" multiple class="hidden" />
        <p class="text-lg font-serif mb-1">Toque para enviar imagens</p>
        <p class="text-xs text-white/30">Envie quantas imagens forem necessárias — JPG ou PNG, até ${MAX_FILE_MB}MB cada.</p>
      </label>
      ${uploadingCount > 0 ? `
        <div class="mt-4 flex items-center gap-3">
          <div class="progress-track flex-1"><div class="progress-fill" style="width:60%;"></div></div>
          <span class="text-xs text-white/30">Enviando ${uploadingCount}…</span>
        </div>
      ` : ''}
    `, 'mb-6')}

    ${images.length ? `
      <p class="text-xs uppercase mb-3" style="color:var(--muted); letter-spacing:.1em;">Enviadas (${images.length})</p>
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        ${images.map((img) => `
          <div class="relative" style="border-radius:4px; overflow:hidden; border:1px solid var(--line);">
            ${img.signedUrl
              ? `<img src="${img.signedUrl}" alt="${img.file_name}" style="width:100%; aspect-ratio:3/4; object-fit:cover; display:block;" />`
              : `<div style="width:100%; aspect-ratio:3/4; display:flex; align-items:center; justify-content:center; background:var(--card); color:var(--muted); font-size:11px;">Pré-visualização indisponível</div>`}
            <button type="button" data-remove-image="${img.id}" data-remove-path="${img.file_url}" class="absolute" style="top:6px; right:6px; width:24px; height:24px; border-radius:50%; background:rgba(12,10,9,.7); color:var(--cream); border:none; cursor:pointer; font-size:13px;" title="Remover" aria-label="Remover ${img.file_name}">×</button>
            <p class="absolute text-xs px-1.5 py-0.5" style="bottom:4px; left:4px; background:rgba(12,10,9,.7); border-radius:3px; color:var(--muted);">${formatDateTime(img.uploaded_at)}</p>
          </div>
        `).join('')}
      </div>
    ` : '<p class="text-sm" style="color:var(--muted);" class="mb-6">Nenhuma imagem enviada ainda.</p>'}

    ${note ? card(`
      <p class="text-sm text-white/50 mb-2">Observação registrada</p>
      <p class="text-sm text-white/70">${note}</p>
    `) : ''}
  `;

  // Real bug found: #drop-zone is a <label> wrapping #file-input — native
  // HTML label behavior already opens the file picker on any click inside
  // it, no JS needed. The extra manual `.click()` here fired a SECOND,
  // redundant click on the same input on top of that native one — on
  // mobile (iOS Safari/Chrome) two near-simultaneous synthetic clicks on
  // a file input can make the OS picker sheet flash and dismiss itself
  // before a file is ever chosen, so `change` never fires and nothing
  // ever reaches handleFiles() — matching "upload does nothing" exactly.
  // Removed; the label's native behavior is sufficient on its own.
  content.querySelector('#file-input').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });
  content.querySelectorAll('[data-remove-image]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await supabase.storage.from(BUCKET).remove([btn.dataset.removePath]);
      await supabase.from('images').delete().eq('id', btn.dataset.removeImage);
      render();
    });
  });
  // Client-submitted notes here were, until now, freeform (MockDB). The
  // real column (clients.images_note) sits on the broad `clients` table,
  // which has no client-self-write policy anywhere in this schema
  // (correctly — that table holds far more than this one field). Rather
  // than grant a wide write just for this, the note is shown read-only
  // (set by staff) until a narrow, explicit policy for this one column is
  // deliberately added — see the report for this pass.
}

render();
