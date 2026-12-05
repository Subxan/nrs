// Staff accounts and the groups that decide what each person may do. Administrators only.
import { get, put, post, del } from '../api.js';
import { esc, session, openModal, confirmDialog, handleForm, toast, options, PERMISSIONS } from '../ui.js';
import { changed } from '../actions.js';

const NEEDS_VIEW = ['reservations.edit', 'checkinout', 'folio'];

export async function usersPage(el, ctx) {
  const [users, groups] = await Promise.all([get('/users'), get('/groups')]);
  if (!ctx.isCurrent()) return;
  const me = session.user;
  const groupOptions = (selected) => options(Object.fromEntries(groups.map((g) => [String(g.id), g.name])), String(selected));

  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>İstifadəçilər</h1><p class="sub">Hər kəs öz adı və şifrəsi ilə daxil olur; nə edə biləcəyini qrupu müəyyən edir.</p></div></header>

      <section class="card">
        <header class="card-head"><h2>İstifadəçilər</h2><span class="count">${users.length}</span><span class="spacer"></span>
          <button class="btn small primary" data-add-user>+ İstifadəçi əlavə et</button></header>
        ${users.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>İstifadəçi adı</th><th>Qrup</th><th>Yaradılıb</th><th></th></tr></thead>
          <tbody>${users.map((u) => {
            const self = me && me.id === u.id;
            return `
            <tr>
              <td><strong>${esc(u.username)}</strong>${self ? ' <span class="muted">(siz)</span>' : ''}</td>
              <td>${self ? `${esc(u.group_name)} <span class="muted" title="Hesabınızı kilidləməmək üçün öz qrupunuzu dəyişə bilməzsiniz">· dəyişmək olmaz</span>`
                : `<select class="small-select" data-group="${u.id}" aria-label="${esc(u.username)} — qrup">${groupOptions(u.group_id)}</select>`}</td>
              <td class="muted">${esc(u.created_at.slice(0, 10))}</td>
              <td class="actions"><button class="btn small ghost" data-pass="${u.id}">Şifrəni dəyiş</button>${self ? ''
                : `<button class="icon-btn" title="Sil" data-del-user="${u.id}">×</button>`}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>`
        : '<p class="hint">Hələ istifadəçi yoxdur, ona görə proqram şifrəsiz açılır. İlk istifadəçi administrator olur və onu əlavə edən kimi hamı daxil olmalı olacaq.</p>'}
      </section>

      <section class="card">
        <header class="card-head"><h2>Qruplar və icazələr</h2><span class="count">${groups.length}</span><span class="spacer"></span>
          <button class="btn small primary" data-add-group>+ Qrup əlavə et</button></header>
        <ul class="list groups">${groups.map((g) => `
          <li>
            <div class="grow">
              <div class="name">${esc(g.name)} <span class="muted">· ${g.user_count} istifadəçi</span></div>
              <div class="perm-chips">${g.is_admin
                ? '<span class="perm-chip all">Bütün icazələr</span><span class="perm-chip all">İstifadəçilər və qruplar</span>'
                : g.permissions.length
                  ? g.permissions.map((p) => `<span class="perm-chip">${esc(PERMISSIONS[p]?.[0] || p)}</span>`).join('')
                  : '<span class="muted">Yalnız otaq xəritəsinə baxa bilər</span>'}</div>
            </div>
            <div class="actions">
              <button class="btn small ghost" data-edit-group="${g.id}">${g.is_admin ? 'Adını dəyiş' : 'Düzəliş'}</button>
              ${g.is_admin ? '' : `<button class="icon-btn" title="Sil" data-del-group="${g.id}">×</button>`}
            </div>
          </li>`).join('')}</ul>
        <p class="hint">Hər kəs otaq xəritəsini görür (qonaq adları yalnız «Rezervasiyalara baxmaq» icazəsi ilə). Dəyişikliklər dərhal qüvvəyə minir.</p>
      </section>
    </div>`;

  el.querySelector('[data-add-user]').addEventListener('click', () => userForm(null, groups, users.length === 0));
  el.querySelectorAll('[data-pass]').forEach((b) => b.addEventListener('click', () =>
    userForm(users.find((u) => u.id === Number(b.dataset.pass)), groups)));
  el.querySelectorAll('[data-group]').forEach((s) => s.addEventListener('change', async () => {
    const u = users.find((x) => x.id === Number(s.dataset.group));
    try {
      await put(`/users/${u.id}/group`, { group_id: Number(s.value) });
      toast(`${u.username} → ${s.selectedOptions[0].textContent}`);
      changed();
    } catch (e) { toast(e.message, 'error'); s.value = String(u.group_id); }
  }));
  el.querySelectorAll('[data-del-user]').forEach((b) => b.addEventListener('click', async () => {
    const u = users.find((x) => x.id === Number(b.dataset.delUser));
    if (!(await confirmDialog(`${u.username} istifadəçisi silinsin? O, artıq daxil ola bilməyəcək.`, { title: 'İstifadəçini sil', ok: 'Sil', danger: true }))) return;
    try { await del(`/users/${u.id}`); toast(`${u.username} silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
  el.querySelector('[data-add-group]').addEventListener('click', () => groupForm(null));
  el.querySelectorAll('[data-edit-group]').forEach((b) => b.addEventListener('click', () =>
    groupForm(groups.find((g) => g.id === Number(b.dataset.editGroup)))));
  el.querySelectorAll('[data-del-group]').forEach((b) => b.addEventListener('click', async () => {
    const g = groups.find((x) => x.id === Number(b.dataset.delGroup));
    if (!(await confirmDialog(`«${g.name}» qrupu silinsin?`, { title: 'Qrupu sil', ok: 'Sil', danger: true }))) return;
    try { await del(`/groups/${g.id}`); toast(`«${g.name}» silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));

  // New account (user = null) or a new password for an existing one.
  function userForm(user, groups, first = false) {
    const defaultGroup = groups.find((g) => g.name === 'Resepşn') || groups.find((g) => !g.is_admin) || groups[0];
    openModal({
      title: user ? `${user.username} — şifrəni dəyiş` : 'İstifadəçi əlavə et',
      body: `
        <form class="form">
          ${user ? '' : `
            <label class="field"><span>İstifadəçi adı</span><input name="username" autocomplete="off" autocapitalize="off" required></label>
            ${first ? '<p class="hint">İlk istifadəçi administrator olur.</p>'
              : `<label class="field"><span>Qrup</span><select name="group_id">${groupOptions(defaultGroup.id)}</select></label>`}`}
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
          else await post('/users', { username: v.username, password: v.password, group_id: v.group_id ? Number(v.group_id) : null });
          close();
          toast(user ? 'Şifrə dəyişdirildi' : `${v.username} əlavə edildi`);
          // Changing your own password ends your session, and the first account turns the login on.
          if ((user && me?.id === user.id) || !me) location.reload();
          else changed();
        });
      },
    });
  }
}

function groupForm(group) {
  const g = group || { name: '', permissions: [], is_admin: false };
  openModal({
    title: group ? `«${group.name}» qrupu` : 'Yeni qrup',
    body: `
      <form class="form">
        <label class="field"><span>Qrupun adı</span><input name="name" value="${esc(g.name)}" required placeholder="məs. Gecə növbəsi"></label>
        ${g.is_admin ? '<p class="hint">Administratorlar hər şeyi edə bilər və istifadəçiləri idarə edir. Bu qrupun icazələri dəyişmir.</p>' : `
        <fieldset class="perm-list">
          <legend>İcazələr</legend>
          ${Object.entries(PERMISSIONS).map(([k, [label, desc]]) => `
            <label class="check"><input type="checkbox" name="perm" value="${k}" ${g.permissions.includes(k) ? 'checked' : ''}>
              <span><strong>${esc(label)}</strong><em>${esc(desc)}</em></span></label>`).join('')}
        </fieldset>
        <p class="hint">Otaq xəritəsini hamı görür. İstifadəçiləri və qrupları yalnız administratorlar idarə edir.</p>`}
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      const form = el.querySelector('form');
      const box = (k) => form.querySelector(`input[value="${k}"]`);
      // Working with reservations needs seeing them; unticking "view" unticks the rest.
      form.querySelectorAll('input[name=perm]').forEach((c) => c.addEventListener('change', () => {
        if (c.checked && NEEDS_VIEW.includes(c.value)) box('reservations.view').checked = true;
        if (!c.checked && c.value === 'reservations.view') NEEDS_VIEW.forEach((k) => { box(k).checked = false; });
      }));
      handleForm(form, async (v) => {
        const permissions = [...form.querySelectorAll('input[name=perm]:checked')].map((c) => c.value);
        const payload = { name: v.name, permissions };
        if (group) await put(`/groups/${group.id}`, payload); else await post('/groups', payload);
        close();
        toast(group ? 'Qrup yeniləndi' : `«${v.name}» əlavə edildi`);
        changed();
      });
    },
  });
}
