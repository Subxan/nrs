// Is the room ready for the guest who is coming today?
// For every booked reservation due today (or overdue) whose room is free now:
//   - room dirty / out of order, guest at the desk ("Qonaq gözləyir" pressed)   → level 'waiting' (red)
//   - room dirty / out of order, past the hotel's check-in time (default 14:00)  → level 'late'    (red)
//   - room dirty / out of order, before that                                     → level 'arriving' (yellow)
//   - room clean again while the guest is waiting                                → level 'ready'   (green: reception)
// Shown on the dashboard, in the corner cards (reception and housekeeping), on the housekeeping board and
// next to the arrival on the front desk.
import { db, getSettings } from './db.js';
import { today, nowStamp, writtenAt } from './util.js';

{
  const have = new Set(db.prepare('PRAGMA table_info(reservations)').all().map((c) => c.name));
  if (!have.has('guest_waiting_at')) db.exec('ALTER TABLE reservations ADD COLUMN guest_waiting_at TEXT');
}

// When a room was marked dirty, by whom and why ('left', 'moved' or '' for by hand): what housekeeping is told of.
db.exec("CREATE TABLE IF NOT EXISTS room_dirty (room_id INTEGER PRIMARY KEY, at TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '')");
export function markRoom(id, status, by = '', why = '') {
  db.prepare('UPDATE rooms SET housekeeping = ? WHERE id = ?').run(status, id);
  if (status === 'dirty') db.prepare('INSERT OR REPLACE INTO room_dirty(room_id, at, by, why) VALUES (?, ?, ?, ?)').run(id, writtenAt(), by, why);
}

/** "14:00" from the settings, or the default. */
export const checkinTime = () => (/^\d{2}:\d{2}$/.test(getSettings().checkin_time || '') ? getSettings().checkin_time : '14:00');

const minutesBetween = (a, b) => Math.max(0, Math.round((new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 60000));

/**
 * occupiedRoomIds: rooms with a guest in them now (a 12-hour stay or a checked-in reservation); their
 * next guest's problem is the room being occupied, not its cleaning.
 */
export function readinessAlerts(occupiedRoomIds = new Set()) {
  const t = today();
  const now = nowStamp();
  const late = now >= `${t} ${checkinTime()}`;
  const rows = db.prepare(`
    SELECT r.id AS reservation_id, r.guest_name, r.check_in, r.guest_waiting_at, rm.id AS room_id, rm.number AS room_number, rm.housekeeping
    FROM reservations r JOIN rooms rm ON rm.id = r.room_id
    WHERE r.status = 'booked' AND r.check_in <= ? AND r.check_out > ?
    ORDER BY CAST(rm.number AS INTEGER)`).all(t, t);
  const out = [];
  for (const r of rows) {
    if (occupiedRoomIds.has(r.room_id)) continue;
    const waiting = r.guest_waiting_at ? minutesBetween(r.guest_waiting_at, now) : null;
    if (r.housekeeping === 'clean') {
      if (waiting !== null) out.push({ ...r, level: 'ready', waiting_minutes: waiting });
      continue;
    }
    const level = waiting !== null ? 'waiting' : late || r.check_in < t ? 'late' : 'arriving';
    out.push({ ...r, level, waiting_minutes: waiting });
  }
  return out;
}

/** One line of text per alert, the same everywhere. */
export function readinessText(a) {
  const room = `Otaq ${a.room_number}`;
  const what = a.housekeeping === 'out_of_order' ? 'xidmətdən kənardır' : 'təmizlənməyib';
  const waited = a.waiting_minutes ? `${a.waiting_minutes} dəqiqədir gözləyir` : 'indicə gəlib, gözləyir';
  if (a.level === 'ready') return `${room} hazırdır — ${a.guest_name} ${waited}, girişini edin`;
  if (a.level === 'waiting') return `${room}: ${a.guest_name} ${waited} — otaq ${what}`;
  if (a.level === 'late') return `${room}: təmizlik gecikir — ${a.guest_name} bu gün gəlir (giriş ${checkinTime()}), otaq ${what}`;
  return `${room}: ${a.guest_name} bu gün gəlir — otaq ${what}, giriş saatına (${checkinTime()}) hazır olsun`;
}
