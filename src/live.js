// Something was saved: every open page and phone hears of it at once instead of asking every few seconds.
// GET /api/changes?since=<version> waits until there is something newer than that version (or HOLD has passed) and answers
// with the version only, never with data: the page then asks for what it shows, with its own permissions.
// Not a stream: proxies on the way hold those back, an answer to a question always arrives.
import crypto from 'node:crypto';

const HOLD = 25000; // shorter than any proxy's patience
const MOST = 12; // waiting questions of one person; an older one is answered to make room
const boot = crypto.randomBytes(4).toString('hex'); // versions of another run of the server mean nothing here
let version = 0;
const recent = []; // the tabs that made the latest changes: a tab isn't told of its own
const waiting = new Set();

const stamp = () => `${boot}.${version}`;
/** Did anybody else change something after version n? */
const news = (n, tab) => version > n && (!tab || version - n > recent.length || recent.slice(n - version).some((t) => t !== tab));

/** Called after every successful save; tab: the page it came from (X-Tab). */
export function changed(tab = '') {
  version++;
  recent.push(String(tab).slice(0, 40));
  if (recent.length > 200) recent.shift();
  for (const w of [...waiting]) if (news(w.since, w.tab)) w.answer(true);
}

export function waitForChange(req, res, url, user, send) {
  const [run, n] = (url.searchParams.get('since') || '').split('.');
  const tab = (url.searchParams.get('tab') || '').slice(0, 40);
  if (!run) return send(200, { v: stamp(), changed: false }); // the first question: from where to count
  if (run !== boot || !/^\d{1,15}$/.test(n) || Number(n) > version || news(Number(n), tab)) return send(200, { v: stamp(), changed: true });
  const mine = [...waiting].filter((w) => w.user === (user?.id ?? 0));
  if (mine.length >= MOST) mine[0].answer(false);
  const w = { since: Number(n), tab, user: user?.id ?? 0, answer(is) {
    clearTimeout(timer); waiting.delete(w);
    if (!res.destroyed) send(200, { v: stamp(), changed: is });
  } };
  const timer = setTimeout(() => w.answer(false), HOLD);
  waiting.add(w);
  res.on('close', () => { clearTimeout(timer); waiting.delete(w); });
}
