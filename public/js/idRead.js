// After a photo of the guest's document is added to a form: the server reads it (src/idcard.js) and the empty
// fields are filled in. What reception typed is never replaced without asking; nothing is saved by itself.
import { readDocument } from './idImage.js';
import { esc, fmtDate, today } from './ui.js';
import { icon } from './icons.js';

const FIELDS = [['guest_name', 'name', 'Ad Soyad'], ['id_document', 'number', 'Vəsiqə №'], ['fin', 'fin', 'FİN']];
let missing = false; // this server has no reader: don't send photos for nothing

/** The document number and FİN in the check-in form: shown once a document has been read or on request. */
export const idFields = () => `
  <div class="grid-2" data-id-fields hidden>
    <label class="field"><span>Vəsiqə / pasport №</span><input name="id_document" autocomplete="off"></label>
    <label class="field"><span>FİN</span><input name="fin" maxlength="7" autocomplete="off"></label>
  </div>`;

export function wireIdRead(root, box) {
  const form = root.querySelector('form');
  if (!form?.guest_name) return { read: () => {} };
  const got = {};
  const put = (el, value) => {
    el.value = value;
    el.dataset.read = value;
    el.closest('.field')?.classList.remove('missing');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const show = () => {
    const rows = FIELDS.filter(([field, key]) => form[field] && got[key]).map(([field, key, label]) => {
      const differs = form[field].value.trim() !== got[key];
      const unsure = !got[`${key}_ok`];
      return `<div><dt>${label}</dt><dd><strong>${esc(got[key])}</strong>${unsure ? ' <span class="badge wait-badge">yoxlayın</span>' : ''}
        ${differs ? `<button type="button" class="link" data-use="${field}">Formaya yaz</button>` : ''}</dd></div>`;
    });
    if (got.birth) rows.push(`<div><dt>Doğum tarixi</dt><dd>${fmtDate(got.birth)}</dd></div>`);
    if (got.expiry) rows.push(`<div><dt>Etibarlıdır</dt><dd class="${got.expiry < today() ? 'neg' : ''}">${fmtDate(got.expiry)}${got.expiry < today() ? ' · vaxtı keçib' : ''}</dd></div>`);
    box.innerHTML = `<div class="id-read"><p>${icon('idcard')} <strong>Vəsiqədən oxundu.</strong> Sənədlə tutuşdurun.</p><dl>${rows.join('')}</dl></div>`;
    box.hidden = false;
  };
  box.addEventListener('click', (e) => {
    const field = e.target.closest('[data-use]')?.dataset.use;
    if (!field) return;
    put(form[field], got[FIELDS.find(([f]) => f === field)[1]]);
    show();
  });
  const say = (text) => { box.innerHTML = `<p class="hint">${icon('idcard')} ${text}</p>`; box.hidden = false; };

  let queue = Promise.resolve();
  async function readOne(f) {
    if (missing || f.pdf || !box.isConnected) return;
    const had = Object.keys(got).length > 0;
    if (!had) say('Vəsiqə oxunur…');
    let r;
    try { r = await readDocument(f.data); } catch { r = { available: true, found: null }; }
    missing = !r.available;
    if (missing) { box.hidden = true; return; }
    const n = r.found;
    if (!n) {
      if (!had) say('Şəkildən məlumat oxunmadı, əl ilə yazın. Oxunması üçün vəsiqənin arxa üzünü yaxından, düz və işıqlı çəkin.');
      return;
    }
    // Front and back may come as two photos: own letters win for the name, checked digits for the numbers.
    if (n.name && (!got.name || n.name_from === 'front')) { got.name = n.name; got.name_ok = n.name_ok; }
    for (const k of ['number', 'fin']) if (n[k] && (!got[k] || (n[`${k}_ok`] && !got[`${k}_ok`]))) { got[k] = n[k]; got[`${k}_ok`] = n[`${k}_ok`]; }
    for (const k of ['birth', 'expiry']) if (n[k]) got[k] = n[k];
    const extra = form.querySelector('[data-id-fields]');
    if (extra) extra.hidden = false;
    for (const [field, key] of FIELDS) {
      const el = form[field];
      if (el && !el.disabled && got[key] && (!el.value.trim() || el.value === el.dataset.read)) put(el, got[key]);
    }
    // A returning guest is recognised by the document (guestPicker.js looks when a field is left).
    const known = [form.fin, form.id_document].find((el) => el?.value);
    known?.dispatchEvent(new Event('blur'));
    show();
  }
  return { read(f) { queue = queue.then(() => readOne(f)).catch(() => {}); } };
}
