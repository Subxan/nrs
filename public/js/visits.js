// How long the last pages took to open on this computer, for "Sürət yoxlaması" (views/speed.js). Kept in memory only.
export const visits = [];
let current = null;
export function startVisit(path) {
  current = { path, at: new Date().toTimeString().slice(0, 8), t0: performance.now(), first: 0, ready: 0, wait: 0, paint: null, failed: false };
  return current;
}
/** Something of the new page is on the screen. */
export const seen = (v) => { v.first ||= performance.now() - v.t0; };
export function endVisit(v, failed = false) {
  seen(v);
  v.ready = performance.now() - v.t0;
  v.failed = failed;
  if (current === v) current = null;
  visits.push(v);
  if (visits.length > 12) visits.shift();
  const done = performance.now();
  if (!document.hidden) requestAnimationFrame(() => requestAnimationFrame(() => { v.paint = performance.now() - done; }));
}
/** A request of the page being opened ended. */
export const waited = (ms) => { if (current && ms > current.wait) current.wait = ms; };
