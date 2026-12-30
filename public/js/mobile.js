// The program on a phone (the Android app and a phone's browser): the main pages in a bar at the bottom, the rest in a sheet
// behind "Menyu"; long tables as cards; the phone's own Back button closes what is open. Looks: the end of styles.css.
// A computer's window is not touched: everything here waits for a narrow screen.
import { can } from './ui.js';
import { icon } from './icons.js';

const PHONE = window.matchMedia('(max-width: 820px)');
export const onPhone = () => PHONE.matches;

const bar = document.createElement('nav');
bar.className = 'tabbar noprint';
bar.setAttribute('aria-label', 'Əsas bölmələr');
const shade = document.createElement('div');
shade.className = 'nav-shade';
document.body.append(shade, bar);

const setSheet = (open) => {
  document.body.classList.toggle('nav-open', open);
  bar.querySelector('[data-more]')?.setAttribute('aria-expanded', String(open));
};

/** Which pages this person needs most; fewer than six are all shown and need no "Menyu". */
export function drawTabs() {
  const all = [...document.querySelectorAll('.sidebar nav a[data-nav]')].filter((a) => !a.hidden);
  const first = can('finance') ? ['/dashboard', '/shift', '/map', '/pos'] : can('shift') ? ['/shift', '/', '/map', '/pos'] : ['/order', '/housekeeping'];
  const by = (n) => { const i = first.indexOf(n.dataset.nav); return i < 0 ? 99 : i; };
  const sorted = [...all].sort((a, b) => by(a) - by(b)); // the others stay in the menu's order
  const tabs = sorted.slice(0, all.length > 5 ? 4 : 5);
  all.forEach((a) => a.classList.toggle('in-tab', tabs.includes(a))); // not twice: the sheet has only the others
  bar.innerHTML = tabs.map((a) => `<a href="${a.getAttribute('href')}" data-tab="${a.dataset.nav}">${icon(a.dataset.icon)}<span>${a.dataset.short || a.textContent.trim()}</span></a>`).join('')
    + (all.length > tabs.length ? `<button type="button" data-more aria-expanded="false">${icon('list')}<span>Menyu</span></button>` : '');
  markTab();
}
/** The page on the screen: its tab, or "Menyu" when it is behind it. */
export function markTab() {
  const now = document.querySelector('.sidebar nav a.active')?.dataset.nav;
  let found = false;
  bar.querySelectorAll('[data-tab]').forEach((a) => { const on = a.dataset.tab === now; found ||= on; a.classList.toggle('on', on); });
  bar.querySelector('[data-more]')?.classList.toggle('on', !found && !!now);
}
bar.addEventListener('click', (e) => {
  if (e.target.closest('[data-more]')) { setSheet(!document.body.classList.contains('nav-open')); return; }
  const a = e.target.closest('a');
  if (!a) return;
  setSheet(false);
  if (a.classList.contains('on')) window.scrollTo({ top: 0, behavior: 'smooth' });
});
shade.addEventListener('click', () => setSheet(false));
document.querySelector('.sidebar nav').addEventListener('click', (e) => { if (e.target.closest('a')) setSheet(false); });
window.addEventListener('hashchange', () => { setSheet(false); if (onPhone()) window.scrollTo(0, 0); });

/** The Back button of the phone (android/, MainActivity): true when something was open and is closed now. */
window.nrsBack = () => {
  const m = [...document.querySelectorAll('.modal-backdrop')].at(-1);
  if (m) { m.querySelector('[data-close]')?.click(); return true; }
  if (document.body.classList.contains('nav-open')) { setSheet(false); return true; }
  if (document.getElementById('user-card').classList.contains('open')) { document.getElementById('user-card').click(); return true; }
  return false;
};

// ---- a table with many columns becomes a list of cards: every cell carries its column's name (data-l, shown by the css)
const named = new WeakSet();
function nameCells(table) {
  const head = [];
  for (const th of table.tHead?.rows[table.tHead.rows.length - 1]?.cells || []) for (let i = 0; i < th.colSpan; i++) head.push(i ? '' : th.textContent.trim());
  if (head.length < 4) return; // fits as it is
  table.classList.add('cards');
  for (const row of [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])].flatMap((b) => [...b.rows])) {
    if (named.has(row)) continue;
    named.add(row);
    let at = 0;
    let main = false; // the first cell heads the card: a guest's name, a date
    for (const td of row.cells) {
      const text = td.textContent.trim();
      const wide = td.colSpan > 1;
      if (!wide && head[at] && head[at] !== '#') td.dataset.l = head[at];
      if (!wide && !main && text && !/^[#№]?$/.test(head[at] || '')) { main = true; td.classList.add('c-main'); }
      if (wide) td.classList.add('c-wide');
      if ((!text && !td.querySelector('button, a, input, select, svg')) || text === '—' || (head[at] === '#' && !wide)) td.classList.add('c-none');
      at += td.colSpan;
    }
  }
}
let due = 0;
const nameAll = () => { due = 0; document.querySelectorAll('table.table').forEach(nameCells); };
const later = () => { if (!due) due = requestAnimationFrame(nameAll); };
const watcher = new MutationObserver(later);
const follow = () => { if (onPhone()) { watcher.observe(document.body, { childList: true, subtree: true }); later(); } else { watcher.disconnect(); setSheet(false); } };
PHONE.addEventListener('change', follow);
follow();

// ---- in the app: the phone's own bars take the page's colours (MainActivity, bars)
if (window.NRSPhone?.bars) {
  const colour = (el) => { const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number); return { n: (0xff << 24) | (r << 16) | (g << 8) | b, light: r + g + b > 380 }; };
  const paint = () => { const low = colour(bar); window.NRSPhone.bars(colour(document.querySelector('.sidebar')).n, low.n, low.light); };
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTimeout(paint));
  paint();
}
