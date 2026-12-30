// İşçilər: one list of everyone who works at the hotel. Each person has a role and a daily wage (paid from the
// drawer on the shift sheet); some also sign in to the app — a login (username, password, group) is attached
// to the person (staff.user_id). The cook or the guard can be on the list without a login.
// - Login details are seen and changed only by administrators; the list itself needs 'finance'.
// - Every account always has a person on the list: accounts made elsewhere (first start, the command line,
//   the old /api/users) get one the next time the list is read.
// - A person with a login and one without whose names read the same ("aynure" / "Aynurə") are shown as a
//   possible duplicate; an administrator merges them or marks them as different people.
import { db, tx, freshId } from './db.js';
import { HttpError, str, int, cents } from './util.js';
import { can, createUser, setPassword, setUserGroup, deleteUser, listGroups, userCount } from './auth.js';
import './shifts.js'; // creates the staff table

const cols = db.prepare('PRAGMA table_info(staff)').all().map((c) => c.name);
if (!cols.includes('user_id')) {
  db.exec(`ALTER TABLE staff ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
           CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_user ON staff(user_id) WHERE user_id IS NOT NULL;`);
}

/** "Aynurə" and "aynure" read the same: Azerbaijani letters folded to Latin, case and spaces ignored. */
export const foldName = (s) => String(s || '').toLocaleLowerCase('az')
  .replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g')
  .replace(/[^a-z0-9]/g, '');

// A role written on the list fits a group when they share a word stem ("Təmizlikçi" / "Təmizlik xidməti").
const STEMS = [['resep', 'qəbul', 'qebul'], ['temiz', 'xadim', 'hk'], ['menec', 'idare', 'direkt'], ['muhasib', 'hesab'], ['admin', 'sahib']];
function roleFits(role, group) {
  if (!role || !group || group.is_admin) return true;
  const r = foldName(role);
  const g = foldName(group.name);
  if (r === g || r.includes(g) || g.includes(r)) return true;
  return STEMS.some((stem) => stem.some((x) => r.includes(foldName(x))) && stem.some((x) => g.includes(foldName(x))));
}
const pretty = (u) => u.charAt(0).toLocaleUpperCase('az') + u.slice(1);

/** Gives every account a person on the list: an unlinked person with the same name and a fitting role, or a new one. */
export function ensureStaffForUsers() {
  db.prepare('UPDATE staff SET user_id = NULL WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users)').run();
  const users = db.prepare(`SELECT u.id, u.username, g.name AS group_name, g.is_admin FROM users u JOIN user_groups g ON g.id = u.group_id
                            WHERE u.id NOT IN (SELECT user_id FROM staff WHERE user_id IS NOT NULL) ORDER BY u.id`).all();
  if (!users.length) return;
  tx(() => {
    for (const u of users) {
      const free = db.prepare('SELECT * FROM staff WHERE user_id IS NULL AND active = 1').all();
      const match = free.find((s) => foldName(s.name) === foldName(u.username) && roleFits(s.role, { name: u.group_name, is_admin: u.is_admin }));
      if (match) { db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').run(u.id, match.id); continue; }
      let name = pretty(u.username);
      if (db.prepare('SELECT 1 FROM staff WHERE name = ?').get(name)) name = `${name} (${u.username})`;
      db.prepare('INSERT INTO staff(id, name, role, daily_wage, active, user_id) VALUES (?, ?, ?, 0, 1, ?)').run(freshId('staff'), name, u.group_name, u.id);
    }
  });
}
ensureStaffForUsers();

const notDuplicates = () => {
  try { return new Set(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'staff_not_dup'").get()?.value || '[]')); } catch { return new Set(); }
};
const pairKey = (a, b) => [a, b].sort((x, y) => x - y).join('-');

function staffInput(b, ex = {}) {
  const name = b.name === undefined ? ex.name : str(b.name, 60);
  if (!name) throw new HttpError(400, 'İşçinin adı tələb olunur');
  return {
    name,
    role: b.role === undefined ? ex.role || '' : str(b.role, 60),
    daily_wage: b.daily_wage === undefined ? ex.daily_wage || 0 : cents(b.daily_wage, 'Gündəlik əmək haqqı', { def: 0 }),
    active: b.active === undefined ? (ex.active ?? 1) : (b.active === false || b.active === 0 || b.active === '0' ? 0 : 1),
  };
}
const unique = (fn) => {
  try { return fn(); } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Bu adda işçi artıq var');
    throw e;
  }
};

/** The name on the staff list of a signed-in person. */
export const ownName = (user) => db.prepare('SELECT name FROM staff WHERE user_id = ?').get(user.id)?.name || pretty(user.username);

export function registerStaffRoutes({ route, forbidden, groupFor }) {
  const isAdmin = (user) => !user || can(user, 'admin');
  const needAdmin = (user) => { if (!isAdmin(user)) throw new HttpError(403, 'Sistemə girişi yalnız administrator idarə edir', 'forbidden'); };
  const staffById = (id) => {
    const s = db.prepare('SELECT * FROM staff WHERE id = ?').get(int(id, 'id'));
    if (!s) throw new HttpError(404, 'İşçi tapılmadı');
    return s;
  };
  const canSee = (user) => can(user, 'shift') || can(user, 'checkinout') || can(user, 'finance');

  // One's own name as others see it: everybody may correct theirs, also without a right to the list.
  route('POST', '/api/me', 'any', ({ body, user }) => {
    if (!user) throw new HttpError(400, 'Hesab yoxdur');
    ensureStaffForUsers();
    const name = str(body.name, 60);
    if (!name) throw new HttpError(400, 'Adınızı yazın');
    unique(() => db.prepare('UPDATE staff SET name = ? WHERE user_id = ?').run(name, user.id));
    return { name: ownName(user) };
  });

  // The list. Administrators also get each person's login (username, group); others only names, roles, wages.
  route('GET', '/api/staff', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    ensureStaffForUsers();
    const rows = db.prepare(`SELECT s.*, u.username, u.group_id, g.name AS group_name, g.is_admin
      FROM staff s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN user_groups g ON g.id = u.group_id
      ORDER BY s.active DESC, s.name`).all();
    const admin = isAdmin(user);
    return rows.map((s) => {
      const base = { id: s.id, name: s.name, role: s.role, daily_wage: s.daily_wage, active: s.active, has_login: !!s.user_id };
      if (!admin) return base;
      return { ...base, user_id: s.user_id, username: s.username, group_id: s.group_id, group_name: s.group_name,
        is_admin: !!s.is_admin, self: !!user && s.user_id === user.id };
    });
  });

  // People who may be the same person: one with a login, one without, names reading the same.
  route('GET', '/api/staff/duplicates', 'admin', () => {
    const rows = db.prepare(`SELECT s.*, u.username, g.name AS group_name FROM staff s LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN user_groups g ON g.id = u.group_id WHERE s.active = 1`).all();
    const skip = notDuplicates();
    const out = [];
    for (const a of rows.filter((r) => r.user_id)) {
      for (const b of rows.filter((r) => !r.user_id)) {
        if (foldName(a.username) !== foldName(b.name) && foldName(a.name) !== foldName(b.name)) continue;
        if (skip.has(pairKey(a.id, b.id))) continue;
        out.push({ login: { id: a.id, name: a.name, username: a.username, group_name: a.group_name, role: a.role, daily_wage: a.daily_wage },
          other: { id: b.id, name: b.name, role: b.role, daily_wage: b.daily_wage } });
      }
    }
    return out;
  });

  // A new person; with login {username, password, group_id} they can also sign in (administrators only).
  route('POST', '/api/staff', 'finance', ({ body, user }) => tx(() => {
    const s = staffInput(body);
    let userId = null;
    if (body.login) {
      needAdmin(user);
      userId = createUser(body.login.username, body.login.password, groupFor(body.login.group_id)).id;
    }
    const { lastInsertRowid } = unique(() => db.prepare('INSERT INTO staff(id, name, role, daily_wage, active, user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(freshId('staff'), s.name, s.role, s.daily_wage, 1, userId));
    return { ...db.prepare('SELECT * FROM staff WHERE id = ?').get(lastInsertRowid), first_login: !!userId && userCount() === 1 };
  }));

  // Details, and the login: login {username, password, group_id} adds one, login {group_id} changes the group,
  // login false removes it (the person stays on the list with their wage history).
  route('PUT', '/api/staff/:id', 'finance', ({ params, body, user }) => tx(() => {
    const ex = staffById(params.id);
    const s = staffInput(body, ex);
    if (ex.user_id && !s.active) {
      needAdmin(user);
      if (user && ex.user_id === user.id) throw new HttpError(400, 'Öz hesabınızı deaktiv edə bilməzsiniz');
    }
    unique(() => db.prepare('UPDATE staff SET name = ?, role = ?, daily_wage = ?, active = ? WHERE id = ?').run(s.name, s.role, s.daily_wage, s.active, ex.id));
    if (body.login === false || (!s.active && ex.user_id)) {
      if (ex.user_id) {
        needAdmin(user);
        deleteUser(ex.user_id, user?.id);
        db.prepare('UPDATE staff SET user_id = NULL WHERE id = ?').run(ex.id);
      }
    } else if (body.login) {
      needAdmin(user);
      const groupId = body.login.group_id ? int(body.login.group_id, 'Qrup', { min: 1 }) : null;
      if (!ex.user_id) {
        const u = createUser(body.login.username, body.login.password, groupFor(groupId));
        db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').run(u.id, ex.id);
      } else if (groupId) {
        const cur = db.prepare('SELECT group_id FROM users WHERE id = ?').get(ex.user_id);
        if (cur.group_id !== groupId) setUserGroup(ex.user_id, groupId, user?.id);
      }
    }
    return db.prepare('SELECT * FROM staff WHERE id = ?').get(ex.id);
  }));

  route('PUT', '/api/staff/:id/password', 'admin', ({ params, body }) => {
    const s = staffById(params.id);
    if (!s.user_id) throw new HttpError(400, 'Bu işçinin sistemə girişi yoxdur');
    setPassword(s.user_id, body.password);
    return { ok: true };
  });

  // Off the list. Someone who was paid stays in the history (hidden instead of deleted); a login is removed.
  route('DELETE', '/api/staff/:id', 'finance', ({ params, user }) => tx(() => {
    const s = staffById(params.id);
    if (s.user_id) {
      needAdmin(user);
      deleteUser(s.user_id, user?.id);
      db.prepare('UPDATE staff SET user_id = NULL WHERE id = ?').run(s.id);
    }
    const paid = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE staff_id = ?').get(s.id).n;
    if (paid) db.prepare('UPDATE staff SET active = 0 WHERE id = ?').run(s.id);
    else db.prepare('DELETE FROM staff WHERE id = ?').run(s.id);
  }));

  // The same person twice: the one without a login is folded into the one with it (wage payments move along).
  // The name written on the wage list wins (it has the proper spelling); the role stays the login's (what the
  // person does now); the wage comes from the wage list when the login's record has none.
  route('POST', '/api/staff/:id/merge', 'admin', ({ params, body }) => tx(() => {
    const keep = staffById(params.id);
    const other = staffById(body.other_id);
    if (keep.id === other.id) throw new HttpError(400, 'Eyni işçidir');
    if (other.user_id) throw new HttpError(400, 'Hər ikisinin girişi var — birləşdirmək olmaz');
    db.prepare('UPDATE transactions SET staff_id = ? WHERE staff_id = ?').run(keep.id, other.id);
    db.prepare('DELETE FROM staff WHERE id = ?').run(other.id);
    db.prepare('UPDATE staff SET name = ?, role = ?, daily_wage = ? WHERE id = ?')
      .run(other.name, keep.role || other.role, keep.daily_wage || other.daily_wage, keep.id);
    return db.prepare('SELECT * FROM staff WHERE id = ?').get(keep.id);
  }));

  route('POST', '/api/staff/not-duplicate', 'admin', ({ body }) => {
    const set = notDuplicates();
    set.add(pairKey(int(body.a, 'a'), int(body.b, 'b')));
    db.prepare("INSERT INTO settings(key, value) VALUES ('staff_not_dup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([...set]));
    return { ok: true };
  });

  // username → the name on the list, so screens show "Hikmət" where the login is "hikmet".
  route('GET', '/api/staff/names', 'any', () => Object.fromEntries(db.prepare(`SELECT u.username, s.name FROM staff s JOIN users u ON u.id = s.user_id`).all()
    .map((r) => [r.username, r.name])));

  return { groups: listGroups };
}
