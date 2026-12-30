// Hears from the server the moment anybody saves something (src/live.js) and fires "live-change" on window: the cards in
// the corner, the page on the screen and the waiter's list then ask for what is new. The slower timers they had stay as
// a net under it, for a connection on which this doesn't work.
import { net, limit, TAB } from './net.js';

let since = '';
let on = false;
let hiddenAt = 0;
const loggedOut = () => document.body.classList.contains('logged-out');
const rest = (ms) => new Promise((r) => { setTimeout(r, ms); });
const fire = () => window.dispatchEvent(new Event('live-change'));

async function listen() {
  let pause = 1000;
  for (;;) {
    if (net.down || loggedOut()) { await rest(1000); continue; }
    const time = limit(40000, net.cut.signal);
    try {
      const r = await fetch(`/api/changes?since=${since}&tab=${TAB}`, { cache: 'no-store', signal: time.signal });
      if (!r.ok) throw new Error(String(r.status));
      const { v, changed } = await r.json();
      since = v;
      pause = 1000;
      if (changed) fire();
    } catch { await rest(pause); pause = Math.min(pause * 2, 30000); } finally { time.done(); }
  }
}

export function startLive() {
  if (on) return;
  on = true;
  listen();
  // A phone's browser sleeps in the pocket: what was missed is asked for when it is looked at again.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now(); else if (Date.now() - hiddenAt > 5000 && !loggedOut()) fire();
  });
}
