// Finding a returning guest while filling in a 12-hour stay or a reservation.
// Typing at least 3 letters of a name, or 3 digits of a phone / document number, lists matching guests
// (at most 8, never the whole base). Picking one fills the form and shows what reception should know:
// which visit this is, DM, a blacklist warning with its reason, and the guest's note.
import { get } from './api.js';
import { esc, money, fmtDate, can, confirmDialog, toast } from './ui.js';
import { icon } from './icons.js';
import { phoneOf, setPhone } from './phoneField.js';

/** "4-cü səfəri" (Azerbaijani ordinal suffixes follow the last vowel / digit). */
export function visitText(n) {
  const k = n + 1;
  const last = k % 10;
  const tens = k % 100;
  let suf;
  if (k % 100 === 0) suf = 'cü';
  else if (last === 0) suf = { 10: 'cu', 20: 'ci', 30: 'cu', 40: 'cı', 50: 'ci', 60: 'cı', 70: 'ci', 80: 'ci', 90: 'cı' }[tens];
  else suf = { 1: 'ci', 2: 'ci', 3: 'cü', 4: 'cü', 5: 'ci', 6: 'cı', 7: 'ci', 8: 'ci', 9: 'cu' }[last];
  return `${k}-${suf} səfəri`;
}

/** The small card under the name: visit number, DM, blacklist, note. */
export function guestSignals(g) {
  if (!g) return '';
  const first = !g.visits;
  return `
    <div class="gsig ${g.blacklisted ? 'bad' : ''}">
      ${g.blacklisted ? `<div class="gsig-black">${icon('ban')}<div><strong>Qara siyahıdadır</strong>${g.blacklist_reason ? `<span>${esc(g.blacklist_reason)}</span>` : ''}</div></div>` : ''}
      <div class="gsig-row">
        <span class="gsig-visit">${icon(first ? 'user' : 'userCheck')}${first ? 'İlk səfəri' : `${visitText(g.visits)} · yenidən xoş gəlmisiniz`}</span>
        ${g.regular ? '<span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}
        ${g.last_visit ? `<span class="muted">son dəfə ${fmtDate(String(g.last_visit).slice(0, 10))}</span>` : ''}
      </div>
      ${g.notes ? `<div class="gsig-note">${icon('info')}${esc(g.notes)}</div>` : ''}
    </div>`;
}

const phoneKey = (p) => String(p || '').replace(/\D/g, '').slice(-9);
const docKey = (d) => String(d || '').toLocaleUpperCase('az').replace(/[^0-9A-ZƏÖÜÇŞĞİ]/g, '');
const nameKey = (n) => String(n || '').trim().toLocaleLowerCase('az').replace(/\s+/g, ' ');

/**
 * The one guest in `found` that is certainly the person typed into `input`: the same phone number or
 * document, or (for a name) the same full name when only one guest has it. Otherwise null.
 */
export function exactGuest(input, found) {
  const v = input.name === 'phone' ? phoneOf(input.form) : input.value;
  let same = [];
  if (input.name === 'phone' && phoneKey(v).length >= 7) same = found.filter((g) => phoneKey(g.phone) === phoneKey(v));
  else if (input.name === 'id_document' && docKey(v).length >= 5) same = found.filter((g) => docKey(g.id_document) === docKey(v));
  else if (input.name === 'fin' && docKey(v).length === 7) same = found.filter((g) => [g.fin, docKey(g.id_document)].includes(docKey(v)));
  else if (input.name === 'guest_name' && nameKey(v).includes(' ')) same = found.filter((g) => nameKey(g.name) === nameKey(v));
  return same.length === 1 ? same[0] : null;
}

/**
 * Attaches the search to a form. fields: the inputs that search (name, phone, document) and get filled.
 * The picked guest's id is sent as guest_id; changing the name or phone afterwards drops it, so a different
 * person typed over a picked one is not saved under the wrong guest.
 */
export function attachGuestPicker(form, { onPick } = {}) {
  const inputs = ['guest_name', 'phone', 'id_document', 'fin'].map((n) => form[n]).filter(Boolean);
  let hidden = form.querySelector('input[name="guest_id"]');
  if (!hidden) {
    hidden = document.createElement('input');
    hidden.type = 'hidden';
    hidden.name = 'guest_id';
    form.appendChild(hidden);
  }
  const card = document.createElement('div');
  card.className = 'gsig-wrap';
  form.guest_name.closest('.field').after(card);
  let picked = null;

  const menu = document.createElement('div');
  menu.className = 'gpick';
  menu.hidden = true;
  document.body.appendChild(menu);
  let found = [];
  let active = -1;
  let owner = null;
  let timer;
  let seq = 0;

  const place = () => {
    if (!owner) return;
    const r = owner.getBoundingClientRect();
    Object.assign(menu.style, { left: `${r.left}px`, top: `${r.bottom + 4}px`, width: `${Math.max(r.width, 320)}px` });
  };
  const hide = () => { menu.hidden = true; active = -1; };
  const render = () => {
    if (!found.length) return hide();
    menu.innerHTML = found.map((g, i) => `
      <button type="button" class="gpick-item ${i === active ? 'on' : ''} ${g.blacklisted ? 'bad' : ''}" data-i="${i}">
        <span class="gpick-name">${esc(g.name)}${g.regular ? ' <span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}${g.blacklisted ? ' <span class="badge black-badge" title="Qara siyahı: rəhbərin icazəsi olmadan yerləşdirilmir və bron edilmir">qara siyahı</span>' : ''}</span>
        <span class="gpick-meta">${[g.phone, g.id_document].filter(Boolean).map(esc).join(' · ') || 'əlaqə yoxdur'} · ${g.visits ? `${g.visits} dəfə` : 'ilk dəfə'}${g.due > 0 ? ` · <strong class="neg">borcu qalıb: ${money(g.due)}</strong>` : ''}</span>
      </button>`).join('');
    menu.hidden = false;
    place();
  };
  // Answers of this form: a longer text is looked up among the guests the shorter one found (or did not find),
  // so typing a new guest's name asks the server once, not at every letter.
  const asked = new Map(); // "field|text" → promise of guests
  // Compared the way the server does (foldText, phonePart in src/): "resul" finds "Rəsul", "055…" finds "+994 55…".
  const fold = (n) => nameKey(n).replace(/[əıöüşçğ]/g, (c) => 'eiouscg'['əıöüşçğ'.indexOf(c)]);
  const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^(00994|994|0)/, '');
  const keyOf = (input) => (input.name === 'phone' ? digits : input.name === 'id_document' || input.name === 'fin' ? docKey : fold);
  async function lookup(input) {
    const key = keyOf(input);
    const q = input.value.trim();
    const k = key(q);
    for (let n = k.length; n >= 3; n--) {
      const before = asked.get(`${input.name}|${k.slice(0, n)}`);
      const list = before && await before.catch(() => null);
      // 8 is the most the server sends: there may be more, ask again.
      if (!list || (n < k.length && list.length >= 8)) continue;
      return n === k.length ? list : list.filter((g) => [fold(q) && fold(g.name).includes(fold(q)),
        digits(q).length >= 3 && digits(g.phone).includes(digits(q)), docKey(q).length >= 3 && (docKey(g.id_document).includes(docKey(q)) || (g.fin || '').includes(docKey(q)))].some(Boolean));
    }
    const answer = get(`/guests/lookup?q=${encodeURIComponent(q)}`);
    if (k.length >= 3) {
      asked.set(`${input.name}|${k}`, answer);
      answer.catch(() => asked.delete(`${input.name}|${k}`));
    }
    return answer;
  }
  const search = (input) => {
    clearTimeout(timer);
    const q = input.value.trim();
    const digits = q.replace(/\D/g, '');
    const enough = input.name === 'guest_name' ? q.length >= 3 : (digits.length >= 3 || q.length >= 3);
    if (!enough) { found = []; return hide(); }
    timer = setTimeout(async () => {
      const mine = ++seq;
      let res;
      try { res = await lookup(input); } catch { return; }
      if (mine !== seq || document.activeElement !== input) return;
      found = res;
      owner = input;
      active = -1;
      render();
    }, 400);
  };
  const declined = new Set(); // guests reception said "Başqa qonaqdır" to: not picked automatically again
  let before = null; // the form as typed, before an automatic pick filled it ("Başqa qonaqdır" puts it back)
  const setPicked = (g, auto = false) => {
    picked = g;
    hidden.value = g ? g.id : '';
    card.innerHTML = guestSignals(g) + (g && auto
      ? `<div class="gsig-auto">${icon('userCheck')}<span>Bazada tapıldı, məlumatlar dolduruldu.</span><button type="button" class="link" data-not-guest>Başqa qonaqdır</button></div>`
      : '');
    if (!g) before = null;
  };
  card.addEventListener('click', (e) => {
    if (!e.target.closest('[data-not-guest]')) return;
    const keep = before;
    if (picked) declined.add(picked.id);
    setPicked(null);
    if (keep) for (const [k, v] of Object.entries(keep)) if (k === 'phone') setPhone(form, v); else if (form[k]) form[k].value = v;
    form.guest_name.focus();
  });
  const pick = (g, auto = false) => {
    if (auto) before = Object.fromEntries(['guest_name', 'phone', 'id_document', 'fin', 'email'].filter((k) => form[k]).map((k) => [k, k === 'phone' ? phoneOf(form) : form[k].value]));
    form.guest_name.value = g.name;
    if (form.phone && g.phone) setPhone(form, g.phone);
    if (form.id_document) form.id_document.value = g.id_document || form.id_document.value;
    if (form.fin) form.fin.value = g.fin || form.fin.value;
    if (form.email && !form.email.value) form.email.value = g.email || '';
    setPicked(g, auto);
    // Filled from code (no input event): drop the "required" red frame where there is a value now.
    form.querySelectorAll('.field.missing').forEach((fl) => {
      const x = fl.querySelector('input:not([type=hidden]), select, textarea');
      if (x && String(x.value).trim()) fl.classList.remove('missing');
    });
    hide();
    onPick?.(g);
  };

  for (const input of inputs) {
    input.setAttribute('autocomplete', 'off');
    input.removeAttribute('list');
    input.addEventListener('input', () => {
      if (picked && (form.guest_name.value.trim() !== picked.name || (form.phone && picked.phone && phoneOf(form) !== picked.phone.trim())
        // The document says it is somebody else.
        || (form.fin?.value.trim() && picked.fin && form.fin.value.trim().toUpperCase() !== picked.fin))) setPicked(null);
      search(input);
    });
    input.addEventListener('keydown', (e) => {
      if (menu.hidden || owner !== input) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length;
        render();
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        pick(found[active]);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        hide();
      }
    });
    input.addEventListener('blur', () => { setTimeout(hide, 150); autoMatch(input); });
  }
  // Leaving a field with a number, document or full name that belongs to exactly one guest picks that guest.
  async function autoMatch(input) {
    if (picked || input.value.trim().length < 3) return;
    const typed = input.value;
    let res;
    try { res = await lookup(input); } catch { return; }
    if (picked || input.value !== typed || !form.isConnected) return;
    const g = exactGuest(input, res);
    if (!g || declined.has(g.id)) return;
    pick(g, true);
    toast(`${g.name} bazada tapıldı — məlumatlar dolduruldu`);
  }
  menu.addEventListener('mousedown', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    e.preventDefault();
    pick(found[Number(b.dataset.i)]);
  });
  const scroller = form.closest('.modal-body') || window;
  scroller.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', place);
  // The menu lives on <body>; remove it when the form's dialog closes.
  const gone = new MutationObserver(() => { if (!form.isConnected) { menu.remove(); gone.disconnect(); window.removeEventListener('resize', place); } });
  gone.observe(document.body, { childList: true, subtree: true });

  return {
    /** For an edit form: the guest already linked. */
    preset(g) { if (g) setPicked(g); },
    get guestId() { return hidden.value ? Number(hidden.value) : undefined; },
  };
}

/**
 * A save refused because the guest is blacklisted. Administrator / manager / finance may go ahead after
 * confirming (returns true: resend with force_blacklist; false: they declined). For anyone else the refusal
 * stands and is shown in the form.
 */
export async function confirmBlacklisted(e) {
  if (e?.code === 'like_blacklisted') {
    return confirmDialog(`${e.message} Bu başqa adamdır?`, { title: 'Qara siyahı', subtitle: 'Sənədinə baxın', icon: 'ban', tone: 'bad', ok: 'Bəli, başqa adamdır', cancel: 'Geri' });
  }
  if (e?.code !== 'blacklisted' || !(can('guests') || can('finance'))) throw e;
  return confirmDialog(e.message.replace(' Yerləşdirmək üçün rəhbərin icazəsi lazımdır.', ''), {
    title: 'Qara siyahıdakı qonaq', subtitle: 'Yalnız rəhbər icazə verə bilər', icon: 'ban', tone: 'bad',
    ok: 'Yenə də davam et', danger: true,
  });
}
