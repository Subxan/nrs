// "İkinci addım": signing in on a new device also asks for the code an authenticator app shows on the person's phone.
import { post } from '../api.js';
import { esc, openModal, handleForm, toast, session } from '../ui.js';
import { qrSvg } from '../qr.js';

const done = (on) => { session.secondStep = on; document.getElementById('second-step-state').textContent = on ? 'açıq' : ''; toast(on ? 'İkinci addım açıldı' : 'İkinci addım söndürüldü'); };
const foot = (label) => `<div class="form-error" hidden></div><footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">${label}</button></footer>`;

export async function openSecondStep() {
  if (session.secondStep) {
    openModal({ title: 'İkinci addımı söndür', icon: 'lock', tone: 'warn', body: `<form class="form"><p>Söndürsəniz, yeni cihazda yalnız şifrə soruşulacaq.</p>
      <label class="field"><span>Hazırkı şifrəniz</span><input type="password" name="password" autocomplete="current-password" required></label>${foot('Söndür')}</form>`,
    onMount(el, close) { handleForm(el.querySelector('form'), async (v) => { await post('/auth/second-step/off', { password: v.password }); close(); done(false); }); } });
    return;
  }
  let s;
  try { s = await post('/auth/second-step/start', {}); } catch (e) { toast(e.message, 'error'); return; }
  openModal({ title: 'İkinci addım', icon: 'lock', subtitle: 'Şifrənizi bilən adam telefonunuz olmadan yeni cihazda girə bilməyəcək',
    body: `<form class="form"><ol class="steps"><li>Telefona Google Authenticator və ya oxşar proqram yükləyin.</li><li>Proqramda "+" basıb bu kodu oxudun:</li></ol>
      <div class="qr-box">${qrSvg(s.uri)}</div><p class="hint">Kamera oxumursa, əl ilə yazın: <code>${esc(s.secret.match(/.{1,4}/g).join(' '))}</code></p>
      <label class="field"><span>Proqramın göstərdiyi 6 rəqəm *</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>
      <p class="hint">Telefon itsə, administrator şifrənizi dəyişəndə ikinci addım da sönür.</p>${foot('Aç')}</form>`,
    onMount(el, close) { handleForm(el.querySelector('form'), async (v) => { await post('/auth/second-step/on', { code: v.code }); close(); done(true); }); } });
}
