// The groups that decide what each login may do. Administrators only; the «Qruplar və icazələr» tab of Ayarlar.
// People and their logins are on the «İşçilər» tab (settings.js).
import { icon } from '../icons.js';
import { get, put, post, del } from '../api.js';
import { esc, openModal, confirmDialog, handleForm, toast, PERMISSIONS } from '../ui.js';
import { changed } from '../actions.js';

const NEEDS_VIEW = ['reservations.edit', 'checkinout', 'folio'];

export async function staffSection(el, ctx) {
  const groups = await get('/groups');
  if (!ctx.isCurrent()) return;

  el.innerHTML = `
      <p class="sub">Hər işçinin girişi bir qrupa aiddir; nə edə biləcəyini qrupu müəyyən edir. İşçiləri və girişləri «İşçilər» bölməsində idarə edin.</p>
      <section class="card">
        <header class="card-head"><h2>Qruplar və icazələr</h2><span class="count">${groups.length}</span><span class="spacer"></span>
          <button class="btn small primary" data-add-group data-icon="plus">Qrup əlavə et</button></header>
        <ul class="list groups">${groups.map((g) => `
          <li>
            <div class="grow">
              <div class="name">${esc(g.name)} <span class="muted">· ${g.user_count} nəfər</span></div>
              <div class="perm-chips">${g.is_admin
                ? '<span class="perm-chip all">Bütün icazələr</span><span class="perm-chip all">İşçilər, girişlər və qruplar</span>'
                : g.permissions.length
                  ? g.permissions.map((p) => `<span class="perm-chip" title="${esc(PERMISSIONS[p]?.[1] || '')}">${esc(PERMISSIONS[p]?.[0] || p)}</span>`).join('')
                  : '<span class="muted">Yalnız otaq xəritəsinə baxa bilər</span>'}</div>
            </div>
            <div class="actions">
              <button class="btn small ghost" data-edit-group="${g.id}">${g.is_admin ? 'Adını dəyiş' : 'Düzəliş'}</button>
              ${g.is_admin ? '' : `<button class="icon-btn" title="Sil" data-del-group="${g.id}">${icon('close')}</button>`}
            </div>
          </li>`).join('')}</ul>
        <p class="hint">Hər kəs otaq xəritəsini görür (qonaq adları yalnız «Rezervasiyalara baxmaq» icazəsi ilə). Dəyişikliklər dərhal qüvvəyə minir.</p>
      </section>`;

  el.querySelector('[data-add-group]').addEventListener('click', () => groupForm(null));
  el.querySelectorAll('[data-edit-group]').forEach((b) => b.addEventListener('click', () =>
    groupForm(groups.find((g) => g.id === Number(b.dataset.editGroup)))));
  el.querySelectorAll('[data-del-group]').forEach((b) => b.addEventListener('click', async () => {
    const g = groups.find((x) => x.id === Number(b.dataset.delGroup));
    if (!(await confirmDialog(`«${g.name}» qrupu silinsin?`, { title: 'Qrupu sil', ok: 'Sil', okIcon: 'trash', icon: 'trash', danger: true }))) return;
    try { await del(`/groups/${g.id}`); toast(`«${g.name}» silindi`); changed(); } catch (e) { toast(e.message, 'error'); }
  }));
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
