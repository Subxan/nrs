import { get, put, post, del } from '../api.js';
import { esc, money, toCents, fromCents, settings, can, openModal, confirmDialog, handleForm, toast, options, HK, currencySign, fmtStamp, fmtDate, personName } from '../ui.js';
import { icon } from '../icons.js';
import { changed } from '../actions.js';
import { loadSettings } from '../app.js';
import { staffSection } from './staff.js';

// Tabs, each shown only to people allowed to use it.
const TABS = [
  ['hotel', 'Otel', 'settings'],
  ['staff', 'İşçilər', 'finance|admin'],
  ['groups', 'Qruplar və icazələr', 'admin'],
  ['rooms', 'Otaqlar', 'rooms'],
];

export async function settingsPage(el, ctx) {
  const tabs = TABS.filter(([, , perm]) => perm.split('|').some(can));
  const asked = ctx.query.tab === 'users' ? 'staff' : ctx.query.tab; // old address
  const tab = tabs.find(([k]) => k === asked)?.[0] || tabs[0]?.[0];
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Ayarlar</h1></div>
        ${tabs.length > 1 ? `<div class="seg" role="tablist">${tabs.map(([k, label]) =>
          `<a href="#/settings${k === tabs[0][0] ? '' : `?tab=${k}`}" class="${k === tab ? 'on' : ''}" role="tab">${label}</a>`).join('')}</div>` : ''}
      </header>
      <div class="settings-body" data-body><div class="loading">Yüklənir…</div></div>
    </div>`;
  const body = el.querySelector('[data-body]');
  if (tab === 'hotel') hotelTab(body);
  else if (tab === 'groups') await staffSection(body, ctx);
  else if (tab === 'rooms') await roomsTab(body, ctx);
  else if (tab === 'staff') await staffTab(body, ctx);
}

function hotelTab(el) {
  el.innerHTML = `
    <section class="card narrow">
      <header class="card-head"><h2>Otel</h2></header>
      <form class="form" data-hotel>
        <div class="grid-2">
          <label class="field"><span>Otelin adı</span><input name="hotel_name" value="${esc(settings.hotel_name)}" required></label>
          <label class="field"><span>Valyuta kodu</span><input name="currency" value="${esc(settings.currency)}" maxlength="3" required></label>
          <label class="field"><span>Qalma müddəti (saat)</span><input name="stay_hours" type="number" min="1" max="72" value="${esc(settings.stay_hours || 12)}" required></label>
          <label class="field"><span>Saatlıq uzatma qiyməti (${esc(currencySign())})</span><input name="hour_rate" inputmode="decimal" value="${Number(settings.hour_rate) > 0 ? fromCents(settings.hour_rate) : ''}"></label>
        </div>
        <div class="grid-2">
          <label class="field"><span>Çek printerinin kağızı</span><select name="receipt_width">${options({ 80: '80 mm', 58: '58 mm' }, String(settings.receipt_width || 80))}</select></label>
          <label class="field"><span>Çekdə telefon</span><input name="receipt_phone" maxlength="60" value="${esc(settings.receipt_phone || '')}" placeholder="məs. (012) 000 00 00"></label>
          <label class="field"><span>Restoran hesabının sonunda yazı</span><input name="receipt_note" maxlength="200" value="${esc(settings.receipt_note || '')}" placeholder="məs. Nuş olsun!"></label>
        </div>
        <div class="grid-2">
          <label class="field"><span>Resepşn ən çox neçə faiz güzəşt edə bilər</span><input name="desk_discount_max" type="number" min="0" max="100" value="${esc(settings.desk_discount_max ?? 50)}" required title="Otağın qiymətinə və restoran hesabına aiddir. Artığını yalnız «Maliyyə» icazəsi olan yazır"></label>
          <label class="field"><span>Vəsiqə şəkilləri nə vaxt silinsin</span><select name="id_photo_months">${options({ 0: 'heç vaxt', 6: 'qonaq 6 ay gəlməsə', 12: 'qonaq 1 il gəlməsə', 24: 'qonaq 2 il gəlməsə', 60: 'qonaq 5 il gəlməsə' }, String(settings.id_photo_months || 0))}</select></label>
        </div>
        <label class="check"><input type="checkbox" name="blind_count" ${settings.blind_count !== '0' ? 'checked' : ''}>
          <span><strong>Kor sayım</strong><br><span class="muted">Növbə bağlananda resepşn kassada nə olmalı olduğunu görmür: əvvəl sayır, fərq sonra görünür.
          "Maliyyə" icazəsi olanlar həmişə görür.</span></span></label>
        <div class="form-error" hidden></div>
        <div class="btn-row"><button type="submit" class="btn primary">Yadda saxla</button></div>
      </form>
    </section>
    ${can('admin') ? `<section class="card narrow" data-backup></section>
    <section class="card narrow">
      <header class="card-head"><h2>Bazanı sıfırla</h2></header>
      <p class="muted">Sınaq bitib otel həqiqi işə başlayanda. Qonaqlar, növbələr, pul yazıları, restoran hesabları və administratordan başqa işçilər silinir. Otaqlar, qiymətlər, menyu və ayarlar qalır.</p>
      <div class="btn-row"><button type="button" class="btn danger-outline" data-reset>${icon('trash')} Sıfırla…</button></div>
    </section>` : ''}`;
  if (can('admin')) {
    backupCard(el.querySelector('[data-backup]'));
    el.querySelector('[data-reset]').addEventListener('click', resetForm);
  }
  const hotelForm = el.querySelector('[data-hotel]');
  handleForm(hotelForm, async (v) => {
    const f = hotelForm;
    if (Number(v.id_photo_months) > 0 && !(Number(settings.id_photo_months) > 0)
      && !(await confirmDialog('Seçilən müddətdə gəlməyən qonaqların vəsiqə şəkilləri hər gün öz-özünə silinəcək. Geri qaytarmaq olmur.', { title: 'Şəkillər silinsin?', ok: 'Bəli, silinsin', danger: true, icon: 'trash' }))) return;
    const hr = String(v.hour_rate ?? '').trim();
    const cents = hr ? toCents(hr) : '';
    if (Number.isNaN(cents)) throw new Error('Saatlıq qiyməti düzgün yazın, məs. 5 və ya 2,50');
    await put('/settings', { ...v, hour_rate: cents, blind_count: f.blind_count.checked ? '1' : '0' });
    await loadSettings();
    toast('Ayarlar saxlanıldı');
    changed();
  });
}

/** Everything that was recorded goes, what the hotel was set up with stays (src/reset.js). Says how much of each, asks for the password. */
async function resetForm() {
  let r;
  try { r = await get('/reset'); } catch (e) { toast(e.message, 'error'); return; }
  const g = r.goes;
  openModal({ title: 'Bazanı sıfırla', icon: 'trash', tone: 'bad', subtitle: 'Geri qaytarmaq düyməsi yoxdur',
    body: `<form class="form">
      <p><strong>Silinəcək:</strong> ${g.guests} qonaq (${g.files} sənəd şəkli), ${g.stays} giriş, ${g.reservations} rezervasiya, ${g.shifts} növbə, ${g.money} pul yazısı (ödəniş, xərc, əmək haqqı), ${g.bills} restoran hesabı,
        ${g.staff} işçi və ${g.users} giriş hesabı.</p>
      <p><strong>Qalacaq:</strong> ${r.stays.rooms} otaq və qiymətləri, ${r.stays.menu} menyu məhsulu, ayarlar, ${r.stays.groups} qrup, administratorlar (${r.stays.admins.map(esc).join(', ')}). Otaqların hamısı “təmiz” olacaq, növbələr №1-dən başlayacaq.</p>
      <p class="muted">Silməzdən əvvəl tam nüsxə serverdə saxlanılır və 14 gün “Ehtiyat nüsxə” bölməsindən yüklənə bilər. Bu vaxt başqa kompüterdə yazı yazılmasın.</p>
      <label class="field"><span>Öz şifrəniz *</span><input type="password" name="password" autocomplete="current-password" required></label>
      <div class="form-error" hidden></div>
      <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn danger">${icon('trash')} Hamısını sil</button></footer></form>`,
    onMount(m, close) {
      handleForm(m.querySelector('form'), async (v) => {
        await post('/reset', { password: v.password });
        close();
        sessionStorage.clear();
        toast('Baza sıfırlandı. Əvvəlki məlumatın nüsxəsi “Ehtiyat nüsxə” bölməsindədir');
        changed();
      });
    } });
}

const sizeText = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0).replace('.', ',')} MB`);
async function backupCard(box) {
  const show = async () => {
    let b;
    try { b = await get('/backup/info'); } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
    box.innerHTML = `
      <header class="card-head"><h2>Ehtiyat nüsxə</h2></header>
      <p>Bütün məlumat bir faylda: baza (${sizeText(b.db_bytes)}) və qonaqların sənədləri (${b.files} fayl${b.files ? `, ${sizeText(b.files_bytes)}` : ''}).</p>
      <p class="muted">${b.last_at ? `Son dəfə: ${fmtStamp(b.last_at)}${b.last_by ? ` · ${esc(personName(b.last_by))}` : ''}` : 'Hələ heç vaxt yüklənməyib.'}
        Hostinq özü nüsxə saxlamır, həftədə bir dəfə yükləyib başqa yerdə saxlayın. Faylda qonaqların şəxsi məlumatı var: heç kimə göndərməyin.</p>
      <div class="btn-row"><a class="btn primary" href="/api/backup" download data-go>${icon('download')} Bazanı yüklə</a></div>
      ${b.before_reset?.length ? `<h3 style="margin-top:22px">Sıfırlamadan əvvəlki nüsxə</h3>
      <ul class="list">${b.before_reset.map((d) => `<li><div class="grow">${fmtStamp(d.at)} <span class="muted">· ${sizeText(d.bytes)}</span></div><a class="btn small ghost" href="/api/backup/before-reset/${d.name.slice(13, -4)}" download>${icon('download')} Yüklə</a></li>`).join('')}</ul>
      <p class="muted">14 gündən sonra özü silinir. Sizə lazımdırsa, yükləyib saxlayın.</p>` : ''}
      <h3 style="margin-top:22px">Gündəlik nüsxələr</h3>
      <p class="muted">Proqram hər gün bazanı özü ayrıca fayla yazır, son 14 gün qalır. Onlar da həmin serverdədir: səhv silinən yazını qaytarmağa kömək edir, server itsə yox. Sənədlərin şəkilləri bura düşmür.</p>
      ${b.daily.length ? `<ul class="list">${b.daily.map((d) => `<li><div class="grow">${fmtDate(d.day)} <span class="muted">· ${sizeText(d.bytes)}</span></div><a class="btn small ghost" href="/api/backup/daily/${d.day}" download>${icon('download')} Yüklə</a></li>`).join('')}</ul>` : '<p class="muted">Hələ yoxdur: günün ilk girişində yazılır.</p>'}`;
    box.querySelector('[data-go]').addEventListener('click', () => {
      toast('Ehtiyat nüsxə hazırlanır, yükləmə indi başlayacaq');
      setTimeout(() => box.isConnected && show(), 6000);
    });
  };
  await show();
}

async function roomsTab(el, ctx) {
  const rooms = await get('/rooms');
  if (!ctx.isCurrent()) return;
  const types = [...new Set(rooms.map((r) => r.type))];
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h2>Otaqlar</h2><span class="count">${rooms.length}</span><span class="spacer"></span>
        <button class="btn small" data-bulk>Növə görə qiymət təyin et</button>
        <button class="btn small primary" data-add>+ Otaq əlavə et</button></header>
      <div class="table-wrap"><table data-page class="table">
        <thead><tr><th>Otaq</th><th>Mərtəbə</th><th>Növ</th><th class="num">Maks. nəf.</th><th class="num">Gecəlik qiymət</th><th>Xəritədə yeri</th><th>Status</th><th>Qeydlər</th><th></th></tr></thead>
        <tbody>${rooms.map((r) => `
          <tr>
            <td><strong>${esc(r.number)}</strong></td><td>${r.floor}</td><td>${esc(r.type)}</td>
            <td class="num">${r.capacity}</td><td class="num">${money(r.rate)}</td>
            <td class="muted">${r.map_row && r.map_col ? `sıra ${r.map_row} · sütun ${r.map_col}${r.map_span > 1 ? ` · en ${r.map_span}` : ''}` : 'avto'}</td>
            <td>${HK[r.housekeeping]}</td><td class="muted">${esc(r.notes)}</td>
            <td class="actions"><button class="btn small ghost" data-edit="${r.id}">Düzəliş</button><button class="icon-btn" title="Sil" data-del="${r.id}">${icon('close')}</button></td>
          </tr>`).join('')}</tbody>
      </table></div>
    </section>`;

  el.querySelector('[data-add]').addEventListener('click', () => roomForm(null, types));
  el.querySelector('[data-bulk]').addEventListener('click', () => bulkRate(rooms, types));
  el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () =>
    roomForm(rooms.find((r) => r.id === Number(b.dataset.edit)), types)));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const r = rooms.find((x) => x.id === Number(b.dataset.del));
    if (!(await confirmDialog(`Otaq ${r.number} silinsin?`, { title: 'Otağı sil', ok: 'Sil', okIcon: 'trash', icon: 'trash', danger: true }))) return;
    try { await del(`/rooms/${r.id}`); toast(`Otaq ${r.number} silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
}

function roomForm(room, types) {
  const r = room || { floor: 1, type: 'Standart', capacity: 2, rate: 0, map_span: 1 };
  openModal({
    title: room ? `Otaq ${room.number} — düzəliş` : 'Otaq əlavə et',
    body: `
      <form class="form">
        <div class="grid-2">
          <label class="field"><span>Otaq nömrəsi</span><input name="number" value="${esc(r.number)}" required></label>
          <label class="field"><span>Mərtəbə</span><input name="floor" type="number" value="${r.floor}" required></label>
          <label class="field"><span>Növ</span><input name="type" value="${esc(r.type)}" list="room-types"><datalist id="room-types">${types.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>
          <label class="field"><span>Maks. nəfər</span><input name="capacity" type="number" min="1" value="${r.capacity}"></label>
          <label class="field"><span>Gecəlik qiymət (${esc(currencySign())})</span><input name="rate" inputmode="decimal" value="${fromCents(r.rate)}"></label>
          <label class="field span-2"><span>Qeydlər</span><input name="notes" value="${esc(r.notes)}" placeholder="məs. mənzərəli, iki ayrı çarpayı"></label>
        </div>
        <fieldset class="stay">
          <div class="field"><span>Otaq xəritəsində yeri (mərtəbə daxilində)</span></div>
          <div class="grid-3">
            <label class="field"><span>Sıra</span><input name="map_row" type="number" min="1" value="${r.map_row ?? ''}" placeholder="avto"></label>
            <label class="field"><span>Sütun (1 = sol)</span><input name="map_col" type="number" min="1" value="${r.map_col ?? ''}" placeholder="avto"></label>
            <label class="field"><span>En (xana)</span><input name="map_span" type="number" min="1" max="8" value="${r.map_span ?? 1}"></label>
          </div>
        </fieldset>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const rate = toCents(v.rate);
        if (isNaN(rate)) throw new Error('Qiymət rəqəm olmalıdır');
        const payload = { ...v, rate };
        if (room) await put(`/rooms/${room.id}`, payload); else await post('/rooms', payload);
        close();
        toast(room ? 'Otaq yeniləndi' : 'Otaq əlavə edildi');
        changed();
      });
    },
  });
}

function bulkRate(rooms, types) {
  openModal({
    title: 'Eyni növ bütün otaqlar üçün qiymət',
    body: `
      <form class="form">
        <div class="grid-2">
          <label class="field"><span>Otaq növü</span><select name="type">${types.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
          <label class="field"><span>Gecəlik qiymət (${esc(currencySign())})</span><input name="rate" inputmode="decimal" required></label>
        </div>
        <p class="hint">Mövcud rezervasiyalar bron edildikləri qiyməti saxlayır.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Tətbiq et</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const rate = toCents(v.rate);
        if (isNaN(rate) || v.rate === '') throw new Error('Qiymət rəqəm olmalıdır');
        const { updated } = await put('/rooms/rate-by-type', { type: v.type, rate });
        close();
        toast(`${updated} otaq yeniləndi`);
        changed();
      });
    },
  });
}

// ---------------------------------------------------------------- İşçilər: everyone who works here, and their logins
async function staffTab(el, ctx) {
  const admin = can('admin');
  const [staff, groups, dups] = await Promise.all([get('/staff'), admin ? get('/groups') : [], admin ? get('/staff/duplicates') : []]);
  if (!ctx.isCurrent()) return;
  const active = staff.filter((s) => s.active);
  const logins = staff.filter((s) => s.has_login).length;
  const loginCell = (s) => {
    if (!s.has_login) return '<span class="login-chip off" title="Sistemə daxil olmur — yalnız əmək haqqı alır">Girişsiz</span>';
    if (!admin) return '<span class="login-chip" title="Sistemə daxil olur">Girişi var</span>';
    return `<span class="login-chip" title="Giriş adı · qrup (icazələr)">${icon('key')}<b>${esc(s.username)}</b> · ${esc(s.group_name)}</span>`;
  };
  el.innerHTML = `
    ${dups.length ? `<section class="card dup-card">
      <header class="card-head"><h2>${icon('alert')} Eyni adam ola bilər</h2><span class="count">${dups.length}</span></header>
      <p class="hint">Adları eyni oxunur: biri sistemə daxil olur, o biri yalnız əmək haqqı siyahısındadır. Eyni adamdırsa birləşdirin — ödənişlər də keçir.</p>
      <ul class="dup-list">${dups.map((d, i) => `
        <li><div class="dup-pair">
            <span><strong>${esc(d.other.name)}</strong> <span class="muted">${esc(d.other.role || 'vəzifə yoxdur')} · ${money(d.other.daily_wage)}/gün · girişsiz</span></span>
            <span class="dup-eq">=</span>
            <span><strong>${esc(d.login.username)}</strong> <span class="muted">giriş · ${esc(d.login.group_name)}</span></span>
          </div>
          <div class="actions"><button class="btn small primary" data-merge="${i}">Birləşdir</button><button class="btn small ghost" data-notdup="${i}">Fərqli adamlardır</button></div></li>`).join('')}</ul>
    </section>` : ''}
    <section class="card">
      <header class="card-head"><h2>İşçilər</h2><span class="count">${active.length}</span>
        <span class="muted">${logins} nəfər sistemə daxil olur</span><span class="spacer"></span>
        <button class="btn small primary" data-add data-icon="plus">İşçi əlavə et</button></header>
      <p class="hint">Hər kəs bu siyahıdadır: növbədə «Əmək haqqı» verəndə buradan seçilir. Sistemdə işləyənlərin (resepşn, xadimə, menecer) həm də girişi olur; aşpaz, mühafizəçi kimi işçilər girişsiz qala bilər.</p>
      ${staff.length ? `<div class="table-wrap"><table data-page class="table staff-table">
        <thead><tr><th>Ad</th><th>Vəzifə</th><th class="num">Gündəlik</th><th>Sistemə giriş</th><th></th></tr></thead>
        <tbody>${staff.map((s) => `
          <tr class="${s.active ? '' : 'voided'}">
            <td><strong>${esc(s.name)}</strong>${s.self ? ' <span class="muted">(siz)</span>' : ''}${s.active ? '' : ' <span class="muted">(deaktiv)</span>'}</td>
            <td>${esc(s.role) || '<span class="muted">—</span>'}</td>
            <td class="num">${money(s.daily_wage)}</td>
            <td>${loginCell(s)}</td>
            <td class="actions">
              <button class="btn small ghost" data-edit="${s.id}">Düzəliş</button>
              ${admin && s.has_login ? `<button class="btn small ghost" data-pass="${s.id}" data-icon="key">Şifrə</button>` : ''}
              ${s.active && !s.self && (admin || !s.has_login) ? `<button class="icon-btn" title="Siyahıdan çıxar" data-del="${s.id}">${icon('close')}</button>` : ''}
            </td>
          </tr>`).join('')}</tbody>
      </table></div>` : '<p class="hint">Hələ işçi yoxdur.</p>'}
    </section>`;

  const byId = (id) => staff.find((s) => s.id === Number(id));
  el.querySelector('[data-add]').addEventListener('click', () => staffForm(null, groups, admin, !logins));
  el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => staffForm(byId(b.dataset.edit), groups, admin)));
  el.querySelectorAll('[data-pass]').forEach((b) => b.addEventListener('click', () => passwordForm(byId(b.dataset.pass))));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const s = byId(b.dataset.del);
    const msg = s.has_login ? `${s.name} siyahıdan çıxarılsın? Sistemə girişi də silinəcək. Keçmiş ödənişlər tarixçədə qalır.`
      : `${s.name} siyahıdan çıxarılsın? Keçmiş ödənişlər tarixçədə qalır.`;
    if (!(await confirmDialog(msg, { title: 'İşçini çıxar', ok: 'Çıxar', okIcon: 'trash', icon: 'trash', danger: true }))) return;
    try { await del(`/staff/${s.id}`); toast(`${s.name} siyahıdan çıxarıldı`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
  el.querySelectorAll('[data-merge]').forEach((b) => b.addEventListener('click', async () => {
    const d = dups[Number(b.dataset.merge)];
    const ok = await confirmDialog(`«${d.other.name}» (${d.other.role || 'vəzifə yoxdur'}) və «${d.login.username}» girişi bir işçi olsun? Ad «${d.other.name}» yazılır, vəzifə girişin qrupuna görə («${d.login.role || d.login.group_name}») qalır, gündəlik məbləğ və keçmiş ödənişlər keçir. Sonra «Düzəliş» ilə dəyişmək olar.`,
      { title: 'Birləşdir', icon: 'users', tone: 'info', ok: 'Birləşdir' });
    if (!ok) return;
    try { await post(`/staff/${d.login.id}/merge`, { other_id: d.other.id }); toast('Birləşdirildi'); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
  el.querySelectorAll('[data-notdup]').forEach((b) => b.addEventListener('click', async () => {
    const d = dups[Number(b.dataset.notdup)];
    try { await post('/staff/not-duplicate', { a: d.login.id, b: d.other.id }); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
}

// Latin login made from a name: "Aynurə Məmmədova" → "aynure".
const loginFrom = (name) => (String(name || '').split(/\s+/)[0] || '').toLocaleLowerCase('az')
  .replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/[^a-z0-9._-]/g, '');

function staffForm(person, groups, admin, first = false) {
  const s = person || { name: '', role: '', daily_wage: 0, active: 1, has_login: false };
  const defaultGroup = groups.find((g) => g.name === 'Resepşn') || groups.find((g) => !g.is_admin) || groups[0];
  const groupSel = (sel) => `<select name="group_id" ${s.self ? 'disabled' : ''}>${groups.map((g) => `<option value="${g.id}" ${g.id === sel ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>`;
  openModal({
    title: person ? `${s.name} — düzəliş` : 'İşçi əlavə et', icon: 'user', tone: 'info',
    body: `
      <form class="form" autocomplete="off">
        <div class="grid-2">
          <label class="field"><span>Ad Soyad *</span><input name="name" value="${esc(s.name)}" required></label>
          <label class="field"><span>Vəzifə</span><input name="role" value="${esc(s.role)}" list="staff-roles" placeholder="məs. Resepşn, Xadimə, Aşpaz">
            <datalist id="staff-roles"><option value="Resepşn"><option value="Xadimə"><option value="Menecer"><option value="Aşpaz"><option value="Ofisiant"><option value="Mühafizə"></datalist></label>
          <label class="field"><span>Gündəlik əmək haqqı (${esc(currencySign())})</span><input name="daily_wage" inputmode="decimal" value="${fromCents(s.daily_wage)}"></label>
          ${person ? `<label class="field"><span>Status</span><label class="switch"><input type="checkbox" name="active" value="1" ${s.active ? 'checked' : ''} ${s.self ? 'disabled' : ''}><i></i><b>Aktiv</b></label></label>` : ''}
        </div>
        ${admin ? `
        <fieldset class="login-box">
          <label class="switch big"><input type="checkbox" name="has_login" value="1" ${s.has_login ? 'checked' : ''} ${s.self ? 'disabled' : ''}><i></i>
            <b>Sistemə girişi var</b></label>
          <p class="hint" data-login-off ${s.has_login ? 'hidden' : ''}>Girişsiz işçi sistemə daxil olmur, yalnız əmək haqqı siyahısındadır.</p>
          <div data-login ${s.has_login ? '' : 'hidden'}>
            <div class="grid-2">
              <label class="field"><span>Giriş adı</span><input name="username" value="${esc(s.username || '')}" ${s.has_login ? 'readonly' : ''} autocapitalize="off"></label>
              ${first ? '<p class="hint">İlk giriş administrator olur və bundan sonra hamı şifrə ilə daxil olur.</p>'
                : `<label class="field"><span>Qrup (icazələr)</span>${groupSel(s.group_id || defaultGroup?.id)}</label>`}
            </div>
            ${s.has_login ? `<p class="hint">${s.self ? 'Öz girişinizi və qrupunuzu dəyişə bilməzsiniz.' : 'Şifrəni cədvəldəki «Şifrə» düyməsi ilə dəyişin.'}</p>` : `
            <div class="grid-2">
              <label class="field"><span>Şifrə</span><input type="password" name="password" autocomplete="new-password" minlength="8"></label>
              <label class="field"><span>Şifrəni təkrarlayın</span><input type="password" name="password2" autocomplete="new-password"></label>
            </div>
            <p class="hint">Ən azı 8 simvol. Xadimə üçün «Təmizlik xidməti» qrupunu seçin: o, yalnız təmizlənəcək otaqları görür.</p>`}
          </div>
        </fieldset>` : ''}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      const f = el.querySelector('form');
      const box = el.querySelector('[data-login]');
      f.has_login?.addEventListener('change', () => {
        box.hidden = !f.has_login.checked;
        el.querySelector('[data-login-off]').hidden = f.has_login.checked;
        if (f.has_login.checked && !f.username.value) f.username.value = loginFrom(f.name.value);
      });
      handleForm(f, async (v) => {
        const daily_wage = toCents(v.daily_wage);
        if (isNaN(daily_wage)) throw new Error('Məbləğ rəqəm olmalıdır');
        const payload = { name: v.name, role: v.role, daily_wage };
        if (person && !s.self) payload.active = !!v.active;
        let wantsLogin = false;
        if (admin && !s.self) {
          wantsLogin = !!v.has_login;
          if (wantsLogin && !s.has_login) {
            if (!v.username) throw new Error('Giriş adını yazın');
            if (v.password !== v.password2) throw new Error('Şifrələr eyni deyil');
            payload.login = { username: v.username, password: v.password, group_id: v.group_id ? Number(v.group_id) : null };
          } else if (wantsLogin && s.has_login) {
            payload.login = { group_id: Number(v.group_id) };
          } else if (!wantsLogin && s.has_login) {
            const ok = await confirmDialog(`${s.name} artıq sistemə daxil ola bilməyəcək («${s.username}» girişi silinir). İşçi siyahıda qalır.`,
              { title: 'Girişi sil', icon: 'lock', tone: 'warn', ok: 'Girişi sil', danger: true });
            if (!ok) return;
            payload.login = false;
          }
        }
        const saved = person ? await put(`/staff/${person.id}`, payload) : await post('/staff', payload);
        close();
        toast('Yadda saxlanıldı');
        // The very first login turns sign-in on for everyone.
        if (saved?.first_login) location.reload(); else changed();
      });
    },
  });
}

function passwordForm(s) {
  openModal({
    title: `${s.name} — şifrəni dəyiş`, subtitle: `Giriş adı: ${s.username}`, icon: 'key', tone: 'info',
    body: `
      <form class="form">
        <label class="field"><span>Yeni şifrə</span><input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
        <label class="field"><span>Şifrəni təkrarlayın</span><input type="password" name="password2" autocomplete="new-password" required></label>
        <p class="hint">Ən azı 8 simvol. Şifrə dəyişəndə bu işçi bütün cihazlardan çıxarılır.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (v.password !== v.password2) throw new Error('Şifrələr eyni deyil');
        await put(`/staff/${s.id}/password`, { password: v.password });
        close();
        toast('Şifrə dəyişdirildi');
        if (s.self) location.reload();
      });
    },
  });
}
