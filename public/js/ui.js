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
  checkinout: ['Giriş və çıxış', 'qonağı yerləşdirmək və yola salmaq, çıxışda ödəniş'],
  folio: ['Qonaq hesabı', 'hesablama, ödəniş, beh və geri qaytarma'],
  housekeeping: ['Təmizlik', 'otağı təmiz / çirkli / xidmətdən kənar qeyd etmək'],
  finance: ['Maliyyə', 'hesabatlar, kassa, digər gəlir və xərclər'],
  rooms: ['Otaqlar', 'otaq əlavə etmək, qiymətləri dəyişmək'],
  settings: ['Otel ayarları', 'otelin adı və valyuta'],
};

// Azerbaijani formats are built by hand: many browsers ship without full "az" locale data
// (they would show "2026 M12 1" or "AZN 50.00").
const SYMBOLS = { AZN: '₼', USD: '$', EUR: '€', GBP: '£', RUB: '₽', TRY: '₺' };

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
export const fmtShort = (s) => { if (!s) return ''; const [d, m] = parts(s); return `${d} ${MONTHS_SHORT[m]}`; };
/** "Ç.a. 1 dek" */
export const fmtDay = (s) => `${WEEKDAYS_SHORT[parts(s)[3]]} ${fmtShort(s)}`;
export const timeOf = (stamp) => (stamp ? stamp.slice(11, 16) : '');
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
export const METHODS = { cash: 'Nağd', card: 'Kart', transfer: 'Bank köçürməsi', other: 'Digər' };
export const TX_LABEL = { charge: 'Hesablama', payment: 'Ödəniş', refund: 'Geri qaytarma', income: 'Gəlir', expense: 'Xərc' };
export const CHARGE_CATEGORIES = ['Yemək və içki', 'Minibar', 'Camaşırxana', 'Əlavə çarpayı', 'Transfer', 'Ləğv cəriməsi', 'Digər'];
export const EXPENSE_CATEGORIES = ['Maaşlar', 'Kommunal xərclər', 'Təchizat', 'Təmir', 'Yemək və içki', 'Camaşırxana', 'Reklam', 'Vergilər', 'İcarə', 'Digər'];
export const INCOME_CATEGORIES = ['Yemək və içki', 'Camaşırxana', 'Parkinq', 'Transfer', 'Digər'];

export const options = (list, selected) =>
  (Array.isArray(list) ? list.map((v) => [v, v]) : Object.entries(list))
    .map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');

export const guestsText = (r) => `${r.adults}${r.children ? ` + ${r.children}` : ''}`;
export const nightsText = (n) => `${n} gecə`;

// ---------- modal
export function openModal({ title, body, wide = false, onMount, onClose }) {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Bağla">×</button></header>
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
  (modal.querySelector('[autofocus]') || modal.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select, .modal-body textarea'))?.focus();
  return close;
}

export function confirmDialog(message, { title = 'Təsdiq edin', ok = 'Təsdiq et', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title,
      body: `<p class="confirm-text">${esc(message)}</p>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>Geri</button>
          <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ok autofocus>${esc(ok)}</button>
        </footer>`,
      onMount(el, close) {
        el.querySelector('[data-ok]').addEventListener('click', () => { result = true; close(); });
      },
      onClose: () => resolve(result),
    });
  });
}

/** Wire a <form> inside a modal: shows server errors inline, disables the button while saving. */
export function handleForm(form, submit) {
  const errorBox = form.querySelector('.form-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit], button:not([type])');
    if (errorBox) errorBox.hidden = true;
    btn && (btn.disabled = true);
    try {
      await submit(Object.fromEntries(new FormData(form)));
    } catch (err) {
      if (errorBox) { errorBox.textContent = err.message; errorBox.hidden = false; } else toast(err.message, 'error');
    } finally {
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

export const empty = (text) => `<div class="empty">${esc(text)}</div>`;
