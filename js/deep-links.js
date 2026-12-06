// Deep links for other sites and the Koinos Tools picture book: open the Pools page with a liquidity pool picked.
//   afewpools.com/liquidity.html?pool=BUN/FLOUR&action=add&amount=5   (liquidity.html forwards to ./?pool=…#liquidity)
//   ?pool=   two token symbols (as the pool list shows them) or token addresses, joined by "/" or "-", any order
//   ?action= add (default) or remove
//   ?amount= add only: fills the first amount box (a plain number); nothing is sent, the visitor checks and signs
// Safety: a link can only pick a pool that is already in the pool list (only the owner creates pools); it never picks
// the pool contract, a receiver or a wallet, and it never sends anything. ?ref= is ignored here (see docs/book-links.md).
// Runs in the browser (window.AFPDeepLinks) and in Node for tests (globalThis.AFPDeepLinks).
(function (g) {
  const isAddr = s => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s);
  // a plain positive decimal number, at most 8 decimals; anything else = no amount
  function cleanAmount(x) {
    const s = String(x == null ? '' : x).trim();
    if (!/^\d{1,15}(\.\d{1,8})?$/.test(s) || !(+s > 0)) return '';
    return s.replace(/^0+(?=\d)/, '');
  }
  // ?pool=…&action=…&amount=… -> { a, b, action, amount } or null
  function parse(search) {
    let q; try { q = new URLSearchParams(search || ''); } catch (e) { return null; }
    const raw = String(q.get('pool') || '').trim();
    if (!raw || raw.length > 80) return null;
    const parts = raw.split(/[\/\- ]/).filter(Boolean);
    if (parts.length !== 2 || parts.some(p => !/^[A-Za-z0-9.·]{1,40}$/.test(p))) return null;
    if (parts[0].toLowerCase() === parts[1].toLowerCase()) return null;
    const action = String(q.get('action') || 'add').toLowerCase() === 'remove' ? 'remove' : 'add';
    return { a: parts[0], b: parts[1], action, amount: action === 'add' ? cleanAmount(q.get('amount')) : '' };
  }
  // the pool list entry ("A/B") a link means, or null. tokens: [{ sym, id }] the page knows (official list, config).
  function match(link, options, tokens = []) {
    if (!link) return null;
    const sym = x => {
      if (!isAddr(x)) return x.toLowerCase();
      const t = tokens.find(k => k.id === x);
      return t ? t.sym.toLowerCase() : null;
    };
    const a = sym(link.a), b = sym(link.b);
    if (!a || !b) return null;
    return options.find(o => {
      const [x, y] = String(o).toLowerCase().split('/');
      return (x === a && y === b) || (x === b && y === a);
    }) || null;
  }
  g.AFPDeepLinks = { parse, match, cleanAmount };

  // ---------- the Pools page (browser only) ----------
  if (typeof document === 'undefined' || typeof location === 'undefined') return;
  const link = parse(location.search);
  if (!link) return;
  const $ = id => document.getElementById(id);
  const known = () => [
    ...((g.OFFICIAL_TOKENS && g.OFFICIAL_TOKENS.koinos) || []),
    ...((g.POOLS_CONFIG && g.POOLS_CONFIG.tokens) || []),
  ];
  let tries = 0;
  function apply() {
    const sel = $('lPool');
    const opts = sel ? [...sel.options].map(o => o.value || o.textContent) : [];
    const hit = match(link, opts, known());
    // pools found on the chain (Owner-created) can take a few seconds to appear in the list
    if (!hit) { if (++tries < 100) setTimeout(apply, 300); return; }
    sel.value = hit; sel.dispatchEvent(new Event('change'));
    const tab = document.querySelector(`.liqCell .tabs [data-t=${link.action}]`); if (tab) tab.click();
    if (link.action === 'add' && link.amount && $('lA')) { $('lA').value = link.amount; $('lA').dispatchEvent(new Event('input')); }
    if (location.hash !== '#liquidity') location.hash = 'liquidity';
    const cell = document.querySelector('.liqCell'); if (cell) cell.scrollIntoView({ block: 'start' });
  }
  document.addEventListener('DOMContentLoaded', () => setTimeout(apply, 300));
})(typeof window !== 'undefined' ? window : globalThis);
