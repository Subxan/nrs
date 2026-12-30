// Writes a real Excel file (.xlsx) in the browser, without any package: column widths, colours, dates and sums
// that a .csv can't have. An .xlsx is a zip of XML files; here they are stored without compression.
// Cells: { v: text | number, s: style, f: formula (v is its value) }; what to put in them is in exports.js.
const enc = new TextEncoder();
// eslint-disable-next-line no-control-regex
const xml = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const colName = (i) => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** "2026-12-25 07:30" or "2026-12-25" → Excel's day number; null when it isn't a date. */
export function excelDate(stamp) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/.exec(stamp || '');
  return m ? (Date.UTC(m[1], m[2] - 1, m[3], m[4] || 0, m[5] || 0) - Date.UTC(1899, 11, 30)) / 86400000 : null;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

function zip(files) {
  const parts = []; const central = []; let offset = 0;
  const block = (sig, f, dir) => {
    const b = new DataView(new ArrayBuffer(dir ? 46 : 30)); let o = 0;
    const u2 = (v) => { b.setUint16(o, v, true); o += 2; }; const u4 = (v) => { b.setUint32(o, v, true); o += 4; };
    u4(sig); if (dir) u2(20);
    u2(20); u2(0x0800); u2(0); u2(0); u2(0x5c21); u4(f.crc); u4(f.data.length); u4(f.data.length); u2(f.name.length); u2(0);
    if (dir) { u2(0); u2(0); u2(0); u4(0); u4(f.offset); }
    return new Uint8Array(b.buffer);
  };
  for (const [name, text] of files) {
    const f = { name: enc.encode(name), data: enc.encode(text), offset };
    f.crc = crc32(f.data);
    const head = block(0x04034b50, f, false);
    parts.push(head, f.name, f.data);
    central.push(block(0x02014b50, f, true), f.name);
    offset += head.length + f.name.length + f.data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

/** Collects the different looks used in the sheet; Excel refers to them by number. */
function styles() {
  const list = (first) => { const a = [...first]; return { a, of: (x) => { let i = a.indexOf(x); if (i < 0) i = a.push(x) - 1; return i; } }; };
  const fonts = list(['<font><sz val="11"/><name val="Calibri"/></font>']);
  const fills = list(['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']);
  const borders = list(['<border><left/><right/><top/><bottom/><diagonal/></border>']);
  const formats = list([]);
  const xfs = list(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']);
  const side = (n, c) => `<${n} style="thin"><color rgb="FF${c}"/></${n}>`;
  return {
    of(s) {
      if (!s) return 0;
      const font = fonts.of(`<font>${s.bold ? '<b/>' : ''}${s.strike ? '<strike/>' : ''}<sz val="${s.size || 11}"/><color rgb="FF${s.color || '1F2937'}"/><name val="Calibri"/></font>`);
      const fill = s.fill ? fills.of(`<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/></patternFill></fill>`) : 0;
      const border = s.line ? borders.of(`<border>${['left', 'right', 'top', 'bottom'].map((n) => side(n, s.line)).join('')}<diagonal/></border>`) : 0;
      const fmt = s.fmt ? 164 + formats.of(s.fmt) : 0;
      return xfs.of(`<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${s.align ? ` horizontal="${s.align}"` : ''}${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/></xf>`);
    },
    xml: () => `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats.a.length ? `<numFmts count="${formats.a.length}">${formats.a.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(f)}"/>`).join('')}</numFmts>` : ''}`
      + `<fonts count="${fonts.a.length}">${fonts.a.join('')}</fonts><fills count="${fills.a.length}">${fills.a.join('')}</fills><borders count="${borders.a.length}">${borders.a.join('')}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.a.length}">${xfs.a.join('')}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  };
}

/**
 * One sheet → the file's bytes. cols: widths in characters; rows: [{ h: height, cells: [cell | null] }];
 * merges: ['A1:F1']; head: number (from 1) of the row with the headings: it stays in view and is repeated on
 * every printed page; filter: 'A4:N20'. Printed on A4 across, one page wide.
 */
export function xlsx({ name, cols, rows, merges = [], head = 0, filter = '' }) {
  const st = styles();
  const body = rows.map((r, y) => {
    const cells = (r.cells || []).map((c, x) => {
      if (!c) return '';
      const at = `r="${colName(x)}${y + 1}" s="${st.of(c.s)}"`;
      const f = c.f ? `<f>${xml(c.f)}</f>` : '';
      if (typeof c.v === 'number') return `<c ${at}>${f}<v>${c.v}</v></c>`;
      if (c.v == null || c.v === '') return `<c ${at}/>`;
      return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xml(c.v)}</t></is></c>`; // always text: never run as a formula
    }).join('');
    return `<row r="${y + 1}"${r.h ? ` ht="${r.h}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  const title = xml(name.replace(/[[\]:*?/\\']/g, ' ').slice(0, 31));
  const names = [head && `<definedName name="_xlnm.Print_Titles" localSheetId="0">'${title}'!$${head}:$${head}</definedName>`,
    filter && `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${title}'!${filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>`].filter(Boolean).reverse().join('');
  const top = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    ['[Content_Types].xml', `${top}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
    ['_rels/.rels', `${top}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${top}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${title}" sheetId="1" r:id="rId1"/></sheets>${names ? `<definedNames>${names}</definedNames>` : ''}</workbook>`],
    ['xl/_rels/workbook.xml.rels', `${top}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', `${top}<worksheet xmlns="${main}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0">${head ? `<pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18" customHeight="1"/>`
      + `<cols>${cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${filter ? `<autoFilter ref="${filter}"/>` : ''}`
      + `${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`],
    ['xl/styles.xml', top + st.xml()],
  ]);
}

export function saveXlsx(sheet, file) {
  if (window.NRSPhone) { // the phone app: its page can't save a file by itself (android/, MainActivity)
    const bytes = xlsx(sheet); let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    window.NRSPhone.save(file, btoa(s));
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xlsx(sheet)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
