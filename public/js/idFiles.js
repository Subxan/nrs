// Guest documents (ID card / passport photo, or a PDF scan).
// - In the stay and reservation forms: "Vəsiqə şəkli" — take a photo with the phone / tablet camera or pick
//   a file; they are uploaded right after the guest is saved.
// - On the reservation page and the guest's page: the files, opened in a new tab; more can be added there.
// Photos are shrunk in the browser (longest side 1800 px, JPEG) so a 5 MB camera photo becomes ~300 KB.
import { get, post, del } from './api.js';
import { esc, can, toast, confirmDialog, fmtDate } from './ui.js';
import { icon } from './icons.js';

const MAX_BYTES = 8 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

const readAsDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Faylı oxumaq olmadı'));
  r.readAsDataURL(blob);
});

/** { name, data (data: URL), preview (data: URL or ''), pdf } ready to send. Throws with a message for reception. */
export async function prepareFile(file) {
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!pdf && !file.type.startsWith('image/')) throw new Error(`${file.name}: yalnız şəkil və ya PDF yükləmək olar`);
  if (pdf) {
    if (file.size > MAX_BYTES) throw new Error(`${file.name}: fayl çox böyükdür (ən çox 8 MB)`);
    return { name: file.name, data: await readAsDataUrl(file), preview: '', pdf: true };
  }
  const src = await readAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(`${file.name}: şəkli açmaq olmadı`));
    i.src = src;
  });
  const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.85);
  const name = file.name.replace(/\.(png|webp|heic|heif|jpe?g)$/i, '') + '.jpg';
  return { name: name === '.jpg' ? 'vesiqe.jpg' : name, data, preview: data, pdf: false };
}

export const uploadGuestFile = (guestId, f, link = {}) => post(`/guests/${guestId}/files`, { name: f.name, data: f.data, ...link });

const pickButtons = () => `
  <label class="btn small file-btn">${icon('camera')} Şəkil çək<input type="file" accept="image/*" capture="environment" hidden data-file-in></label>
  <label class="btn small file-btn">${icon('clip')} Fayl seç<input type="file" accept="${ACCEPT}" multiple hidden data-file-in></label>`;

// ------------------------------------------------------------------ in a form, before the guest is saved
/** The "Vəsiqə şəkli" field for a stay / reservation form. */
export const fileField = () => `
  <div class="field span-2 file-field">
    <span>Vəsiqə şəkli / sənəd (istəyə görə)</span>
    <div class="file-row">${pickButtons()}<span class="muted small-note">şəkil və ya PDF</span></div>
    <div class="file-list" data-pending></div>
  </div>`;

/**
 * Wires fileField() inside `root`. Returns { upload(guestId, link) } to call after saving: uploads every
 * chosen file and reports a failure as a toast (the stay / reservation is already saved by then).
 */
export function wireFileField(root) {
  const list = root.querySelector('[data-pending]');
  if (!list) return { upload: async () => {} };
  const pending = [];
  const render = () => {
    list.innerHTML = pending.map((f, i) => `
      <div class="file-chip">
        ${f.pdf ? `<span class="file-thumb pdf">${icon('file')}</span>` : `<img class="file-thumb" src="${f.preview}" alt="">`}
        <span class="file-name">${esc(f.name)}</span>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Sil" title="Sil">×</button>
      </div>`).join('');
  };
  root.querySelectorAll('[data-file-in]').forEach((input) => input.addEventListener('change', async () => {
    for (const file of input.files) {
      try { pending.push(await prepareFile(file)); } catch (e) { toast(e.message, 'error'); }
    }
    input.value = '';
    render();
  }));
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (b) { pending.splice(Number(b.dataset.rm), 1); render(); }
  });
  return {
    get count() { return pending.length; },
    async upload(guestId, link = {}) {
      if (!pending.length || !guestId) return;
      let failed = 0;
      for (const f of pending) {
        try { await uploadGuestFile(guestId, f, link); } catch { failed++; }
      }
      if (failed) toast(`${failed} sənəd yüklənmədi — qonağın səhifəsindən yenidən əlavə edin`, 'error');
    },
  };
}

// ------------------------------------------------------------------ on a page (reservation, guest)
const fileTile = (f) => `
  <div class="file-tile">
    <a href="/api/files/${f.id}" target="_blank" rel="noopener" title="${esc(f.name)} — yeni pəncərədə aç">
      ${f.mime === 'application/pdf' ? `<span class="file-thumb pdf big">${icon('file')}<em>PDF</em></span>` : `<img class="file-thumb big" src="/api/files/${f.id}" alt="${esc(f.name)}" loading="lazy">`}
    </a>
    <div class="file-meta"><span class="file-name">${esc(f.name)}</span>
      <span class="muted">${fmtDate(f.created_at.slice(0, 10))} ${f.created_at.slice(11, 16)}${f.created_by ? ` · ${esc(f.created_by)}` : ''}</span></div>
    ${can('guests') ? `<button type="button" class="icon-btn file-del" data-del-file="${f.id}" title="Sənədi sil" aria-label="Sənədi sil">${icon('trash')}</button>` : ''}
  </div>`;

/** A card with the guest's documents and buttons to add more. */
export function filesCard(files, { guestId }) {
  if (!guestId) return '';
  return `
    <section class="card files-card" data-files-card>
      <header class="card-head"><h2>${icon('idcard')} Sənədlər</h2><span class="badge">${files.length}</span><span class="spacer"></span>
        <div class="btn-row noprint">${pickButtons()}</div></header>
      ${files.length ? `<div class="file-grid">${files.map(fileTile).join('')}</div>`
        : '<p class="muted" style="margin:0">Vəsiqə şəkli və ya sənəd əlavə edilməyib. Telefonla şəkil çəkmək və ya fayl seçmək olar.</p>'}
    </section>`;
}

/** Wires filesCard() inside `root`; `onChange` re-renders the page after an upload or delete. */
export function wireFilesCard(root, { guestId, link = {}, onChange }) {
  const card = root.querySelector('[data-files-card]');
  if (!card) return;
  card.querySelectorAll('[data-file-in]').forEach((input) => input.addEventListener('change', async () => {
    let added = 0;
    for (const file of input.files) {
      try { await uploadGuestFile(guestId, await prepareFile(file), link); added++; } catch (e) { toast(e.message, 'error'); }
    }
    input.value = '';
    if (added) { toast(added === 1 ? 'Sənəd əlavə edildi' : `${added} sənəd əlavə edildi`); onChange?.(); }
  }));
  card.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-file]');
    if (!b) return;
    const ok = await confirmDialog('Bu sənəd birdəfəlik silinəcək. Geri qaytarmaq olmayacaq.', { title: 'Sənədi sil', ok: 'Sil', danger: true, icon: 'trash' });
    if (!ok) return;
    try { await del(`/files/${b.dataset.delFile}`); toast('Sənəd silindi'); onChange?.(); } catch (err) { toast(err.message, 'error'); }
  });
}

export const guestFiles = (guestId) => get(`/guests/${guestId}/files`);
