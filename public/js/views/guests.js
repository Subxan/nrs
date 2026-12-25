// Qonaqlar: the guest base for the administrator / manager ('guests' permission). Reception never sees this
// list; they only search for a guest while filling in a stay or reservation.
import { phoneInput } from '../phoneField.js';
import { get, put } from '../api.js';
import { esc, money, fmtDate, fmtStamp, empty, openModal, handleForm, toast, statusBadge, settings, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import { filesCard, wireFilesCard } from '../idFiles.js';
import { openStayDetails } from '../stays.js';

// The note column: the blacklist reason in red, or the guest's note; long text is cut and shown whole on hover.
const noteCell = (g) => {
  const text = g.blacklisted ? g.blacklist_reason : g.notes;
  if (!text) return '<span class="muted">—</span>';
  return `<span class="note-chip ${g.blacklisted ? 'bad' : ''}" title="${esc(text)}">${icon(g.blacklisted ? 'ban' : 'info')}<span>${esc(text)}</span></span>`;
};

const FILTERS = { all: 'Hamısı', regular: 'Daimi (DM)', blacklisted: 'Qara siyahı' };

export async function guestsPage(el, ctx) {
  if (ctx.params[0]) return guestProfile(el, ctx, Number(ctx.params[0]));
  const filter = FILTERS[ctx.query.f] ? ctx.query.f : 'all';
  const q = ctx.query.q || '';
  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Qonaqlar</h1><p class="sub">Bütün qonaq bazası · yalnız rəhbərlik görür</p></div>
        <div class="btn-row"><button class="btn ghost" data-csv data-icon="download">Excel</button></div>
      </header>
      <div class="toolbar">
        <input type="search" class="search" placeholder="Ad, telefon və ya sənəd № ilə axtar" value="${esc(q)}" data-q>
        <div class="seg small">${Object.entries(FILTERS).map(([k, v]) => `<button data-f="${k}" class="${k === filter ? 'on' : ''}">${v}</button>`).join('')}</div>
      </div>
      <section class="card" data-results><div class="loading">Yüklənir…</div></section>
    </div>`;

  let rows = [];
  el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('[data-f]').forEach((x) => x.classList.toggle('on', x === b));
    ctx.setQuery({ f: b.dataset.f === 'all' ? '' : b.dataset.f });
    load();
  }));
  let timer;
  el.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { ctx.setQuery({ q: e.target.value.trim() }); load(); }, 250);
  });
  el.querySelector('[data-csv]').addEventListener('click', () => downloadCsv(rows));

  async function load() {
    const box = el.querySelector('[data-results]');
    try {
      rows = await get(`/guests?q=${encodeURIComponent(ctx.query.q || '')}&filter=${ctx.query.f || ''}`);
    } catch (e) { box.innerHTML = empty(e.message); return; }
    if (!ctx.isCurrent()) return;
    const total = rows.reduce((a, g) => a + g.spent, 0);
    box.innerHTML = `
      <header class="card-head"><h2>Siyahı</h2><span class="count">${rows.length}</span><span class="spacer"></span>
        <span class="muted">cəmi ödəniş: <strong>${money(total)}</strong></span></header>
      ${rows.length ? `<div class="table-wrap"><table data-page class="table compact guests-table">
        <thead><tr><th>Qonaq</th><th>Telefon</th><th>Sənəd №</th><th class="num" title="Neçə dəfə qalıb (ləğv edilənlər sayılmır)">Səfər</th><th>Son səfər</th><th class="num" title="Bütün səfərlərdə ödədiyi pul (geri qaytarılanlar çıxılıb)">Cəmi ödəyib</th><th class="note-col">Qeyd</th></tr></thead>
        <tbody>${rows.map((g) => `
          <tr data-href="#/guests/${g.id}" class="${g.blacklisted ? 'row-bad' : ''}">
            <td><strong>${esc(g.name)}</strong>${g.regular ? ' <span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}${g.blacklisted ? ' <span class="badge black-badge" title="Qara siyahı: rəhbərin icazəsi olmadan yerləşdirilmir və bron edilmir">qara siyahı</span>' : ''}</td>
            <td>${esc(g.phone) || '<span class="muted">—</span>'}</td>
            <td>${esc(g.id_document) || '<span class="muted">—</span>'}</td>
            <td class="num">${g.visits}</td>
            <td>${g.last_visit ? fmtDate(String(g.last_visit).slice(0, 10)) : '<span class="muted">—</span>'}</td>
            <td class="num money">${money(g.spent)}</td>
            <td class="note-col">${noteCell(g)}</td>
          </tr>`).join('')}</tbody></table></div>` : empty(ctx.query.q ? 'Belə qonaq tapılmadı' : 'Hələ qonaq yoxdur')}`;
    box.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  }
  load();
}

async function guestProfile(el, ctx, id) {
  const g = await get(`/guests/${id}`);
  if (!ctx.isCurrent()) return;
  const history = [
    ...g.stays.map((s) => ({
      at: s.started_at, room: s.room_number, paid: s.paid, stay: s.id,
      kind: `${settings.stay_hours || 12} saat${s.orders ? ` <span class="order-pill" title="Sifarişlər: ${esc(money(s.orders_sum))}">${icon('utensils')}${s.orders}</span>` : ''}`,
      when: `${fmtStamp(s.started_at)} → ${fmtStamp(s.ended_at || s.due_at)}`,
      status: s.status === 'void' ? '<span class="badge st-cancelled">ləğv</span>' : s.status === 'in' ? statusBadge('checked_in') : statusBadge('checked_out'),
      who: [s.created_by && `giriş: ${s.created_by}`, s.ended_by && `çıxış: ${s.ended_by}`].filter(Boolean).join(' · '),
      href: s.shift_id ? `#/shift/${s.shift_id}` : '',
    })),
    ...g.reservations.map((r) => ({
      at: r.check_in, room: r.room_number, kind: 'Rezervasiya', paid: r.paid,
      when: `${fmtDate(r.check_in)} → ${fmtDate(r.check_out)}`, status: statusBadge(r.status),
      who: [r.created_by && `yaratdı: ${r.created_by}`, r.checked_in_by && `giriş: ${r.checked_in_by}`, r.checked_out_by && `çıxış: ${r.checked_out_by}`].filter(Boolean).join(' · '),
      href: `#/reservations/${r.id}`,
    })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><a class="back" href="#/guests">${icon('back')} Qonaqlar</a>
          <h1>${esc(g.name)} ${g.regular ? '<span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}${g.blacklisted ? ' <span class="badge black-badge" title="Qara siyahı: rəhbərin icazəsi olmadan yerləşdirilmir və bron edilmir">qara siyahı</span>' : ''}</h1>
          <p class="sub">${[g.phone, g.id_document, g.fin && `FİN ${g.fin}`, g.email].filter(Boolean).map(esc).join(' · ') || 'əlaqə məlumatı yoxdur'}</p></div>
        <div class="btn-row"><button class="btn" data-edit data-icon="user">Düzəliş</button>
          <button class="btn ${g.blacklisted ? '' : 'danger-ghost'}" data-black data-icon="ban">${g.blacklisted ? 'Qara siyahıdan çıxar' : 'Qara siyahıya sal'}</button></div>
      </header>
      ${g.blacklisted ? `<div class="gsig bad"><div class="gsig-black">${icon('ban')}<div><strong>Qara siyahıdadır</strong><span>${esc(g.blacklist_reason)}</span></div></div>
        <div class="muted">${g.updated_by ? `${esc(g.updated_by)} · ${fmtStamp(g.updated_at)}` : ''}</div></div>` : ''}
      <section class="stats">
        <div class="stat"><span>Səfər</span><strong>${g.visits}</strong><em>${g.stays.length} × 12 saat · ${g.reservations.length} rezervasiya</em></div>
        <div class="stat good"><span>Cəmi ödəyib</span><strong class="money">${money(g.spent)}</strong><em>ləğv edilənlər sayılmır</em></div>
        <div class="stat"><span>Son səfər</span><strong>${g.last_visit ? fmtDate(String(g.last_visit).slice(0, 10)) : '—'}</strong><em>ilk qeyd ${fmtStamp(g.created_at) || '—'}</em></div>
      </section>
      ${g.notes ? `<section class="card"><header class="card-head"><h2>Xüsusi qeyd</h2></header><p style="margin:0">${esc(g.notes)}</p></section>` : ''}
      ${filesCard(g.files || [], { guestId: g.id })}
      <section class="card">
        <header class="card-head"><h2>Tarixçə</h2><span class="count">${history.length}</span></header>
        ${history.length ? `<div class="table-wrap"><table data-page class="table compact">
          <thead><tr><th>Otaq</th><th>Növ</th><th>Vaxt</th><th>Status</th><th class="num">Ödəyib</th><th>Kim</th></tr></thead>
          <tbody>${history.map((h) => `<tr ${h.stay ? `data-stay="${h.stay}" title="Ödənişlər və sifarişlər"` : h.href ? `data-href="${h.href}"` : ''}>
            <td><span class="room-chip small st-past">${esc(h.room)}</span></td><td>${h.kind}</td><td>${h.when}</td><td>${h.status}</td>
            <td class="num money">${money(h.paid)}</td><td class="muted">${esc(h.who)}</td></tr>`).join('')}</tbody></table></div>` : empty('Hələ səfər yoxdur')}
      </section>
    </div>`;
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  el.querySelector('[data-edit]').addEventListener('click', () => editGuest(g));
  el.querySelectorAll('tr[data-stay]').forEach((tr) => tr.addEventListener('click', () => openStayDetails(Number(tr.dataset.stay))));
  wireFilesCard(el, { guestId: g.id, onChange: () => window.dispatchEvent(new Event('data-changed')) });
  el.querySelector('[data-black]').addEventListener('click', () => (g.blacklisted ? unblack(g) : blacklist(g)));
}

function editGuest(g) {
  openModal({
    title: `Düzəliş · ${g.name}`, icon: 'user', tone: 'info',
    body: `
      <form class="form">
        <label class="field"><span>Ad Soyad *</span><input name="name" value="${esc(g.name)}" required></label>
        <div class="grid-2">
          <div class="field"><span>Telefon</span>${phoneInput(g.phone)}</div>
          <label class="field"><span>Şəxsiyyət vəsiqəsi / pasport №</span><input name="id_document" value="${esc(g.id_document)}"></label>
          <label class="field"><span>FİN</span><input name="fin" maxlength="7" value="${esc(g.fin)}" autocomplete="off"></label>
          <label class="field"><span>E-poçt</span><input name="email" type="email" value="${esc(g.email)}"></label>
          <label class="field"><span>Daimi müştəri</span><label class="switch"><input type="checkbox" name="regular" value="1" ${g.regular ? 'checked' : ''}><i></i><b>DM</b></label></label>
        </div>
        <label class="field"><span>Xüsusi qeyd</span><input name="notes" value="${esc(g.notes)}" placeholder="məs. siqaretsiz otaq istəyir, əlavə yastıq"></label>
        <p class="hint">Qeyd resepşnə bu qonağı seçəndə görünür.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        await put(`/guests/${g.id}`, { name: v.name, phone: v.phone, id_document: v.id_document, fin: v.fin, email: v.email, notes: v.notes, regular: !!v.regular });
        close();
        toast('Qonaq yeniləndi');
        window.dispatchEvent(new Event('data-changed'));
      });
    },
  });
}

function blacklist(g) {
  openModal({
    title: 'Qara siyahıya sal', subtitle: g.name, icon: 'ban', tone: 'bad',
    body: `
      <form class="form">
        <p class="hint">Resepşn bu qonağı yerləşdirə və ya bron edə bilməyəcək — yalnız administrator, menecer və ya maliyyə icazəsi olan işçi təsdiqlə davam edə bilər.</p>
        <label class="field"><span>Səbəb *</span><input name="reason" required placeholder="məs. otağa zərər vurub, ödəməyib" autofocus></label>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn danger" data-icon="ban">Qara siyahıya sal</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (!v.reason.trim()) throw new Error('Səbəbi yazın');
        await put(`/guests/${g.id}`, { blacklisted: true, blacklist_reason: v.reason });
        close();
        toast(`${g.name} qara siyahıya salındı`);
        window.dispatchEvent(new Event('data-changed'));
      });
    },
  });
}

async function unblack(g) {
  const ok = await confirmDialog(`${g.name} qara siyahıdan çıxarılsın? Səbəb: ${g.blacklist_reason}`, { title: 'Qara siyahıdan çıxar', icon: 'check', tone: 'good', ok: 'Çıxar' });
  if (!ok) return;
  try { await put(`/guests/${g.id}`, { blacklisted: false }); } catch (e) { return toast(e.message, 'error'); }
  toast('Qara siyahıdan çıxarıldı');
  window.dispatchEvent(new Event('data-changed'));
}

function downloadCsv(rows) {
  const n = (c) => (c / 100).toFixed(2).replace('.', ',');
  const safe = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    ['#', 'Ad Soyad', 'Telefon', 'Sənəd №', 'E-poçt', 'DM', 'Qara siyahı', 'Səbəb', 'Səfər', 'Son səfər', 'Cəmi ödəyib', 'Qeyd'],
    ...rows.map((g) => [g.id, g.name, g.phone, g.id_document, g.email, g.regular ? 'DM' : '', g.blacklisted ? 'bəli' : '', g.blacklist_reason,
      g.visits, String(g.last_visit || '').slice(0, 10), n(g.spent), g.notes]),
  ];
  const csv = '\ufeff' + lines.map((l) => l.map(safe).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `qonaqlar-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
