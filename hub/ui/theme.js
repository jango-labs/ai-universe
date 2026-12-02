// Applies the saved theme before first paint (external file: the Hub's CSP forbids inline scripts).
// Oracle (dark) is the default. Paper (light) applies only when the user has chosen it.
(function () {
  try { if (localStorage.getItem('hub-theme') === 'paper') document.documentElement.setAttribute('data-theme', 'paper'); } catch (e) { /* storage blocked: stay on the default */ }
})();
