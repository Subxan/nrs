import { get } from '../api.js';
import {
  esc, money, fmtDate, fmtStamp, nightsText, statusBadge, empty, settings, today, TX_LABEL, METHODS, can,
} from '../ui.js';
import {
  openReservationForm, checkIn, openCheckout, cancelReservation, openFolioEntry, voidTransaction,
} from '../actions.js';

export async function reservationDetail(el, ctx) {
  const r = await get(`/reservations/${ctx.params[0]}`);
  if (!ctx.isCurrent()) return;
  const t = today();
  const live = r.transactions.filter((x) => !x.voided);
  const voided = r.transactions.filter((x) => x.voided);

  const desk = can('checkinout');
  const edit = can('reservations.edit');
  const folio = can('folio');
  const actions = {
    booked: `
      ${desk && r.check_in <= t ? '<button class="btn primary" data-a="checkin">Giriş et</button>' : ''}
      ${edit ? '<button class="btn" data-a="edit">Düzəliş et</button>' : ''}
      ${folio ? '<button class="btn" data-a="payment">Beh qəbul et</button>' : ''}
      ${edit ? `<button class="btn ghost danger-text" data-a="noshow">Gəlmədi</button>
      <button class="btn ghost danger-text" data-a="cancel">Ləğv et</button>` : ''}`,
    checked_in: `
      ${desk ? '<button class="btn primary" data-a="checkout">Çıxış et</button>' : ''}
      ${edit ? '<button class="btn" data-a="edit">Düzəliş / uzat / köçür</button>' : ''}`,
  }[r.status] ?? (edit ? '<button class="btn" data-a="edit">Qonaq məlumatlarını dəyiş</button>' : '');

  const sign = (x) => (x.type === 'payment' ? '−' : '');
  const row = (x) => `
    <tr class="${x.voided ? 'voided' : ''}">
      <td>${fmtDate(x.date)}</td>
      <td>${esc(x.description || x.category)}${x.description && x.category && !x.is_room_charge ? ` <span class="muted">· ${esc(x.category)}</span>` : ''}</td>
      <td><span class="tx tx-${x.type}">${TX_LABEL[x.type]}</span>${x.method ? ` <span class="muted">${METHODS[x.method] || x.method}</span>` : ''}</td>
      <td class="num">${sign(x)}${money(x.amount)}</td>
      <td class="actions noprint">${folio && !x.voided && !x.is_room_charge ? `<button class="icon-btn" title="Ləğv et" data-void="${x.id}">×</button>` : ''}</td>
    </tr>`;

  el.innerHTML = `
    <div class="page">
      <a href="#/reservations" class="back noprint">← Rezervasiyalar</a>
      <header class="page-head">
        <div>
          <h1>${esc(r.guest_name)} ${statusBadge(r.status)}</h1>
          <p class="sub">Rezervasiya #${r.id} · Otaq ${esc(r.room_number)} · ${fmtDate(r.check_in)} → ${fmtDate(r.check_out)}</p>
        </div>
        <div class="btn-row noprint">${actions}</div>
      </header>

      <div class="cols-3">
        <section class="card">
          <header class="card-head"><h2>Qalma məlumatı</h2></header>
          <dl class="kv">
            <dt>Otaq</dt><dd>${esc(r.room_number)} <span class="muted">· ${esc(r.room_type)}, mərtəbə ${r.room_floor}</span></dd>
            <dt>Giriş</dt><dd>${fmtDate(r.check_in)}${r.checked_in_at ? ` <span class="muted">gəldi ${fmtStamp(r.checked_in_at)}</span>` : ''}</dd>
            <dt>Çıxış</dt><dd>${fmtDate(r.check_out)}${r.checked_out_at ? ` <span class="muted">getdi ${fmtStamp(r.checked_out_at)}</span>` : ''}</dd>
            <dt>Müddət</dt><dd>${nightsText(r.nights)}</dd>
            <dt>Qonaqlar</dt><dd>${r.adults} böyük${r.children ? `, ${r.children} uşaq` : ''}</dd>
            <dt>Qiymət</dt><dd>gecəsi ${money(r.rate)}</dd>
          </dl>
        </section>
        <section class="card">
          <header class="card-head"><h2>Qonaq</h2></header>
          <dl class="kv">
            <dt>Telefon</dt><dd>${r.phone ? `<a href="tel:${esc(r.phone)}">${esc(r.phone)}</a>` : '<span class="muted">—</span>'}</dd>
            <dt>E-poçt</dt><dd>${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : '<span class="muted">—</span>'}</dd>
            <dt>Şəxsiyyət / pasport</dt><dd>${esc(r.id_document) || '<span class="muted">—</span>'}</dd>
            <dt>Bron tarixi</dt><dd>${esc(r.created_at.slice(0, 16))}</dd>
          </dl>
          ${r.notes ? `<p class="notes">${esc(r.notes)}</p>` : ''}
        </section>
        <section class="card balance-card ${r.due > 0 ? 'owes' : r.due < 0 ? 'credit' : 'settled'}">
          <header class="card-head"><h2>Balans</h2></header>
          <div class="big">${money(Math.abs(r.due))}</div>
          <p class="sub">${r.due > 0 ? 'qonağın borcu' : r.due < 0 ? 'artıq ödəniş — qonağa qaytarılmalıdır' : 'tam ödənilib'}</p>
          <dl class="kv small">
            <dt>${r.status === 'booked' ? 'Gözlənilən cəmi' : 'Hesablanıb'}</dt><dd>${money(r.total)}</dd>
            <dt>Ödənilib</dt><dd>${money(r.paid)}</dd>
          </dl>
        </section>
      </div>

      <section class="card folio">
        <header class="card-head"><h2>Hesab</h2><span class="spacer"></span>
          <div class="btn-row noprint">
            ${folio ? `<button class="btn small" data-a="charge">+ Hesablama</button>
            <button class="btn small" data-a="payment">+ Ödəniş</button>
            ${r.due < 0 || r.paid > 0 ? '<button class="btn small" data-a="refund">Geri qaytar</button>' : ''}` : ''}
            <button class="btn small ghost" data-a="print">Çap et</button>
          </div>
        </header>
        <div class="print-only print-head"><h2>${esc(settings.hotel_name)}</h2><p>Rezervasiya #${r.id} üzrə hesab-faktura</p></div>
        ${r.status === 'booked' ? `<p class="hint">Otaq haqqı (${nightsText(r.nights)} × ${money(r.rate)} = ${money(r.nights * r.rate)}) girişdə avtomatik hesaba yazılır.</p>` : ''}
        ${live.length ? `
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Tarix</th><th>Təsvir</th><th>Növ</th><th class="num">Məbləğ</th><th></th></tr></thead>
            <tbody>${live.map(row).join('')}</tbody>
            <tfoot>
              <tr><td colspan="3">Hesablanıb</td><td class="num">${money(r.charges)}</td><td></td></tr>
              <tr><td colspan="3">Ödənilib (qaytarmalar çıxılmaqla)</td><td class="num">−${money(r.paid)}</td><td></td></tr>
              <tr class="total"><td colspan="3">Balans</td><td class="num">${money(r.charges - r.paid)}</td><td></td></tr>
            </tfoot>
          </table></div>` : empty('Hələ hesablama və ya ödəniş yoxdur')}
        ${voided.length ? `<details class="noprint"><summary>${voided.length} ləğv edilmiş</summary>
          <table class="table"><tbody>${voided.map(row).join('')}</tbody></table></details>` : ''}
      </section>
    </div>`;

  const handlers = {
    edit: () => openReservationForm({ reservation: r }),
    checkin: () => checkIn(r),
    checkout: () => openCheckout(r),
    cancel: () => cancelReservation(r, 'cancel'),
    noshow: () => cancelReservation(r, 'no-show'),
    charge: () => openFolioEntry(r, 'charge'),
    payment: () => openFolioEntry(r, 'payment'),
    refund: () => openFolioEntry(r, 'refund'),
    print: () => window.print(),
  };
  el.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => handlers[b.dataset.a]()));
  el.querySelectorAll('[data-void]').forEach((b) => b.addEventListener('click', () =>
    voidTransaction(r.transactions.find((x) => x.id === Number(b.dataset.void)))));
}
