// What goes into the Excel files: the shift sheet, the report of shifts and the list of guests (written by xlsx.js).
import { colName, excelDate } from './xlsx.js';

const LINE = 'D5DBE5'; const NAVY = '1F3A5F'; const SOFT = 'EEF2F8';
const MONEY = '#,##0.00;[Red]-#,##0.00;0.00'; // money in the file is a number, so Excel can add it up
const cell = { line: LINE };
const S = {
  title: { bold: true, size: 16, color: NAVY }, meta: { color: '5B6675' },
  head: { ...cell, bold: true, color: 'FFFFFF', fill: NAVY, align: 'center', wrap: true },
  text: { ...cell, align: 'left', indent: 1 }, wrap: { ...cell, wrap: true, align: 'left', indent: 1 }, mid: { ...cell, align: 'center' }, money: { ...cell, fmt: MONEY, align: 'right', indent: 1 },
  time: { ...cell, fmt: 'dd.mm.yyyy hh:mm', align: 'center' }, day: { ...cell, fmt: 'dd.mm.yyyy', align: 'center' },
  debt: { ...cell, fmt: MONEY, align: 'right', indent: 1, color: 'C62828', bold: true },
  sum: { ...cell, bold: true, fill: SOFT, align: 'left', indent: 1 }, sumMid: { ...cell, bold: true, fill: SOFT, align: 'center' }, sumMoney: { ...cell, bold: true, fill: SOFT, fmt: MONEY, align: 'right', indent: 1 },
  note: { ...cell, color: '5B6675', align: 'right', indent: 1 },
};
const t = (v, s = S.text) => ({ v, s });
const money = (c, s = S.money) => ({ v: c == null ? '' : c / 100, s });
const some = (c, s) => (c ? money(c, s) : t('', S.money)); // an empty cell reads better than 0,00
const time = (v) => { const d = excelDate(v); return d == null ? t(v || '', S.mid) : t(d, S.time); };
const day = (v) => { const d = excelDate(String(v || '').slice(0, 10)); return d == null ? t('', S.mid) : t(d, S.day); };
const stamp = (v) => (v ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)} ${v.slice(11, 16)}` : '');
const gone = (c) => c && ({ ...c, s: { ...c.s, strike: true, color: '9AA3AF', bold: false } });

/** A row of totals under rows first…last (from 1): sums = { column index: total in qəpik, or { n } for a plain number }. */
function totals(label, width, sums, first, last) {
  return { h: 21, cells: Array.from({ length: width }, (_, i) => {
    if (i === 0) return t(label, S.sum);
    const x = sums[i];
    if (x == null) return t('', S.sum);
    const f = last >= first ? `SUM(${colName(i)}${first}:${colName(i)}${last})` : '';
    return typeof x === 'object' ? { v: x.n, f, s: S.sumMid } : { v: x / 100, f, s: S.sumMoney };
  }) };
}

export function shiftSheet({ shift, stays, restaurant = [], other_income = [], reservation_money = [], expenses, wages, summary: s }, { hotel, currency, methods, who = (x) => x }) {
  const cols = [['#', 8], ['Ad Soyad', 27], ['Nəfər', 7], ['Telefon', 19], ['Giriş', 17], ['Çıxış', 17], ['Otaq', 8], ['Otaq nağd', 11], ['Otaq POS', 11],
    ['Restoran nağd', 11], ['Restoran POS', 11], ['Cəmi', 12], ['Borc', 11], ['Status', 11]];
  const W = cols.length;
  const rows = [
    { h: 28, cells: [t(`${hotel} · Növbə #${shift.id}`, S.title)] },
    { cells: [t([`Açıldı: ${stamp(shift.opened_at)}${shift.opened_by ? ` (${who(shift.opened_by)})` : ''}`,
      shift.closed_at ? `Bağlandı: ${stamp(shift.closed_at)}${shift.closed_by ? ` (${who(shift.closed_by)})` : ''}` : 'Növbə açıqdır', `Məbləğlər: ${currency}`].join('   ·   '), S.meta)] },
    { h: 8 },
    { h: 32, cells: cols.map(([label]) => t(label, S.head)) },
  ];
  const merges = [`A1:${colName(W - 1)}1`, `A2:${colName(W - 1)}2`];
  const HEAD = 4; const first = HEAD + 1;
  const list = [
    ...stays.map((x) => {
      const cells = [null, t(x.guest_name), t(x.persons, S.mid), t(x.phone), time(x.started_at), time(x.ended_at || x.due_at), t(x.room_number, S.mid),
        some(x.room_cash), some(x.room_pos + x.room_transfer), some(x.res_cash), some(x.res_pos + x.res_transfer), some(x.total), some(Math.max(0, x.due), S.debt),
        t({ in: 'oteldə', out: 'çıxıb', void: 'ləğv' }[x.status], S.mid)];
      return x.status === 'void' ? cells.map(gone) : cells;
    }),
    ...restaurant.filter((x) => !x.voided).map((x) => {
      const cash = x.method === 'cash';
      return [null, t(x.description ? `Restoran: ${x.description}` : 'Restoran'), t('', S.mid), t(''), time(x.created_at), t('', S.mid), t('', S.mid), t(''), t(''),
        some(cash ? x.amount : 0), some(cash ? 0 : x.amount), some(x.amount), t(''), t('', S.mid)];
    }),
  ];
  list.forEach((cells, i) => { cells[0] = t(i + 1, S.mid); rows.push({ h: 20, cells }); });
  if (!list.length) rows.push({ cells: cols.map((_, i) => t(i === 1 ? 'Giriş olmayıb' : '')) });
  const last = rows.length;
  const add = (i) => Math.round(list.reduce((a, c) => a + (typeof c[i].v === 'number' ? c[i].v : 0), 0) * 100);
  rows.push(s.income == null ? { h: 4 } : totals('Cəmi', W, { 2: { n: add(2) / 100 }, 7: add(7), 8: add(8), 9: add(9), 10: add(10), 11: add(11), 12: add(12) }, first, last), { h: 12 });

  // Below: what was paid in and out on the left, the totals on the right, as on the paper sheet.
  const left = []; // [label, amount, method, who] | { title } | {}
  const section = (title, items, label) => {
    const live = items.filter((x) => !x.voided);
    if (!live.length) return;
    if (left.length) left.push({});
    left.push({ title });
    for (const x of live) left.push([label(x), x.type === 'refund' ? -x.amount : x.amount, methods[x.method] || '', x.created_by ? who(x.created_by) : '']);
  };
  section('Xərclər', expenses, (x) => (x.description && x.category && x.description !== x.category ? `${x.category}: ${x.description}` : x.description || x.category));
  section('Əmək haqqı', wages, (x) => x.description);
  section('Rezervasiya ödənişləri', reservation_money.filter((x) => x.type !== 'charge'), (x) => [x.type === 'refund' ? 'Geri qaytarma' : 'Ödəniş', x.reservation_id && `rezervasiya #${x.reservation_id}`, x.description].filter(Boolean).join(' · '));
  section('Digər gəlir', other_income, (x) => x.description || x.category);
  const hidden = s.expected_cash == null; // blind count: the drawer isn't shown before the shift is closed
  const right = [
    { title: 'Yekun' }, ...(s.income == null ? [['Gəlir və xərc', null]] : [['Otaq', s.room], ['Restoran', s.restaurant],
    ...(s.other_income ? [['Digər gəlir', s.other_income]] : []), ...(s.reservations ? [['Rezervasiya ödənişləri', s.reservations]] : []),
    ['Ümumi gəlir', s.income, true], ['Xərclər', -s.expenses], ['Əmək haqqı', -s.wages], ['Xalis', s.net, true]]), {},
    { title: 'Kassa' }, ['Açılışda kassa', s.opening_cash], ...(s.taken_out ? [['Rəhbərə verilib', -s.taken_out]] : []), ...(s.put_in ? [['Kassaya qoyulub', s.put_in]] : []), ['Kassada olmalı', hidden ? null : s.expected_cash, true],
    ...(s.counted_cash != null ? [['Sayılan nağd', s.counted_cash], ['Fərq', s.difference, true]] : []),
    ['POS terminal', s.in_by.card - s.out_by.card], ['Köçürmə (karta)', s.in_by.transfer - s.out_by.transfer],
  ];
  const [L, R] = [1, 8]; // the blocks start in columns B and I
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const cells = Array(W).fill(null); const n = rows.length + 1;
    const l = left[i]; const r = right[i];
    if (l?.title) [l.title, 'Məbləğ', 'Üsul', 'Kim'].forEach((v, k) => { cells[L + k + (k ? 1 : 0)] = t(v, S.head); });
    else if (Array.isArray(l)) { cells[L] = t(l[0], S.wrap); cells[L + 2] = money(l[1]); cells[L + 3] = t(l[2], S.mid); cells[L + 4] = t(l[3]); }
    if (cells[L]) { cells[L + 1] = t('', cells[L].s); merges.push(`${colName(L)}${n}:${colName(L + 1)}${n}`); }
    if (r?.title) { for (let k = 0; k < 4; k++) cells[R + k] = t(k ? '' : r.title, S.head); merges.push(`${colName(R)}${n}:${colName(R + 3)}${n}`); } else if (Array.isArray(r)) {
      for (let k = 0; k < 3; k++) cells[R + k] = t(k ? '' : r[0], r[2] ? S.sum : S.text);
      cells[R + 3] = r[1] == null ? t('bağlananda', S.note) : money(r[1], r[2] ? S.sumMoney : S.money);
      merges.push(`${colName(R)}${n}:${colName(R + 2)}${n}`);
    }
    // Merged cells don't grow by themselves: a long description gets its lines.
    const lines = Array.isArray(l) ? Math.ceil(String(l[0]).length / 32) : 1;
    rows.push({ h: 20 * Math.min(4, Math.max(1, lines)), cells });
  }
  return { name: `Növbə ${shift.id}`, cols: cols.map(([, w]) => w), rows, merges, head: HEAD };
}

/** A plain list under a title: columns [label, width, cell(row)]. */
function listSheet({ name, title, meta, columns, list, sums }) {
  const W = columns.length; const end = colName(W - 1);
  const rows = [{ h: 28, cells: [t(title, S.title)] }, { cells: [t(meta, S.meta)] }, { h: 8 }, { h: 32, cells: columns.map(([label]) => t(label, S.head)) },
    ...list.map((r) => ({ cells: columns.map(([, , of]) => of(r)) }))];
  const last = rows.length;
  if (sums) rows.push(totals('Cəmi', W, sums, 5, last));
  return { name, cols: columns.map(([, w]) => w), rows, merges: [`A1:${end}1`, `A2:${end}2`], head: 4, filter: list.length ? `A4:${end}${last}` : '' };
}

export const reportSheet = ({ rows, totals: x, person }, { hotel, currency, from, to, who = (v) => v }) => listSheet({
  name: 'Növbə hesabatı', title: `${hotel} · Növbə hesabatı`,
  meta: [`${stamp(from).trim()} – ${stamp(to).trim()}`, person && who(person), `Məbləğlər: ${currency}`].filter(Boolean).join('   ·   '),
  columns: [
    ['Növbə', 9, (r) => t(r.id, S.mid)], ['Açıldı', 17, (r) => time(r.opened_at)], ['Bağlandı', 17, (r) => (r.closed_at ? time(r.closed_at) : t('açıq', S.mid))],
    ['Açan', 16, (r) => t(r.opened_by ? who(r.opened_by) : '')], ['Bağlayan', 16, (r) => t(r.closed_by ? who(r.closed_by) : '')], ['Giriş sayı', 8, (r) => t(r.stays, S.mid)],
    ['Otaq', 12, (r) => money(r.room)], ['Restoran', 12, (r) => money(r.restaurant)], ['Gəlir', 12, (r) => money(r.income)], ['Xərc', 12, (r) => money(r.expenses)],
    ['Əmək haqqı', 13, (r) => money(r.wages)], ['Xalis', 12, (r) => money(r.net)], ['Nağd', 12, (r) => money(r.cash_in)], ['POS', 12, (r) => money(r.card_in)],
    ['Kassada olmalı', 12, (r) => money(r.expected_cash)], ['Sayılan', 12, (r) => money(r.counted_cash)], ['Fərq', 11, (r) => money(r.difference)], ['Qeyd', 28, (r) => t(r.notes, S.wrap)],
  ],
  list: rows,
  sums: { 5: { n: x.stays }, 6: x.room, 7: x.restaurant, 8: x.income, 9: x.expenses, 10: x.wages, 11: x.net, 12: x.cash_in, 13: x.card_in, 16: x.difference },
});

export const expensesSheet = (list, { hotel, currency, from, to, picked = '', methods, who = (v) => v }) => listSheet({
  name: 'Xərclər', title: `${hotel} · Xərclər`,
  meta: [`${stamp(from).trim()} – ${stamp(to).trim()}`, picked, `Məbləğlər: ${currency}`].filter(Boolean).join('   ·   '),
  columns: [
    ['Tarix', 13, (x) => day(x.date)], ['Növ', 20, (x) => t(x.category)], ['Kimə / nəyə', 30, (x) => t(x.wage ? x.person : x.description || x.category, S.wrap)], ['Qeyd', 24, (x) => t(x.note || '', S.wrap)],
    ['Məbləğ', 13, (x) => money(x.amount)], ['Üsul', 12, (x) => t(methods[x.method] || '', S.mid)], ['Yazan', 16, (x) => t(x.created_by ? who(x.created_by) : '')], ['Növbə', 9, (x) => t(x.shift_id || '', S.mid)],
  ],
  list, sums: { 4: list.reduce((a, x) => a + x.amount, 0) },
});

export const guestsSheet = (list, { hotel, currency, date }) => listSheet({
  name: 'Qonaqlar', title: `${hotel} · Qonaqlar`, meta: [stamp(date).trim(), `${list.length} qonaq`, `Məbləğlər: ${currency}`].join('   ·   '),
  columns: [
    ['#', 8, (g) => t(g.id, S.mid)], ['Ad Soyad', 27, (g) => t(g.name)], ['Telefon', 19, (g) => t(g.phone)], ['Sənəd №', 16, (g) => t(g.id_document)], ['FİN', 11, (g) => t(g.fin, S.mid)],
    ['E-poçt', 31, (g) => t(g.email)], ['DM', 7, (g) => t(g.regular ? 'DM' : '', S.mid)], ['Səfər', 8, (g) => t(g.visits, S.mid)], ['Son səfər', 13, (g) => day(g.last_visit)],
    ['Cəmi ödəyib', 13, (g) => money(g.spent)], ['Qara siyahı', 13, (g) => t(g.blacklisted ? 'bəli' : '', S.mid)], ['Səbəb', 24, (g) => t(g.blacklist_reason, S.wrap)], ['Qeyd', 28, (g) => t(g.notes, S.wrap)],
  ],
  list,
});
