// Sürət yoxlaması (account menu): is it the internet, the computer or the screen drawing that is slow here? It is
// measured on this computer and shown only here; nothing is sent anywhere. The owner photographs it for whoever helps.
import { esc } from '../ui.js';
import { net } from '../net.js';
import { visits } from '../visits.js';

const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });
const middle = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];
const sec = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} san` : `${Math.round(ms)} ms`);
const frame = () => Promise.race([new Promise((r) => { requestAnimationFrame(r); }), nap(1000)]);

async function line() {
  const times = []; let lost = 0;
  for (let i = 0; i < 8; i++) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 5000); const at = performance.now();
    try { await (await fetch('/api/auth/me', { cache: 'no-store', signal: c.signal })).json(); times.push(performance.now() - at); } catch { lost++; }
    clearTimeout(t);
    if (lost > 1) break;
  }
  const last = performance.getEntriesByType('resource').filter((r) => r.name.endsWith('/api/auth/me')).pop();
  return { usual: times.length ? middle(times) : Infinity, worst: Math.max(0, ...times), lost, how: last?.nextHopProtocol || '' };
}
function computing() {
  const at = performance.now(); let x = 1; const m = new Map();
  for (let i = 0; i < 6e6; i++) x = (Math.imul(x, 1103515245) + 12345) >>> 0;
  for (let i = 0; i < 6e4; i++) m.set(`k${(x + i * 7) % 5000}`, `${i}`);
  return performance.now() - at + (m.size ? 0 : 1);
}
async function drawing(box) {
  const rows = Array.from({ length: 400 }, (_, i) => `<tr><td><strong>Otaq ${i}</strong></td><td>Qonaq ${i}</td><td class="num">${i},00 ₼</td><td><span class="badge">boş</span></td></tr>`).join('');
  const times = [];
  for (let i = 0; i < 4; i++) {
    const at = performance.now();
    box.innerHTML = `<div class="table-wrap"><table class="table">${rows}</table></div>`;
    box.getBoundingClientRect(); await frame(); await frame();
    times.push(performance.now() - at);
  }
  const gaps = []; let was = performance.now();
  for (let i = 0; i < 20; i++) { box.firstElementChild.style.transform = `translateX(${i % 2}px)`; await frame(); const now = performance.now(); gaps.push(now - was); was = now; }
  box.textContent = '';
  return { table: middle(times), gap: middle(gaps) };
}
function videoCard() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return 'işləmir (ekranı prosessor çəkir)';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return /swiftshader|basic render|software/i.test(name) ? `işlədilmir, ekranı prosessor çəkir (${name})` : name;
}

export async function speedPage(el, ctx) {
  el.innerHTML = `<div class="page"><header class="page-head"><div><h1>Sürət yoxlaması</h1><p class="sub">Yavaşlığın səbəbi internetdir, kompüterdir, yoxsa ekran? Nəticə heç yerə göndərilmir.</p></div></header>
    <section class="card" data-out><div class="loading">Yoxlanılır, bir neçə saniyə gözləyin…</div></section>
    <div data-box aria-hidden="true" style="height:1px;overflow:hidden"></div></div>`;
  await nap(100);
  const lines = await line();
  const cpu = Math.min(computing(), computing());
  const draw = await drawing(el.querySelector('[data-box]') || document.createElement('div'));
  if (!ctx.isCurrent()) return;
  const mark = (v, ok, bad) => (v <= ok ? ['good', 'yaxşı'] : v <= bad ? ['mid', 'orta'] : ['bad', 'zəif']);
  const parts = [
    ['İnternet', mark(lines.lost ? Infinity : Math.max(lines.usual, lines.worst / 4), 250, 700), `adətən ${lines.usual === Infinity ? 'cavab yoxdur' : sec(lines.usual)}, ən uzun ${sec(lines.worst)}${lines.lost ? `, ${lines.lost} sorğu cavabsız` : ''} · ${lines.how}`],
    ['Prosessor', mark(cpu, 80, 250), `hesablama ${sec(cpu)} · ${navigator.hardwareConcurrency || '?'} nüvə, yaddaş ${navigator.deviceMemory ? `ən azı ${navigator.deviceMemory} GB` : '?'}`],
    ['Ekranın çəkilməsi', mark(Math.max(draw.table, draw.gap * 5), 150, 450), `400 sətirlik cədvəl ${sec(draw.table)}, kadr ${sec(draw.gap)}`],
  ];
  const weak = parts.filter((p) => p[1][0] === 'bad').map((p) => p[0].toLocaleLowerCase('az'));
  el.querySelector('[data-out]').innerHTML = `
    <h2>${weak.length ? `Zəif yer: ${esc(weak.join(', '))}` : 'Hazırda ciddi yavaşlıq görünmür'}</h2>
    <div class="table-wrap"><table class="table"><tbody>
      ${parts.map(([name, [k, word], text]) => `<tr><td><strong>${name}</strong></td><td><span class="speed-${k}">${word}</span></td><td>${esc(text)}</td></tr>`).join('')}
      <tr><td><strong>Video kart</strong></td><td></td><td>${esc(videoCard())}</td></tr>
      <tr><td><strong>Brauzer</strong></td><td></td><td>${esc(/(?:Edg|OPR|Chrome|Firefox|Version)\/[\d.]+/.exec(navigator.userAgent)?.[0] || '')} · ${esc(/\(([^)]*)\)/.exec(navigator.userAgent)?.[1] || '')} · ${innerWidth}×${innerHeight}</td></tr>
    </tbody></table></div>
    <h2 class="section-title">Son açılan bölmələr</h2>
    ${visits.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Saat</th><th>Bölmə</th><th class="num">İlk görünən</th><th class="num">Hazır</th><th class="num">Ən uzun sorğu</th><th class="num">Ekrana çəkilmə</th></tr></thead>
      <tbody>${[...visits].reverse().map((v) => `<tr><td>${v.at}</td><td>${esc(v.path)}${v.failed ? ' (cavab gəlmədi)' : ''}</td><td class="num">${sec(v.first)}</td><td class="num">${sec(v.ready)}</td><td class="num">${v.wait ? sec(v.wait) : '—'}</td><td class="num">${v.paint == null ? '—' : sec(v.paint)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Bir neçə bölmə açın, sonra bura qayıdın: hər birinin nə qədər çəkdiyi görünəcək.</p>'}
    <div class="row-actions noprint"><button class="btn" data-again>Yenidən yoxla</button></div>`;
  el.querySelector('[data-again]').addEventListener('click', () => speedPage(el, ctx));
  if (net.down) el.querySelector('[data-out] h2').textContent = 'İnternet yoxdur';
}
