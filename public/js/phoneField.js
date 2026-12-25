// The phone field: a country code (+994 unless changed) and a box that takes digits only.
// A number pasted with its code ("+90 532 …", "0090…", "050 …") is split into the two parts.
// Saved as "+994 50 123 45 67". A number written before this field existed stays as it was until it is changed.
const CODES = [['994', 'Azərbaycan'], ['90', 'Türkiyə'], ['7', 'Rusiya, Qazaxıstan'], ['995', 'Gürcüstan'], ['98', 'İran'],
  ['380', 'Ukrayna'], ['375', 'Belarus'], ['998', 'Özbəkistan'], ['993', 'Türkmənistan'], ['996', 'Qırğızıstan'], ['992', 'Tacikistan'],
  ['373', 'Moldova'], ['971', 'BƏƏ'], ['966', 'Səudiyyə Ərəbistanı'], ['974', 'Qatar'], ['965', 'Küveyt'], ['964', 'İraq'], ['972', 'İsrail'],
  ['20', 'Misir'], ['91', 'Hindistan'], ['92', 'Pakistan'], ['86', 'Çin'], ['44', 'Böyük Britaniya'], ['49', 'Almaniya'], ['33', 'Fransa'],
  ['39', 'İtaliya'], ['34', 'İspaniya'], ['48', 'Polşa'], ['1', 'ABŞ, Kanada'], ['', 'Başqa ölkə (kodu ilə yazın)']];
const digits = (s) => String(s || '').replace(/\D/g, '');
const attr = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** 501234567 → "50 123 45 67" (Azerbaijan); other countries in one piece. */
const group = (code, n) => (code === '994' ? [n.slice(0, 2), n.slice(2, 5), n.slice(5, 7), n.slice(7)].filter(Boolean).join(' ') : n);

/** Any way of writing a number → { code, n }. */
function split(value, code = '994') {
  const text = String(value || '').trim();
  let d = digits(text);
  const international = /^\+/.test(text) || /^00/.test(d);
  if (/^00/.test(d)) d = d.slice(2);
  if (international || (d.length === 12 && d.startsWith('994'))) {
    const known = CODES.map(([c]) => c).filter((c) => c && d.startsWith(c)).sort((a, b) => b.length - a.length)[0];
    return known ? { code: known, n: d.slice(known.length) } : { code: '', n: d };
  }
  return { code, n: code === '994' ? d.replace(/^0/, '') : d };
}
const LIMIT = { 994: 9 };
const cut = ({ code, n }) => n.slice(0, LIMIT[code] || 15 - code.length);

export function phoneInput(value = '') {
  const p = split(value);
  return `<div class="phone-field" data-original="${attr(value)}">
    <span class="phone-code"><b>${p.code ? `+${p.code}` : '+'}</b><select name="phone_code" aria-label="Ölkə kodu" title="Ölkə kodu">${CODES.map(([c, name]) =>
      `<option value="${c}" ${c === p.code ? 'selected' : ''}>${c ? `+${c} · ` : ''}${name}</option>`).join('')}</select></span>
    <input name="phone" type="tel" inputmode="numeric" autocomplete="off" aria-label="Telefon nömrəsi" placeholder="${p.code === '994' ? '50 123 45 67' : ''}" value="${group(p.code, cut(p))}">
  </div>`;
}

const codeChanged = (form) => {
  const { value } = form.phone_code;
  form.phone_code.previousElementSibling.textContent = `+${value}`;
  form.phone.placeholder = value === '994' ? '50 123 45 67' : '';
};
/** Puts a whole number into the field (a guest picked from the base). */
export function setPhone(form, value) {
  if (!form.phone_code) { form.phone.value = value || ''; return; }
  const p = split(value);
  form.phone_code.value = p.code;
  form.phone.value = group(p.code, cut(p));
  form.phone.closest('.phone-field').dataset.original = value || '';
  codeChanged(form);
}
/** The whole number as it is saved; '' when empty. strict: an incomplete number is an error. */
export function phoneOf(form, strict = false) {
  if (!form.phone_code) return form.phone?.value.trim() ?? '';
  const code = form.phone_code.value;
  const n = digits(form.phone.value);
  const original = form.phone.closest('.phone-field').dataset.original.trim();
  const was = split(original);
  if (original && was.code === code && cut(was) === n) return original; // not touched
  if (!n) return '';
  if (strict && code === '994' && n.length !== 9) throw new Error('Telefon nömrəsi tam deyil: +994-dən sonra 9 rəqəm olmalıdır, məsələn 50 123 45 67');
  if (strict && (code + n).length < 8) throw new Error('Telefon nömrəsi tam deyil');
  return `+${[code, group(code, n)].filter(Boolean).join(' ')}`;
}

document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.closest?.('.phone-field') || el.name !== 'phone') return;
  const { form } = el;
  const before = digits(el.value.slice(0, el.selectionStart)).length;
  const p = split(el.value, form.phone_code.value);
  const n = cut(p);
  const moved = digits(el.value).length - n.length; // a code or a leading 0 taken off
  if (p.code !== form.phone_code.value) { form.phone_code.value = p.code; codeChanged(form); }
  const text = group(p.code, n);
  if (text === el.value) return;
  const atEnd = el.selectionStart >= el.value.length;
  el.value = text;
  let pos = text.length;
  if (!atEnd) { pos = 0; for (let k = Math.max(0, before - Math.max(0, moved)); k > 0 && pos < text.length; pos++) if (/\d/.test(text[pos])) k--; }
  el.setSelectionRange(pos, pos);
}, true); // before the guest search reads the field
document.addEventListener('change', (e) => {
  if (e.target.name !== 'phone_code' || !e.target.form) return;
  const { form } = e.target;
  codeChanged(form);
  form.phone.value = group(form.phone_code.value, cut({ code: form.phone_code.value, n: digits(form.phone.value) }));
}, true);
