// Applies the saved theme before the page draws (see js/theme.js). Loaded as a plain blocking script
// from index.html's head; kept out of the page so the Content-Security-Policy needs no inline scripts.
(function () {
  var t = localStorage.getItem('theme') || 'system';
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
