import { phoneOf } from './phoneField.js';
import { icon } from './icons.js';
import { keepKey } from './api.js';
import { keepDraft } from './draft.js';
// ---------- escaping & formatting
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export const settings = { hotel_name: 'Otel', currency: 'AZN' };

// ---------- who is signed in and what they may do (the server checks the same rules)
export const session = { user: null, authEnabled: false };
/** With no accounts yet the app is open on this computer, so everything is allowed. */
export function can(perm) {
  const u = session.user;
  if (!u) return !session.authEnabled;
  if (perm === 'admin') return u.is_admin;
  return u.is_admin || u.permissions.includes(perm);
}
export const PERMISSIONS = {
  'reservations.view': ['Rezervasiyalara baxmaq', 'Resepşn səhifəsi, rezervasiyalar, xəritədə qonaq adları'],
  'reservations.edit': ['Rezervasiya etmək', 'yeni bron, düzəliş, ləğv, gəlmədi'],
  checkinout: ['Giriş və çıxış', 'qonağı yerləşdirmək və yola salmaq, 12 saatlıq qalma, çıxışda ödəniş'],
  shift: ['Növbə və kassa', 'növbəni açıb-bağlamaq, restoran, gündəlik xərc və əmək haqqı'],
  orders: ['Sifariş götürmək', 'ofisiantın telefonu: otağa və masaya sifariş yazır, pul və qonaq adı görmür'],
  folio: ['Qonaq hesabı', 'hesablama, ödəniş, beh və geri qaytarma'],
  housekeeping: ['Təmizlik', 'otağı təmiz / çirkli / xidmətdən kənar qeyd etmək'],
  finance: ['Maliyyə', 'hesabatlar, kassa, digər gəlir və xərclər'],
  guests: ['Qonaq bazası', 'bütün qonaqlar, tarixçə, ödənişlər, qara siyahı, Excel (resepşn yalnız axtarır)'],
  rooms: ['Otaqlar', 'otaq əlavə etmək, qiymətləri dəyişmək'],
  settings: ['Otel ayarları', 'otelin adı və valyuta'],
};

// Azerbaijani formats are built by hand: many browsers ship without full "az" locale data
// (they would show "2026 M12 1" or "AZN 50.00").
const SYMBOLS = { AZN: '₼', USD: '$', EUR: '€', GBP: '£', RUB: '₽', TRY: '₺' };
/** "₼" for AZN: the same sign in inputs and totals. */
export const currencySign = () => SYMBOLS[settings.currency] || settings.currency;
/** A money box with the currency sign inside. */
export const moneyInput = (name, value = '', extra = '') =>
  `<div class="money-input"><input name="${name}" inputmode="decimal" autocomplete="off" value="${esc(value)}" ${extra}><span>${esc(currencySign())}</span></div>`;
export const SOURCES = ['Birbaşa', 'Telefon', 'WhatsApp', 'Booking.com', 'Airbnb', 'Agentlik', 'Digər'];

/** 123456 → "1 234,56 ₼" */
export function money(cents) {
  const neg = (cents || 0) < 0;
  const [int, frac] = (Math.abs(cents || 0) / 100).toFixed(2).split('.');
  let grouped = '';
  for (let i = 0; i < int.length; i++) {
    if (i > 0 && (int.length - i) % 3 === 0) grouped += '\u00a0';
    grouped += int[i];
  }
  return `${neg ? '−' : ''}${grouped},${frac} ${SYMBOLS[settings.currency] || settings.currency}`;
}

/** "12.50" / "12,5" → 1250. Returns NaN for invalid input. */
export function toCents(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (s === '') return 0;
  if (!/^\d*\.?\d{0,2}$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}
export const fromCents = (c) => ((c || 0) / 100).toFixed(2).replace('.', ',');

// ---------- dates (YYYY-MM-DD strings, timezone-safe)
const pad = (n) => String(n).padStart(2, '0');
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const nightsBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s + 'T00:00:00Z'));

// ---------- dd.mm.yyyy date fields
// Browsers draw <input type="date"> in their own locale (often 12/22/2026). Every date input in the app is
// shown instead as a text field in the local format 22.12.2026, with a calendar button. The original input
// stays in the form (hidden) and keeps the YYYY-MM-DD value, so forms and pages work as before.
export const toDmy = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');

/** "22.12.2026", "22/12/26", "22122026" → "2026-12-22"; null if it isn't a real date. */
export function fromDmy(s) {
  const t = String(s ?? '').trim();
  let m = t.match(/^(\d{1,2})[./\-\s](\d{1,2})[./\-\s](\d{2}|\d{4})$/) || t.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const iso = `${y}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  return isDate(iso) && new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) === iso ? iso : null;
}

const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

function enhanceDate(input) {
  input.dataset.enhanced = '1';
  const wrap = document.createElement('span');
  wrap.className = 'date-field';
  const text = document.createElement('input');
  text.type = 'text';
  text.inputMode = 'numeric';
  text.placeholder = 'gg.aa.iiii';
  text.autocomplete = 'off';
  text.maxLength = 10;
  text.value = toDmy(input.value);
  if (input.readOnly) text.readOnly = true;
  if (input.hasAttribute('aria-label')) text.setAttribute('aria-label', input.getAttribute('aria-label'));
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'date-btn';
  btn.tabIndex = -1;
  btn.title = 'Təqvim';
  btn.setAttribute('aria-label', 'Təqvimi aç');
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  if (input.readOnly) btn.disabled = true;
  input.replaceWith(wrap);
  wrap.append(text, btn, input);
  input.tabIndex = -1;
  input.setAttribute('aria-hidden', 'true');

  // Setting .value from code (e.g. moving the check-out date) also updates the visible text.
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return nativeValue.get.call(this); },
    set(v) { nativeValue.set.call(this, v); text.value = toDmy(nativeValue.get.call(this)); text.classList.remove('invalid'); },
  });
  const commit = (iso) => {
    if (nativeValue.get.call(input) === iso) return;
    nativeValue.set.call(input, iso);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  input.addEventListener('change', () => { text.value = toDmy(nativeValue.get.call(input)); text.classList.remove('invalid'); });
  text.addEventListener('input', () => {
    // Typing digits only puts the dots in: 2212 → 22.12.
    let v = text.value;
    if (/^\d+$/.test(v.replace(/\./g, '')) && !/[/\-\s]/.test(v)) {
      const d = v.replace(/\D/g, '').slice(0, 8);
      v = d.length > 4 ? `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}.${d.slice(2)}` : d;
      if (v !== text.value) text.value = v;
    }
    const iso = fromDmy(text.value);
    text.classList.toggle('invalid', !iso && text.value.length >= 10);
    if (iso) commit(iso);
  });
  text.addEventListener('blur', () => {
    if (!text.value.trim()) { commit(''); text.classList.remove('invalid'); return; }
    const iso = fromDmy(text.value);
    if (iso) { text.value = toDmy(iso); commit(iso); } else text.classList.add('invalid');
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && fromDmy(text.value)) commit(fromDmy(text.value));
  });
  btn.addEventListener('click', () => {
    try { input.showPicker(); } catch { input.focus(); }
  });
}

// ---------- room picker
// A long <select> of rooms opens as a tall system list that covers the form. A <select data-room-picker>
// is shown instead as a button that opens a compact grid of room numbers grouped by floor, with a search
// box. The <select> stays in the form (hidden) and keeps the value; its options are still the source of
// truth, so code that rebuilds them works unchanged. Option text is "101 · details…".
const nativeSelectValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

function enhanceRoomSelect(sel) {
  sel.dataset.enhanced = '1';
  const wrap = document.createElement('div');
  wrap.className = 'room-picker';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'room-picker-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  sel.replaceWith(wrap);
  wrap.append(btn, sel);
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  // The browser can't point at a hidden field: keep the mark for our own check (missingFields) instead.
  if (sel.required) { sel.required = false; sel.dataset.required = '1'; }
  let panel = null;

  const label = () => {
    const o = sel.selectedOptions[0];
    const placeholder = !o || !o.value;
    const [num, ...rest] = (o?.textContent || '').trim().split(' · ');
    btn.innerHTML = placeholder
      ? `<span class="muted">${esc(o?.textContent.trim() || 'Otaq seçin')}</span>`
      : `<strong>${esc(num)}</strong><span class="muted">${esc(rest.join(' · '))}</span>`;
    btn.disabled = sel.disabled;
  };
  Object.defineProperty(sel, 'value', {
    configurable: true,
    get() { return nativeSelectValue.get.call(this); },
    set(v) { nativeSelectValue.set.call(this, v); label(); },
  });
  new MutationObserver(label).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  sel.addEventListener('change', label);
  label();

  const close = () => {
    panel?.remove(); panel = null;
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', close);
    btn.setAttribute('aria-expanded', 'false');
  };
  const outside = (e) => { if (!panel?.contains(e.target) && !btn.contains(e.target)) close(); };
  const pick = (value) => {
    nativeSelectValue.set.call(sel, value);
    label();
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    close();
    btn.focus();
  };

  const open = () => {
    if (panel) return close();
    const groups = [];
    for (const node of sel.children) {
      if (node.tagName === 'OPTGROUP') groups.push({ label: node.label, options: [...node.children] });
      else if (node.value) (groups[0]?.label === '' ? groups[0] : (groups.unshift({ label: '', options: [] }), groups[0])).options.push(node);
    }
    const chip = (o) => {
      const text = o.textContent.trim();
      const [num, ...rest] = text.split(' · ');
      // A taken room says so; who is in it shows on hover (the option's text ends "— tutulub: ad").
      const price = o.disabled ? 'tutulub' : rest.find((x) => /\d,\d{2}/.test(x)) || '';
      const flags = [/çirkli/.test(text) && 'dirty', /bron/.test(text) && 'booked', o.disabled && 'off', o.selected && 'on'].filter(Boolean);
      return `<button type="button" role="option" class="rp-chip ${flags.join(' ')}" data-value="${esc(o.value)}" data-num="${esc(num)}"
        title="${esc(text)}${o.disabled && !/tutulub/.test(text) ? ' — tutulub' : ''}" ${o.disabled ? 'disabled' : ''} aria-selected="${o.selected}">
        <strong>${esc(num)}</strong><span>${esc(price)}</span></button>`;
    };
    panel = document.createElement('div');
    panel.className = 'rp-panel';
    panel.setAttribute('role', 'listbox');
    const placeholder = [...sel.options].find((o) => !o.value);
    const all = [...sel.options].filter((o) => o.value);
    const legend = [
      all.some((o) => /çirkli/.test(o.textContent)) && '<span><i class="dot dirty"></i>çirkli</span>',
      all.some((o) => /bron/.test(o.textContent)) && '<span><i class="dot booked"></i>bron var</span>',
      all.some((o) => o.disabled) && '<span><i class="dot off"></i>tutulub</span>',
    ].filter(Boolean);
    panel.innerHTML = `
      <div class="rp-top"><input type="search" placeholder="Otaq nömrəsi…" inputmode="numeric" aria-label="Otaq axtar">
        ${placeholder ? `<span class="muted">${esc(placeholder.textContent.trim())}</span>` : ''}</div>
      <div class="rp-body">${groups.map((g) => `
        <div class="rp-group">${g.label ? `<div class="rp-floor">${esc(g.label)}</div>` : ''}
          <div class="rp-grid">${g.options.map(chip).join('')}</div></div>`).join('')
        || '<p class="muted rp-empty">Boş otaq yoxdur</p>'}</div>
      ${legend.length ? `<div class="rp-legend">${legend.join('')}</div>` : ''}`;
    document.body.append(panel);
    const r = btn.getBoundingClientRect();
    const w = Math.min(Math.max(r.width, 320), window.innerWidth - 16);
    panel.style.width = `${w}px`;
    panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    if (below >= 300 || below >= above) {
      panel.style.top = `${r.bottom + 4}px`;
      panel.style.maxHeight = `${Math.min(420, below)}px`;
    } else {
      panel.style.bottom = `${window.innerHeight - r.top + 4}px`;
      panel.style.maxHeight = `${Math.min(420, above)}px`;
    }
    btn.setAttribute('aria-expanded', 'true');

    const search = panel.querySelector('input');
    search.addEventListener('input', () => {
      const q = search.value.trim();
      panel.querySelectorAll('.rp-chip').forEach((c) => { c.hidden = !!q && !c.dataset.num.startsWith(q); });
      panel.querySelectorAll('.rp-group').forEach((g) => { g.hidden = !g.querySelector('.rp-chip:not([hidden])'); });
    });
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); }
      if (e.key === 'Enter' && e.target === search) {
        e.preventDefault();
        const first = panel.querySelector('.rp-chip:not([hidden]):not([disabled])');
        if (first) pick(first.dataset.value);
      }
    });
    panel.addEventListener('click', (e) => {
      const c = e.target.closest('.rp-chip');
      if (c && !c.disabled) pick(c.dataset.value);
    });
    setTimeout(() => {
      document.addEventListener('pointerdown', outside, true);
      window.addEventListener('resize', close);
    });
    (panel.querySelector('.rp-chip.on') || search).scrollIntoView({ block: 'nearest' });
    search.focus();
  };
  btn.addEventListener('click', open);
  btn.addEventListener('keydown', (e) => {
    if (/^\d$/.test(e.key) && !panel) { open(); panel.querySelector('input').value = e.key; panel.querySelector('input').dispatchEvent(new Event('input')); e.preventDefault(); }
  });
  // Closing the dialog removes the button; take the panel with it.
  new MutationObserver(() => { if (!wrap.isConnected) close(); }).observe(document.body, { childList: true, subtree: true });
}

/** Upgrades every date input and room select under root (and keeps doing so for anything added later). */
export function enhanceDates(root = document.body) {
  const run = (el) => {
    el.querySelectorAll?.('input[type=date]:not([data-enhanced])').forEach(enhanceDate);
    el.querySelectorAll?.('select[data-room-picker]:not([data-enhanced])').forEach(enhanceRoomSelect);
  };
  run(root);
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) run(n.parentNode || n);
  }).observe(root, { childList: true, subtree: true });
}

const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
const MONTHS_SHORT = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avq', 'sen', 'okt', 'noy', 'dek'];
const WEEKDAYS = ['bazar', 'bazar ertəsi', 'çərşənbə axşamı', 'çərşənbə', 'cümə axşamı', 'cümə', 'şənbə'];
const WEEKDAYS_SHORT = ['B', 'B.e.', 'Ç.a.', 'Ç', 'C.a.', 'C', 'Ş'];
const parts = (s) => { const d = new Date(s + 'T00:00:00Z'); return [d.getUTCDate(), d.getUTCMonth(), d.getUTCFullYear(), d.getUTCDay()]; };

/** "1 dekabr 2026" */
export function fmtDate(s) {
  if (!s) return '';
  const [d, m, y] = parts(s);
  return `${d} ${MONTHS[m]} ${y}`;
}
/** "1 dekabr 2026, çərşənbə axşamı" */
export const fmtLong = (s) => `${fmtDate(s)}, ${WEEKDAYS[parts(s)[3]]}`;
/** "1 dek" */
export const fmtShort = (s) => { if (!s) return ''; const [d, m] = parts(s); return `${d}\u00a0${MONTHS_SHORT[m]}`; };
/** "Ç.a. 1 dek" */
export const fmtDay = (s) => `${WEEKDAYS_SHORT[parts(s)[3]]} ${fmtShort(s)}`;
export const timeOf = (stamp) => (stamp ? stamp.slice(11, 16) : '');
/** "YYYY-MM-DD HH:MM" in the browser's clock, for comparing with stay times. */
export function nowStamp() {
  const d = new Date();
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fmtStamp = (stamp) => (stamp ? `${fmtShort(stamp.slice(0, 10))} ${timeOf(stamp)}` : '');

// ---------- labels
export const STATUS = {
  booked: 'Bron',
  checked_in: 'Oteldə',
  checked_out: 'Çıxış edib',
  cancelled: 'Ləğv edilib',
  no_show: 'Gəlmədi',
};
export const statusBadge = (s) => `<span class="badge st-${s}">${STATUS[s] || s}</span>`;
export const HK = { clean: 'Təmiz', dirty: 'Çirkli', out_of_order: 'Xidmətdən kənar' };
export const METHODS = { cash: 'Nağd', card: 'POS', transfer: 'Köçürmə', other: 'Digər' };
export const SHIFT_METHODS = { cash: 'Nağd', card: 'POS terminal', transfer: 'Köçürmə (karta)' };
export const TX_LABEL = { charge: 'Hesablama', payment: 'Ödəniş', refund: 'Geri qaytarma', income: 'Gəlir', expense: 'Xərc' };
export const CHARGE_CATEGORIES = ['Gec çıxış', 'Yemək və içki', 'Minibar', 'Camaşırxana', 'Əlavə çarpayı', 'Transfer', 'Ləğv cəriməsi', 'Digər'];
export const SHIFT_EXPENSE_CATEGORIES = ['Ərzaq', 'Təmizlik vasitələri', 'Nəqliyyat / taksi', 'Ofis', 'Təmir', 'Kommunal', 'Digər'];
export const EXPENSE_CATEGORIES = ['Maaşlar', 'Ərzaq', 'Nəqliyyat / taksi', 'Kommunal xərclər', 'Təchizat', 'Təmir', 'Yemək və içki', 'Camaşırxana', 'Reklam', 'Vergilər', 'İcarə', 'Digər'];
export const INCOME_CATEGORIES = ['Yemək və içki', 'Camaşırxana', 'Parkinq', 'Transfer', 'Digər'];

export const options = (list, selected) =>
  (Array.isArray(list) ? list.map((v) => [v, v]) : Object.entries(list))
    .map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');

/** Who wrote a money entry, and who voided it: "Rena · ləğv: Kamal, 22 dek 14:30". */
/** Logins → the names on the staff list ("hikmet" → "Hikmət"); loaded after signing in. */
export const staffNames = {};
export const personName = (login) => (login && staffNames[login]) || login || '';

export function whoText(x) {
  const parts = [];
  if (x.created_by) parts.push(esc(personName(x.created_by)));
  if (x.voided) parts.push(`ləğv${x.voided_by ? `: ${esc(personName(x.voided_by))}` : ''}${x.voided_at ? `, ${fmtStamp(x.voided_at)}` : ''}`);
  return parts.join(' · ');
}

export const guestsText = (r) => `${r.adults}${r.children ? ` + ${r.children}` : ''}`;
export const nightsText = (n) => `${n} gecə`;

// ---------- modal
// icon + tone ('good' | 'bad' | 'warn' | 'info') draw a coloured circle before the title; subtitle goes under it.
export function openModal({ title, body, wide = false, onMount, onClose, icon: ic = '', tone = 'info', subtitle = '' }) {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''} ${ic ? 'has-icon' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="modal-head">
        ${ic ? `<span class="mh-icon tone-${tone}">${icon(ic)}</span>` : ''}
        <div class="mh-text"><h2>${esc(title)}</h2>${subtitle ? `<p class="mh-sub">${esc(subtitle)}</p>` : ''}</div>
        <button type="button" class="icon-btn mh-close" data-close aria-label="Bağla">${icon('close')}</button>
      </header>
      <div class="modal-body">${body}</div>
    </div>`;
  document.body.appendChild(root);
  const isTop = () => [...document.querySelectorAll('.modal-backdrop')].at(-1) === root;
  const onKey = (e) => { if (e.key === 'Escape' && isTop()) close(); };
  function close() {
    if (!root.isConnected) return;
    root.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  }
  document.addEventListener('keydown', onKey);
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  const modal = root.querySelector('.modal');
  onMount?.(modal, close);
  // On a phone the keyboard would jump up over a window nobody has read yet.
  if (!modal.querySelector('[autofocus]') && window.matchMedia('(max-width: 820px) and (pointer: coarse)').matches) return close;
  (modal.querySelector('[autofocus]') || modal.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select, .modal-body textarea'))?.focus();
  return close;
}

/**
 * Yes / no question. `message` is plain text; `html` (already escaped) replaces it with a richer body, such
 * as confirmDetails(). `icon`, `tone` and `subtitle` style the header; `okIcon` goes on the confirm button.
 */
export function confirmDialog(message, { title = 'Təsdiq edin', ok = 'Təsdiq et', danger = false, icon: ic = '', tone, subtitle = '',
  html = '', okIcon = '', cancel = 'İmtina' } = {}) {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title, icon: ic || (danger ? 'alert' : 'info'), tone: tone || (danger ? 'bad' : 'info'), subtitle,
      body: `${html || `<p class="confirm-text">${esc(message)}</p>`}
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>${esc(cancel)}</button>
          <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ok autofocus>${okIcon ? icon(okIcon) : ''}${esc(ok)}</button>
        </footer>`,
      onMount(el, close) {
        el.querySelector('[data-ok]').addEventListener('click', () => { result = true; close(); });
      },
      onClose: () => resolve(result),
    });
  });
}

/**
 * The body of a rich confirmation: a question, a card with who (name, badge, a line under it), up to three
 * tiles (icon, label, value, a line or a badge), and a note. All text is escaped here except `question`
 * parts marked with <b> via the `strong` field.
 * badge: [text, tone] with tone good | bad | warn | info.
 */
export function confirmDetails({ question = '', strong = '', who = null, tiles = [], note = '' }) {
  const badge = (b) => (b ? `<span class="cbadge tone-${b[1] || 'info'}">${esc(b[0])}</span>` : '');
  return `
    ${question ? `<p class="cq">${strong ? `<strong>${esc(strong)}</strong> ` : ''}${esc(question)}</p>` : ''}
    <div class="cdetails">
      ${who ? `<div class="cwho">${icon(who.icon || 'users')}<div><div class="cwho-name">${esc(who.name)} ${badge(who.badge)}</div>
        ${who.line ? `<div class="cwho-line">${esc(who.line)}</div>` : ''}</div></div>` : ''}
      ${tiles.length ? `<div class="ctiles">${tiles.map((t) => `
        <div class="ctile"><div class="ct-label">${icon(t.icon)} ${esc(t.label)}</div>
          <div class="ct-value">${esc(t.value)}</div>
          ${t.badge ? badge(t.badge) : t.line ? `<div class="ct-line">${esc(t.line)}</div>` : ''}</div>`).join('')}</div>` : ''}
      ${note ? `<p class="cnote">${icon('info')} ${esc(note)}</p>` : ''}
    </div>`;
}

let hideAlert = () => {};

/**
 * An alert at the top of the screen, over any open form: it does not block the page and goes away by itself
 * (or with ×). Only one shows at a time. `items` are the names listed under the title.
 */
export function showAlert(title, items = [], ms = 6000) {
  hideAlert();
  const el = document.createElement('div');
  el.className = 'top-alert';
  el.setAttribute('role', 'alert');
  el.innerHTML = `${icon('alert')}<div><strong>${esc(title)}</strong>${items.length ? `<span>${items.map(esc).join(', ')}</span>` : ''}</div>
    <button type="button" class="top-alert-x" aria-label="Bağla">${icon('close')}</button>`;
  const timer = setTimeout(() => hideAlert(), ms);
  hideAlert = () => { clearTimeout(timer); el.remove(); hideAlert = () => {}; };
  el.querySelector('button').onclick = () => hideAlert();
  document.body.appendChild(el);
}

/** The label a person sees for a field: "Ad Soyad *" → "Ad Soyad". */
const fieldLabel = (el) => (el.closest('.field')?.querySelector(':scope > span')?.textContent || el.name || '').replace(/\*/g, '').trim();

/**
 * Required fields left empty (inputs, selects and textareas marked `required` that can be edited). Each
 * one's .field is marked red until something is typed or picked.
 */
export function missingFields(form) {
  const out = [];
  for (const el of form.querySelectorAll('input[required], select[required], select[data-required], textarea[required]')) {
    if (el.disabled || el.closest('fieldset:disabled') || el.type === 'hidden') continue;
    if (String(el.value).trim()) continue;
    const field = el.closest('.field') || el;
    field.classList.add('missing');
    const clear = () => { if (String(el.value).trim()) field.classList.remove('missing'); };
    // On the .field: the visible date text box or room button may be what changes, not el itself.
    field.addEventListener('input', () => setTimeout(clear));
    field.addEventListener('change', () => setTimeout(clear));
    out.push({ el, label: fieldLabel(el) });
  }
  return out;
}

/** Wire a <form> inside a modal: checks required fields, shows server errors inline, disables the button while saving. */
export function handleForm(form, submit, draft = null) {
  const kept = draft && keepDraft(form, draft); // { name, title, main }: survives a lost connection (draft.js)
  let retry = null;
  const errorBox = form.querySelector('.form-error');
  form.noValidate = true; // our own alert (showAlert) instead of the browser's bubble
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const missing = missingFields(form);
    if (missing.length) {
      showAlert(missing.length === 1 ? 'Bu sahəni doldurun' : 'Bu sahələri doldurun', missing.map((m) => m.label));
      const first = missing[0].el;
      const target = first.closest('.field')?.querySelector('.room-picker-btn, .date-field input[type=text]') || first;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.focus({ preventScroll: true });
      return;
    }
    hideAlert();
    const btn = form.querySelector('button[type=submit], button:not([type])');
    if (errorBox) errorBox.hidden = true;
    btn && (btn.disabled = true);
    // A weak connection: say what the grey button is waiting for.
    const label = btn?.innerHTML;
    const busy = setTimeout(() => { if (btn) btn.textContent = 'Göndərilir…'; }, 1000);
    try {
      keepKey(kept?.retry || retry);
      const values = Object.fromEntries(new FormData(form));
      if (form.phone_code) { values.phone = phoneOf(form, true); delete values.phone_code; }
      if ((await submit(values)) !== false) kept?.saved();
    } catch (err) {
      retry = err.retry || null;
      if (err.retry) kept?.failed(err.retry); else if (kept) kept.retry = null;
      if (errorBox) { errorBox.textContent = err.message; errorBox.hidden = false; } else toast(err.message, 'error');
    } finally {
      clearTimeout(busy);
      if (btn && btn.textContent === 'Göndərilir…') btn.innerHTML = label;
      btn && (btn.disabled = false);
    }
  });
}

export function toast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.classList.add('hide'), type === 'error' ? 5000 : 2500);
  setTimeout(() => el.remove(), type === 'error' ? 5400 : 2900);
}

/** "İxrac": one button that opens Çap / Excel underneath (the menu is opened and closed in app.js). */
export function exportMenu({ print = true, excel = true } = {}) {
  return `<div class="menu-wrap">
    <button type="button" class="btn ghost" data-menu aria-haspopup="true" aria-expanded="false">${icon('download')} İxrac ${icon('chevron')}</button>
    <div class="dropdown" role="menu" hidden>
      ${print ? `<button type="button" role="menuitem" data-print>${icon('printer')}<span>Çap et<em>printer və ya PDF</em></span></button>` : ''}
      <button type="button" role="menuitem" data-excel ${excel ? '' : 'disabled'}>${icon('download')}<span>Excel<em>.xlsx faylı</em></span></button>
    </div></div>`;
}

// ---- pages for long lists: every <table data-page> shows 25 rows at a time (10 / 25 / 50 / 100), with
// "1–25 / 120" and page buttons under it. Rows are only hidden, so click handlers and printing keep working
// (print shows every row). Tables are found as they appear (startPagers in app.js).
const PAGE_SIZES = [10, 25, 50, 100];
let pageSize = Number(localStorage.getItem('page_size')) || 25;

function pageButtons(page, pages) {
  const out = [];
  for (let p = 0; p < pages; p++) {
    if (p === 0 || p === pages - 1 || Math.abs(p - page) <= 1) out.push(p);
    else if (out[out.length - 1] !== '…') out.push('…');
  }
  return out.map((p) => (p === '…' ? '<span class="pg-gap">…</span>'
    : `<button type="button" class="pg-num ${p === page ? 'on' : ''}" data-pg="${p}" ${p === page ? 'aria-current="page"' : ''}>${p + 1}</button>`)).join('');
}

export function paginateTable(table) {
  if (table.dataset.paged) return;
  const body = table.tBodies[0];
  if (!body) return;
  table.dataset.paged = '1';
  // A row marked data-sub (details under the row above it, e.g. a guest's orders) isn't counted; it follows that row.
  const all = [...body.rows];
  const rows = all.filter((r) => !r.dataset.sub);
  const nav = document.createElement('nav');
  nav.className = 'pager noprint';
  nav.setAttribute('aria-label', 'Səhifələr');
  (table.closest('.table-wrap') || table).after(nav);
  let page = 0;
  const show = () => {
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    page = Math.min(page, pages - 1);
    rows.forEach((r, i) => { r.hidden = Math.floor(i / pageSize) !== page; });
    all.forEach((r, i) => { if (r.dataset.sub && i) r.hidden = all[i - 1].hidden; });
    const a = rows.length ? page * pageSize + 1 : 0;
    const b = Math.min(rows.length, (page + 1) * pageSize);
    nav.innerHTML = `
      <span class="pg-info">${a}–${b} / ${rows.length}</span>
      <span class="pg-btns">
        <button type="button" class="pg-num" data-pg="${page - 1}" ${page === 0 ? 'disabled' : ''} title="Əvvəlki səhifə" aria-label="Əvvəlki səhifə">‹</button>
        ${pageButtons(page, pages)}
        <button type="button" class="pg-num" data-pg="${page + 1}" ${page >= pages - 1 ? 'disabled' : ''} title="Növbəti səhifə" aria-label="Növbəti səhifə">›</button>
      </span>
      <label class="pg-size" title="Bir səhifədə neçə sətir">
        <select data-pg-size>${PAGE_SIZES.map((n) => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select> sətir
      </label>`;
  };
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pg]');
    if (!b || b.disabled) return;
    page = Number(b.dataset.pg);
    show();
    table.closest('.card')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  nav.addEventListener('change', (e) => {
    if (!e.target.matches('[data-pg-size]')) return;
    pageSize = Number(e.target.value);
    localStorage.setItem('page_size', String(pageSize));
    page = 0;
    show();
  });
  show();
}

export function startPagers(root = document.body) {
  const run = () => root.querySelectorAll('table[data-page]:not([data-paged])').forEach(paginateTable);
  run();
  new MutationObserver(run).observe(root, { childList: true, subtree: true });
}

export const empty = (text) => `<div class="empty">${esc(text)}</div>`;
