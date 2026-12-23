export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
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
export const post = (p, body = {}) => api(p, { method: 'POST', body });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });
