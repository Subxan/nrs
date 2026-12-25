// Made-up guests with a history, for trying the guest base locally: returning guests (some many times),
// regulars (DM), a blacklisted guest, guests with a note, two different people with the same name.
//   npm run demo-guests            adds them (once; running again changes nothing)
//   npm run demo-guests -- --remove   removes everything this script added
// Their past 12-hour stays (October–December 2026) belong to no shift, so shift reports stay as they were;
// the payments do show in the money page for those days. Everything added is marked created_by = 'demo'.
// Refuses to run on the hosted server.
import path from 'node:path';

const dbPath = path.resolve(process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotel.db'));
const localData = path.resolve(process.cwd(), 'data');
if (process.env.NODE_ENV === 'production' || dbPath.startsWith('/data') || !dbPath.startsWith(localData + path.sep)) {
  console.error(`Test qonaqları yalnız lokal bazada yaradılır (data/ qovluğu). Baza: ${dbPath}`);
  process.exit(1);
}

const { db, tx } = await import('../src/db.js');
await import('../src/shifts.js'); // stays table, then the guest tables
const { phoneKey, docKey } = await import('../src/guests.js');
const { foldText } = await import('../src/util.js');

const DEMO = 'demo';

if (process.argv.includes('--remove')) {
  tx(() => {
    // The made-up past stays: those of demo guests that belong to no shift.
    const mine = `SELECT id FROM stays WHERE shift_id IS NULL AND guest_id IN (SELECT id FROM guests WHERE created_by = '${DEMO}')`;
    const t = db.prepare(`DELETE FROM transactions WHERE created_by = ? AND stay_id IN (${mine})`).run(DEMO).changes;
    const s = db.prepare(`DELETE FROM stays WHERE id IN (${mine})`).run().changes;
    // A demo guest who has since had a real stay or reservation is kept.
    const g = db.prepare(`DELETE FROM guests WHERE created_by = ? AND id NOT IN (SELECT guest_id FROM stays WHERE guest_id IS NOT NULL)
      AND id NOT IN (SELECT guest_id FROM reservations WHERE guest_id IS NOT NULL)`).run(DEMO).changes;
    console.log(`Silindi: ${g} qonaq, ${s} qalma, ${t} ödəniş.`);
  });
  process.exit(0);
}
if (db.prepare('SELECT 1 FROM guests WHERE created_by = ? LIMIT 1').get(DEMO)) {
  console.log('Test qonaqları artıq əlavə olunub. Silmək üçün: npm run demo-guests -- --remove');
  process.exit(0);
}

// [name, phone, document, visits, regular, notes, blacklist reason]
const GUESTS = [
  ['Rəşad Hüseynov', '050 412 33 21', 'AA1234501', 9, 1, 'Həmişə 3-cü mərtəbə istəyir'],
  ['Kamran Əliyev', '055 708 19 44', 'AZE2045812', 7, 1, 'Siqaretsiz otaq'],
  ['Nigar Məmmədova', '070 255 61 09', '', 5, 1, 'Əlavə yastıq'],
  ['Tural Qasımov', '051 330 72 18', 'AA9988123', 4, 0, ''],
  ['Elvin Məmmədov', '050 123 45 67', '', 3, 0, ''],
  ['Elvin Məmmədov', '077 610 20 30', 'AA5551234', 1, 0, ''], // same name, another person
  ['Səbinə Rzayeva', '099 845 11 77', '', 2, 0, 'Gec çıxış istəyir, 14:00'],
  ['Orxan Bayramov', '055 222 90 15', 'AZE7712001', 2, 0, ''],
  ['Fərid Nəsirov', '050 999 00 11', '', 3, 0, '', 'Otağa zərər vurub, televizor sınıb — ödəməyib'],
  ['Leyla Abbasova', '070 401 88 52', '', 1, 0, ''],
  ['Ramin Sultanov', '', '', 1, 0, ''], // no phone, no document
  ['Aysel Quliyeva', '051 777 34 90', 'AA3031999', 6, 1, ''],
];

const rooms = db.prepare(`SELECT id, number, rate FROM rooms WHERE housekeeping != 'out_of_order' ORDER BY number`).all();
if (!rooms.length) { console.error('Otaq yoxdur.'); process.exit(1); }
const staff = ['hikmet', 'aynure'];
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
let seed = 7;
const rnd = (n) => { seed = (seed * 9301 + 49297) % 233280; return Math.floor((seed / 233280) * n); };

tx(() => {
  const addGuest = db.prepare(`INSERT INTO guests(name, name_key, phone, phone_key, id_document, doc_key, regular, blacklisted, blacklist_reason, notes, created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addStay = db.prepare(`INSERT INTO stays(shift_id, room_id, guest_name, phone, regular, persons, started_at, due_at, ended_at, price, status, notes, created_by, created_at, guest_id, ended_by)
    VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'out', '', ?, ?, ?, ?)`);
  const addPay = db.prepare(`INSERT INTO transactions(type, category, description, amount, method, date, created_by, created_at, stay_id)
    VALUES ('income', 'Otaq', ?, ?, ?, ?, ?, ?, ?)`);
  let stays = 0;
  for (const [name, phone, doc, visits, regular, notes, black] of GUESTS) {
    const start = new Date(2026, 9, 1 + rnd(20), 9 + rnd(12), rnd(4) * 15); // first visit in October
    const { lastInsertRowid } = addGuest.run(name, foldText(name), phone, phoneKey(phone), doc, docKey(doc), regular, black ? 1 : 0, black || '', notes,
      stamp(start), DEMO, black ? stamp(start) : null, black ? 'admin' : '');
    const gid = Number(lastInsertRowid);
    const at = new Date(start);
    for (let v = 0; v < visits; v++) {
      const room = rooms[rnd(rooms.length)];
      const end = new Date(at.getTime() + 12 * 3600000);
      const extra = rnd(4) === 0 ? 1000 * (1 + rnd(2)) : 0; // now and then an hour or two more
      const price = room.rate + extra;
      const by = staff[rnd(2)];
      const s = addStay.run(room.id, name, phone, regular, 1 + rnd(2), stamp(at), stamp(end), stamp(end), price, by, stamp(at), gid, staff[rnd(2)]);
      const method = rnd(3) === 0 ? 'card' : 'cash';
      addPay.run(`${name} · otaq ${room.number}`, price, method, stamp(at).slice(0, 10), DEMO, `${stamp(at)}:00`, Number(s.lastInsertRowid));
      stays += 1;
      at.setDate(at.getDate() + 4 + rnd(9)); // next visit 4–12 days later
      if (at > new Date(2026, 11, 20)) break;
    }
  }
  // Payments are written by "demo" so --remove finds them; the stay keeps who checked the guest in.
  console.log(`Əlavə olundu: ${GUESTS.length} qonaq, ${stays} keçmiş qalma (oktyabr–dekabr 2026).`);
  console.log('Baxmaq üçün: admin hesabı ilə "Qonaqlar" səhifəsi; resepşn kimi Yeni giriş formasında ad və ya telefon yazın.');
});
