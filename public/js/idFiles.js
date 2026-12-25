// Guest documents (ID card / passport photo, or a PDF scan).
// - In the stay and reservation forms: "Vəsiqə şəkli" — take a photo with the phone / tablet camera or pick
//   a file; they are uploaded right after the guest is saved.
// - On the reservation page and the guest's page: the files, opened in a new tab; more can be added there.
// Photos are shrunk in the browser (longest side 1800 px, JPEG) so a 5 MB camera photo becomes ~300 KB.
import { get, post, del } from './api.js';
import { esc, can, toast, confirmDialog, fmtDate, openModal } from './ui.js';
import { prepareFile } from './photo.js';
import { phoneButton, phoneState, startPhone } from './phone.js';
import { icon } from './icons.js';
import { wireIdRead } from './idRead.js';

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

export const uploadGuestFile = (guestId, f, link = {}) => post(`/guests/${guestId}/files`, { name: f.name, data: f.data, ...link });

const pickButtons = () => `
  <label class="btn small file-btn">${icon('camera')} Şəkil çək<input type="file" accept="image/*" capture="environment" hidden data-file-in></label>
  <label class="btn small file-btn">${icon('clip')} Fayl seç<input type="file" accept="${ACCEPT}" multiple hidden data-file-in></label>
  ${phoneButton()}`;

// ------------------------------------------------------------------ in a form, before the guest is saved
/** The "Vəsiqə şəkli" field for a stay / reservation form. */
export const fileField = () => `
  <div class="field span-2 file-field">
    <span>Vəsiqə şəkli / sənəd (istəyə görə)</span>
    <div class="file-row">${pickButtons()}<span class="muted small-note">şəkil və ya PDF</span></div>
    ${phoneState()}
    <div class="file-list" data-pending></div>
    <div data-id-read role="status" hidden></div>
  </div>`;

/**
 * Wires fileField() inside `root`. Returns { upload(guestId, link) } to call after saving: uploads every
 * chosen file and reports a failure as a toast (the stay / reservation is already saved by then).
 */
export function wireFileField(root) {
  const list = root.querySelector('[data-pending]');
  if (!list) return { upload: async () => {} };
  const pending = [];
  const reader = wireIdRead(root, root.querySelector('[data-id-read]'));
  const render = () => {
    list.innerHTML = pending.map((f, i) => `
      <div class="file-chip">
        ${f.pdf ? `<span class="file-thumb pdf">${icon('file')}</span>` : `<img class="file-thumb" src="${f.preview}" alt="">`}
        <span class="file-name">${esc(f.name)}</span>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Sil" title="Sil">×</button>
      </div>`).join('');
  };
  let phone = null;
  const fromPhone = (p) => { pending.push({ name: p.name, data: p.data, preview: p.data, pdf: false }); render(); reader.read(pending.at(-1)); };
  root.querySelector('[data-phone]').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    if (phone?.active) return;
    button.disabled = true;
    try { phone = await startPhone(root.querySelector('[data-phone-state]'), fromPhone); } finally { button.disabled = false; }
  });
  root.querySelectorAll('[data-file-in]').forEach((input) => input.addEventListener('change', async () => {
    for (const file of input.files) {
      try { pending.push(await prepareFile(file)); reader.read(pending.at(-1)); } catch (e) { toast(e.message, 'error'); }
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
      await phone?.stop(); // a photo sent just before "Yadda saxla" is still taken
      if (pending.length && !guestId) toast('Şəkil internetsiz saxlanmır. İnternet qayıdanda qonağın adına basıb əlavə edin', 'error');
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
  card.querySelector('[data-phone]').addEventListener('click', () => phoneDialog(guestId, link, onChange));
  card.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-file]');
    if (!b) return;
    const ok = await confirmDialog('Bu sənəd birdəfəlik silinəcək. Geri qaytarmaq olmayacaq.', { title: 'Sənədi sil', ok: 'Sil', danger: true, icon: 'trash' });
    if (!ok) return;
    try { await del(`/files/${b.dataset.delFile}`); toast('Sənəd silindi'); onChange?.(); } catch (err) { toast(err.message, 'error'); }
  });
}

/** "Telefonla çək" on a page: each photo is saved to the guest as soon as it arrives. */
function phoneDialog(guestId, link, onChange) {
  let phone; let saving = Promise.resolve(); let added = 0;
  openModal({
    title: 'Telefonla çək', icon: 'camera', subtitle: 'Çəkilən şəkil dərhal qonağın sənədlərinə yazılır',
    body: `${phoneState()}<div class="file-list" data-got></div>
      <footer class="modal-foot"><button type="button" class="btn primary" data-close>Bitdi</button></footer>`,
    async onMount(el, close) {
      const save = (p) => {
        saving = saving.then(async () => {
          try {
            await uploadGuestFile(guestId, p, link);
            added++;
            el.querySelector('[data-got]').insertAdjacentHTML('beforeend', `<div class="file-chip"><img class="file-thumb" src="${p.data}" alt=""><span class="file-name">${icon('check')} yazıldı</span></div>`);
          } catch (e) { toast(e.message, 'error'); }
        });
      };
      phone = await startPhone(el.querySelector('[data-phone-state]'), save);
      if (!phone) close();
    },
    async onClose() {
      await phone?.stop();
      await saving;
      if (added) { toast(added === 1 ? 'Sənəd əlavə edildi' : `${added} sənəd əlavə edildi`); onChange?.(); }
    },
  });
}

export const guestFiles = (guestId) => get(`/guests/${guestId}/files`);
