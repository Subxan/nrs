// Every save carries a random key, so the server writes it once even if it arrives twice (see src/idempotency.js):
// - pressed twice quickly: the second press waits for the first one's answer;
// - the connection dropped and the same form is sent again within a few minutes: it has the same key.
// - sent again much later from the same form or its draft: keepKey() carries the key over.
import { checkNet, watchSlow, limit, net, TAB } from './net.js';
import { forget } from './outbox.js';
import { waited } from './visits.js';

const pending = new Map(); // path + contents → { key, at, promise }
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** A short number standing for the contents, so that a kept draft holds no copy of them (cyrb53). */
function fingerprint(s) {
  let a = 0xdeadbeef; let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${s.length}-${4294967296 * (2097151 & b) + (a >>> 0)}`;
}
/** The same form is about to be sent again: its unanswered save keeps its key, however long the outage was. */
export function keepKey(retry) {
  if (retry && !pending.get(retry.id)?.promise) pending.set(retry.id, { key: retry.key, at: Date.now() });
}
export function sendOnce(path, body, timeout) {
  const id = fingerprint(`${path}\n${JSON.stringify(body)}`);
  const known = pending.get(id);
  if (known?.promise) return known.promise;
  const entry = known && Date.now() - known.at < 5 * 60000 ? known : { key: newKey(), at: Date.now() };
  pending.set(id, entry);
  entry.promise = api(path, { method: 'POST', body, key: entry.key, timeout }).then(
    (data) => { pending.delete(id); return data; },
    (e) => {
      // A clear answer from the app ends it; no answer, or the hosting's own error, may still have been written.
      if (e.status && e.status < 500) pending.delete(id);
      else { entry.promise = null; e.retry = { id, key: entry.key }; }
      throw e;
    });
  return entry.promise;
}

/** No answer (or not the app's own answer): said in words the desk understands; checks the connection. */
export function noAnswer(method, status) {
  checkNet();
  const err = new Error(method === 'GET' ? 'İnternet yoxdur və ya çox zəifdir'
    : 'İnternetə görə cavab gəlmədi. Yazdıqlarınız qalır: internet qayıdanda düyməni yenidən basın, iki dəfə yazılmayacaq.');
  err.network = true;
  if (status) err.status = status;
  return err;
}

/** timeout: ms to wait; happened: when an entry written without internet took place (see outbox.js). */
export async function api(path, { method = 'GET', body, key, timeout, happened } = {}) {
  if (net.down) throw noAnswer(method); // known already: answer at once, net.js keeps checking
  const text = body ? JSON.stringify(body) : undefined;
  const big = text?.length > 50000; // a photo: takes its time on a weak connection
  const done = big ? () => {} : watchSlow();
  const time = limit(timeout || (big ? 180000 : method === 'GET' ? 25000 : 60000), net.cut.signal);
  let res; let data;
  const at = performance.now();
  if (method !== 'GET') forget();
  try {
    res = await fetch('/api' + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...(method !== 'GET' ? { 'X-Tab': TAB } : {}),
        ...(happened ? { 'X-Happened-At': happened } : {}) },
      body: text,
      signal: time.signal,
    });
    data = await res.json();
  } catch {
    if (!res || res.ok || res.status >= 500) throw noAnswer(method, res && !res.ok ? res.status : 0);
    data = {};
  } finally { done(); time.done(); if (method === 'GET') waited(performance.now() - at); else forget(); }
  if (!res.ok) {
    // Session expired or logged out elsewhere: show the login screen.
    if (res.status === 401 && data.code === 'unauthorized') window.dispatchEvent(new Event('auth-required'));
    if (res.status === 403 && data.code === 'forbidden') window.dispatchEvent(new Event('permission-denied'));
    const err = new Error(data.error || `Sorğu alınmadı (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  // The server cut a long list: say so once per page instead of silently showing part of it.
  const cut = res.headers.get('X-Truncated');
  if (cut) window.dispatchEvent(new CustomEvent('list-truncated', { detail: Number(cut) }));
  return data;
}

export { get, post } from './outbox.js'; // with the answers and entries kept for working without internet
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });
