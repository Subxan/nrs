// Light / dark theme. The choice ("system", "light" or "dark") is remembered on this device;
// the inline script in index.html applies it before the page draws so there's no flash.
const KEY = 'theme';
const media = matchMedia('(prefers-color-scheme: dark)');
const OPTIONS = { system: 'Sistem', light: 'Açıq', dark: 'Tünd' };

const choice = () => localStorage.getItem(KEY) || 'system';
const effective = (c = choice()) => (c === 'system' ? (media.matches ? 'dark' : 'light') : c);
const apply = () => { document.documentElement.dataset.theme = effective(); };

export function initTheme(container) {
  const draw = () => {
    container.innerHTML = Object.entries(OPTIONS).map(([k, label]) =>
      `<button type="button" data-theme-choice="${k}" class="${choice() === k ? 'on' : ''}" aria-pressed="${choice() === k}">${label}</button>`).join('');
  };
  container.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-choice]');
    if (!b) return;
    localStorage.setItem(KEY, b.dataset.themeChoice);
    apply();
    draw();
  });
  media.addEventListener('change', () => choice() === 'system' && apply());
  // Invoices always print on white paper.
  window.addEventListener('beforeprint', () => { document.documentElement.dataset.theme = 'light'; });
  window.addEventListener('afterprint', apply);
  apply();
  draw();
}
