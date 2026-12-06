// launch.html is the Launch a pair page's address; the page itself is the home page's Launch view (js/views.js).
// Only the token and base addresses are passed on, and only when they look like Koinos addresses.
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(''); }
  const ok = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a || '');
  const t = q.get('token'), b = q.get('base');
  location.replace('./?view=launch' + (ok(t) ? '&token=' + t : '') + (ok(b) ? '&base=' + b : '') + '#launch');
})();
