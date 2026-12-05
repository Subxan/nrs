// Shared dialogs used across pages. After any change they fire "data-changed" so the current page re-renders.
import { get, post, put } from './api.js';
import {
  esc, money, toCents, fromCents, today, addDays, nightsBetween, isDate, nightsText, fmtDate,
  openModal, confirmDialog, handleForm, toast, options,
  METHODS, TX_LABEL, CHARGE_CATEGORIES, EXPENSE_CATEGORIES, INCOME_CATEGORIES, settings, can,
} from './ui.js';

export const changed = () => window.dispatchEvent(new Event('data-changed'));

const moneyInput = (name, value = '', extra = '') =>
  `<div class="money-input"><input name="${name}" inputmode="decimal" autocomplete="off" value="${esc(value)}" ${extra}><span>${esc(settings.currency)}</span></div>`;

// ------------------------------------------------------------------ reservation form
export function openReservationForm({ reservation = null, room_id = null, check_in = null, check_out = null } = {}) {
  const r = reservation || {};
  const editing = !!reservation;
  const ci = r.check_in || check_in || today();
  const co = r.check_out || check_out || addDays(ci, 1);
  const arrived = r.status === 'checked_in';
  const closed = ['checked_out', 'cancelled', 'no_show'].includes(r.status);

  openModal({
    title: editing ? `Rezervasiya #${r.id} — düzəliş` : 'Yeni rezervasiya',
    wide: true,
    body: `
      <form class="form" novalidate>
        <div class="grid-2">
          <label class="field span-2"><span>Ad Soyad *</span><input name="guest_name" required value="${esc(r.guest_name)}" autocomplete="off"></label>
          <label class="field"><span>Telefon</span><input name="phone" value="${esc(r.phone)}" autocomplete="off"></label>
          <label class="field"><span>Şəxsiyyət vəsiqəsi / pasport №</span><input name="id_document" value="${esc(r.id_document)}" autocomplete="off"></label>
          <label class="field"><span>E-poçt</span><input name="email" type="email" value="${esc(r.email)}" autocomplete="off"></label>
          <div class="grid-2 tight">
            <label class="field"><span>Böyüklər</span><input name="adults" type="number" min="1" value="${r.adults ?? 1}"></label>
            <label class="field"><span>Uşaqlar</span><input name="children" type="number" min="0" value="${r.children ?? 0}"></label>
          </div>
        </div>
        <fieldset class="stay" ${closed ? 'disabled' : ''}>
          <div class="grid-3">
            <label class="field"><span>Giriş tarixi</span><input name="check_in" type="date" value="${ci}" ${arrived ? 'readonly' : ''}></label>
            <label class="field"><span>Çıxış tarixi</span><input name="check_out" type="date" value="${co}"></label>
            <div class="field"><span>Müddət</span><div class="static" data-nights></div></div>
          </div>
          <div class="grid-3">
            <label class="field span-2"><span>Otaq</span><select name="room_id" required><option>Yüklənir…</option></select></label>
            <label class="field"><span>Gecəlik qiymət</span>${moneyInput('rate', r.rate != null ? fromCents(r.rate) : '')}</label>
          </div>
          <div class="room-warning" hidden></div>
        </fieldset>
        ${closed ? '<p class="hint">Bu rezervasiya bağlanıb — yalnız qonaq məlumatlarını və qeydləri dəyişmək olar.</p>' : ''}
        <div class="grid-2">
          ${editing || !can('folio') ? '' : `
            <label class="field"><span>Alınan beh (istəyə görə)</span>${moneyInput('deposit', '', 'placeholder="0,00"')}</label>
            <label class="field"><span>Beh ödəmə üsulu</span><select name="deposit_method">${options(METHODS, 'cash')}</select></label>`}
          <label class="field span-2"><span>Qeydlər</span><textarea name="notes" rows="2">${esc(r.notes)}</textarea></label>
        </div>
        <div class="total-line"><span>Təxmini otaq məbləği</span><strong data-total>—</strong></div>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">${editing ? 'Dəyişiklikləri saxla' : 'Rezervasiya yarat'}</button>
        </footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const sel = f.room_id;
      const warn = el.querySelector('.room-warning');
      let rooms = [];
      let rateTouched = editing;
      let wanted = r.room_id || room_id;

      f.rate.addEventListener('input', () => { rateTouched = true; updateTotal(); });

      function updateTotal() {
        const n = isDate(f.check_in.value) && isDate(f.check_out.value) ? nightsBetween(f.check_in.value, f.check_out.value) : 0;
        el.querySelector('[data-nights]').textContent = n > 0 ? nightsText(n) : '—';
        const rate = toCents(f.rate.value);
        el.querySelector('[data-total]').textContent = n > 0 && !isNaN(rate) ? money(n * rate) : '—';
      }

      function onRoomChange() {
        const room = rooms.find((x) => String(x.id) === sel.value);
        wanted = room?.id;
        if (room && !rateTouched) f.rate.value = fromCents(room.rate);
        warn.hidden = true;
        if (room?.housekeeping === 'out_of_order') {
          warn.textContent = `Otaq ${room.number} hazırda xidmətdən kənardır.`;
          warn.hidden = false;
        }
        updateTotal();
      }
      sel.addEventListener('change', onRoomChange);

      async function loadRooms() {
        updateTotal();
        const a = f.check_in.value;
        const b = f.check_out.value;
        if (!isDate(a) || !isDate(b) || b <= a) {
          sel.innerHTML = '<option value="">Əvvəlcə düzgün tarix seçin</option>';
          return;
        }
        try {
          rooms = await get(`/availability?check_in=${a}&check_out=${b}${editing ? `&exclude=${r.id}` : ''}`);
        } catch (e) { sel.innerHTML = `<option value="">${esc(e.message)}</option>`; return; }
        const free = rooms.filter((x) => x.available).length;
        let html = `<option value="">Otaq seçin — ${free} boş</option>`;
        for (const floor of [...new Set(rooms.map((x) => x.floor))]) {
          html += `<optgroup label="Mərtəbə ${floor}">`;
          for (const x of rooms.filter((y) => y.floor === floor)) {
            const why = x.available ? '' : ` — tutulub: ${x.conflict.guest_name}`;
            const ooo = x.housekeeping === 'out_of_order' ? ' (xidmətdən kənar)' : '';
            html += `<option value="${x.id}" ${x.available ? '' : 'disabled'} ${x.id === wanted ? 'selected' : ''}>
              ${esc(x.number)} · ${esc(x.type)} · ${x.capacity} nəf. · ${money(x.rate)}${ooo}${esc(why)}</option>`;
          }
          html += '</optgroup>';
        }
        sel.innerHTML = html;
        const current = rooms.find((x) => x.id === wanted);
        if (wanted && current && !current.available) {
          warn.textContent = `Otaq ${current.number} bu tarixlərdə boş deyil. Başqa otaq və ya tarix seçin.`;
          warn.hidden = false;
        } else {
          onRoomChange();
        }
      }
      f.check_in.addEventListener('change', () => {
        if (isDate(f.check_in.value) && (!isDate(f.check_out.value) || f.check_out.value <= f.check_in.value)) {
          f.check_out.value = addDays(f.check_in.value, 1);
        }
        loadRooms();
      });
      f.check_out.addEventListener('change', loadRooms);
      loadRooms();

      handleForm(f, async (v) => {
        const rate = toCents(v.rate);
        const deposit = toCents(v.deposit);
        if (isNaN(rate)) throw new Error('Qiymət rəqəm olmalıdır, məsələn 60 və ya 59,50');
        if (isNaN(deposit)) throw new Error('Beh rəqəm olmalıdır, məsələn 20 və ya 19,50');
        const payload = {
          guest_name: v.guest_name, phone: v.phone, email: v.email, id_document: v.id_document,
          adults: v.adults, children: v.children, notes: v.notes,
        };
        if (!closed) Object.assign(payload, { check_in: f.check_in.value, check_out: v.check_out, room_id: v.room_id, rate });
        if (!editing) Object.assign(payload, { deposit, deposit_method: v.deposit_method });
        const saved = editing ? await put(`/reservations/${r.id}`, payload) : await post('/reservations', payload);
        close();
        toast(editing ? 'Rezervasiya yeniləndi' : `Rezervasiya #${saved.id} yaradıldı — otaq ${saved.room_number}`);
        changed();
        if (!editing) location.hash = `#/reservations/${saved.id}`;
      });
    },
  });
}

// ------------------------------------------------------------------ check-in
export async function checkIn(r) {
  const ok = await confirmDialog(
    `${r.guest_name} — otaq ${r.room_number}, giriş edilsin? (${nightsText(r.nights)}, çıxış ${fmtDate(r.check_out)})`,
    { title: 'Giriş', ok: 'Giriş et' });
  if (!ok) return;
  try {
    await post(`/reservations/${r.id}/checkin`);
  } catch (e) {
    if (e.code !== 'room_dirty') return toast(e.message, 'error');
    const force = await confirmDialog(`${e.message} Qonaq yenə də yerləşdirilsin?`, { title: 'Otaq təmizlənməyib', ok: 'Yenə də giriş et' });
    if (!force) return;
    try { await post(`/reservations/${r.id}/checkin`, { force: true }); } catch (e2) { return toast(e2.message, 'error'); }
  }
  toast(`${r.guest_name} yerləşdirildi — otaq ${r.room_number}`);
  changed();
}

// ------------------------------------------------------------------ check-out
export async function openCheckout(r) {
  let p;
  try { p = await get(`/reservations/${r.id}/checkout`); } catch (e) { return toast(e.message, 'error'); }
  const dateNote = p.check_out !== p.planned_check_out
    ? `<p class="hint">Planlaşdırılan çıxış: ${fmtDate(p.planned_check_out)} — hesab faktiki qalma müddətinə görə düzəldilib.</p>` : '';
  openModal({
    title: `Çıxış · Otaq ${r.room_number}`,
    body: `
      <form class="form">
        <p class="lead">${esc(r.guest_name)} · ${fmtDate(r.check_in)} → ${fmtDate(p.check_out)}</p>
        ${dateNote}
        <dl class="bill">
          <dt>Otaq (${nightsText(p.nights)} × ${money(r.rate)})</dt><dd>${money(p.room_charge)}</dd>
          ${p.extras ? `<dt>Əlavə xidmətlər</dt><dd>${money(p.extras)}</dd>` : ''}
          <dt>İndiyədək ödənilib</dt><dd>− ${money(p.paid)}</dd>
          <dt class="strong">${p.balance >= 0 ? 'Ödənilməli məbləğ' : 'Qonağın artıq ödənişi'}</dt><dd class="strong ${p.balance > 0 ? 'neg' : ''}">${money(Math.abs(p.balance))}</dd>
        </dl>
        ${p.balance > 0 ? `
          <div class="grid-2">
            <label class="field"><span>İndi alınan ödəniş</span>${moneyInput('amount', fromCents(p.balance))}</label>
            <label class="field"><span>Ödəmə üsulu</span><select name="method">${options(METHODS, 'cash')}</select></label>
          </div>` : ''}
        ${p.balance < 0 ? '<p class="hint">Qonaq artıq ödəyib. Çıxışdan sonra rezervasiya səhifəsində geri qaytarmanı qeyd edin.</p>' : ''}
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">${p.balance > 0 ? 'Ödənişi al və çıxış et' : 'Çıxış et'}</button>
        </footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const amount = toCents(v.amount);
        if (isNaN(amount)) throw new Error('Ödəniş rəqəm olmalıdır');
        const body = amount > 0 ? { payment: { amount, method: v.method } } : {};
        try {
          await post(`/reservations/${r.id}/checkout`, body);
        } catch (e) {
          if (e.code !== 'balance_due') throw e;
          const force = await confirmDialog(`${e.message} Yenə də çıxış edilsin və borc açıq qalsın?`,
            { title: 'Ödənilməmiş borc', ok: 'Borcla çıxış et', danger: true });
          if (!force) return;
          await post(`/reservations/${r.id}/checkout`, { ...body, force: true });
        }
        close();
        toast(`${r.guest_name} çıxış etdi — otaq ${r.room_number} çirkli kimi qeyd olundu`);
        changed();
      });
    },
  });
}

// ------------------------------------------------------------------ cancel / no-show
export async function cancelReservation(r, kind = 'cancel') {
  const label = kind === 'cancel' ? 'Ləğv et' : 'Gəlmədi kimi qeyd et';
  const extra = r.paid > 0 ? ` ${money(r.paid)} ödənilib — rezervasiya səhifəsində geri qaytara və ya saxlaya bilərsiniz.` : '';
  const ok = await confirmDialog(`${label}: ${r.guest_name}, otaq ${r.room_number}, ${fmtDate(r.check_in)}?${extra}`,
    { title: label, ok: label, danger: true });
  if (!ok) return;
  try {
    await post(`/reservations/${r.id}/${kind}`);
    toast(kind === 'cancel' ? 'Rezervasiya ləğv edildi' : 'Gəlmədi kimi qeyd edildi');
    changed();
  } catch (e) { toast(e.message, 'error'); }
}

// ------------------------------------------------------------------ folio entries (charge / payment / refund)
export function openFolioEntry(r, type) {
  const titles = { charge: 'Hesaba əlavə et', payment: 'Ödəniş qəbul et', refund: 'Qonağa pul qaytar' };
  const suggested = type === 'payment' && r.due > 0 ? fromCents(r.due)
    : type === 'refund' && r.due < 0 ? fromCents(-r.due) : '';
  openModal({
    title: `${titles[type]} · ${r.guest_name}`,
    body: `
      <form class="form">
        <div class="grid-2">
          ${type === 'charge'
            ? `<label class="field"><span>Kateqoriya</span><select name="category">${options(CHARGE_CATEGORIES)}</select></label>`
            : `<label class="field"><span>Ödəmə üsulu</span><select name="method">${options(METHODS, 'cash')}</select></label>`}
          <label class="field"><span>Məbləğ</span>${moneyInput('amount', suggested, 'autofocus')}</label>
          <label class="field span-2"><span>Təsvir</span><input name="description" placeholder="${type === 'charge' ? 'məs. 2 × şam yeməyi' : 'istəyə görə'}"></label>
          <label class="field"><span>Tarix</span><input type="date" name="date" value="${today()}"></label>
        </div>
        <p class="hint">Cari balans: <strong>${money(r.due)}</strong> ${r.due > 0 ? '— qonağın borcu' : r.due < 0 ? '— qonağın artıq ödənişi' : ''}</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">${titles[type]}</button>
        </footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const amount = toCents(v.amount);
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/transactions', { ...v, amount, type, reservation_id: r.id });
        close();
        toast(`${TX_LABEL[type]}: ${money(amount)} qeyd edildi`);
        changed();
      });
    },
  });
}

// ------------------------------------------------------------------ hotel income / expense
export function openCashEntry(type) {
  const cats = type === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
  openModal({
    title: type === 'expense' ? 'Xərc qeyd et' : 'Digər gəlir qeyd et',
    body: `
      <form class="form">
        <div class="grid-2">
          <label class="field"><span>Kateqoriya</span><select name="category">${options(cats)}</select></label>
          <label class="field"><span>Məbləğ</span>${moneyInput('amount', '', 'autofocus')}</label>
          <label class="field span-2"><span>Təsvir</span><input name="description" placeholder="${type === 'expense' ? 'məs. Noyabr ayı elektrik' : 'məs. Restoran satışı'}"></label>
          <label class="field"><span>${type === 'expense' ? 'Ödəmə üsulu' : 'Alınma üsulu'}</span><select name="method">${options(METHODS, 'cash')}</select></label>
          <label class="field"><span>Tarix</span><input type="date" name="date" value="${today()}"></label>
        </div>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">Yadda saxla</button>
        </footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const amount = toCents(v.amount);
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/transactions', { ...v, amount, type });
        close();
        toast(`${type === 'expense' ? 'Xərc' : 'Gəlir'}: ${money(amount)} qeyd edildi`);
        changed();
      });
    },
  });
}

export async function voidTransaction(t) {
  const ok = await confirmDialog(`Bu əməliyyat (${TX_LABEL[t.type]}, ${money(t.amount)}) ləğv edilsin? Tarixçədə qalacaq, amma hesablamalara daxil olmayacaq.`,
    { title: 'Əməliyyatı ləğv et', ok: 'Ləğv et', danger: true });
  if (!ok) return;
  try { await post(`/transactions/${t.id}/void`); toast('Əməliyyat ləğv edildi'); changed(); } catch (e) { toast(e.message, 'error'); }
}

export async function setHousekeeping(roomId, status) {
  try { await post(`/rooms/${roomId}/housekeeping`, { status }); changed(); } catch (e) { toast(e.message, 'error'); }
}
