// KoinCity stakes, Holders, Explorer and This week moved to Koinos Tools (soon "ManaWorks"), Carl 2026-12-07.
// Their old addresses here (koincity.html, holders.html, explorer.html, market.html) forward to the same tool there,
// carrying over the one thing a shared link named: the token (?token=) or the address (?a=). Only checked Koinos
// addresses are carried; anything else in the link is dropped. If the tools site moves, change MANAWORKS only
// (tests/site/manaworks-move.test.js checks every page and its no-script fallback use it).
(function (root) {
  const MANAWORKS = 'https://bawcejawn.github.io/Koinos-Tools/';
  const ADDR = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
  // our old page -> [tool page there, { our link's name: its name there }]
  const MOVED = {
    'koincity.html': ['koincity-stakes/', {}],
    'holders.html': ['token-holders/', { token: 'token' }],
    'explorer.html': ['wallet-history/', { a: 'address' }],
    'market.html': ['this-week/', {}],
  };
  function target(page, search) {
    const m = MOVED[page];
    if (!m) return MANAWORKS;
    const url = new URL(m[0], MANAWORKS);
    const q = new URLSearchParams(search || '');
    for (const [ours, theirs] of Object.entries(m[1])) {
      const v = (q.get(ours) || '').trim();
      if (ADDR.test(v)) url.searchParams.set(theirs, v);
    }
    return url.href;
  }
  const api = { MANAWORKS, MOVED, target };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AFPManaWorks = api;
  if (typeof location !== 'undefined' && typeof document !== 'undefined') {
    let page = (location.pathname.split('/').pop() || '').toLowerCase();
    if (page && !page.endsWith('.html')) page += '.html'; // /holders as well as /holders.html
    if (MOVED[page]) location.replace(target(page, location.search));
  }
})(typeof window !== 'undefined' ? window : globalThis);
