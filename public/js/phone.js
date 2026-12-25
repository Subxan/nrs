// "Telefonla çək" on the computer: connects the reception phone with a QR code (once per shift), then asks it
// for photos while a form is open. The server side and the rules are in src/phone.js.
import { api } from './api.js';
import { esc, openModal, toast } from './ui.js';
import { icon } from './icons.js';
import { qrSvg } from './qr.js';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const send = (path, method = 'POST') => api(path, { method, body: method === 'POST' ? {} : undefined });

export const phoneButton = () => `<button type="button" class="btn small file-btn" data-phone>${icon('phone')} Telefonla çək</button>`;
/** Where startPhone() writes what is happening. */
export const phoneState = () => '<div class="phone-state" data-phone-state role="status" hidden></div>';

/** Shows the QR code until a phone scans it. Resolves true when connected, false when closed. */
function connectPhone() {
  return new Promise((resolve) => {
    let done = false;
    openModal({
      title: 'Telefonu qoş', icon: 'phone', subtitle: 'Növbədə bir dəfə kifayətdir',
      body: `<div class="qr-box">
          <div class="qr" data-qr></div>
          <p>Otelin iş telefonunun kamerası ilə QR kodu oxudun və çıxan keçidi açın.<br><span class="muted">Səhifəni telefonda açıq saxlayın.</span></p>
          ${['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? `<div class="alert warn">${icon('alert')}<div>Proqram yalnız bu kompüterdə açıqdır (${esc(location.host)}). Telefon bu ünvanı aça bilməz, saytın öz ünvanından girin.</div></div>` : ''}
        </div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>Bağla</button></footer>`,
      async onMount(el, close) {
        let pair = null; let until = 0;
        const box = el.querySelector('[data-qr]');
        do {
          try {
            if (Date.now() > until) {
              pair = await send('/phone/pair');
              until = Date.now() + (pair.seconds - 10) * 1000;
              box.innerHTML = qrSvg(`${location.origin}/tel#${pair.code}`);
            }
            const { link } = await api('/phone');
            if (link?.id === pair.id) { done = true; toast('Telefon qoşuldu'); return close(); }
          } catch (e) {
            if (e.status) { toast(e.message, 'error'); return close(); } // otherwise the connection dropped: keep trying
          }
          await wait(1000);
        } while (box.isConnected);
      },
      onClose: () => resolve(done),
    });
  });
}

/**
 * Asks the connected phone for photos (connecting one first if needed). `box` is a phoneState() element;
 * onPhoto({ name, data }) is called for each photo. Goes on until stop() or until the box leaves the page.
 * Resolves null if no phone was connected.
 */
export async function startPhone(box, onPhoto) {
  let job = null; let got = 0;
  const take = ({ photos }) => photos.forEach((p) => { got++; onPhoto(p); });
  try {
    if (!(await api('/phone')).link && !(await connectPhone())) return null;
    if (!box.isConnected) return null;
    job = (await send('/phone/jobs')).id;
  } catch (e) { toast(e.message, 'error'); return null; }

  const show = (online) => {
    const text = !online ? 'Telefon hazırda cavab vermir. Şəkil çəkilmirsə, telefonda səhifəni açın.'
      : got ? 'Şəkil gəldi. Digər üzünü və ya səhifəni də çəkə bilərsiniz.' : 'Telefonda "Şəkil çək" düyməsinə basın.';
    if (box.dataset.shown === text && !box.hidden) return;
    box.dataset.shown = text;
    box.hidden = false;
    box.classList.toggle('on', online);
    box.innerHTML = `<span class="dot"></span><span class="ps-text">${text}</span>
      <button type="button" class="link" data-other>Başqa telefon qoş</button><button type="button" class="link" data-stop>Dayandır</button>`;
  };
  const session = { active: true, stop: null };
  let round = Promise.resolve();
  const end = () => { session.active = false; box.hidden = true; };
  session.stop = async () => {
    if (!session.active) return;
    end();
    await round;
    try { take(await send(`/phone/jobs/${job}?got=${got}`, 'DELETE')); } catch { /* already over */ }
  };
  box.onclick = async (e) => {
    if (e.target.closest('[data-stop]')) session.stop();
    // Scanning the new code disconnects the old phone; the request on the server stays the same.
    if (e.target.closest('[data-other]')) connectPhone();
  };
  const ask = async () => {
    try {
      const r = await api(`/phone/jobs/${job}?got=${got}`);
      take(r);
      if (session.active) show(r.online);
    } catch (e) {
      if (e.status && e.status < 500 && session.active) { end(); if (e.code !== 'job_over') toast(e.message, 'error'); }
    }
  };
  show(true);
  (async () => {
    while (session.active) {
      if (!box.isConnected) { session.stop(); break; }
      round = ask();
      await round;
      await wait(1000);
    }
  })();
  return session;
}
