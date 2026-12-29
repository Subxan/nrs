// The arithmetic of a restaurant bill, shared by the sales screen and the server (src/pos.js), so both always agree.
// Money in qəpik; quantities in hundredths (150 = 1,5).
export const lineSum = (l) => Math.round((l.price * l.qty) / 100);
export const QTY = (q) => String(q / 100).replace('.', ',');

/** Treats ("ikram") and removed lines cost nothing; the discount is a percent or a sum. */
export function billTotal({ lines, discount_pct = 0, discount_sum = 0 }) {
  const gross = lines.filter((l) => l.state === 'ok').reduce((a, l) => a + lineSum(l), 0);
  const discount = Math.min(gross, discount_pct ? Math.round((gross * discount_pct) / 100) : discount_sum);
  return { gross, discount, total: gross - discount };
}

/** "2 × Lülə kabab, Çay": what stands on the shift sheet and on the guest's bill. */
export const billText = (lines) => lines.filter((l) => l.state === 'ok')
  .map((l) => (l.qty === 100 ? l.name : `${QTY(l.qty)} × ${l.name}`)).join(', ');

/** "Lülə kabab 6,50" (or two Excel columns, or "ad; qiymət") per line. */
export function parseList(text) {
  return text.split('\n').map((x) => x.trim()).filter(Boolean).map((x, n) => {
    const m = /^(.*\S)[\s;:|–-]+(\d+(?:[.,]\d{1,2})?)\s*(?:₼|azn|man\.?|manat)?$/i.exec(x);
    if (!m) throw new Error(`${n + 1}-ci sətir başa düşülmədi: "${x}". Adı və qiyməti yazın, məs. Lülə kabab 6`);
    return { name: m[1].replace(/[\s;:|–-]+$/, ''), price: Math.round(Number(m[2].replace(',', '.')) * 100) };
  });
}

/** A whole menu: "# Kabablar" starts a category, its products follow. Products before the first one go to `first`. */
export function parseMenu(text, first) {
  const parts = [{ name: first, text: '' }];
  for (const x of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const name = /^\s*#(.*)$/.exec(x)?.[1].trim();
    if (name) parts.push({ name, text: '' }); else parts.at(-1).text += `${x}\n`;
  }
  return parts.map((p) => {
    try { return { name: p.name, items: parseList(p.text) }; } catch (e) { throw new Error(`${p.name}: ${e.message}`); }
  }).filter((p) => p.items.length);
}
