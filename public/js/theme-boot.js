// Applies the saved theme before the page draws (see js/theme.js). Loaded as a plain blocking script
// from index.html's head; kept out of the page so the Content-Security-Policy needs no inline scripts.
// Browsers before 2022 (an old Windows) haven't got this one; what the program copies is plain data.
if (!window.structuredClone) window.structuredClone = function (x) { return x === undefined ? x : JSON.parse(JSON.stringify(x)); };
(function () {
  var t = localStorage.getItem('theme') || 'system';
  var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // A computer with one or two cores: no movement or shadows for it to draw (styles.css, html.lite).
  if ((navigator.hardwareConcurrency || 4) <= 2) document.documentElement.classList.add('lite');
  // A file that got stuck on a weak connection would leave the page waiting for good: say so and offer another try.
  setTimeout(function () {
    var note = document.getElementById('boot-note');
    if (!note) return;
    note.textContent = 'İnternet zəifdir, yüklənmə uzun çəkir. ';
    var b = document.createElement('button');
    b.className = 'btn small'; b.textContent = 'Yenidən yüklə';
    b.onclick = function () { location.reload(); };
    note.appendChild(b);
  }, 8000);
})();
