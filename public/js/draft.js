// A half-filled form survives a lost connection, a refresh or a closed tab: what was typed is kept on this
// computer and offered the next time the same form is opened.
// Kept only as long as needed: removed when the form is saved, when it is closed on purpose while the
// connection works, on "Hesabdan çıx", when somebody else signs in, and after 12 hours.
// The ID / passport number, photos and passwords are never kept.
import { net } from './net.js';

const PREFIX = 'draft:';
const MAX_AGE = 12 * 3600 * 1000;
const NEVER = new Set(['id_document', 'fin', 'guest_id']);
let owner = 0;

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
export const clearDrafts = () => drafts().forEach((k) => localStorage.removeItem(k));

/** Somebody signed in: only their own recent drafts stay. Returns those. */
export function draftsFor(userId) {
  owner = userId || 0;
  return drafts().map((k) => {
    const d = read(k);
    if (d && k.startsWith(`${PREFIX}${owner}:`) && Date.now() - d.at < MAX_AGE) return d;
    localStorage.removeItem(k);
    return null;
  }).filter(Boolean);
}

const fields = (form) => [...form.elements].filter((el) => el.name && !NEVER.has(el.name)
  && !['hidden', 'file', 'password', 'submit', 'button'].includes(el.type));

async function fill(form, d) {
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  for (const el of fields(form)) {
    const v = d.values[el.name];
    if (v === undefined || v === el.value) continue;
    if (el.tagName === 'SELECT') {
      // The room list may still be loading.
      const there = () => [...el.options].some((o) => o.value === v && !o.disabled);
      for (let i = 0; i < 40 && !there() && form.isConnected; i++) await new Promise((r) => { setTimeout(r, 100); });
      if (!there()) continue; // e.g. the room has been taken since
    }
    el.value = v;
    fire(el, 'input');
    fire(el, 'change');
  }
  if (d.pay) form.querySelector(`[data-pay="${d.pay}"]`)?.click();
}

/**
 * Keeps `form` as a draft. name: which form; title: shown to the person; main: the field that makes it worth
 * keeping. Returns { retry, failed(retry), saved() } for handleForm (ui.js).
 */
export function keepDraft(form, { name, title, main }) {
  const key = `${PREFIX}${owner}:${name}`;
  const old = read(key);
  const self = { retry: null };
  let done = false; let timer;
  const drop = () => { clearTimeout(timer); localStorage.removeItem(key); };
  const save = () => {
    clearTimeout(timer);
    if (done || !form.isConnected) return;
    if (!form[main]?.value.trim()) return;
    form.querySelector('[data-draft]')?.remove(); // a new form was started instead
    const d = { title, at: Date.now(), label: form[main].value.trim(), retry: self.retry, pay: form.querySelector('[data-pay].on')?.dataset.pay,
      values: Object.fromEntries(fields(form).map((el) => [el.name, el.value])) };
    try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* storage full or switched off */ }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 300); };
  form.addEventListener('input', later);
  form.addEventListener('change', later);
  form.addEventListener('click', (e) => { if (e.target.closest('[data-pay]')) later(); });

  if (old && Date.now() - old.at < MAX_AGE) {
    const box = document.createElement('div');
    box.className = 'draft-box';
    box.dataset.draft = '';
    const text = document.createElement('span');
    text.textContent = `Yarımçıq qalan forma var: ${old.label} · ${new Date(old.at).toTimeString().slice(0, 5)}`;
    const button = (label, cls, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = cls; b.textContent = label;
      b.addEventListener('click', () => { box.remove(); fn(); });
      return b;
    };
    box.append(text,
      button('Bərpa et', 'btn small primary', async () => { self.retry = old.retry; await fill(form, old); save(); }),
      button('Sil', 'btn small ghost', drop));
    form.prepend(box);
  }

  // Closed: on purpose → forgotten; while the connection is down, or by an expired session → kept.
  const gone = new MutationObserver(() => {
    if (form.isConnected) return;
    gone.disconnect();
    const untouched = form.querySelector('[data-draft]'); // the offer was neither taken nor refused
    if (done || !(net.down || untouched || document.body.classList.contains('logged-out'))) drop();
  });
  gone.observe(document.body, { childList: true });

  self.failed = (retry) => { self.retry = retry; save(); };
  self.saved = () => { done = true; drop(); };
  return self;
}
