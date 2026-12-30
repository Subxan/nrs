// The Excel files (public/js/xlsx.js, exports.js): dates and money are real values, text is never a formula.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { xlsx, excelDate, colName } from '../public/js/xlsx.js';
import { shiftSheet, reportSheet, guestsSheet } from '../public/js/exports.js';

/** name → text of every file in the zip; checks the sizes and checksums on the way. */
function unzip(bytes) {
  const b = Buffer.from(bytes); const files = {};
  let o = b.readUInt32LE(b.length - 6);
  for (let n = b.readUInt16LE(b.length - 12); n > 0; n--) {
    assert.equal(b.readUInt32LE(o), 0x02014b50);
    const size = b.readUInt32LE(o + 24); const len = b.readUInt16LE(o + 28); const at = b.readUInt32LE(o + 42);
    const data = b.subarray(at + 30 + len, at + 30 + len + size);
    assert.equal(zlib.crc32(data), b.readUInt32LE(o + 16));
    files[b.toString('utf8', o + 46, o + 46 + len)] = data.toString('utf8');
    o += 46 + len;
  }
  return files;
}
const env = { hotel: 'Otel "A&B"', currency: 'AZN', methods: { cash: 'Nağd', card: 'POS terminal' }, date: '2026-12-25', from: '2026-12-01', to: '2026-12-25' };
const by = { cash: 0, card: 0, transfer: 0 };
const summary = { room: 9000, restaurant: 2250, other_income: 0, reservations: 0, income: 11250, expenses: 1000, wages: 5000, net: 5250, in_by: { ...by, cash: 11250 }, out_by: { ...by, cash: 6000 }, opening_cash: 150000, expected_cash: 155250, counted_cash: null };
const stay = (x) => ({ persons: 1, phone: '', started_at: '2026-12-25 07:30', due_at: '2026-12-25 19:30', ended_at: null, room_number: '101', room_cash: 3000, room_pos: 0, room_transfer: 0, res_cash: 0, res_pos: 0, res_transfer: 0, total: 3000, due: 0, status: 'in', ...x });
const data = {
  shift: { id: 7, opened_at: '2026-12-25 00:59', closed_at: null, opened_by: 'cavidan' },
  stays: [stay({ guest_name: 'Əli <b>', phone: '+994 50 123 45 67' }), stay({ guest_name: '=1+1', room_cash: 6000, total: 6000 }), stay({ guest_name: 'Ləğv', room_cash: 0, total: 0, status: 'void' })],
  restaurant: [{ description: 'Çay', amount: 2250, method: 'cash', created_at: '2026-12-25 08:00', voided: 0 }],
  expenses: [{ description: 'Süd', category: 'Mətbəx', amount: 1000, method: 'cash', created_by: 'cavidan' }, { description: 'yanlış', amount: 99900, voided: 1 }],
  wages: [{ description: 'Cavidan', amount: 5000, method: 'cash', created_by: 'cavidan' }], summary,
};

test('days, columns', () => {
  assert.equal(excelDate('2026-12-25 12:00'), 46381.5);
  assert.equal(excelDate('açıq'), null);
  assert.deepEqual([colName(0), colName(25), colName(26)], ['A', 'Z', 'AA']);
});

test('the shift sheet', () => {
  const f = unzip(xlsx(shiftSheet(data, env)));
  const x = f['xl/worksheets/sheet1.xml'];
  assert.ok(x.includes('Əli &lt;b&gt;') && x.includes('Otel &quot;A&amp;B&quot;'));
  assert.match(x, /<c r="B6"[^>]*t="inlineStr"><is><t[^>]*>=1\+1</); // a name that looks like a formula stays text
  assert.match(x, /<c r="E5"[^>]*><v>46381\.3125<\/v>/);
  assert.match(x, /<f>SUM\(L5:L8\)<\/f><v>112\.5<\/v>/); // equal to the income below
  assert.ok(x.includes('Mətbəx: Süd') && !x.includes('yanlış'));
  assert.ok(f['xl/workbook.xml'].includes('Növbə 7'));
  // Blind count: what the drawer should hold isn't in the file either.
  const blind = unzip(xlsx(shiftSheet({ ...data, summary: { ...summary, expected_cash: null, in_by: { ...by, cash: null }, out_by: { ...by, cash: null } } }, env)))['xl/worksheets/sheet1.xml'];
  assert.ok(blind.includes('bağlananda') && !blind.includes('1552.5') && !blind.includes('NaN'));
  assert.ok(unzip(xlsx(shiftSheet({ ...data, stays: [], restaurant: [], expenses: [], wages: [] }, env)))['xl/worksheets/sheet1.xml'].includes('Giriş olmayıb'));
});

test('the report and the guests', () => {
  const r = { id: 1, opened_at: '2026-12-24 08:00', closed_at: null, opened_by: 'a', stays: 2, room: 6000, restaurant: 0, income: 6000, expenses: 0, wages: 0, net: 6000, cash_in: 6000, card_in: 0, expected_cash: null, counted_cash: null, difference: null, notes: '' };
  const x = unzip(xlsx(reportSheet({ rows: [r], totals: { ...r, difference: 0 } }, env)))['xl/worksheets/sheet1.xml'];
  assert.match(x, /<autoFilter ref="A4:R5"\/>/);
  assert.match(x, /<f>SUM\(I5:I5\)<\/f><v>60<\/v>/);
  const g = unzip(xlsx(guestsSheet([{ id: 1, name: 'Əli', phone: '0501234567', visits: 2, last_visit: '2026-12-25 07:00', spent: 3000 }], env)))['xl/worksheets/sheet1.xml'];
  assert.ok(g.includes('>0501234567<')); // the leading 0 stays
  assert.ok(!g.includes('undefined') && !x.includes('undefined'));
});
