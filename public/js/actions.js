// Shared dialogs used across pages. After any change they fire "data-changed" so the current page re-renders.
import { get, post, put } from './api.js';
import {
  esc, money, toCents, fromCents, today, addDays, nightsBetween, isDate, nightsText, fmtDate,
  openModal, confirmDialog, confirmDetails, handleForm, toast, options,
  SHIFT_METHODS, TX_LABEL, CHARGE_CATEGORIES, EXPENSE_CATEGORIES, INCOME_CATEGORIES, can, moneyInput, SOURCES, settings,
} from './ui.js';

import { attachGuestPicker, confirmBlacklisted } from './guestPicker.js';
import { icon } from './icons.js';
import { phoneInput } from './phoneField.js';
import { fileField, wireFileField } from './idFiles.js';

export const changed = () => window.dispatchEvent(new Event('data-changed'));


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
          <label class="field"><span>Ad Soyad *</span><input name="guest_name" required value="${esc(r.guest_name)}" autocomplete="off"></label>
          <label class="field"><span>Mənbə</span><select name="source"><option value="">— seçin —</option>${options(SOURCES, r.source || (editing ? '' : 'Birbaşa'))}</select></label>
          <div class="field"><span>Telefon</span>${phoneInput(r.phone)}</div>
          <label class="field"><span>Şəxsiyyət vəsiqəsi / pasport №</span><input name="id_document" value="${esc(r.id_document)}" autocomplete="off"></label>
          <label class="field"><span>FİN</span><input name="fin" maxlength="7" value="${esc(r.fin)}" autocomplete="off"></label>
          <label class="field"><span>E-poçt</span><input name="email" type="email" value="${esc(r.email)}" autocomplete="off"></label>
          <div class="grid-2 tight span-2">
            <label class="field"><span>Böyüklər</span><input name="adults" type="number" min="1" value="${r.adults ?? 1}"></label>
            <label class="field"><span>Uşaqlar</span><input name="children" type="number" min="0" value="${r.children ?? 0}"></label>
          </div>
        </div>
        <fieldset class="stay" ${closed ? 'disabled' : ''}>
          <div class="grid-3">
            <label class="field"><span>Giriş tarixi *</span><input name="check_in" type="date" required value="${ci}" ${arrived ? 'readonly' : ''}></label>
            <label class="field"><span>Çıxış tarixi *</span><input name="check_out" type="date" required value="${co}"></label>
            <div class="field"><span>Müddət</span><div><span class="pill" data-nights></span></div></div>
          </div>
          <div class="grid-3">
            <label class="field span-2"><span>Otaq *</span><select name="room_id" required data-room-picker><option value="">Yüklənir…</option></select></label>
            <label class="field"><span>Gecəlik qiymət</span>${moneyInput('rate', r.rate != null ? fromCents(r.rate) : '')}</label>
          </div>
          <div class="room-warning" hidden></div>
        </fieldset>
        ${closed ? '<p class="hint">Bu rezervasiya bağlanıb — yalnız qonaq məlumatlarını və qeydləri dəyişmək olar.</p>' : ''}
        <div class="grid-2">
          ${editing || !can('folio') ? '' : `
            <label class="field"><span>Alınan beh (istəyə görə)</span>${moneyInput('deposit', '', 'placeholder="0,00"')}</label>
            <label class="field"><span>Beh ödəmə üsulu</span><select name="deposit_method" disabled>${options(SHIFT_METHODS, 'cash')}</select></label>`}
          <label class="field span-2"><span>Qeydlər</span><textarea name="notes" rows="2">${esc(r.notes)}</textarea></label>
          ${fileField()}
        </div>
        <div class="total-line"><span>Təxmini otaq məbləği</span><strong data-total>—</strong></div>
        <div class="total-split" data-split hidden><span>Beh <strong data-dep></strong></span><span>Qalıq <strong data-rest></strong></span></div>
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
        const total = n > 0 && !isNaN(rate) ? n * rate : null;
        el.querySelector('[data-total]').textContent = total != null ? money(total) : '—';
        // With a deposit: total / deposit / still to pay, so reception doesn't have to work it out.
        const dep = f.deposit ? toCents(f.deposit.value) : 0;
        const hasDep = f.deposit && dep > 0 && !isNaN(dep);
        if (f.deposit_method) f.deposit_method.disabled = !hasDep;
        el.querySelector('[data-split]').hidden = !(hasDep && total != null);
        if (hasDep && total != null) {
          el.querySelector('[data-dep]').textContent = money(dep);
          el.querySelector('[data-rest]').textContent = money(total - dep);
        }
      }
      f.deposit?.addEventListener('input', updateTotal);

      // Returning guests: name, phone or document → suggestions; picking one fills the form and shows the signals.
      const picker = attachGuestPicker(f);
      const docs = wireFileField(el);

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
          guest_name: v.guest_name, phone: v.phone, email: v.email, id_document: v.id_document, fin: v.fin,
          adults: v.adults, children: v.children, notes: v.notes, source: v.source, guest_id: picker.guestId,
        };
        if (!closed) {
          if (!isDate(f.check_in.value) || !isDate(f.check_out.value)) throw new Error('Giriş və çıxış tarixini gg.aa.iiii şəklində yazın');
          if (!v.room_id) throw new Error('Otaq seçin');
          Object.assign(payload, { check_in: f.check_in.value, check_out: f.check_out.value, room_id: Number(v.room_id), rate });
        }
        if (!editing) Object.assign(payload, { deposit, deposit_method: f.deposit_method?.value });
        let saved;
        while (!saved) {
          try { saved = editing ? await put(`/reservations/${r.id}`, payload) : await post('/reservations', payload); } catch (e) {
            const answer = e.code === 'like_blacklisted' ? 'not_same_person' : 'force_blacklist';
            if (payload[answer] || !(await confirmBlacklisted(e))) { if (payload[answer]) throw e; return false; }
            payload[answer] = true;
          }
        }
        await docs.upload(saved.guest_id, { reservation_id: saved.id });
        close();
        if (saved.queued) {
          toast(`Rezervasiya bu kompüterdə saxlandı — otaq ${saved.room_number}. İnternet qayıdanda bazaya düşəcək`);
          changed();
          return;
        }
        toast(editing ? 'Rezervasiya yeniləndi' : `Rezervasiya #${saved.id} yaradıldı — otaq ${saved.room_number}`);
        changed();
        if (!editing) location.hash = `#/reservations/${saved.id}`;
      }, editing ? null : { name: 'reservation', title: 'Yeni rezervasiya', main: 'guest_name' });
    },
  });
}

// ------------------------------------------------------------------ confirmations about a reservation
/** "23 — 24 dekabr 2026", "30 dekabr 2026 — 2 yanvar 2027" */
function rangeText(a, b) {
  const [fa, fb] = [fmtDate(a), fmtDate(b)];
  if (a.slice(0, 7) === b.slice(0, 7)) return `${Number(a.slice(8))} — ${fb}`;
  return `${fa} — ${fb}`;
}
const payBadge = (r) => (r.total > 0 && r.paid >= r.total ? ['Ödənilib', 'good']
  : r.paid > 0 ? [`Qismən · ${money(r.paid)}`, 'warn'] : ['Ödənilməyib', 'bad']);
function reservationDetails(r, { question, note }) {
  const people = `${r.adults} böyük${r.children ? ` · ${r.children} uşaq` : ''}`;
  return confirmDetails({
    strong: r.guest_name, question,
    who: { name: r.guest_name, badge: r.regular ? ['Daimi müştəri', 'good'] : ['Qonaq', 'info'], line: `Rezervasiya #${r.id} · ${people}${r.phone ? ` · ${r.phone}` : ''}` },
    tiles: [
      { icon: 'door', label: 'Otaq', value: `${r.room_number}${r.room_type ? ` — ${r.room_type}` : ''}`, line: r.room_floor ? `${r.room_floor}. mərtəbə` : '' },
      { icon: 'calendar', label: 'Tarix', value: rangeText(r.check_in, r.check_out), badge: [nightsText(r.nights), 'good'] },
      { icon: 'card', label: 'Ödəniş', value: money(r.total), badge: payBadge(r) },
    ],
    note,
  });
}

// ------------------------------------------------------------------ check-in
export async function checkIn(r) {
  const ok = await confirmDialog('', {
    title: 'Girişi təsdiqlə', subtitle: `Qonaq girişi (check-in) · Otaq ${r.room_number}`, icon: 'login', tone: 'good',
    html: reservationDetails(r, {
      question: 'üçün otaq girişini təsdiqləyirsiniz?',
      note: r.due > 0 ? `Qonağın ${money(r.due)} ödənilməmiş məbləği var — girişdən sonra rezervasiya səhifəsində ödənişi alın.`
        : 'Giriş edildikdən sonra otaq "Oteldədir" kimi görünəcək.',
    }),
    ok: 'Giriş et', okIcon: 'login',
  });
  if (!ok) return;
  const extra = {};
  try {
    await post(`/reservations/${r.id}/checkin`);
  } catch (e0) {
    let e = e0;
    if (e.code === 'blacklisted') {
      try { if (!(await confirmBlacklisted(e))) return; } catch { return toast(e.message, 'error'); }
      extra.force_blacklist = true;
      try { await post(`/reservations/${r.id}/checkin`, extra); e = null; } catch (e1) { e = e1; }
    }
    if (e) {
    if (e.code !== 'room_dirty') return toast(e.message, 'error');
    const choice = await dirtyRoomChoice(r, e.message);
    if (choice === 'wait') {
      try { await post(`/reservations/${r.id}/waiting`); } catch (e3) { return toast(e3.message, 'error'); }
      toast(`Təmizliyə xəbər verildi — otaq ${r.room_number} hazır olanda bildiriş gələcək`);
      return changed();
    }
    if (choice !== 'force') return;
    try { await post(`/reservations/${r.id}/checkin`, { ...extra, force: true }); } catch (e2) { return toast(e2.message, 'error'); }
    }
  }
  toast(`${r.guest_name} yerləşdirildi — otaq ${r.room_number}`);
  changed();
}

/** The guest is here but the room is dirty: wait for housekeeping (they are told), check in anyway, or cancel. */
function dirtyRoomChoice(r, message) {
  return new Promise((resolve) => {
    let result = null;
    openModal({
      title: 'Otaq təmizlənməyib', subtitle: `Otaq ${r.room_number} · ${r.guest_name}`, icon: 'broom', tone: 'warn',
      body: `<p class="confirm-text">${esc(message)} Qonaq otaq təmizlənənə qədər gözləyə bilər: təmizlik xidmətinə "qonaq gözləyir"
          bildirişi gedir, otaq hazır olanda sizə xəbər gəlir.</p>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="button" class="btn" data-choice="force">${icon('login')}Yenə də giriş et</button>
          <button type="button" class="btn primary" data-choice="wait" autofocus>${icon('clock')}Qonaq gözləsin</button>
        </footer>`,
      onMount(el, close) {
        el.querySelectorAll('[data-choice]').forEach((b) => b.addEventListener('click', () => { result = b.dataset.choice; close(); }));
      },
      onClose: () => resolve(result),
    });
  });
}

// ------------------------------------------------------------------ check-out
// A guest who stayed past the planned date may now overlap the next booking for the room.
function clashHtml(list, roomNumber) {
  if (!list?.length) return '';
  return `<div class="alert warn">${icon('alert')}<div><strong>Növbəti bronla üst-üstə düşür</strong>
    ${list.map((c) => `<div><a href="#/reservations/${c.id}">${esc(c.guest_name)}</a> · ${fmtDate(c.check_in)} → ${fmtDate(c.check_out)}</div>`).join('')}
    <div class="muted">Qonaq planlaşdırılandan gec çıxır. Həmin bronu başqa otağa köçürün və ya tarixini dəyişin (otaq ${esc(roomNumber)}).</div></div></div>`;
}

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
        ${clashHtml(p.clashes, r.room_number)}
        <dl class="bill">
          <dt>Otaq (${nightsText(p.nights)} × ${money(r.rate)})</dt><dd>${money(p.room_charge)}</dd>
          ${p.extras ? `<dt>Əlavə xidmətlər</dt><dd>${money(p.extras)}</dd>` : ''}
          <dt>İndiyədək ödənilib</dt><dd>− ${money(p.paid)}</dd>
          <dt class="strong">${p.balance >= 0 ? 'Ödənilməli məbləğ' : 'Qonağın artıq ödənişi'}</dt><dd class="strong ${p.balance > 0 ? 'neg' : ''}">${money(Math.abs(p.balance))}</dd>
        </dl>
        ${p.balance > 0 ? `
          <div class="grid-2">
            <label class="field"><span>İndi alınan ödəniş</span>${moneyInput('amount', fromCents(p.balance))}</label>
            <label class="field"><span>Ödəmə üsulu</span><select name="method">${options(SHIFT_METHODS, 'cash')}</select></label>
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
        let done;
        try {
          done = await post(`/reservations/${r.id}/checkout`, body);
        } catch (e) {
          if (e.code !== 'balance_due') throw e;
          const force = await confirmDialog(`${e.message} Yenə də çıxış edilsin və borc açıq qalsın?`,
            { title: 'Ödənilməmiş borc', subtitle: `${r.guest_name} · Otaq ${r.room_number}`, icon: 'wallet', ok: 'Borcla çıxış et', okIcon: 'logout', danger: true });
          if (!force) return;
          done = await post(`/reservations/${r.id}/checkout`, { ...body, force: true });
        }
        close();
        toast(`${r.guest_name} çıxış etdi — otaq ${r.room_number} çirkli kimi qeyd olundu`);
        if (done?.clashes?.length) toast(`Diqqət: otaq ${r.room_number} üçün ${done.clashes.map((c) => c.guest_name).join(', ')} bronu üst-üstə düşür — tarixini və ya otağını dəyişin.`, 'error');
        changed();
      });
    },
  });
}

// ------------------------------------------------------------------ cancel / no-show
export async function cancelReservation(r, kind = 'cancel') {
  const cancel = kind === 'cancel';
  const money_ = r.paid > 0 ? ` ${money(r.paid)} ödənilib — rezervasiya səhifəsində geri qaytara və ya saxlaya bilərsiniz.` : '';
  const ok = await confirmDialog('', {
    title: cancel ? 'Rezervasiyanı ləğv et' : 'Gəlmədi kimi qeyd et',
    subtitle: `${cancel ? 'Ləğv' : 'Gəlməyən qonaq (no-show)'} · Otaq ${r.room_number}`,
    icon: cancel ? 'ban' : 'userx', danger: true,
    html: reservationDetails(r, {
      question: cancel ? 'üçün rezervasiya ləğv edilsin?' : 'gəlmədi kimi qeyd edilsin?',
      note: `Otaq bu tarixlər üçün yenidən satışa açılacaq.${money_}`,
    }),
    ok: cancel ? 'Ləğv et' : 'Gəlmədi', okIcon: cancel ? 'ban' : 'userx', cancel: 'Geri',
  });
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
            : `<label class="field"><span>Ödəmə üsulu</span><select name="method">${options(SHIFT_METHODS, 'cash')}</select></label>`}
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
/**
 * "Uzat" for a guest in the hotel: by the hour (the default — stays on past the check-out time, 10 ₼ an hour
 * on the bill) or, as an option, by whole nights. Only the stay length changes; the rest is in "Düzəliş".
 */
export function openReservationExtend(r) {
  const checkoutTime = settings.checkout_time || '12:00';
  const base = r.late_until || `${r.check_out} ${checkoutTime}`;
  const perHour = Number(settings.hour_rate) > 0 ? Number(settings.hour_rate) : Math.ceil(r.rate / 12 / 50) * 50;
  openModal({
    title: `Uzat · ${r.guest_name}`,
    body: `
      <form class="form">
        <p class="hint">Otaq ${esc(r.room_number)} · indiki çıxış <strong>${fmtDate(base.slice(0, 10))} ${base.slice(11)}</strong></p>
        <div class="seg small" data-mode>
          <button type="button" class="on" data-m="hours">Saatla</button>
          <button type="button" data-m="nights">Gecə ilə</button>
        </div>
        <div class="field" data-pane="hours"><span>Neçə saat?</span>
          <div class="hour-chips">
            ${[1, 2, 3].map((h) => `<button type="button" class="hchip" data-h="${h}">+${h} saat</button>`).join('')}
            <label class="hchip-input"><input name="hours" type="number" min="1" max="72" placeholder="başqa" aria-label="Saat"><span>saat</span></label>
          </div>
        </div>
        <div class="field" data-pane="nights" hidden><span>Neçə gecə?</span>
          <div class="hour-chips">
            ${[1, 2, 3].map((n) => `<button type="button" class="hchip" data-n="${n}">+${nightsText(n)}</button>`).join('')}
            <label class="hchip-input"><span>və ya çıxış</span><input type="date" name="check_out" value=""></label>
          </div>
        </div>
        <div class="extend-result" data-result>Nə qədər uzadılacağını seçin</div>
        <label class="field"><span>Əlavə məbləğ</span>${moneyInput('price', '')}</label>
        <div class="grid-2">
          <label class="field"><span>İndi alınan ödəniş (istəyə görə)</span>${moneyInput('amount', '')}</label>
          <label class="field"><span>Ödəmə üsulu</span><select name="method">${options(SHIFT_METHODS, 'cash')}</select></label>
        </div>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Uzat</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const result = el.querySelector('[data-result]');
      let mode = 'hours';
      let hours = 0;
      let to = '';
      const reset = () => {
        hours = 0; to = '';
        el.querySelectorAll('.hchip').forEach((c) => c.classList.remove('on'));
        f.hours.value = ''; f.check_out.value = ''; f.price.value = ''; f.amount.value = '';
        result.textContent = 'Nə qədər uzadılacağını seçin';
      };
      const setPrice = (cents) => { f.price.value = fromCents(cents); f.amount.value = fromCents(cents); };
      el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => {
        mode = b.dataset.m;
        el.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('on', x === b));
        el.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== mode; });
        f.price.readOnly = mode === 'nights'; // nights are charged at the booking's nightly rate
        reset();
      }));

      const setHours = (h, chip) => {
        hours = h;
        el.querySelectorAll('[data-h]').forEach((c) => c.classList.toggle('on', chip && Number(c.dataset.h) === h));
        if (chip) f.hours.value = '';
        if (!(h > 0)) { result.textContent = 'Neçə saat?'; return; }
        const d = new Date(base.replace(' ', 'T'));
        d.setHours(d.getHours() + h);
        const p = (n) => String(n).padStart(2, '0');
        const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
        result.innerHTML = `Yeni çıxış: <strong>${fmtDate(day)} ${p(d.getHours())}:${p(d.getMinutes())}</strong> · +${h} saat × ${money(perHour)}`;
        setPrice(h * perHour);
      };
      el.querySelectorAll('[data-h]').forEach((c) => c.addEventListener('click', () => setHours(Number(c.dataset.h), true)));
      f.hours.addEventListener('input', () => setHours(Math.min(72, Number(f.hours.value) || 0), false));

      const setNights = (date, chip) => {
        const n = isDate(date) ? nightsBetween(r.check_out, date) : 0;
        el.querySelectorAll('[data-n]').forEach((c) => c.classList.toggle('on', chip && Number(c.dataset.n) === n));
        if (n < 1) { to = ''; result.textContent = date ? 'Yeni çıxış indikindən sonra olmalıdır' : 'Neçə gecə?'; return; }
        to = date;
        result.innerHTML = `Yeni çıxış: <strong>${fmtDate(date)}</strong> · +${nightsText(n)} × ${money(r.rate)}`;
        setPrice(n * r.rate);
      };
      el.querySelectorAll('[data-n]').forEach((c) => c.addEventListener('click', () => {
        const d = addDays(r.check_out, Number(c.dataset.n));
        f.check_out.value = d;
        setNights(d, true);
      }));
      f.check_out.addEventListener('change', () => setNights(f.check_out.value, false));

      handleForm(f, async (v) => {
        const price = toCents(v.price);
        if (Number.isNaN(price)) throw new Error('Məbləği düzgün yazın');
        const paid = String(v.amount ?? '').trim() ? toCents(v.amount) : 0;
        if (Number.isNaN(paid)) throw new Error('Ödəniş məbləğini düzgün yazın');
        let msg;
        const payment = paid > 0 ? { amount: paid, method: v.method } : undefined; // in the same request: both are written or neither
        if (mode === 'hours') {
          if (!(hours >= 1)) throw new Error('Neçə saat uzadılacağını seçin');
          const res = await post(`/reservations/${r.id}/extend-hours`, { hours, price, payment });
          msg = `${hours} saat uzadıldı — çıxış ${fmtDate(res.late_until.slice(0, 10))} ${res.late_until.slice(11)}`;
        } else {
          if (!to) throw new Error('Neçə gecə uzadılacağını seçin');
          await put(`/reservations/${r.id}`, { check_out: to, payment });
          msg = `Uzadıldı — çıxış ${fmtDate(to)}`;
        }
        close();
        toast(msg);
        changed();
      });
    },
  });
}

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
          <label class="field"><span>${type === 'expense' ? 'Ödəmə üsulu' : 'Alınma üsulu'}</span><select name="method">${options(SHIFT_METHODS, 'cash')}</select></label>
          <label class="field"><span>Tarix</span><input type="date" name="date" value="${today()}" max="${today()}"></label>
        </div>
        <label class="check"><input type="checkbox" name="from_drawer"><span>${type === 'expense' ? 'Pul resepşnin kassasından götürülüb' : 'Pul resepşnin kassasına qoyulub'}
          <em>İşarə qoymasanız, açıq növbənin kassasına toxunmur</em></span></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot">
          <button type="button" class="btn" data-close>İmtina</button>
          <button type="submit" class="btn primary">Yadda saxla</button>
        </footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      f.date.addEventListener('change', () => { f.from_drawer.disabled = f.date.value !== today(); if (f.from_drawer.disabled) f.from_drawer.checked = false; });
      handleForm(f, async (v) => {
        const amount = toCents(v.amount);
        if (!(amount > 0)) throw new Error('Sıfırdan böyük məbləğ daxil edin');
        await post('/transactions', { ...v, amount, type, from_drawer: f.from_drawer.checked });
        close();
        toast(`${type === 'expense' ? 'Xərc' : 'Gəlir'}: ${money(amount)} qeyd edildi`);
        changed();
      });
    },
  });
}

export async function voidTransaction(t) {
  const ok = await confirmDialog('', {
    title: 'Əməliyyatı ləğv et', subtitle: `${TX_LABEL[t.type]} · ${money(t.amount)}`, icon: 'receipt', danger: true, okIcon: 'ban', ok: 'Ləğv et', cancel: 'Geri',
    html: confirmDetails({ question: 'Bu əməliyyat ləğv edilsin?', tiles: [
      { icon: 'receipt', label: 'Növ', value: TX_LABEL[t.type], line: t.category || '' },
      { icon: 'cash', label: 'Məbləğ', value: money(t.amount), line: t.description || '' },
    ], note: 'Tarixçədə qalacaq, amma hesablamalara daxil olmayacaq.' }) });
  if (!ok) return;
  try { await post(`/transactions/${t.id}/void`); toast('Əməliyyat ləğv edildi'); changed(); } catch (e) { toast(e.message, 'error'); }
}

export async function setHousekeeping(roomId, status) {
  try { await post(`/rooms/${roomId}/housekeeping`, { status }); changed(); return true; } catch (e) { toast(e.message, 'error'); return false; }
}
