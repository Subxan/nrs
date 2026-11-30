import { get, put, post, del } from '../api.js';
import { esc, money, toCents, fromCents, settings, openModal, confirmDialog, handleForm, toast, HK } from '../ui.js';
import { changed } from '../actions.js';
import { loadSettings, currentUser } from '../app.js';

export async function settingsPage(el, ctx) {
  const [rooms, users] = await Promise.all([get('/rooms'), get('/users')]);
  if (!ctx.isCurrent()) return;
  const me = currentUser.value;
  const types = [...new Set(rooms.map((r) => r.type))];

  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Ayarlar</h1></div></header>
      <section class="card narrow">
        <header class="card-head"><h2>Otel</h2></header>
        <form class="form" data-hotel>
          <div class="grid-2">
            <label class="field"><span>Otelin adı</span><input name="hotel_name" value="${esc(settings.hotel_name)}" required></label>
            <label class="field"><span>Valyuta kodu</span><input name="currency" value="${esc(settings.currency)}" maxlength="3" required></label>
          </div>
          <div class="form-error" hidden></div>
          <div class="btn-row"><button type="submit" class="btn primary">Yadda saxla</button></div>
        </form>
      </section>

      <section class="card narrow">
        <header class="card-head"><h2>İstifadəçilər</h2><span class="count">${users.length}</span><span class="spacer"></span>
          <button class="btn small primary" data-add-user>+ İstifadəçi əlavə et</button></header>
        ${users.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>İstifadəçi adı</th><th>Yaradılıb</th><th></th></tr></thead>
          <tbody>${users.map((u) => `
            <tr>
              <td><strong>${esc(u.username)}</strong>${me && me.id === u.id ? ' <span class="muted">(siz)</span>' : ''}</td>
              <td class="muted">${esc(u.created_at.slice(0, 10))}</td>
              <td class="actions"><button class="btn small ghost" data-pass="${u.id}">Şifrəni dəyiş</button>${me && me.id === u.id ? ''
                : `<button class="icon-btn" title="Sil" data-del-user="${u.id}">×</button>`}</td>
            </tr>`).join('')}</tbody>
        </table></div>`
        : '<p class="hint">Hələ istifadəçi yoxdur, ona görə proqram şifrəsiz açılır. İlk istifadəçini əlavə edən kimi hamı daxil olmalı olacaq.</p>'}
      </section>

      <section class="card">
        <header class="card-head"><h2>Otaqlar</h2><span class="count">${rooms.length}</span><span class="spacer"></span>
          <button class="btn small" data-bulk>Növə görə qiymət təyin et</button>
          <button class="btn small primary" data-add>+ Otaq əlavə et</button></header>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Otaq</th><th>Mərtəbə</th><th>Növ</th><th class="num">Maks. nəf.</th><th class="num">Gecəlik qiymət</th><th>Xəritədə yeri</th><th>Status</th><th>Qeydlər</th><th></th></tr></thead>
          <tbody>${rooms.map((r) => `
            <tr>
              <td><strong>${esc(r.number)}</strong></td><td>${r.floor}</td><td>${esc(r.type)}</td>
              <td class="num">${r.capacity}</td><td class="num">${money(r.rate)}</td>
              <td class="muted">${r.map_row && r.map_col ? `sıra ${r.map_row} · sütun ${r.map_col}${r.map_span > 1 ? ` · en ${r.map_span}` : ''}` : 'avto'}</td>
              <td>${HK[r.housekeeping]}</td><td class="muted">${esc(r.notes)}</td>
              <td class="actions"><button class="btn small ghost" data-edit="${r.id}">Düzəliş</button><button class="icon-btn" title="Sil" data-del="${r.id}">×</button></td>
            </tr>`).join('')}</tbody>
        </table></div>
      </section>
    </div>`;

  handleForm(el.querySelector('[data-hotel]'), async (v) => {
    await put('/settings', v);
    await loadSettings();
    toast('Ayarlar saxlanıldı');
    changed();
  });
  el.querySelector('[data-add-user]').addEventListener('click', () => userForm(null));
  el.querySelectorAll('[data-pass]').forEach((b) => b.addEventListener('click', () =>
    userForm(users.find((u) => u.id === Number(b.dataset.pass)))));
  el.querySelectorAll('[data-del-user]').forEach((b) => b.addEventListener('click', async () => {
    const u = users.find((x) => x.id === Number(b.dataset.delUser));
    if (!(await confirmDialog(`${u.username} istifadəçisi silinsin? O, artıq daxil ola bilməyəcək.`, { title: 'İstifadəçini sil', ok: 'Sil', danger: true }))) return;
    try { await del(`/users/${u.id}`); toast(`${u.username} silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
  el.querySelector('[data-add]').addEventListener('click', () => roomForm(null, types));
  el.querySelector('[data-bulk]').addEventListener('click', () => bulkRate(rooms, types));
  el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () =>
    roomForm(rooms.find((r) => r.id === Number(b.dataset.edit)), types)));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const r = rooms.find((x) => x.id === Number(b.dataset.del));
    if (!(await confirmDialog(`Otaq ${r.number} silinsin?`, { title: 'Otağı sil', ok: 'Sil', danger: true }))) return;
    try { await del(`/rooms/${r.id}`); toast(`Otaq ${r.number} silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
}

// New account (user = null) or a new password for an existing one.
function userForm(user) {
  openModal({
    title: user ? `${user.username} — şifrəni dəyiş` : 'İstifadəçi əlavə et',
    body: `
      <form class="form">
        ${user ? '' : '<label class="field"><span>İstifadəçi adı</span><input name="username" autocomplete="off" autocapitalize="off" required></label>'}
        <label class="field"><span>${user ? 'Yeni şifrə' : 'Şifrə'}</span><input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
        <label class="field"><span>Şifrəni təkrarlayın</span><input type="password" name="password2" autocomplete="new-password" required></label>
        <p class="hint">Ən azı 8 simvol.${user ? ' Şifrə dəyişəndə bu istifadəçi bütün cihazlardan çıxarılır.' : ''}</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (v.password !== v.password2) throw new Error('Şifrələr eyni deyil');
        if (user) await put(`/users/${user.id}/password`, { password: v.password });
        else await post('/users', { username: v.username, password: v.password });
        close();
        toast(user ? 'Şifrə dəyişdirildi' : `${v.username} əlavə edildi`);
        // Changing your own password ends your session, and the first account turns the login on.
        if ((user && currentUser.value?.id === user.id) || !currentUser.value) location.reload();
        else changed();
      });
    },
  });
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
          <label class="field"><span>Gecəlik qiymət (${esc(settings.currency)})</span><input name="rate" inputmode="decimal" value="${fromCents(r.rate)}"></label>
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
          <label class="field"><span>Gecəlik qiymət (${esc(settings.currency)})</span><input name="rate" inputmode="decimal" required></label>
        </div>
        <p class="hint">Mövcud rezervasiyalar bron edildikləri qiyməti saxlayır.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Tətbiq et</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const rate = toCents(v.rate);
        if (isNaN(rate) || v.rate === '') throw new Error('Qiymət rəqəm olmalıdır');
        const list = rooms.filter((r) => r.type === v.type);
        for (const r of list) await put(`/rooms/${r.id}`, { ...r, rate });
        close();
        toast(`${list.length} otaq yeniləndi`);
        changed();
      });
    },
  });
}
