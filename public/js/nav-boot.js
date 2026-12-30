// The menu as this person saw it last time (app.js, applyPermissions), shown before the program itself has come.
(function () {
  var saved = localStorage.getItem('nav');
  var items = document.querySelectorAll('.sidebar nav > *');
  if (!saved || saved.length !== items.length) return;
  for (var i = 0; i < items.length; i++) items[i].hidden = saved[i] === '1';
  document.body.classList.add('nav-ready');
})();
