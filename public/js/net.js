// Is the server reachable? One failed request may be a blip (or a page being closed), so a failure is checked
// with a small request first; while the connection is down that check repeats every few seconds.
// Fires "net-change" on window whenever net.down or net.slow changes.
export const net = { down: false, slow: 0, cut: new AbortController() }; // cut: ends the requests still hanging when the connection drops
const EVERY = 5000;
let timer; let checking = null;

const changed = () => window.dispatchEvent(new Event('net-change'));
export function setDown(down) {
  clearTimeout(timer);
  if (down) timer = setTimeout(checkNet, EVERY);
  if (net.down === down) return;
  net.down = down;
  if (down) net.cut.abort(); else net.cut = new AbortController();
  changed();
}

export function checkNet() {
  checking ||= (async () => {
    let ok = false;
    try {
      const r = await fetch('/api/auth/me', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      await r.json(); // the hosting's own error page is not the app answering
      ok = r.status < 500;
    } catch { /* unreachable */ }
    checking = null;
    setDown(!ok);
    return ok;
  })();
  return checking;
}

/** Counts a request as slow once it has taken longer than usual; call the result when it ends. */
export function watchSlow(ms = 6000) {
  let slow = false;
  const t = setTimeout(() => { slow = true; net.slow++; changed(); }, ms);
  return () => { clearTimeout(t); if (slow) { net.slow--; changed(); } };
}

window.addEventListener('offline', checkNet);
window.addEventListener('online', checkNet);
