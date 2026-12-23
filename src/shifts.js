// The shift sheet: what the hotel used to keep in Excel, one sheet per 24-hour shift (08:00 → 08:00).
// - 12-hour stays (walk-in guests, paid at the desk, the same room sold several times a day)
// - restaurant sales (on a guest's row or on their own), daily expenses and wages
// - opening and counted cash, and the totals at the bottom of the sheet
// Money is kept in the shared `transactions` table, so the Maliyyə reports include it:
//   room payments  = income / 'Otaq'      (stay_id set)
//   restaurant     = income / 'Restoran'  (stay_id set when it goes on a guest's row)
//   wages          = expense / 'Əmək haqqı' (staff_id set when paid to someone on the staff list)
import { readinessAlerts, readinessText } from './readiness.js';
import { db, tx, getSettings } from './db.js';
import { HttpError, nowStamp, str, int, oneOf } from './util.js';
import { can } from './auth.js';
import { initGuests, resolveGuest, assertNotBlacklisted, autoRegular } from './guests.js';

db.exec(`
CREATE TABLE IF NOT EXISTS shifts (
  id           INTEGER PRIMARY KEY,
  opened_at    TEXT    NOT NULL,
  opened_by    TEXT    NOT NULL DEFAULT '',
  opening_cash INTEGER NOT NULL DEFAULT 0,
  closed_at    TEXT,
  closed_by    TEXT,
  counted_cash INTEGER,
  notes        TEXT    NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stays (
  id         INTEGER PRIMARY KEY,
  shift_id   INTEGER REFERENCES shifts(id),
  room_id    INTEGER NOT NULL REFERENCES rooms(id),
  guest_name TEXT    NOT NULL,
  phone      TEXT    NOT NULL DEFAULT '',
  regular    INTEGER NOT NULL DEFAULT 0,
  persons    INTEGER NOT NULL DEFAULT 1,
  started_at TEXT    NOT NULL,
  due_at     TEXT    NOT NULL,
  ended_at   TEXT,
  price      INTEGER NOT NULL DEFAULT 0,
  status     TEXT    NOT NULL DEFAULT 'in' CHECK (status IN ('in','out','void')),
  notes      TEXT    NOT NULL DEFAULT '',
  created_by TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_stays_room ON stays(room_id, status);
CREATE INDEX IF NOT EXISTS idx_stays_shift ON stays(shift_id);
CREATE TABLE IF NOT EXISTS staff (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  role       TEXT    NOT NULL DEFAULT '',
  daily_wage INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1
);
`);
const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
if (!txCols.includes('shift_id')) {
  db.exec(`ALTER TABLE transactions ADD COLUMN shift_id INTEGER REFERENCES shifts(id);
           ALTER TABLE transactions ADD COLUMN stay_id INTEGER REFERENCES stays(id);
           ALTER TABLE transactions ADD COLUMN staff_id INTEGER REFERENCES staff(id);
           CREATE INDEX IF NOT EXISTS idx_tx_shift ON transactions(shift_id);
           CREATE INDEX IF NOT EXISTS idx_tx_stay ON transactions(stay_id);`);
}
initGuests();

export const WAGE = 'Əmək haqqı';
export const ROOM = 'Otaq';
export const RESTAURANT = 'Restoran';
const METHODS = ['cash', 'card', 'transfer'];

// ---- time stamps are local "YYYY-MM-DD HH:MM" strings, like the rest of the app
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
export function addHours(stamp, h) {
  const d = new Date(stamp.replace(' ', 'T') + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + Math.round(h * 60));
  return d.toISOString().slice(0, 16).replace('T', ' ');
}
function stampInput(v, name) {
  const s = str(v, 20).replace('T', ' ').slice(0, 16);
  if (!STAMP.test(s) || isNaN(Date.parse(s.replace(' ', 'T') + ':00Z'))) throw new HttpError(400, `${name} düzgün vaxt olmalıdır`);
  return s;
}
export const stayHours = () => Math.max(1, Math.min(72, Number(getSettings().stay_hours) || 12));
/** Blind count: reception counts the drawer without being told what should be in it (on unless turned off). */
export const blindCount = () => getSettings().blind_count !== '0';
/**
 * Price of one extra hour. Set in Settings; if not set, the room's rate spread over the stay length,
 * rounded up to 50 qəpik (30 ₼ / 12 saat → 2,50 ₼).
 */
export function hourRate(roomRate) {
  const set = Number(getSettings().hour_rate); // 10 ₼ unless changed in Settings
  if (set > 0) return set;
  return Math.ceil(roomRate / stayHours() / 50) * 50;
}

// ---- shifts
export const openShift = () => db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
export const currentShiftId = () => openShift()?.id ?? null;

/**
 * One drawer, one person: money goes only into the shift of whoever opened it. Finance (owner, manager,
 * accountant) and the no-accounts mode are not limited. Anyone else must take the shift over first.
 */
const sameName = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
export const privileged = (user) => !user || can(user, 'finance');
export function ownsShift(user, shift = openShift()) {
  return !shift || privileged(user) || (!!shift.opened_by && sameName(shift.opened_by, user.username));
}
export function assertOnDuty(user) {
  const s = openShift();
  if (!ownsShift(user, s)) {
    throw new HttpError(403, `Hazırda növbə ${s.opened_by || 'başqa işçi'}-dədir. Pul yazmaq üçün əvvəlcə növbəni təhvil alın.`, 'not_on_duty');
  }
}
/** Shifts a person may look at: their own (opened or closed by them); finance sees all. */
const mayView = (user, shift) => privileged(user) || sameName(shift.opened_by, user.username) || sameName(shift.closed_by, user.username);

function requireOpenShift(user) {
  const s = openShift();
  if (!s) throw new HttpError(409, 'Növbə açılmayıb. Əvvəlcə növbəni açın.', 'no_shift');
  if (user !== undefined) assertOnDuty(user);
  return s;
}

function shiftById(id) {
  const s = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Növbə tapılmadı');
  return s;
}

const lastCounted = () =>
  db.prepare('SELECT counted_cash FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.counted_cash ?? 0;

function stayById(id) {
  const s = db.prepare('SELECT * FROM stays WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Qalma tapılmadı');
  return s;
}

/** Who is in the room right now: an open 12-hour stay or a checked-in reservation. */
export function roomOccupant(roomId, excludeStayId = 0) {
  const stay = db.prepare(`SELECT guest_name FROM stays WHERE room_id = ? AND status = 'in' AND id != ?`).get(roomId, excludeStayId);
  if (stay) return stay.guest_name;
  return db.prepare(`SELECT guest_name FROM reservations WHERE room_id = ? AND status = 'checked_in'`).get(roomId)?.guest_name || null;
}

/** Open 12-hour stays, newest first (for the map, the front desk and conflict checks). */
export const activeStays = () =>
  db.prepare(`SELECT s.*, r.number AS room_number, r.rate AS room_rate,
                s.price - COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0
                                    AND t.type = 'income' AND t.category = 'Otaq'), 0) AS due
              FROM stays s JOIN rooms r ON r.id = s.room_id
              WHERE s.status = 'in' ORDER BY s.started_at`).all();

/** The group of a staff account ("Resepşn"), to show who is on duty; '' if unknown. */
const groupOf = (username) => (username
  ? db.prepare(`SELECT g.name FROM users u JOIN user_groups g ON g.id = u.group_id WHERE u.username = ? COLLATE NOCASE`).get(username)?.name || ''
  : '');

// ---- the sheet: everything recorded in one shift, laid out like the Excel sheet
function sheet(shiftId) {
  const shift = { ...shiftById(shiftId) };
  shift.opened_by_group = groupOf(shift.opened_by);
  shift.closed_by_group = groupOf(shift.closed_by);
  // The latest thing written in this shift, and by whom — so the owner can see the desk is active.
  const last = db.prepare(`SELECT created_at AS at, created_by AS by FROM transactions WHERE shift_id = ?
    UNION ALL SELECT created_at, created_by FROM stays WHERE shift_id = ? ORDER BY at DESC LIMIT 1`).get(shiftId, shiftId);
  shift.last_activity = last || null;
  const txs = db.prepare(`SELECT * FROM transactions WHERE shift_id = ? ORDER BY id`).all(shiftId);
  const live = txs.filter((t) => !t.voided);
  const sum = (list) => list.reduce((a, t) => a + t.amount, 0);

  // Stays started in this shift, plus earlier ones that were paid in it.
  const stays = db.prepare(`
    SELECT s.*, r.number AS room_number FROM stays s JOIN rooms r ON r.id = s.room_id
    WHERE s.shift_id = ? OR s.id IN (SELECT stay_id FROM transactions WHERE shift_id = ? AND stay_id IS NOT NULL)
    ORDER BY s.started_at, s.id`).all(shiftId, shiftId).map((s) => {
    const mine = live.filter((t) => t.stay_id === s.id);
    const by = (cat, m) => sum(mine.filter((t) => t.category === cat && t.method === m));
    const paidAll = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS a FROM transactions
                                WHERE stay_id = ? AND voided = 0 AND type = 'income' AND category = ?`).get(s.id, ROOM).a;
    return {
      ...s,
      room_cash: by(ROOM, 'cash'), room_pos: by(ROOM, 'card'), room_transfer: by(ROOM, 'transfer'),
      res_cash: by(RESTAURANT, 'cash'), res_pos: by(RESTAURANT, 'card'), res_transfer: by(RESTAURANT, 'transfer'),
      total: sum(mine),
      // What the guest ordered (each restaurant entry on their row), so the sheet shows more than a sum.
      orders: mine.filter((t) => t.category === RESTAURANT).map((t) => ({
        id: t.id, description: t.description === `${s.guest_name} · otaq ${s.room_number}` ? '' : t.description,
        amount: t.amount, method: t.method, created_at: t.created_at, created_by: t.created_by,
      })),
      due: s.status === 'void' ? 0 : s.price - paidAll,
      earlier_shift: s.shift_id !== shiftId,
    };
  });

  const restaurant = txs.filter((t) => t.type === 'income' && t.category === RESTAURANT && !t.stay_id);
  const otherIncome = txs.filter((t) => t.type === 'income' && !t.stay_id && t.category !== RESTAURANT);
  const reservationMoney = txs.filter((t) => t.type === 'payment' || t.type === 'refund' || t.type === 'charge');
  const expenses = txs.filter((t) => t.type === 'expense' && t.category !== WAGE);
  const wages = txs.filter((t) => t.type === 'expense' && t.category === WAGE);

  // Totals, like the bottom of the Excel sheet.
  const byMethod = (list) => Object.fromEntries(METHODS.map((m) => [m, sum(list.filter((t) => t.method === m))]));
  const roomTx = live.filter((t) => t.type === 'income' && t.category === ROOM);
  const resTx = live.filter((t) => t.type === 'income' && t.category === RESTAURANT);
  const otherTx = live.filter((t) => t.type === 'income' && t.category !== ROOM && t.category !== RESTAURANT);
  const payTx = live.filter((t) => t.type === 'payment');
  const refundTx = live.filter((t) => t.type === 'refund');
  const expTx = live.filter((t) => t.type === 'expense' && t.category !== WAGE);
  const wageTx = live.filter((t) => t.type === 'expense' && t.category === WAGE);
  const ins = [...roomTx, ...resTx, ...otherTx, ...payTx];
  const outs = [...expTx, ...wageTx, ...refundTx];
  const income = sum(ins) - sum(refundTx);
  const inBy = byMethod(ins);
  const outBy = byMethod(outs);
  const expected_cash = shift.opening_cash + inBy.cash - outBy.cash;
  const summary = {
    room: sum(roomTx), room_by: byMethod(roomTx),
    restaurant: sum(resTx), restaurant_by: byMethod(resTx),
    other_income: sum(otherTx),
    reservations: sum(payTx) - sum(refundTx),
    income,
    expenses: sum(expTx),
    wages: sum(wageTx),
    net: income - sum(expTx) - sum(wageTx),
    in_by: inBy, out_by: outBy,
    opening_cash: shift.opening_cash,
    expected_cash,
    counted_cash: shift.counted_cash,
    difference: shift.counted_cash == null ? null : shift.counted_cash - expected_cash,
    stays: stays.filter((s) => !s.earlier_shift && s.status !== 'void').length,
  };
  // Handover: what this shift started with against what the previous shift counted.
  const prev = db.prepare('SELECT counted_cash FROM shifts WHERE id < ? AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(shiftId);
  summary.handover_diff = prev && prev.counted_cash != null ? shift.opening_cash - prev.counted_cash : null;
  return { shift, stays, restaurant, other_income: otherIncome, reservation_money: reservationMoney, expenses, wages, summary };
}

// ---- staff (for paying daily wages from a list)

// ---- routes
export function registerShiftRoutes({ route, requirePerm, insertTx, roomById, who, forbidden }) {
  const canSee = (user) => can(user, 'shift') || can(user, 'checkinout') || can(user, 'finance');
  const money = (v, name) => int(v, name, { min: 0, def: 0 });

  // The open shift (with its sheet), or what the next one would start with.
  // With blind count on, while the shift is open only the finance permission sees what the drawer should
  // hold; reception counts first and sees the difference after closing.
  const forViewer = (data, user) => {
    if (!data.shift.closed_at && blindCount() && !can(user, 'finance')) {
      data.summary = { ...data.summary, expected_cash: null, difference: null };
      data.blind = true;
    }
    return data;
  };
  // Handover: the previous shift's note and who handed over, plus the guests still in the hotel.
  const handover = (beforeId) => {
    const prev = db.prepare(`SELECT id, closed_at, closed_by, counted_cash, notes FROM shifts
      WHERE closed_at IS NOT NULL ${beforeId ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT 1`).get(...(beforeId ? [beforeId] : [])) || null;
    return { previous: prev };
  };
  const extras = () => ({ stay_hours: stayHours(), blind_count: blindCount(), in_house: activeStays() });

  route('GET', '/api/shift/current', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    const s = openShift();
    if (s && !ownsShift(user, s)) {
      // Someone else's shift: who and since when, nothing of its money. They can take it over.
      const { shift } = sheet(s.id);
      return { open: true, mine: false, shift: { id: shift.id, opened_at: shift.opened_at, opened_by: shift.opened_by,
        opened_by_group: shift.opened_by_group }, ...extras() };
    }
    if (s) return { open: true, mine: true, ...forViewer(sheet(s.id), user), ...handover(s.id), ...extras() };
    // Blind count: the person taking over counts the drawer without being told what was handed over.
    const blind = blindCount() && !privileged(user);
    const h = handover(0);
    if (blind && h.previous) h.previous = { ...h.previous, counted_cash: null };
    return { open: false, suggested_opening_cash: blind ? null : lastCounted(), ...h, ...extras() };
  });

  // ---- the owner's dashboard: everything at a glance (finance permission)
  route('GET', '/api/dashboard', 'finance', () => {
    const now = nowStamp();
    const day = now.slice(0, 10);
    const open = openShift();
    const cur = open ? sheet(open.id) : null;
    const stays = activeStays();

    // Rooms: occupied by a 12-hour stay or a checked-in reservation.
    const rooms = db.prepare(`SELECT id, number, type, housekeeping FROM rooms ORDER BY CAST(number AS INTEGER), number`).all();
    const resIn = db.prepare(`SELECT r.id, r.room_id, r.guest_name, r.check_out, r.late_until, rm.number AS room_number
      FROM reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.status = 'checked_in'`).all();
    const busy = new Set([...stays.map((x) => x.room_id), ...resIn.map((x) => x.room_id)]);
    const roomStats = {
      total: rooms.length, occupied: busy.size,
      free: rooms.filter((r) => !busy.has(r.id) && r.housekeeping === 'clean').length,
      dirty: rooms.filter((r) => r.housekeeping === 'dirty').length,
      out_of_order: rooms.filter((r) => r.housekeeping === 'out_of_order').length,
    };
    const roomState = rooms.map((r) => ({ number: r.number, state: busy.has(r.id) ? 'occupied' : r.housekeeping === 'clean' ? 'free' : r.housekeeping }));

    // Money, from the shared transactions table (all shifts and reservations).
    const flow = (from, to) => db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN type IN ('income','payment') THEN amount WHEN type = 'refund' THEN -amount ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expenses
      FROM transactions WHERE voided = 0 AND date >= ? AND date <= ?`).get(from, to);
    const back = (n) => { const d = new Date(day + 'T12:00'); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
    const todayFlow = flow(day, day);
    const monthFlow = flow(day.slice(0, 8) + '01', day);
    const week = Array.from({ length: 7 }, (_, i) => { const d = back(6 - i); return { date: d, ...flow(d, d) }; });

    // Reservations due today.
    const arrivals = db.prepare(`SELECT COUNT(*) AS n FROM reservations WHERE status = 'booked' AND check_in <= ?`).get(day).n;
    const departures = db.prepare(`SELECT COUNT(*) AS n FROM reservations WHERE status = 'checked_in' AND check_out <= ?`).get(day).n;

    // Recent shifts with their cash and handover gaps.
    const recent = db.prepare('SELECT id FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 6').all().map(({ id }) => {
      const { shift, summary: m } = sheet(id);
      return { id, opened_at: shift.opened_at, opened_by: shift.opened_by, closed_at: shift.closed_at, closed_by: shift.closed_by,
        income: m.income, net: m.net, difference: m.difference, handover_diff: m.handover_diff };
    });

    // What needs attention.
    const alerts = [];
    const overdue = stays.filter((x) => x.due_at <= now);
    for (const x of overdue) alerts.push({ kind: 'overdue', level: 'bad', text: `Otaq ${x.room_number}: ${x.guest_name} — vaxtı ${x.due_at.slice(11)}-da bitib` });
    for (const x of stays.filter((x) => x.due > 0)) alerts.push({ kind: 'debt', level: 'warn', text: `Otaq ${x.room_number}: ${x.guest_name} — borc` , amount: x.due });
    for (const r of recent) {
      if (r.difference) alerts.push({ kind: 'cash', level: r.difference < 0 ? 'bad' : 'warn', text: `Növbə #${r.id} (${r.closed_by || 'naməlum'}): kassa fərqi`, amount: r.difference, href: `#/shift/${r.id}` });
      if (r.handover_diff) alerts.push({ kind: 'handover', level: 'warn', text: `Növbə #${r.id}: təhvil fərqi`, amount: r.handover_diff, href: `#/shift/${r.id}` });
    }
    if (cur && cur.shift.opened_at.slice(0, 10) < back(1)) alerts.push({ kind: 'long', level: 'warn', text: `Növbə #${cur.shift.id} 24 saatdan çoxdur açıqdır`, href: '#/shift' });
    if (!cur) alerts.push({ kind: 'noshift', level: 'warn', text: 'Hazırda açıq növbə yoxdur — pul yazıla bilməz', href: '#/shift' });
    // Today's guests whose room isn't ready (or is ready while they wait) come first.
    const ready = readinessAlerts(busy).map((x) => ({
      kind: `room_${x.level}`, level: x.level === 'arriving' ? 'warn' : x.level === 'ready' ? 'good' : 'bad', text: readinessText(x),
      href: x.level === 'ready' ? `#/reservations/${x.reservation_id}` : '#/housekeeping',
    }));
    alerts.unshift(...ready.filter((x) => x.level !== 'warn'));
    alerts.push(...ready.filter((x) => x.level === 'warn'));
    if (roomStats.dirty) alerts.push({ kind: 'dirty', level: 'info', text: `${roomStats.dirty} otaq təmizlənməlidir`, href: '#/housekeeping' });

    // Latest entries, with who made them.
    const activity = db.prepare(`SELECT t.id, t.type, t.category, t.description, t.amount, t.method, t.created_at, t.created_by, t.voided
      FROM transactions t ORDER BY t.id DESC LIMIT 10`).all();

    return {
      now,
      shift: cur ? { ...cur.shift, summary: cur.summary } : null,
      rooms: roomStats, room_state: roomState,
      guests: { stays: stays.length, reservations: resIn.length, arrivals, departures,
        soon: stays.filter((x) => x.due_at > now && x.due_at <= addHours(now, 1)).length, overdue: overdue.length },
      money: { today: todayFlow, month: monthFlow, week },
      recent_shifts: recent,
      alerts,
      activity,
    };
  });

  route('GET', '/api/stays/active', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    return { now: nowStamp(), stays: activeStays() };
  });

  const counted = (body, label) => {
    if (body.counted_cash === undefined || body.counted_cash === '' || body.counted_cash === null) {
      throw new HttpError(400, 'Kassadakı nağd pulu sayıb yazın');
    }
    return money(body.counted_cash, label);
  };
  const openNew = (user, opening) => Number(db.prepare('INSERT INTO shifts(opened_at, opened_by, opening_cash) VALUES (?, ?, ?)')
    .run(nowStamp(), who(user), opening).lastInsertRowid);

  // Taking over after a normal close: the incoming person counts the drawer; that is their opening cash.
  // A gap with what the last shift counted shows as "Təhvil fərqi".
  route('POST', '/api/shift/open', 'shift', ({ body, user }) => tx(() => {
    if (openShift()) throw new HttpError(409, 'Növbə artıq açıqdır.');
    const opening = body.opening_cash === undefined || body.opening_cash === '' ? lastCounted() : money(body.opening_cash, 'Kassada olan nağd');
    return sheet(openNew(user, opening));
  }));

  // Only the person on duty (or finance) closes their shift.
  route('POST', '/api/shift/close', 'shift', ({ body, user }) => tx(() => {
    const s = requireOpenShift();
    if (!ownsShift(user, s)) {
      throw new HttpError(403, `Bu növbə ${s.opened_by || 'başqa işçi'}-dədir. Onu "Növbəni təhvil al" ilə qəbul edin.`, 'not_on_duty');
    }
    db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ?, counted_cash = ?, notes = ? WHERE id = ?')
      .run(nowStamp(), who(user), counted(body, 'Sayılan nağd'), str(body.notes, 2000), s.id);
    return sheet(s.id);
  }));

  // The other person left without closing: the incoming one counts the drawer, which closes that shift with
  // their count and opens theirs with the same money, in one step.
  route('POST', '/api/shift/takeover', 'shift', ({ body, user }) => tx(() => {
    const s = requireOpenShift();
    if (user && s.opened_by && sameName(s.opened_by, user.username)) throw new HttpError(400, 'Bu növbə onsuz da sizindir.');
    const cash = counted(body, 'Sayılan nağd');
    const note = [`Növbəni ${who(user) || '—'} təhvil aldı (bağlanmamışdı).`, str(body.notes, 1500)].filter(Boolean).join(' ');
    db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ?, counted_cash = ?, notes = ? WHERE id = ?')
      .run(nowStamp(), who(user), cash, s.notes ? `${s.notes}\n${note}` : note, s.id);
    const old = sheet(s.id).summary;
    return { closed_id: s.id, handed_over_by: s.opened_by, difference: old.difference, ...sheet(openNew(user, cash)) };
  }));

  route('GET', '/api/shifts', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    // Reception sees only their own shifts; finance sees everyone's.
    return db.prepare('SELECT * FROM shifts ORDER BY id DESC LIMIT 90').all().filter((s) => mayView(user, s)).map((s) => {
      const { summary } = forViewer(sheet(s.id), user);
      return { ...s, income: summary.income, expenses: summary.expenses + summary.wages, net: summary.net,
        expected_cash: summary.expected_cash, difference: summary.difference, stays: summary.stays,
        handover_diff: summary.handover_diff };
    });
  });

  // All shifts in a period with their totals, for the owner/administrator: one row per shift, the period's
  // totals, and per person (who closed the shift) how many shifts, the takings and the cash differences.
  route('GET', '/api/shifts/report', 'finance', ({ query }) => {
    const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : '0000-00-00';
    const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : '9999-12-31';
    const all = db.prepare(`SELECT * FROM shifts WHERE substr(opened_at, 1, 10) BETWEEN ? AND ? ORDER BY id DESC`).all(from, to)
      .map((sh) => {
        const { summary: m, shift: full } = sheet(sh.id);
        return {
          id: sh.id, opened_at: sh.opened_at, opened_by: sh.opened_by, closed_at: sh.closed_at, closed_by: sh.closed_by,
          opened_by_group: full.opened_by_group, last_activity: full.last_activity,
          notes: sh.notes, stays: m.stays, room: m.room, restaurant: m.restaurant, other: m.other_income + m.reservations,
          income: m.income, expenses: m.expenses, wages: m.wages, net: m.net,
          cash_in: m.in_by.cash, card_in: m.in_by.card - m.out_by.card, transfer_in: m.in_by.transfer - m.out_by.transfer,
          handover_diff: m.handover_diff, opening_cash: m.opening_cash, expected_cash: m.expected_cash, counted_cash: m.counted_cash, difference: m.difference,
          person: sh.closed_by || sh.opened_by || 'naməlum',
        };
      });
    // One employee's shifts (the one who closed it, or opened it while it is still open).
    const person = str(query.person, 60);
    const rows = person ? all.filter((r) => sameName(r.person, person)) : all;
    const keys = ['stays', 'room', 'restaurant', 'other', 'income', 'expenses', 'wages', 'net', 'cash_in', 'card_in', 'transfer_in'];
    const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((a, r) => a + r[k], 0)]));
    const closed = rows.filter((r) => r.closed_at);
    totals.shifts = rows.length;
    totals.difference = closed.reduce((a, r) => a + r.difference, 0);
    totals.shortages = closed.filter((r) => r.difference < 0).length;
    totals.surplus = closed.filter((r) => r.difference > 0).reduce((a, r) => a + r.difference, 0);
    totals.shortage = -closed.filter((r) => r.difference < 0).reduce((a, r) => a + r.difference, 0);
    totals.handover_diff = rows.reduce((a, r) => a + (r.handover_diff || 0), 0);
    // Every employee of the period (whatever the filter), with their cash differences.
    const people = new Map();
    for (const r of all) {
      const p = people.get(r.person) || { name: r.person, shifts: 0, open: 0, income: 0, difference: 0, shortage: 0, shortages: 0, surplus: 0, surpluses: 0, handover_diff: 0 };
      p.shifts += 1;
      p.income += r.income;
      p.handover_diff += r.handover_diff || 0;
      if (!r.closed_at) p.open += 1;
      else {
        p.difference += r.difference;
        if (r.difference < 0) { p.shortage += -r.difference; p.shortages += 1; }
        if (r.difference > 0) { p.surplus += r.difference; p.surpluses += 1; }
      }
      people.set(r.person, p);
    }
    return { from: query.from || '', to: query.to || '', person, rows, totals, by_person: [...people.values()].sort((a, b) => b.shifts - a.shifts) };
  });

  route('GET', '/api/shifts/:id', 'any', ({ params, user }) => {
    if (!canSee(user)) throw forbidden();
    const sh = shiftById(int(params.id, 'id'));
    if (!mayView(user, sh)) throw new HttpError(403, 'Bu başqa işçinin növbəsidir.', 'forbidden');
    return { ...forViewer(sheet(sh.id), user), stay_hours: stayHours() };
  });

  // ---- 12-hour stays
  route('POST', '/api/stays', 'checkinout', ({ body, user }) => tx(() => {
    const shift = requireOpenShift(user);
    const room = roomById(int(body.room_id, 'Otaq', { min: 1 }));
    const guest_name = str(body.guest_name, 120);
    if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
    if (room.housekeeping === 'out_of_order') throw new HttpError(409, `Otaq ${room.number} xidmətdən kənardır.`);
    const occ = roomOccupant(room.id);
    if (occ) throw new HttpError(409, `Otaq ${room.number} doludur (${occ}). Əvvəlcə həmin qonağın çıxışını edin.`);
    if (room.housekeeping === 'dirty' && !body.force) {
      throw new HttpError(409, `Otaq ${room.number} çirkli kimi qeyd olunub.`, 'room_dirty');
    }
    const now = nowStamp();
    const started = body.started_at ? stampInput(body.started_at, 'Giriş vaxtı') : now;
    if (started > addHours(now, 0.1)) throw new HttpError(400, 'Giriş vaxtı gələcəkdə ola bilməz');
    const hours = stayHours();
    const due = addHours(started, hours);
    const booked = db.prepare(`SELECT guest_name, check_in FROM reservations
                               WHERE room_id = ? AND status = 'booked' AND check_in <= ? AND check_out > ?`)
      .get(room.id, due.slice(0, 10), started.slice(0, 10));
    if (booked && !body.force) {
      throw new HttpError(409, `Otaq ${room.number} ${booked.check_in} tarixinə ${booked.guest_name} üçün bron edilib.`, 'room_reserved');
    }
    const price = body.price === undefined || body.price === '' ? room.rate : money(body.price, 'Qiymət');
    const phone = str(body.phone, 50);
    const guest_id = resolveGuest({ guest_id: body.guest_id, name: guest_name, phone, regular: !!body.regular }, who(user));
    assertNotBlacklisted(guest_id, user, !!body.force_blacklist);
    const regular = db.prepare('SELECT regular FROM guests WHERE id = ?').get(guest_id).regular;
    const cash = money(body.cash, 'Nağd');
    const pos = money(body.pos, 'POS');
    const transfer = money(body.transfer, 'Köçürmə');
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO stays(shift_id, room_id, guest_name, phone, regular, persons, started_at, due_at, price, notes, created_by, guest_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(shift.id, room.id, guest_name, phone, regular,
        int(body.persons, 'Nəfər', { min: 1, max: 20, def: 1 }), started, due, price, str(body.notes, 500), who(user), guest_id);
    const id = Number(lastInsertRowid);
    autoRegular(guest_id); // the 3rd visit makes the guest DM
    payStay(id, { cash, pos, transfer }, user);
    return sheet(shift.id).stays.find((s) => s.id === id);
  }));

  function payStay(stayId, { cash = 0, pos = 0, transfer = 0, category = ROOM }, user) {
    const s = stayById(stayId);
    const room = roomById(s.room_id);
    for (const [method, amount] of [['cash', cash], ['card', pos], ['transfer', transfer]]) {
      if (amount > 0) {
        insertTx({ type: 'income', category, description: `${s.guest_name} · otaq ${room.number}`,
          amount, method, by: who(user), stay_id: s.id });
      }
    }
  }

  route('POST', '/api/stays/:id/pay', 'checkinout', ({ params, body, user }) => tx(() => {
    requireOpenShift(user);
    const s = stayById(int(params.id, 'id'));
    if (s.status === 'void') throw new HttpError(400, 'Bu qalma ləğv edilib.');
    const amounts = { cash: money(body.cash, 'Nağd'), pos: money(body.pos, 'POS'), transfer: money(body.transfer, 'Köçürmə') };
    if (!(amounts.cash + amounts.pos + amounts.transfer > 0)) throw new HttpError(400, 'Sıfırdan böyük məbləğ daxil edin');
    payStay(s.id, amounts, user);
    return stayById(s.id);
  }));

  // One 12-hour stay with everything written on it: room payments, restaurant orders, voided entries (who, when).
  route('GET', '/api/stays/:id', 'any', ({ params, user }) => {
    if (!canSee(user) && !can(user, 'guests')) throw forbidden();
    const s = stayById(int(params.id, 'id'));
    const transactions = db.prepare(`SELECT id, type, category, description, amount, method, created_at, created_by, voided, voided_at, voided_by, shift_id
      FROM transactions WHERE stay_id = ? ORDER BY id`).all(s.id);
    const live = transactions.filter((t) => !t.voided);
    const sumOf = (cat) => live.filter((t) => t.category === cat).reduce((a, t) => a + t.amount, 0);
    return { ...s, room_number: roomById(s.room_id).number, transactions,
      room_paid: sumOf(ROOM), restaurant: sumOf(RESTAURANT), due: s.status === 'void' ? 0 : s.price - sumOf(ROOM) };
  });

  route('PUT', '/api/stays/:id', 'checkinout', ({ params, body, user }) => {
    assertOnDuty(user);
    const s = stayById(int(params.id, 'id'));
    const guest_name = body.guest_name === undefined ? s.guest_name : str(body.guest_name, 120);
    if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
    const phone = body.phone === undefined ? s.phone : str(body.phone, 50);
    // A corrected name or number may be another guest; the same guest keeps their link.
    const sameGuest = s.guest_id && guest_name === s.guest_name && phone === s.phone && !body.guest_id;
    const guest_id = sameGuest ? s.guest_id : resolveGuest({ guest_id: body.guest_id, name: guest_name, phone }, who(user));
    db.prepare('UPDATE stays SET guest_id = ? WHERE id = ?').run(guest_id, s.id);
    // DM is the guest's (automatic from the 3rd visit, or set by a manager on the guest's page), not typed here.
    const regular = autoRegular(guest_id);
    db.prepare('UPDATE stays SET guest_name = ?, phone = ?, regular = ?, persons = ?, notes = ?, price = ? WHERE id = ?').run(
      guest_name,
      phone,
      regular,
      body.persons === undefined ? s.persons : int(body.persons, 'Nəfər', { min: 1, max: 20 }),
      body.notes === undefined ? s.notes : str(body.notes, 500),
      body.price === undefined || s.status === 'void' ? s.price : money(body.price, 'Qiymət'),
      s.id);
    return stayById(s.id);
  });

  // Another 12 hours: the price grows by the room's rate (or the given amount), paid now or later.
  route('POST', '/api/stays/:id/extend', 'checkinout', ({ params, body, user }) => tx(() => {
    requireOpenShift(user);
    const s = stayById(int(params.id, 'id'));
    if (s.status !== 'in') throw new HttpError(400, 'Yalnız oteldə olan qonağın qalmasını uzatmaq olar.');
    // By the hour (guest stays 2 more hours) or a whole stay; the price defaults to hours × hourly rate,
    // or the room rate for a whole stay, and can be given.
    const hours = body.hours === undefined || body.hours === '' ? stayHours() : int(body.hours, 'Saat', { min: 1, max: 72 });
    const rate = roomById(s.room_id).rate;
    const add = body.price === undefined || body.price === '' ? (hours === stayHours() ? rate : hours * hourRate(rate)) : money(body.price, 'Qiymət');
    db.prepare('UPDATE stays SET due_at = ?, price = price + ? WHERE id = ?').run(addHours(s.due_at, hours), add, s.id);
    payStay(s.id, { cash: money(body.cash, 'Nağd'), pos: money(body.pos, 'POS'), transfer: money(body.transfer, 'Köçürmə') }, user);
    return stayById(s.id);
  }));

  route('POST', '/api/stays/:id/checkout', 'checkinout', ({ params, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    if (s.status !== 'in') throw new HttpError(400, 'Qonaq artıq çıxış edib.');
    db.prepare(`UPDATE stays SET status = 'out', ended_at = ?, ended_by = ? WHERE id = ?`).run(nowStamp(), who(user), s.id);
    db.prepare(`UPDATE rooms SET housekeeping = 'dirty' WHERE id = ?`).run(s.room_id);
    return stayById(s.id);
  }));

  // A mistaken entry: the stay and its payments are voided (kept in history). Only within the open shift
  // for reception; afterwards it needs the finance permission.
  route('POST', '/api/stays/:id/void', 'checkinout', ({ params, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    if (s.status === 'void') throw new HttpError(400, 'Bu qalma artıq ləğv edilib.');
    if (s.shift_id !== currentShiftId()) requirePerm(user, 'finance');
    assertOnDuty(user);
    db.prepare(`UPDATE stays SET status = 'void', ended_at = COALESCE(ended_at, ?) WHERE id = ?`).run(nowStamp(), s.id);
    db.prepare(`UPDATE transactions SET voided = 1, voided_by = ?, voided_at = ? WHERE stay_id = ? AND voided = 0`)
      .run(who(user), nowStamp(), s.id);
    return stayById(s.id);
  }));

  // ---- restaurant, expenses and wages on the sheet
  const methodOf = (v) => oneOf(v || 'cash', METHODS, 'Ödəmə üsulu');
  const positive = (v, name) => {
    const a = money(v, name);
    if (a <= 0) throw new HttpError(400, 'Məbləğ sıfırdan böyük olmalıdır');
    return a;
  };

  route('POST', '/api/shift/restaurant', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    const amount = positive(body.amount, 'Məbləğ');
    let stay_id = null;
    let description = str(body.description, 200);
    if (body.stay_id) {
      const s = stayById(int(body.stay_id, 'Qalma', { min: 1 }));
      if (s.status === 'void') throw new HttpError(400, 'Bu qalma ləğv edilib.');
      stay_id = s.id;
      description ||= `${s.guest_name} · otaq ${roomById(s.room_id).number}`;
    }
    const id = insertTx({ type: 'income', category: RESTAURANT, description, amount, method: methodOf(body.method), by: who(user), stay_id });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  route('POST', '/api/shift/expense', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    const category = str(body.category, 60) || 'Digər';
    if (category === WAGE) throw new HttpError(400, 'Əmək haqqını "Əmək haqqı" düyməsi ilə yazın');
    const id = insertTx({ type: 'expense', category, description: str(body.description, 200),
      amount: positive(body.amount, 'Məbləğ'), method: methodOf(body.method), by: who(user) });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  route('POST', '/api/shift/wage', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    let staff_id = null;
    let name = str(body.name, 60);
    if (body.staff_id) {
      const st = db.prepare('SELECT * FROM staff WHERE id = ?').get(int(body.staff_id, 'İşçi', { min: 1 }));
      if (!st) throw new HttpError(404, 'İşçi tapılmadı');
      staff_id = st.id;
      name = st.name;
    }
    if (!name) throw new HttpError(400, 'Kimə verildiyini yazın');
    const note = str(body.description, 150);
    // Daily wages are always paid in cash from the drawer (never by POS).
    const id = insertTx({ type: 'expense', category: WAGE, description: note ? `${name} — ${note}` : name,
      amount: positive(body.amount, 'Məbləğ'), method: 'cash', by: who(user), staff_id });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  // The staff list (İşçilər) and its logins: src/staff.js.
}

