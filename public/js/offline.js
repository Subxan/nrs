// Without internet: the bar at the bottom of the screen, the window with the entries waiting to be sent, and
// the last known rooms (shown for pages that can't work offline). The data itself: outbox.js.
import { net, checkNet } from './net.js';
import { esc, money, can, session, settings, fmtStamp, fmtShort, openModal, confirmDialog, options, personName } from './ui.js';
import { minutesUntil, leftText } from './views/shift.js';
import { outbox, isSending, flush, retry, removeItem, dependents, lastRooms, availability } from './outbox.js';
import { icon } from './icons.js';

const clock = (at) => {
  const d = new Date(at);
  const t = d.toTimeString().slice(0, 5);
  return d.toDateString() === new Date().toDateString() ? t : `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')} ${t}`;
};

// ------------------------------------------------------------------ the bar
let bar;
export function drawBar() {
  const { mine, failed, others } = outbox();
  const signedIn = !document.body.classList.contains('logged-out');
  const n = mine.length - failed.length;
  const see = '<button type="button" class="btn small" data-b="see">Bax</button>';
  let html = ''; let tone = '';
  if (net.down) {
    tone = 'down';
    html = `${icon('alert')}<span><strong>İnternet yoxdur.</strong> ${!signedIn || !lastRooms() ? 'Qayıdan kimi proqram özü davam edəcək.'
      : n ? `${n} yazı kompüterdə gözləyir, internet qayıdanda özü bazaya düşəcək.` : 'Növbədə yazmağa davam edin: qayıdanda özü bazaya düşəcək.'}</span>
      ${signedIn && mine.length ? see : ''}<button type="button" class="btn small" data-b="check">Yoxla</button>`;
  } else if (signedIn && failed.length) {
    html = `${icon('alert')}<span><strong>${failed.length} yazı bazaya düşmədi.</strong> Səbəbinə baxıb qərar verin.</span>${see}`;
  } else if (signedIn && n) {
    html = `${icon('clock')}<span>${isSending() ? `${n} yazı bazaya göndərilir…` : `${n} yazı göndərilməyi gözləyir.`}</span>${see}`;
  } else if (net.slow > 0) {
    html = `${icon('clock')}<span><strong>İnternet zəifdir.</strong> Cavab gözlənilir…</span>`;
  } else if (signedIn && others.length && can('checkinout')) {
    html = `${icon('info')}<span>Bu kompüterdə ${esc(others.map((x) => personName(x) || 'başqa işçi').join(', '))} tərəfindən yazılan, hələ göndərilməmiş yazılar var. Göndərmək üçün həmin işçi daxil olmalıdır.</span>`;
  }
  document.body.classList.toggle('net-bar-on', !!html);
  if (!html) { bar?.remove(); bar = null; return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    document.body.append(bar);
    bar.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-b]');
      if (b?.dataset.b === 'see') openOutbox();
      if (b?.dataset.b === 'check') { b.disabled = true; await checkNet(); b.disabled = false; }
    });
  }
  bar.className = `net-bar noprint ${tone}`;
  if (bar.dataset.html !== html) { bar.dataset.html = html; bar.innerHTML = html; }
}
window.addEventListener('net-change', drawBar);
window.addEventListener('outbox-change', drawBar);

// ------------------------------------------------------------------ the waiting entries
function describe(i) {
  const paid = (i.body.cash || 0) + (i.body.pos || 0) + (i.body.transfer || 0);
  const about = i.label ? ` · ${i.label}` : '';
  if (i.path === '/reservations') return ['Rezervasiya', `${i.body.guest_name} · otaq ${i.room.number} · ${fmtShort(i.body.check_in)} – ${fmtShort(i.body.check_out)}`, i.body.deposit ? `beh ${money(i.body.deposit)}` : ''];
  if (i.path === '/stays') return ['Giriş', `${i.body.guest_name} · otaq ${i.room.number}`, paid ? `ödəniş ${money(paid)}` : `borc ${money(i.body.price)}`];
  if (i.path.endsWith('/pay')) return ['Ödəniş', about.slice(3), money(paid)];
  if (i.path.endsWith('/extend')) return ['Uzatma', `${i.body.hours} saat${about}`, paid ? `ödəniş ${money(paid)}` : `qiymət ${money(i.body.price)}`];
  if (i.path.endsWith('/checkout')) return ['Çıxış', about.slice(3), paid ? `ödəniş ${money(paid)}` : ''];
  if (i.path.endsWith('/restaurant')) return ['Restoran', `${i.body.description || ''}${about}`.replace(/^ · /, ''), `${i.body.on_account ? 'borc ' : ''}${money(i.body.amount)}`];
  if (i.path === '/pos/checks') return ['Restoran hesabı', i.body.label || '', i.body.close ? `bağlanıb ${money(i.body.close.total)}` : i.body.cancel !== undefined ? 'ləğv edilib' : 'sifariş'];
  if (i.path.endsWith('/wage')) return ['Əmək haqqı', i.label || i.body.name || '', money(i.body.amount)];
  return ['Xərc', i.body.description || i.body.category || '', money(i.body.amount)];
}

export function openOutbox() {
  openModal({
    title: 'Gözləyən yazılar', icon: 'clock', wide: true,
    subtitle: 'Hələ yalnız bu kompüterdədir. İnternet olanda yazıldığı vaxtla bazaya düşür.',
    body: '<div data-list></div><footer class="modal-foot"><button type="button" class="btn primary" data-close>Bağla</button></footer>',
    onMount(el, close) {
      const list = el.querySelector('[data-list]');
      const draw = () => {
        if (!el.isConnected) { window.removeEventListener('outbox-change', draw); return; }
        const { mine } = outbox();
        if (!mine.length) { close(); return; }
        const free = (lastRooms()?.rooms || []).filter((r) => !r.occupant && r.housekeeping !== 'out_of_order');
        list.innerHTML = `<ul class="list outbox">${mine.map((i) => {
          const [what, who, sum] = describe(i);
          const choice = i.path === '/reservations' ? (availability(i.body.check_in, i.body.check_out) || []).filter((r) => r.available && r.id !== i.body.room_id) : free;
          return `<li data-key="${i.key}" class="${i.error ? 'bad' : ''}">
            <div class="grow"><div class="name">${what}${who ? ` · ${esc(who)}` : ''}</div>
              <div class="meta">${fmtStamp(i.at)}${sum ? ` · ${sum}` : ''}</div>
              ${i.error ? `<div class="neg small">${esc(i.error)}</div>
              <div class="btn-row">
                ${['/stays', '/reservations'].includes(i.path) && i.code !== 'old_shift' && i.code !== 'blacklisted' && choice.length ? `<select data-room aria-label="Başqa otaq">${options(choice.map((r) => [r.id, r]).reduce((o, [id, r]) => ({ ...o, [id]: `Otaq ${r.number}` }), {}))}</select>
                  <button type="button" class="btn small primary" data-x="room">Bu otağa yaz</button>` : ''}
                ${i.code === 'old_shift' ? '<button type="button" class="btn small primary" data-x="now">İndiki növbəyə yaz</button>'
                  : '<button type="button" class="btn small" data-x="again">Yenidən göndər</button>'}</div>` : ''}</div>
            <button type="button" class="icon-btn" data-x="del" title="Sil" aria-label="Sil">${icon('trash')}</button></li>`;
        }).join('')}</ul>`;
      };
      window.addEventListener('outbox-change', draw);
      list.addEventListener('click', async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (!x) return;
        const li = e.target.closest('[data-key]');
        const { key } = li.dataset;
        const item = outbox().mine.find((i) => i.key === key);
        if (!item) return;
        if (x === 'del') {
          const more = dependents(item);
          const [what, who, sum] = describe(item);
          const ok = await confirmDialog(`${what} · ${who}${sum ? ` · ${sum}` : ''} silinsin? Bazaya düşməyəcək.${more ? ` Bu qonağa sonra yazılan ${more} yazı da silinəcək.` : ''}`,
            { title: 'Yazını sil', ok: 'Sil', danger: true, icon: 'trash' });
          if (!ok) return;
          removeItem(key);
          window.dispatchEvent(new Event('data-changed'));
          return;
        }
        const roomId = Number(li.querySelector('[data-room]')?.value);
        await retry(key, (i) => {
          if (x === 'room') { i.body.room_id = roomId; i.room.number = free(roomId)?.number ?? i.room.number; }
          // The guest came when they came, but the money goes to the shift that is open now.
          if (x === 'now') { i.now = true; if (i.path === '/stays') i.body.started_at ||= i.at; }
        });
      });
      const free = (id) => lastRooms()?.rooms.find((r) => r.id === id);
      draw();
    },
  });
}

/** Closing the shift or signing out with entries still waiting. */
export const waitingCount = () => outbox().mine.length;

// ------------------------------------------------------------------ the page shown instead of a page that can't load
export function offlinePage(el) {
  const s = lastRooms();
  if (!s) {
    el.innerHTML = `<div class="page"><section class="card narrow"><h2>İnternet yoxdur</h2>
      <p class="hint">Bağlantı qayıdan kimi proqram özü açılacaq. Uzun çəksə, iş telefonunun internetini kompüterə qoşun.</p></section></div>`;
    return;
  }
  const taken = s.rooms.filter((r) => r.occupant);
  const free = s.rooms.filter((r) => !r.occupant);
  const group = (label, list) => (list.length ? `<p class="off-rooms"><span>${label}</span>${list.map((r) =>
    `<b>${esc(r.number)}${r.state === 'arriving' ? `<em> · bu gün gəlir${r.booking?.guest_name ? `: ${esc(r.booking.guest_name)}` : ''}</em>` : ''}</b>`).join('')}</p>` : '');
  const row = (r) => {
    const o = r.occupant;
    const m = o.due_at ? minutesUntil(o.due_at) : null;
    return `<tr><td><strong>${esc(r.number)}</strong></td><td>${esc(o.guest_name || 'Qonaq')}</td>
      <td>${o.due_at ? fmtStamp(o.due_at) : fmtShort(o.check_out)}</td>
      <td class="${m !== null && m <= 0 ? 'neg' : ''}">${m === null ? 'rezervasiya' : leftText(m)}</td>
      <td class="num">${o.due > 0 ? `<strong class="neg">${money(o.due)}</strong>` : o.due === undefined ? '' : '—'}</td></tr>`;
  };
  const desk = session.user && can('checkinout');
  el.innerHTML = `<div class="page" data-offline>
    <header class="page-head"><div><h1>Son vəziyyət · ${clock(s.at)}</h1>
      <p class="sub">Bu səhifə internetsiz açılmır. ${desk ? 'Giriş, ödəniş, çıxış, satış və yeni rezervasiyanı "Növbə" səhifəsində yazmaq olur.' : 'İnternet kəsilməzdən əvvəlki məlumat, yalnız baxmaq üçün.'}</p></div>
      ${desk ? `<a class="btn primary" href="#/shift">${icon('clock')} Növbəyə keç</a>` : ''}</header>
    <section class="card"><header class="card-head"><h2>${icon('bed')} Otaqlarda</h2><span class="badge">${taken.length}</span></header>
      ${taken.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Otaq</th><th>Qonaq</th><th>Çıxış</th><th>Vaxt</th><th class="num">Borc</th></tr></thead>
        <tbody>${taken.map(row).join('')}</tbody></table></div>` : '<p class="muted">Oteldə qonaq yox idi.</p>'}</section>
    <section class="card"><header class="card-head"><h2>${icon('door')} Boş otaqlar</h2><span class="badge">${free.length}</span></header>
      ${group('Təmiz', free.filter((r) => r.housekeeping === 'clean'))}${group('Çirkli', free.filter((r) => r.housekeeping === 'dirty'))}
      ${group('Xidmətdən kənar', free.filter((r) => r.housekeeping === 'out_of_order'))}</section>
  </div>`;
}
setInterval(() => { const p = document.querySelector('[data-offline]'); if (p && net.down) offlinePage(p.parentElement); }, 60000);
// Something may have been left waiting (a slow answer): try again now and then.
setInterval(() => { if (!net.down && session.user && outbox().mine.some((i) => !i.error)) flush(); }, 20000);
