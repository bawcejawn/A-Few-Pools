// liquidity.html is the address for liquidity links (other sites, the Koinos Tools picture book); the page itself is
// the home page's liquidity box. Keeps only ?pool=, ?action=, ?amount= and ?ref= (js/deep-links.js reads them).
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (e) { q = new URLSearchParams(''); }
  const out = new URLSearchParams();
  for (const k of ['pool', 'action', 'amount', 'ref']) { const v = q.get(k); if (v && v.length <= 80) out.set(k, v); }
  location.replace('./' + (out.toString() ? '?' + out.toString().replace(/%2F/g, '/') : '') + '#liquidity');
})();
