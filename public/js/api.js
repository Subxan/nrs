// Every save carries a random key, so the server writes it once even if it arrives twice (see src/idempotency.js):
// - pressed twice quickly: the second press waits for the first one's answer;
// - the connection dropped and the same form is sent again within a few minutes: it has the same key.
const pending = new Map(); // path + contents → { key, at, promise }
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sendOnce(path, body) {
  const id = `${path}\n${JSON.stringify(body)}`;
  const known = pending.get(id);
  if (known?.promise) return known.promise;
  const entry = known && Date.now() - known.at < 5 * 60000 ? known : { key: newKey(), at: Date.now() };
  pending.set(id, entry);
  entry.promise = api(path, { method: 'POST', body, key: entry.key }).then(
    (data) => { pending.delete(id); return data; },
    (e) => {
      // A clear answer from the app ends it; no answer, or the hosting's own error, may still have been written.
      if (e.status && e.status < 500) pending.delete(id); else entry.promise = null;
      throw e;
    });
  return entry.promise;
}

export async function api(path, { method = 'GET', body, key } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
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

export const get = (p) => api(p);
export const post = (p, body = {}) => sendOnce(p, body);
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });
