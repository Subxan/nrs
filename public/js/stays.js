// Dialogs for the shift sheet: 12-hour stays, restaurant, expenses, wages, opening and closing the shift.
// Used by the Növbə page and the room map. After a change they fire "data-changed" so the page re-renders.
import { get, post, put } from './api.js';
import { net } from './net.js';
import { idFields } from './idRead.js';
import { phoneInput } from './phoneField.js';
import { outbox } from './outbox.js';
import {
  esc, money, toCents, fromCents, timeOf, fmtShort, fmtStamp, openModal, confirmDialog, confirmDetails, handleForm, toast, showAlert, options,
  SHIFT_METHODS, SHIFT_EXPENSE_CATEGORIES, settings, can, personName, nowStamp, moneyInput, today, addDays, fromDmy,
} from './ui.js';
import { attachGuestPicker, confirmBlacklisted } from './guestPicker.js';
import { changed, voidTransaction } from './actions.js';
import { icon } from './icons.js';
import { fileField, wireFileField, filesCard, wireFilesCard } from './idFiles.js';


function cents(v, label) {
  const c = toCents(v);
  if (isNaN(c)) throw new Error(`${label} rəqəm olmalıdır, məsələn 30 və ya 29,50`);
  return c;
}

/**
 * Check-in time typed by reception: "23:15" (today, or yesterday if that is still ahead of now — entered
 * after midnight) or "22.12.2026 23:15". Returns "YYYY-MM-DD HH:MM" or null.
 */
function parseStamp(v) {
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{1,2})[:.](\d{2})$/);
  if (m) {
    if (Number(m[1]) > 23 || Number(m[2]) > 59) return null;
    let s = `${today()} ${m[1].padStart(2, '0')}:${m[2]}`;
    if (s > nowStamp()) s = `${addDays(today(), -1)} ${s.slice(11)}`;
    return s;
  }
  m = t.match(/^(.+?)\s+(\d{1,2})[:.](\d{2})$/);
  if (m) {
    const iso = fromDmy(m[1]);
    if (!iso || Number(m[2]) > 23 || Number(m[3]) > 59) return null;
    return `${iso} ${m[2].padStart(2, '0')}:${m[3]}`;
  }
  return null;
}
const badTime = () => { throw new Error('Giriş vaxtını belə yazın: 23:15 və ya 22.12.2026 23:15'); };

/** The three payment boxes (cash / POS / transfer) used in several dialogs. */
const payFields = (cash = '') => `
  <div class="grid-3 pay-fields">
    <label class="field"><span>Nağd</span>${moneyInput('cash', cash)}</label>
    <label class="field"><span>POS terminal</span>${moneyInput('pos', '', 'placeholder="0,00"')}</label>
    <label class="field"><span>Köçürmə (karta)</span>${moneyInput('transfer', '', 'placeholder="0,00"')}</label>
  </div>`;
/** The same boxes with the choice reception needs: paid now, or at check-out. Wired by wirePay(). */
const payBlock = () => `
  <div class="pay-head"><h4>Ödəniş</h4>
    <div class="seg small" role="group" aria-label="Nə vaxt ödəyir">
      <button type="button" class="on" aria-pressed="true" data-pay="now">İndi ödəyir</button>
      <button type="button" aria-pressed="false" data-pay="later">Çıxışda ödəyəcək</button>
    </div></div>
  <div data-pay-now>${payFields()}</div>
  <p class="pay-note" data-pay-note hidden></p>`;
/**
 * Fills cash with what is left of price() after POS and transfer until cash is typed by hand, and says how much
 * stays unpaid. Returns { sync() to call when the price changes, read(v) → the amounts to send }.
 */
function wirePay(el, price, owes = 'borc kimi görünəcək, çıxışda alınacaq') {
  const f = el.querySelector('form');
  const note = el.querySelector('[data-pay-note]');
  const amount = (input) => toCents(input.value) || 0;
  let later = false; let touched = false;
  const sync = () => {
    if (!touched) f.cash.value = fromCents(Math.max(0, price() - amount(f.pos) - amount(f.transfer)));
    const left = later ? price() : price() - amount(f.cash) - amount(f.pos) - amount(f.transfer);
    note.hidden = !(left > 0);
    note.textContent = `${money(Math.max(0, left))} ${owes}.`;
  };
  f.cash.addEventListener('input', () => { touched = true; sync(); });
  for (const input of [f.pos, f.transfer]) input.addEventListener('input', sync);
  el.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => {
    later = b.dataset.pay === 'later';
    el.querySelectorAll('[data-pay]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    el.querySelector('[data-pay-now]').hidden = later;
    sync();
  }));
  sync();
  return { sync, read: (v) => (later ? { cash: 0, pos: 0, transfer: 0 } : readPay(v)) };
}
const readPay = (v) => ({ cash: cents(v.cash, 'Nağd'), pos: cents(v.pos, 'POS'), transfer: cents(v.transfer, 'Köçürmə') });

/** Runs a request; a "dirty room" / "already booked" answer asks once and repeats it with force. */
// A save the server refused with a question (dirty or reserved room, blacklisted guest): ask, then resend
// with the matching override. Each question is asked once.
async function withForce(send, question = 'Yenə də yerləşdirilsin?', yes = 'Yenə də yerləşdir') {
  const o = {};
  for (;;) {
    try { return await send(o); } catch (e) {
      if (e.code === 'blacklisted' && !o.force_blacklist) {
        if (!(await confirmBlacklisted(e))) return null;
        o.force_blacklist = true;
      } else if (e.code === 'like_blacklisted' && !o.not_same_person) {
        if (!(await confirmBlacklisted(e))) return null;
        o.not_same_person = true;
      } else if ((e.code === 'room_dirty' || e.code === 'room_reserved') && !o.force) {
        const ok = await confirmDialog(`${e.message} ${question}`, { title: 'Diqqət', icon: 'alert', tone: 'warn', ok: yes });
        if (!ok) return null;
        o.force = true;
      } else throw e;
    }
  }
}

/** Rooms a guest can be put into now, and the same as options grouped by floor. */
const freeRooms = (map) => map.rooms.filter((r) => !r.occupant && r.housekeeping !== 'out_of_order');
const roomOptions = (free, selected = null) => [...new Set(free.map((r) => r.floor))].map((f) => `<optgroup label="Mərtəbə ${f}">${
  free.filter((r) => r.floor === f).map((r) => `<option value="${r.id}" ${r.id === selected ? 'selected' : ''}>${esc(r.number)} · ${
    r.housekeeping === 'dirty' ? 'çirkli' : 'təmiz'}${r.booking ? ' · bron var' : ''} · ${money(r.rate)}</option>`).join('')}</optgroup>`).join('');

// ------------------------------------------------------------------ new 12-hour stay
export async function openStayForm({ room_id = null } = {}) {
  let map;
  try { map = await get('/map'); } catch (e) { return toast(e.message, 'error'); }
  const hours = Number(settings.stay_hours) || 12;
  const free = freeRooms(map);
  if (!free.length) return toast('Boş otaq yoxdur', 'error');

  openModal({
    title: `Yeni giriş · ${hours} saat`,
    wide: true,
    body: `
      <form class="form" autocomplete="off">
        <div class="grid-3">
          <label class="field"><span>Otaq *</span><select name="room_id" required data-room-picker>${room_id ? '' : '<option value="">Otaq seçin</option>'}${roomOptions(free, room_id)}</select></label>
          <label class="field span-2"><span>Ad Soyad *</span><input name="guest_name" required autofocus></label>
        </div>
        <div class="grid-2">
          <div class="field"><span>Telefon</span>${phoneInput()}</div>
          <label class="field"><span>Nəfər</span><input name="persons" type="number" min="1" max="20" value="1"></label>
        </div>
        ${idFields()}
        <div class="grid-3">
          <label class="field"><span>Qiymət</span>${moneyInput('price', '')}</label>
          <label class="field"><span>Giriş vaxtı</span><input name="started_at" placeholder="indi · məs. 23:15" inputmode="numeric"></label>
          <div class="field"><span>Çıxış</span><div class="static" data-due>—</div></div>
        </div>
        ${payBlock()}
        <label class="field"><span>Qeyd</span><input name="notes"></label>
        ${fileField()}
        <p class="hint">Giriş vaxtını boş qoysanız, indiki vaxt yazılır. Sonradan yazanda: 23:15 və ya 22.12.2026 23:15.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">Giriş et</button>
        </footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      let priceTouched = false;
      const pay = wirePay(el, () => toCents(f.price.value) || 0);
      const setRoom = () => {
        const r = free.find((x) => String(x.id) === f.room_id.value);
        if (r && !priceTouched) f.price.value = fromCents(r.rate);
        pay.sync();
      };
      const setDue = () => {
        const start = parseStamp(f.started_at.value) || nowStamp();
        f.started_at.classList.toggle('invalid', !!f.started_at.value.trim() && !parseStamp(f.started_at.value));
        const d = new Date(start.replace(' ', 'T') + ':00Z');
        d.setUTCHours(d.getUTCHours() + hours);
        const s = d.toISOString().slice(0, 16).replace('T', ' ');
        el.querySelector('[data-due]').textContent = `${fmtShort(s.slice(0, 10))} ${timeOf(s)}`;
      };
      f.room_id.addEventListener('change', setRoom);
      f.price.addEventListener('input', () => { priceTouched = true; pay.sync(); });
      f.started_at.addEventListener('input', setDue);
      setRoom();
      setDue();

      // Returning guests: name, phone → suggestions; picking one fills the form and shows the signals.
      attachGuestPicker(f);
      const docs = wireFileField(el);

      handleForm(f, async (v) => {
        if (!v.room_id) throw new Error('Otaq seçin');
        const payload = {
          room_id: Number(v.room_id), guest_name: v.guest_name, phone: v.phone, id_document: v.id_document, fin: v.fin, persons: v.persons,
          notes: v.notes, price: cents(v.price, 'Qiymət'), ...pay.read(v), guest_id: v.guest_id || undefined,
          started_at: v.started_at.trim() ? parseStamp(v.started_at) || badTime() : undefined,
        };
        const saved = await withForce((o) => post('/stays', { ...payload, ...o }));
        if (!saved) return false;
        await docs.upload(saved.guest_id, { stay_id: saved.id });
        close();
        toast(`${saved.guest_name} yerləşdirildi — otaq ${saved.room_number}`);
        changed();
      }, { name: 'stay', title: 'Yeni giriş', main: 'guest_name' });
    },
  });
}

// ------------------------------------------------------------------ payments, extend, check-out, void
/** " (otaq 30,00 ₼ · restoran 12,00 ₼)" when restaurant orders are on the bill too. */
const debtParts = (s) => {
  const res = Math.min(s.due, s.res_due || 0);
  if (!(res > 0)) return '';
  return s.due > res ? ` (otaq ${money(s.due - res)} · restoran ${money(res)})` : ' (restoran)';
};
export function openStayPayment(stay) {
  openModal({
    title: `Ödəniş · ${stay.guest_name}`,
    body: `
      <form class="form">
        ${stay.due > 0 ? `<p class="hint">Qalan borc: <strong class="neg">${money(stay.due)}</strong>${esc(debtParts(stay))}</p>` : ''}
        ${payFields(stay.due > 0 ? fromCents(stay.due) : '')}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Ödənişi qeyd et</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        await post(`/stays/${stay.id}/pay`, readPay(v));
        close();
        toast('Ödəniş qeyd edildi');
        changed();
      });
    },
  });
}

/** Price of one extra hour: the setting, or the room rate spread over the stay length (rounded up to 0,50). */
export function hourRate(roomRate) {
  if (Number(settings.hour_rate) > 0) return Number(settings.hour_rate);
  const hours = Number(settings.stay_hours) || 12;
  return Math.ceil((roomRate || 0) / hours / 50) * 50;
}

/** "Uzat": only the extension — by 1, 2, 3 hours, a whole stay, or any number of hours typed in. */
export function openStayExtend(stay, roomRate) {
  const full = Number(settings.stay_hours) || 12;
  const rate = roomRate ?? 0;
  const priceFor = (h) => (h === full ? rate : h * hourRate(rate));
  openModal({
    title: `Uzat · ${stay.guest_name}`,
    body: `
      <form class="form">
        <p class="hint">Otaq ${esc(stay.room_number ?? '')} · indiki çıxış <strong>${fmtStamp(stay.due_at)}</strong>
          ${stay.due_at < nowStamp() ? '<span class="neg">(vaxtı keçib)</span>' : ''}</p>
        <div class="field"><span>Nə qədər?</span>
          <div class="hour-chips">
            ${[1, 2, 3].map((h) => `<button type="button" class="hchip" data-h="${h}">+${h} saat</button>`).join('')}
            <button type="button" class="hchip" data-h="${full}">+${full} saat</button>
            <label class="hchip-input"><input name="hours" type="number" min="1" max="72" placeholder="başqa" aria-label="Saat"><span>saat</span></label>
          </div>
        </div>
        <div class="extend-result" data-result>Saat seçin</div>
        <label class="field"><span>Əlavə qiymət</span>${moneyInput('price', '')}</label>
        <p class="hint">Saatlıq: ${money(hourRate(rate))} · ${full} saat: ${money(rate)}. Qiyməti dəyişmək olar.</p>
        ${payBlock()}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Uzat</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const result = el.querySelector('[data-result]');
      const pay = wirePay(el, () => toCents(f.price.value) || 0);
      let hours = 0;
      const set = (h, fromChip) => {
        hours = h;
        el.querySelectorAll('.hchip').forEach((c) => c.classList.toggle('on', fromChip && Number(c.dataset.h) === h));
        if (fromChip) f.hours.value = '';
        if (!(h > 0)) { result.textContent = 'Saat seçin'; return; }
        f.price.value = fromCents(priceFor(h));
        pay.sync();
        result.innerHTML = `Yeni çıxış: <strong>${fmtStamp(addHoursStamp(stay.due_at, h))}</strong> · +${h} saat`;
      };
      el.querySelectorAll('.hchip').forEach((c) => c.addEventListener('click', () => set(Number(c.dataset.h), true)));
      f.hours.addEventListener('input', () => set(Math.min(72, Number(f.hours.value) || 0), false));
      f.price.addEventListener('input', pay.sync);
      handleForm(f, async (v) => {
        if (!(hours >= 1)) throw new Error('Neçə saat uzadılacağını seçin');
        const payload = { hours, price: cents(v.price, 'Qiymət'), ...pay.read(v) };
        const r = await withForce((o) => post(`/stays/${stay.id}/extend`, { ...payload, ...o }), 'Yenə də uzadılsın?', 'Yenə də uzat');
        if (!r) return;
        close();
        toast(`Qalma ${hours} saat uzadıldı — çıxış ${fmtStamp(r.due_at)}`);
        changed();
      });
    },
  });
}

/** "YYYY-MM-DD HH:MM" + hours, in local time. */
function addHoursStamp(stamp, h) {
  const d = new Date(stamp.replace(' ', 'T'));
  d.setMinutes(d.getMinutes() + Math.round(h * 60));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The confirmation card for a 12-hour stay. */
function stayDetails(stay, question, note) {
  const paid = stay.price - Math.max(0, stay.due || 0);
  return confirmDetails({
    strong: stay.guest_name, question,
    who: { name: stay.guest_name, badge: stay.regular ? ['Daimi müştəri', 'good'] : ['Qonaq', 'info'],
      line: `${stay.persons || 1} nəfər${stay.phone ? ` · ${stay.phone}` : ''}` },
    tiles: [
      { icon: 'door', label: 'Otaq', value: String(stay.room_number ?? ''), line: '12 saatlıq' },
      { icon: 'clock', label: 'Vaxt', value: `${fmtStamp(stay.started_at)} → ${timeOf(stay.due_at)}`, line: stay.due_at < nowStamp() ? 'vaxtı bitib' : `çıxış ${fmtStamp(stay.due_at)}` },
      { icon: 'card', label: 'Ödəniş', value: money(stay.price + (stay.restaurant || 0)), badge: stay.due > 0 ? [`Borc · ${money(stay.due)}${debtParts(stay)}`, 'bad'] : paid > 0 ? ['Ödənilib', 'good'] : ['—', 'info'] },
    ],
    note,
  });
}

/** Check-out. With money still owed it is taken in the same window, or the guest leaves with the debt written. */
export async function checkoutStay(row) {
  let stay;
  try { stay = await get(`/stays/${row.id}`); } catch (e) { return toast(e.message, 'error'); }
  const subtitle = `12 saatlıq qonaq · Otaq ${stay.room_number}`;
  const leave = async (pay = {}) => {
    await post(`/stays/${stay.id}/checkout`, pay);
    toast(`${stay.guest_name} çıxış etdi`);
    changed();
  };
  if (!(stay.due > 0)) {
    const ok = await confirmDialog('', {
      title: 'Çıxışı təsdiqlə', subtitle, icon: 'logout', tone: 'warn', ok: 'Çıxış et', okIcon: 'logout',
      html: stayDetails(stay, 'çıxış etsin?', 'Çıxışdan sonra otaq çirkli kimi qeyd olunacaq.'),
    });
    if (ok) await leave().catch((e) => toast(e.message, 'error'));
    return;
  }
  openModal({
    title: 'Ödəniş və çıxış', subtitle, icon: 'logout', tone: 'warn', wide: true,
    body: `
      <form class="form">
        ${stayDetails(stay, 'çıxış edir.', 'Çıxışdan sonra otaq çirkli kimi qeyd olunacaq.')}
        <h4>Alınan ödəniş · qalıq ${money(stay.due)}${esc(debtParts(stay))}</h4>
        ${payFields(fromCents(stay.due))}
        <p class="pay-note" data-pay-note hidden></p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="button" class="btn danger-outline" data-debt>Borcla çıxış et</button>
          <button type="submit" class="btn primary">Ödə və çıxış et</button>
        </footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      wirePay(el, () => stay.due, 'borc qalacaq');
      handleForm(f, async (v) => {
        const pay = readPay(v);
        if (!(pay.cash + pay.pos + pay.transfer > 0)) throw new Error('Alınan məbləği yazın və ya "Borcla çıxış et" basın');
        await leave(pay);
        close();
      });
      el.querySelector('[data-debt]').addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try { await leave(); close(); } catch (err) { toast(err.message, 'error'); el.querySelector('[data-debt]').disabled = false; }
      });
    },
  });
}

/** Another room for the guest: a wrong room was picked, something is broken, or they simply want to change. */
export async function moveStay(row) {
  let map; let stay;
  try { [map, stay] = await Promise.all([get('/map'), get(`/stays/${row.id}`)]); } catch (e) { return toast(e.message, 'error'); }
  const free = freeRooms(map);
  if (!free.length) return toast('Boş otaq yoxdur', 'error');
  openModal({
    title: `Otağı dəyiş · ${stay.guest_name}`, subtitle: `İndi: otaq ${stay.room_number} · çıxış ${fmtStamp(stay.due_at)}`, icon: 'swap',
    body: `
      <form class="form">
        <div class="grid-2">
          <label class="field"><span>Yeni otaq *</span><select name="room_id" required data-room-picker><option value="">Otaq seçin</option>${roomOptions(free)}</select></label>
          <label class="field"><span>Qiymət</span>${moneyInput('price', fromCents(stay.price))}</label>
        </div>
        <p class="pay-note" data-diff hidden></p>
        <label class="check"><input type="checkbox" name="used" value="1" checked>
          <span>Otaq ${esc(stay.room_number)} istifadə olunub<em>Çirkli kimi qeyd olunacaq. Otaq səhvən seçilmişdisə, işarəni götürün.</em></span></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Otağı dəyiş</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const diff = el.querySelector('[data-diff]');
      let touched = false;
      const show = () => {
        const owed = (toCents(f.price.value) || 0) - stay.room_paid;
        diff.hidden = !owed;
        diff.textContent = owed > 0 ? `Ödənilib ${money(stay.room_paid)}, qalıq ${money(owed)} borc kimi görünəcək.`
          : `Ödənilib ${money(stay.room_paid)}, yeni qiymət ${money(-owed)} azdır.`;
      };
      f.room_id.addEventListener('change', () => {
        const r = free.find((x) => String(x.id) === f.room_id.value);
        // A dearer or cheaper room changes the price by the difference between the two rooms.
        if (r && !touched) f.price.value = fromCents(Math.max(0, stay.price + r.rate - stay.room_rate));
        show();
      });
      f.price.addEventListener('input', () => { touched = true; show(); });
      show();
      handleForm(f, async (v) => {
        const payload = { room_id: Number(v.room_id), price: cents(v.price, 'Qiymət'), unused: !v.used };
        const saved = await withForce((o) => post(`/stays/${stay.id}/move`, { ...payload, ...o }), 'Yenə də köçürülsün?', 'Yenə də köçür');
        if (!saved) return;
        close();
        toast(`${saved.guest_name}: otaq ${stay.room_number} → ${saved.room_number}`);
        changed();
      });
    },
  });
}

export async function voidStay(stay) {
  const ok = await confirmDialog('', {
    title: 'Girişi ləğv et', subtitle: `Səhv yazılmış giriş · Otaq ${stay.room_number ?? ''}`, icon: 'ban', danger: true, ok: 'Ləğv et', okIcon: 'ban', cancel: 'Geri',
    html: stayDetails(stay, '— bu giriş və onun bütün ödənişləri ləğv edilsin?', 'Tarixçədə qalacaq, amma növbənin hesablamalarına daxil olmayacaq.'),
  });
  if (!ok) return;
  try { await post(`/stays/${stay.id}/void`); toast('Giriş ləğv edildi'); changed(); } catch (e) { toast(e.message, 'error'); }
}

export async function editStay(row) {
  let stay;
  try { stay = await get(`/stays/${row.id}`); } catch (e) { return toast(e.message, 'error'); }
  openModal({
    title: `Düzəliş · ${stay.guest_name}`,
    body: `
      <form class="form">
        <label class="field"><span>Ad Soyad</span><input name="guest_name" value="${esc(stay.guest_name)}" required></label>
        <div class="grid-2">
          <div class="field"><span>Telefon</span>${phoneInput(stay.phone)}</div>
          <label class="field"><span>Nəfər</span><input name="persons" type="number" min="1" value="${stay.persons}"></label>
        </div>
        <div class="grid-2">
          <label class="field"><span>Vəsiqə / pasport №</span><input name="id_document" value="${esc(stay.guest?.id_document ?? '')}" ${stay.guest ? '' : 'disabled'}></label>
          <label class="field"><span>FİN</span><input name="fin" maxlength="7" value="${esc(stay.guest?.fin ?? '')}" ${stay.guest ? '' : 'disabled'}></label>
          <label class="field"><span>Qiymət</span>${moneyInput('price', fromCents(stay.price))}</label>
        </div>
        <label class="field"><span>Qeyd</span><input name="notes" value="${esc(stay.notes)}"></label>
        ${stay.guest ? fileField() : ''}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      const docs = wireFileField(el);
      handleForm(el.querySelector('form'), async (v) => {
        const saved = await withForce((o) => put(`/stays/${stay.id}`, { ...v, price: cents(v.price, 'Qiymət'), ...o }));
        if (!saved) return;
        await docs.upload(saved.guest_id, { stay_id: saved.id });
        close();
        toast('Yadda saxlanıldı');
        changed();
      });
    },
  });
}

// ------------------------------------------------------------------ one stay: everything written on it
const STAY_CHANGE = { price: 'qiymət', due_at: 'çıxış vaxtı', guest_name: 'ad', phone: 'telefon', persons: 'nəfər', notes: 'qeyd', room: 'otaq', id_document: 'vəsiqə №' };
const stayChangeValue = (field, v) => (v === '' ? '<span class="muted">boş</span>'
  : field === 'price' ? money(Number(v)) : field === 'due_at' ? fmtStamp(v) : esc(v));
const METHOD_NAME = { cash: 'nağd', card: 'POS', transfer: 'köçürmə' };
/**
 * Who the guest is (with their documents, and more can be added), and what they paid and ordered during a 12-hour stay: room payments and restaurant orders, each with the
 * time, method and who wrote it; voided entries stay visible (struck through) with who voided them.
 * While the guest is in the hotel, everything reception does with them starts here too.
 * Opened from the shift sheet and the room map (a click on the guest) and from the guest's history.
 */
export async function openStayDetails(stayId) {
  let s;
  try { s = await get(`/stays/${stayId}`); } catch (e) { return toast(e.message, 'error'); }
  const orders = s.transactions.filter((t) => t.category === 'Restoran' && !t.settles);
  const paid = s.transactions.filter((t) => t.category !== 'Restoran' || t.settles);
  const resOwed = Math.max(0, Math.min(s.due, s.res_due || 0));
  const what = (t) => (t.settles ? 'Restoran sifarişləri' : t.category === 'Restoran' ? (t.description && !t.plain ? t.description : 'Restoran') : t.description || t.category);
  const how = (t) => (t.type === 'charge' || t.on_account ? (t.voided ? '' : resOwed > 0 ? '<span class="neg">çıxışda ödəyəcək</span>' : '<span class="muted">sonradan ödənilib</span>') : METHOD_NAME[t.method] || esc(t.method));
  const row = (t) => `
    <tr class="${t.voided ? 'voided' : ''}">
      <td class="nowrap">${fmtShort(t.created_at.slice(0, 10))} ${timeOf(t.created_at)}</td>
      <td>${esc(what(t))}
        ${t.voided ? `<div class="muted small">ləğv edildi${t.voided_by ? ` · ${esc(personName(t.voided_by))}` : ''}${t.voided_at ? ` · ${timeOf(t.voided_at)}` : ''}</div>` : ''}</td>
      <td>${how(t)}</td>
      <td class="muted">${esc(t.created_by ? personName(t.created_by) : '')}</td>
      <td class="num strong">${money(t.amount)}</td>
      <td class="actions">${can('shift') && !t.voided && s.status !== 'void' ? `<button type="button" class="icon-btn" title="Ləğv et" data-void="${t.id}">${icon('close')}</button>` : ''}</td>
    </tr>`;
  const table = (list, emptyText) => (list.length
    ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Vaxt</th><th>Nə</th><th>Üsul</th><th>Kim yazıb</th><th class="num">Məbləğ</th><th></th></tr></thead>
        <tbody>${list.map(row).join('')}</tbody></table></div>`
    : `<p class="muted">${emptyText}</p>`);
  const g = s.guest;
  const desk = can('checkinout') && s.status !== 'void';
  const act = (name, ic, label, cls = '') => `<button type="button" class="btn small ${cls}" data-do="${name}">${icon(ic)} ${label}</button>`;
  const fact = (label, value) => `<div><dt>${label}</dt><dd>${value || '<span class="muted">yazılmayıb</span>'}</dd></div>`;
  openModal({
    title: `${s.guest_name} · otaq ${s.room_number}`, wide: true, icon: 'receipt',
    subtitle: `${fmtStamp(s.started_at)} → ${fmtStamp(s.ended_at || s.due_at)}${s.status === 'void' ? ' · ləğv edilib' : ''}`,
    body: `
      ${desk ? `<div class="btn-row stay-acts">
        ${s.offline ? '' : act('edit', 'user', 'Düzəliş')}
        ${s.status === 'in' ? (s.offline ? '' : act('move', 'swap', 'Otağı dəyiş')) + act('extend', 'clock', 'Uzat') : ''}
        ${s.due > 0 ? act('pay', 'cash', 'Ödə') : ''}
        ${s.status === 'in' ? act('out', 'logout', 'Çıxış') : ''}</div>` : ''}
      ${g ? `${g.blacklisted ? `<div class="alert warn">${icon('ban')}<div><strong>Qara siyahıdadır</strong><div>${esc(g.blacklist_reason)}</div></div></div>` : ''}
      <dl class="guest-facts">
        ${fact('Telefon', esc(s.phone))}
        ${fact('Vəsiqə / pasport №', esc(g.id_document))}
        ${fact('FİN', esc(g.fin))}
        ${fact('Nəfər', String(s.persons))}
        ${fact('Gəlişi', `${g.visits} dəfə${g.regular ? ' <span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}`)}
        ${g.notes ? fact('Xüsusi qeyd', esc(g.notes)) : ''}
      </dl>
      ${filesCard(g.files, { guestId: g.id })}` : ''}
      <div class="ctiles">
        <div class="ctile"><div class="ct-label">${icon('door')} Otaq</div><div class="ct-value">${money(s.room_paid)}</div><div class="ct-line">qiymət ${money(s.price)}${s.due > resOwed ? ` · borc ${money(s.due - resOwed)}` : ''}</div></div>
        <div class="ctile"><div class="ct-label">${icon('utensils')} Sifarişlər</div><div class="ct-value">${money(s.restaurant)}</div><div class="ct-line">${orders.filter((t) => !t.voided).length} sifariş${resOwed ? ` · borc ${money(resOwed)}` : ''}</div></div>
        <div class="ctile"><div class="ct-label">${icon('cash')} Ödənilib</div><div class="ct-value">${money(s.room_paid + s.restaurant_paid)}</div><div class="ct-line">${s.due > 0 ? `qalıb ${money(s.due)}` : `${s.persons} nəfər`}</div></div>
      </div>
      ${s.offline ? `<p class="hint">${icon('info')} İnternet olmadan yalnız ümumi məlumat görünür. Telefon, vəsiqə, düzəliş və ödənişlərin siyahısı internet qayıdanda açılacaq.</p>` : `
      <h4>${icon('utensils')} Sifarişlər</h4>
      ${table(orders, 'Bu qonaq heç nə sifariş etməyib.')}
      <h4>${icon('cash')} Ödənişlər</h4>
      ${table(paid, 'Ödəniş yazılmayıb.')}`}
      ${s.changes?.length ? `<h4>${icon('clock')} Dəyişikliklər</h4><ul class="change-list">${s.changes.map((c) => `
        <li><span class="muted">${fmtStamp(c.at)}</span> <strong>${esc(personName(c.by) || '—')}</strong>
          ${STAY_CHANGE[c.field] || esc(c.field)}: ${stayChangeValue(c.field, c.old_value)} → ${stayChangeValue(c.field, c.new_value)}</li>`).join('')}</ul>` : ''}
      ${s.notes ? `<p class="hint">${icon('info')} ${esc(s.notes)}</p>` : ''}
      <footer class="modal-foot">
        ${s.shift_id && !location.hash.startsWith('#/shift') ? `<a class="btn" href="#/shift/${s.shift_id}" data-close>Növbəyə bax</a>` : ''}
        <button type="button" class="btn primary" data-close>Bağla</button>
      </footer>`,
    onMount(el, close) {
      const actions = { edit: editStay, move: moveStay, extend: (x) => openStayExtend(x, x.room_rate), pay: openStayPayment, out: checkoutStay };
      el.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => { close(); actions[b.dataset.do](s); }));
      if (g) wireFilesCard(el, { guestId: g.id, link: { stay_id: s.id }, onChange: () => { close(); openStayDetails(s.id); } });
      // A wrong order or payment: voided here (the shift must still be open; the server checks).
      el.querySelectorAll('[data-void]').forEach((b) => b.addEventListener('click', async () => {
        const t = s.transactions.find((x) => x.id === Number(b.dataset.void));
        close();
        await voidTransaction(t);
      }));
    },
  });
}

// ------------------------------------------------------------------ expense, wage
export function openShiftExpense() {
  openModal({
    title: 'Xərc',
    body: `
      <form class="form">
        <div class="grid-2">
          <label class="field"><span>Kateqoriya</span><select name="category">${options(SHIFT_EXPENSE_CATEGORIES)}</select></label>
          <label class="field"><span>Məbləğ</span>${moneyInput('amount', '', 'autofocus')}</label>
        </div>
        <label class="field"><span>Nə üçün</span><input name="description" placeholder="məs. kələm, yumurta / taksi"></label>
        <label class="field"><span>Ödəmə üsulu</span><select name="method">${options(SHIFT_METHODS, 'cash')}</select></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Qeyd et</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const amount = cents(v.amount, 'Məbləğ');
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/shift/expense', { ...v, amount });
        close();
        toast(`Xərc: ${money(amount)} qeyd edildi`);
        changed();
      }, { name: 'expense', title: 'Xərc', main: 'amount' });
    },
  });
}

export async function openWage() {
  let staff = [];
  try { staff = (await get('/staff')).filter((s) => s.active); } catch (e) { return toast(e.message, 'error'); }
  openModal({
    title: 'Əmək haqqı',
    body: `
      <form class="form">
        <label class="field"><span>Kimə</span><select name="staff_id">
          ${staff.map((s) => `<option value="${s.id}">${esc(s.name)}${s.role ? ` · ${esc(s.role)}` : ''}</option>`).join('')}
          <option value="">Başqa (adı yazın)</option>
        </select></label>
        <label class="field" data-other ${staff.length ? 'hidden' : ''}><span>Ad</span><input name="name"></label>
        <label class="field"><span>Məbləğ · nağd, kassadan</span>${moneyInput('amount', staff[0] ? fromCents(staff[0].daily_wage) : '')}</label>
        <label class="field"><span>Qeyd</span><input name="description" placeholder="məs. gündüz / gecə, avans"></label>
        ${staff.length ? '' : '<p class="hint">İşçi siyahısını Ayarlar → İşçilər bölməsində doldurmaq olar.</p>'}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Qeyd et</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const other = el.querySelector('[data-other]');
      f.staff_id.addEventListener('change', () => {
        const s = staff.find((x) => String(x.id) === f.staff_id.value);
        other.hidden = !!s;
        if (s) f.amount.value = fromCents(s.daily_wage);
      });
      handleForm(f, async (v) => {
        const amount = cents(v.amount, 'Məbləğ');
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/shift/wage', { ...v, amount, method: 'cash', staff_id: v.staff_id ? Number(v.staff_id) : null });
        close();
        toast(`Əmək haqqı: ${money(amount)} qeyd edildi`);
        changed();
      });
    },
  });
}

/** Cash handed to the owner (or change put into the drawer): the takings stay as they are, the drawer changes. */
export function openCashMove() {
  openModal({
    title: 'Kassadan pul verildi', icon: 'cash',
    body: `
      <form class="form">
        <div class="seg small" data-kind><button type="button" class="on" data-k="out">Rəhbərə verildi</button><button type="button" data-k="in">Kassaya qoyuldu</button></div>
        <label class="field"><span>Nağd məbləğ *</span>${moneyInput('amount', '', 'autofocus required')}</label>
        <label class="field"><span data-who>Kimə verildi *</span><input name="note" maxlength="200" required placeholder="məs. Rəhbər, gün sonu"></label>
        <p class="hint">Xərc sayılmır: gəlir olduğu kimi qalır, yalnız kassadakı nağd dəyişir.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Qeyd et</button></footer>
      </form>`,
    onMount(el, close) {
      let kind = 'out';
      el.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
        kind = b.dataset.k;
        el.querySelectorAll('[data-k]').forEach((x) => x.classList.toggle('on', x === b));
        el.querySelector('[data-who]').textContent = kind === 'out' ? 'Kimə verildi *' : 'Kim qoydu *';
      }));
      handleForm(el.querySelector('form'), async (v) => {
        const amount = cents(v.amount, 'Məbləğ');
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/shift/cash-move', { kind, amount, note: v.note });
        close();
        toast(`${kind === 'out' ? 'Kassadan verildi' : 'Kassaya qoyuldu'}: ${money(amount)}`);
        changed();
      });
    },
  });
}

/** A drawer counted wrong, put right by finance after the shift was closed. */
export function openCountFix(shift) {
  openModal({
    title: `Növbə #${shift.id}: sayılan nağdı düzəlt`, icon: 'cash',
    body: `
      <form class="form">
        <label class="field"><span>Düzgün sayılan nağd *</span>${moneyInput('counted_cash', fromCents(shift.counted_cash), 'autofocus required')}</label>
        <label class="field"><span>Səbəb *</span><input name="reason" maxlength="200" required placeholder="məs. rəqəm səhv yığılıb"></label>
        <p class="hint">Köhnə rəqəm, kim və niyə dəyişdiyi növbənin səhifəsində qalacaq.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Düzəlt</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        await post(`/shifts/${shift.id}/count`, { counted_cash: cents(v.counted_cash, 'Sayılan nağd'), reason: v.reason });
        close();
        toast('Düzəldildi');
        changed();
      });
    },
  });
}

/** Guests who left owing something: "Ödə" takes it when they come back. */
export const debtList = (list, canTake) => `<ul class="list">${list.map((x) => `
  <li><span class="room-chip st-past">${esc(x.room_number)}</span><div class="grow"><button type="button" class="link-name" data-debt="${x.id}">${esc(x.guest_name)}</button>
    <div class="meta">çıxıb: ${fmtStamp(x.ended_at)}${x.ended_by ? ` · ${esc(personName(x.ended_by))}` : ''}</div></div>
    <strong class="num neg">${money(x.due)}</strong>${canTake ? `<button class="btn small" data-debt-pay="${x.id}">Ödə</button>` : ''}</li>`).join('')}</ul>`;
export function wireDebts(el, list) {
  el.querySelectorAll('[data-debt]').forEach((b) => b.addEventListener('click', () => openStayDetails(Number(b.dataset.debt))));
  el.querySelectorAll('[data-debt-pay]').forEach((b) => b.addEventListener('click', () => openStayPayment(list.find((x) => x.id === Number(b.dataset.debtPay)))));
}

// ------------------------------------------------------------------ open / close the shift
/** After taking over: did the drawer match what the previous shift counted? */
function handoverResult(title, diff, extra = '') {
  openModal({
    title,
    body: `
      ${extra}
      <dl class="bill">
        <dt class="strong">Təhvil</dt>
        <dd class="strong ${diff < 0 ? 'neg' : diff > 0 ? 'pos' : ''}">${diff == null ? '—' : diff === 0 ? 'düz gəlir ✓'
          : diff < 0 ? `${money(-diff)} az (əvvəlki növbənin saydığından)` : `${money(diff)} artıq`}</dd>
      </dl>
      ${diff ? '<p class="hint">Fərq növbə hesabatında "Təhvil fərqi" kimi görünəcək.</p>' : ''}
      <footer class="modal-foot"><button type="button" class="btn primary" data-close>Davam et</button></footer>`,
  });
}

/**
 * Taking over the drawer after the previous shift closed: the incoming person counts the cash. With blind
 * count the amount handed over is not shown first (suggested = null).
 */
export function openShiftDialog(suggested = 0, previous = null) {
  const blind = suggested == null;
  openModal({
    title: 'Növbəni təhvil al',
    body: `
      <form class="form">
        ${previous ? `<p class="hint">Təhvil verən: <strong>${esc(previous.closed_by || '—')}</strong> · ${fmtStamp(previous.closed_at)}</p>` : ''}
        <label class="field"><span>Kassadakı nağd pulu sayın</span>${moneyInput('opening_cash', blind ? '' : fromCents(suggested), 'autofocus')}</label>
        <p class="hint">${blind ? 'Pulu sayıb yazın — əvvəlki növbənin saydığı ilə sonra müqayisə olunacaq.' : 'Əvvəlki növbədən təhvil alınan nağdı sayıb yazın.'}</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Təhvil al və növbəni aç</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (!String(v.opening_cash).trim()) throw new Error('Kassadakı nağd pulu sayıb yazın');
        const res = await post('/shift/open', { opening_cash: cents(v.opening_cash, 'Nağd') });
        close();
        changed();
        if (res.summary.handover_diff == null) toast('Növbə açıldı');
        else handoverResult('Növbə açıldı', res.summary.handover_diff);
      });
    },
  });
}

/** The other person left without closing: count the drawer, which closes their shift and opens yours. */
export function takeoverDialog(shift) {
  openModal({
    title: 'Növbəni təhvil al',
    body: `
      <form class="form">
        <p class="hint">Növbə hələ <strong>${esc(shift.opened_by || 'naməlum işçi')}</strong>-dədir (${fmtStamp(shift.opened_at)}-dan).
          Kassanı sayın: onun növbəsi bu məbləğlə bağlanacaq, sizinki eyni məbləğlə açılacaq.</p>
        <label class="field"><span>Kassadakı nağd pul</span>${moneyInput('counted_cash', '', 'autofocus')}</label>
        <label class="field"><span>Qeyd</span><textarea name="notes" rows="2" placeholder="məs. Hikmət gedəndə növbəni bağlamadı"></textarea></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Təhvil al</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (!String(v.counted_cash).trim()) throw new Error('Kassadakı nağd pulu sayıb yazın');
        const c = cents(v.counted_cash, 'Sayılan nağd');
        if (!(await confirmDialog(`Sayılan nağd: ${money(c)}. ${shift.opened_by || 'Əvvəlki'} növbəsi bağlanıb sizinki açılsın?`, { title: 'Növbəni təhvil al', icon: 'swap', ok: 'Təhvil al', okIcon: 'swap' }))) return;
        const res = await post('/shift/takeover', { counted_cash: c, notes: v.notes });
        close();
        changed();
        toast(`Növbə #${res.shift.id} sizindir`);
      });
    },
  });
}

export function closeShiftDialog(summary) {
  // The drawer is counted against what the server has: everything written must be there first.
  if (net.down) return showAlert('Növbəni bağlamaq üçün internet lazımdır');
  if (outbox().mine.length) return showAlert('Əvvəlcə gözləyən yazılar bazaya düşməlidir. Aşağıdakı zolaqda "Bax" düyməsinə basın');
  const blind = summary.expected_cash == null;
  openModal({
    title: 'Növbəni bağla',
    body: `
      <form class="form">
        ${blind ? `
        <p class="lead">Kassadakı nağd pulu sayın və yazın.</p>
        <p class="hint">Kor sayım: kassada nə qədər olmalı olduğu sayımdan sonra göstəriləcək.</p>
        <dl class="bill">
          <dt>POS terminal (çekə baxın)</dt><dd>${money(summary.in_by.card - summary.out_by.card)}</dd>
          ${summary.in_by.transfer || summary.out_by.transfer ? `<dt>Köçürmə</dt><dd>${money(summary.in_by.transfer - summary.out_by.transfer)}</dd>` : ''}
        </dl>` : `
        <dl class="bill">
          <dt>Açılışda kassada</dt><dd>${money(summary.opening_cash)}</dd>
          <dt>Nağd mədaxil</dt><dd>+ ${money(summary.in_by.cash)}</dd>
          <dt>Nağd məxaric</dt><dd>− ${money(summary.out_by.cash)}</dd>
          ${summary.taken_out ? `<dt>Rəhbərə verilib</dt><dd>− ${money(summary.taken_out)}</dd>` : ''}${summary.put_in ? `<dt>Kassaya qoyulub</dt><dd>+ ${money(summary.put_in)}</dd>` : ''}
          <dt class="strong">Kassada olmalıdır</dt><dd class="strong">${money(summary.expected_cash)}</dd>
          <dt>POS terminal</dt><dd>${money(summary.in_by.card - summary.out_by.card)}</dd>
          ${summary.in_by.transfer || summary.out_by.transfer ? `<dt>Köçürmə</dt><dd>${money(summary.in_by.transfer - summary.out_by.transfer)}</dd>` : ''}
        </dl>`}
        <label class="field"><span>Sayılan nağd pul</span>${moneyInput('counted_cash', blind ? '' : fromCents(summary.expected_cash), 'autofocus')}</label>
        <p class="hint" data-diff></p>
        <label class="field"><span>Təhvil qeydi — növbəti növbə görəcək</span><textarea name="notes" rows="3"
          placeholder="məs. 204-ün kondisioneri xarabdır; 105-dəki qonaq 2 saat uzadacaq; kassanı Aynurə təhvil verdim"></textarea></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Növbəni bağla</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const diff = el.querySelector('[data-diff]');
      const show = () => {
        if (blind) return;
        const c = toCents(f.counted_cash.value);
        if (isNaN(c)) { diff.textContent = ''; return; }
        const d = c - summary.expected_cash;
        diff.innerHTML = d === 0 ? 'Kassa düz gəlir ✓' : d < 0 ? `<span class="neg">Kəsir: ${money(-d)}</span>` : `<span class="pos">Artıq: ${money(d)}</span>`;
      };
      f.counted_cash.addEventListener('input', show);
      show();
      handleForm(f, async (v) => {
        if (!String(v.counted_cash).trim()) throw new Error('Kassadakı nağd pulu sayıb yazın');
        const counted = cents(v.counted_cash, 'Sayılan nağd');
        if (blind && !(await confirmDialog(`Sayılan nağd: ${money(counted)}. Növbə bağlansın? Sonra dəyişmək olmaz.`, { title: 'Növbəni bağla', icon: 'lock', tone: 'warn', ok: 'Bağla', okIcon: 'lock' }))) return;
        const send = (force) => post('/shift/close', { counted_cash: counted, notes: v.notes, ...(force ? { force } : {}) });
        let res;
        try { res = await send(false); } catch (e) {
          if (e.code !== 'open_checks') throw e;
          if (!(await confirmDialog(`${e.message} Pulu alınıbsa, əvvəlcə "Restoran" bölməsində bağlayın. Qalsa, növbəti növbəyə keçəcək.`, { title: 'Açıq restoran hesabı var', icon: 'utensils', tone: 'warn', ok: 'Yenə də bağla', cancel: 'Geri' }))) return;
          res = await send(true);
        }
        close();
        changed();
        const s = res.summary;
        const d = s.difference;
        openModal({
          title: `Növbə #${res.shift.id} bağlandı`,
          body: `
            <dl class="bill">
              <dt>Kassada olmalı idi</dt><dd>${money(s.expected_cash)}</dd>
              <dt>Sayılan</dt><dd>${money(s.counted_cash)}</dd>
              <dt class="strong">${d === 0 ? 'Fərq' : d < 0 ? 'Kəsir' : 'Artıq'}</dt>
              <dd class="strong ${d < 0 ? 'neg' : d > 0 ? 'pos' : ''}">${d === 0 ? 'düz gəlir ✓' : money(Math.abs(d))}</dd>
            </dl>
            <footer class="modal-foot"><button type="button" class="btn primary" data-close>Bağla</button></footer>`,
        });
      });
    },
  });
}

