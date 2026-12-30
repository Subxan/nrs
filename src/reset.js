// "Bazanı sıfırla": the hotel begins for real after the trials. Everything that was recorded goes — guests, stays, bookings,
// money, shifts, bills, documents, and the staff except administrators. What the hotel was set up with stays: rooms and
// their prices, the menu, the settings, the groups. A full copy is put aside first (src/backup.js, copyBeforeReset).
import { db, tx } from './db.js';
import { confirmPassword } from './auth.js';
import { HttpError, nowStamp } from './util.js';
import { copyBeforeReset, removeUploads } from './backup.js';

// Children before their parents. A new table must be put into one of the two lists: test/reset.test.js checks it.
export const EMPTIED = ['pos_requests', 'pos_orders', 'pos_waiter_moves', 'pos_lines', 'guest_files', 'reservation_changes', 'stay_changes',
  'cash_moves', 'shift_changes', 'transactions', 'pos_checks', 'stays', 'reservations', 'guests', 'shifts', 'room_dirty', 'request_keys', 'phone_links'];
export const KEPT = ['settings', 'rooms', 'menu_categories', 'menu_items', 'menu_old_prices', 'user_groups', 'users', 'user_sessions', 'known_devices', 'staff'];

const count = (sql) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n;
const ADMINS = 'SELECT u.id FROM users u JOIN user_groups g ON g.id = u.group_id WHERE g.is_admin = 1';
const OTHER_STAFF = `staff WHERE user_id IS NULL OR user_id NOT IN (${ADMINS})`;
const OTHER_USERS = `users WHERE id NOT IN (${ADMINS})`;

const overview = () => ({
  goes: { guests: count('guests'), stays: count('stays'), reservations: count('reservations'), shifts: count('shifts'), money: count('transactions'),
    bills: count('pos_checks'), files: count('guest_files'), staff: count(OTHER_STAFF), users: count(OTHER_USERS) },
  stays: { rooms: count('rooms'), menu: count('menu_items'), groups: count('user_groups'),
    admins: db.prepare(`SELECT username FROM users WHERE id IN (${ADMINS}) ORDER BY username`).all().map((u) => u.username) },
});

let running = false;
export function registerResetRoutes({ route, who }) {
  route('GET', '/api/reset', 'admin', () => overview());

  route('POST', '/api/reset', 'admin', async ({ body, user }) => {
    if (!user) throw new HttpError(400, 'Əvvəlcə administrator hesabı yaradın');
    confirmPassword(user, String(body.password ?? ''));
    if (running) throw new HttpError(409, 'Sıfırlama artıq gedir. Bir az gözləyin.');
    running = true;
    try {
      const before = overview().goes;
      const copy = await copyBeforeReset(nowStamp()); // no copy, no reset
      const files = db.prepare('SELECT stored FROM guest_files').all().map((f) => f.stored);
      tx(() => {
        for (const t of EMPTIED) db.exec(`DELETE FROM ${t}`);
        db.exec(`DELETE FROM ${OTHER_STAFF}; DELETE FROM ${OTHER_USERS}; UPDATE rooms SET housekeeping = 'clean';`);
      });
      removeUploads(files);
      console.log(`Reset by ${who(user)}; the copy is ${copy}`);
      return { ok: true, gone: before, copy };
    } finally { running = false; }
  });
}
