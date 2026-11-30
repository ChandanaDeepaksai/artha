// Applies the saved Artha Trade theme before the first paint (avoids a light→dark flash for people who chose dark).
// Kept as a tiny classic script because the site's Content-Security-Policy does not allow inline scripts.
(function () {
  try {
    var a = JSON.parse(localStorage.getItem('artha.trade.appearance') || '{}');
    var t = a.theme === 'dark' || a.theme === 'light' ? a.theme
      : a.theme === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.colorScheme = t;
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0b1311' : '#f6f5f1');
  } catch (e) { /* private mode: keep the light default */ }
})();
