// The phone's camera page. Opened from the QR code as /tel#<one-time code>; the code is exchanged for a cookie
// and removed from the address. Then it waits for "Telefonla çək" on the computer (see src/phone.js).
import { prepareFile } from './photo.js';

const $ = (id) => document.getElementById(id);
let job = null;      // the computer's current request
let sent = 0;        // photos sent for it
let busy = false;    // a photo is being prepared or sent
let failed = null;   // a photo that did not go through, kept for "Yenidən göndər"
let over = false;    // not connected any more: only a new QR code helps

async function call(path, body) {
  const res = await fetch(`/api/phone/device/${path}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Alınmadı, yenidən yoxlayın'), { status: res.status, code: data.code });
  return data;
}

function show(title, text = '', tone = '') {
  if ($('title').textContent !== title) $('title').textContent = title;
  $('title').className = tone;
  $('text').textContent = text;
  $('shoot').firstChild.data = sent ? 'Daha bir şəkil çək' : 'Şəkil çək';
  $('shoot').hidden = !job || busy || over || !!failed;
  $('again').hidden = !failed || busy || over;
}

function showReady() {
  if (!job) show(sent ? 'Göndərildi ✓' : 'Telefon qoşuludur', 'Növbəti şəkil üçün kompüterdə "Telefonla çək" basın.', sent ? 'good' : '');
  else if (sent) show('Göndərildi ✓', 'Lazımdırsa, digər üzünü və ya səhifəni də çəkin.', 'good');
  else show('Sənədi çəkin', 'Bütün sənəd kadrda olsun, işıq əks etməsin.');
}

const unpaired = (e) => {
  if (e.code !== 'unpaired') return false;
  over = true; job = null; failed = null;
  show('Telefon qoşulu deyil', 'Kompüterdə "Telefonla çək" basın və QR kodu oxudun.', 'bad');
  return true;
};

async function check() {
  if (busy || failed || over || document.hidden) return;
  try {
    const next = (await call('state')).job;
    if (busy || failed) return;
    if (next && next !== job) { sent = 0; navigator.vibrate?.(150); }
    job = next;
    showReady();
  } catch (e) {
    if (!unpaired(e) && !busy) show('Əlaqə yoxdur', 'İnternet qayıdanda səhifə özü davam edəcək.', 'bad');
  }
}

async function sendPhoto(photo) {
  busy = true; failed = null;
  show('Göndərilir…');
  try {
    await call('photo', photo);
    sent++;
    busy = false;
    showReady();
  } catch (e) {
    busy = false;
    if (unpaired(e)) return;
    if (e.status && e.status < 500 && e.status !== 429) { // sending the same again would not help
      if (e.code === 'job_over') job = null;
      show(e.message, job ? '' : 'Kompüterdə yenidən "Telefonla çək" basın.', 'bad');
      busy = true; setTimeout(() => { busy = false; check(); }, 4000); // long enough to read
    } else {
      failed = photo;
      show('Şəkil getmədi', e.status ? e.message : 'İnternet əlaqəsini yoxlayın.', 'bad');
    }
  }
}

$('photo').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !job) return;
  const forJob = job;
  busy = true;
  show('Hazırlanır…');
  try {
    const { data } = await prepareFile(file);
    const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await sendPhoto({ job: forJob, id, data });
  } catch (err) {
    busy = false;
    show('Şəkli açmaq olmadı', err.message, 'bad');
  }
  e.target.value = '';
});
$('again').addEventListener('click', () => sendPhoto(failed));

async function claim() {
  const code = location.hash.slice(1);
  if (!code) return;
  history.replaceState(null, '', '/tel');
  busy = true;
  // Refused (an old link opened again): check() tells whether this phone is still connected from before.
  try { await call('claim', { code }); over = false; } catch { /* see above */ }
  busy = false;
}
window.addEventListener('hashchange', async () => { await claim(); check(); }); // a new QR code in the same tab
document.addEventListener('visibilitychange', check);
await claim();
check();
setInterval(check, 1500);
