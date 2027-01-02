// Token finder for the Tokens page: search any Koinos token by name, symbol or address and see, before trading,
// whether it is the real one, its price and the pools that trade it. Read only: nothing here signs or sends.
// Data: the official list (js/official-tokens.js), KoinDX's token list and pool list (third-party, so every name is
// cleaned and escaped by the page), and A Few Pools' own pools from the stats job (stats/summary.json).
// Browser: window.AFPFinder. Node (tests): module.exports.
(function (root) {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  const isAddr = s => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(s || ''));
  // KoinDX names KOIN and VHP 'koin' and 'vhp' in its pool list
  const normId = id => (id === 'koin' ? KOIN : id === 'vhp' ? VHP : String(id || '').trim());
  // third-party text: no control characters, short
  // control, zero-width and direction characters go, and check marks too, so a name can't fake the "✓ Official" badge
  const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2611\u2705\u2713\u2714\u2716-\u2718\u274c\u274e]/g, '').trim().slice(0, n);
  const fold = s => String(s || '').toLowerCase();
  const num = x => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; };
  // how the list is ordered when two tokens match a search equally well
  const RANK = { official: 0, listed: 1, unlisted: 2, lookalike: 3, blocked: 4 };

  // official: OFFICIAL_TOKENS.koinos; notThese: OFFICIAL_TOKENS.notThese; list: KoinDX token list (tokens[]);
  // pairs: KoinDX pool list (reserves in whole tokens, reserveUSD); ours: stats/summary.json; safety: AFPSafety.
  // Returns a Map id -> { id, sym, name, status, official, listed, lookalike, real, blocked, pools, price, liq }.
  // kv: js/koin-value.js (KOIN prices from pool reserves). With it every token a pool links to KOIN gets t.koin (KOIN
  // per token) and every pool row gets koin (both sides in KOIN); without it they stay 0.
  function build({ official = [], notThese = [], list = [], pairs = [], ours = null, safety = null, kv = root.KoinValue } = {}) {
    const T = new Map(), links = [];
    const get = (rawId, sym, name) => {
      const id = normId(rawId); if (!isAddr(id)) return null;
      let t = T.get(id);
      if (!t) { t = { id, sym: clean(sym, 24) || '?', name: clean(name, 60), official: false, listed: false, lookalike: '', real: null, blocked: '', pools: [], price: 0, liq: 0 }; T.set(id, t); }
      if (!t.name && name) t.name = clean(name, 60);
      return t;
    };
    for (const o of official) { const t = get(o.id, o.sym, o.name); if (t) Object.assign(t, { sym: o.sym, name: o.name, note: o.note || '', official: true, listed: true }); }
    for (const x of Array.isArray(list) ? list : []) if (x && typeof x.address === 'string') { const t = get(x.address, x.symbol, x.name); if (t) t.listed = true; }
    // pools: each side gets the pool; the price comes from the token's deepest pool (half its value / its reserve)
    const add = (t, other, reserve, usd, venue, fee) => {
      const row = { venue, other: other.id, usd, fee, koin: 0 };
      t.pools.push(row);
      if (usd > t.liq && reserve > 0) { t.liq = usd; t.price = usd / 2 / reserve; }
      return row;
    };
    const link = (a, b, ra, rb, venue, rowA, rowB) => links.push({ a: a.id, b: b.id, ra, rb, venue, rows: [rowA, rowB] });
    for (const p of Array.isArray(pairs) ? pairs : []) {
      if (!p || !p.token0 || !p.token1) continue;
      const a = get(p.token0.id, p.token0.symbol, p.token0.name), b = get(p.token1.id, p.token1.symbol, p.token1.name);
      const ra = num(p.reserve0), rb = num(p.reserve1), usd = num(p.reserveUSD);
      if (!a || !b || a === b || !ra || !rb) continue;
      link(a, b, ra, rb, 'KoinDX', add(a, b, ra, usd, 'KoinDX', 0.25), add(b, a, rb, usd, 'KoinDX', 0.25));
    }
    const px = (ours && ours.prices_usd) || {};
    // A Few Pools' price per token ADDRESS (summary.json names prices by symbol; its pools say which address that is)
    const ownPx = new Map();
    for (const p of (ours && Array.isArray(ours.pools)) ? ours.pools : []) {
      if (!p || !p.token_a || !p.token_b) continue;
      const a = get(p.token_a.id, p.token_a.symbol), b = get(p.token_b.id, p.token_b.symbol);
      // 'one side' = only one token has a dollar price there, so p.usd is half the pool: count it as both sides, like every other pool
      const ra = num(p.token_a.amount), rb = num(p.token_b.amount), usd = num(p.usd) * (p.priced === 'one side' ? 2 : 1);
      if (!a || !b || a === b || !ra || !rb) continue;
      link(a, b, ra, rb, 'A Few Pools', add(a, b, ra, usd, 'A Few Pools', num(p.fee_percent)), add(b, a, rb, usd, 'A Few Pools', num(p.fee_percent)));
      for (const x of [p.token_a, p.token_b]) if (Object.prototype.hasOwnProperty.call(px, x.symbol) && num(px[x.symbol])) ownPx.set(normId(x.id), num(px[x.symbol]));
    }
    // A Few Pools' own price for the tokens in its pools (the site's KOIN price source, set right after the
    // KoinDX KOIN/vUSDT pool was drained on 2026-12-03) wins over a single pool's reading
    // KOIN values from the same reserves (js/koin-value.js): t.koin = KOIN per token, t.koinLiq = its deepest pool in KOIN
    if (kv && kv.prices) {
      const kp = kv.prices(links, KOIN);
      for (const l of links) { const v = kv.poolKoin(kp, l).koin || 0; l.rows.forEach(r => { r.koin = v; }); }
      for (const t of T.values()) { const v = kp.get(t.id); t.koin = v ? v.koin : 0; t.koinOurs = !!(v && v.ours); t.koinLiq = t.pools.reduce((m, r) => Math.max(m, r.koin), 0); }
    }
    // Dollars, the same rule as in KOIN (Carl, 2027-01-02): our price when our pool is the token's deepest, else the KOIN
    // price of its deepest pool (t.koin) times KOIN's dollar price. KOIN and the $1 tokens keep our own price.
    const koinUsd = ownPx.get(KOIN) || 0, usd1 = t => t.official && (t.sym === 'vUSDT' || t.sym === 'vUSDC');
    for (const t of T.values()) {
      const own = ownPx.get(t.id) || 0;
      if (own && (t.id === KOIN || usd1(t) || !(t.koin > 0) || !koinUsd || t.koinOurs)) t.price = own;
      else if (t.koin > 0 && koinUsd) t.price = t.koin * koinUsd;
      t.pools.sort((x, y) => y.usd - x.usd);
    }
    // look-alikes the official list names (read on chain), whatever any other list says about them
    for (const n of notThese) {
      if (!n || n.net !== 'koinos') continue;
      const t = get(n.id, n.short, n.name); if (!t || t.official) continue;
      t.lookalike = n.note || 'not the token A Few Pools uses.';
      const k = fold(n.short);
      const r = official.find(o => fold(o.sym) === k || fold(o.sym) === 'v' + k);
      if (r) t.real = r.id;
    }
    // copies of a trusted name (js/token-safety.js decides; a token on a list can only be blocked by address)
    const trusted = [...T.values()].filter(t => t.official || t.listed).map(t => ({ sym: t.sym, id: t.id }));
    for (const t of T.values()) {
      if (safety && safety.blockReason) t.blocked = safety.blockReason({ sym: t.sym, id: t.id, official: t.official, listed: t.listed }, trusted) || '';
      t.status = t.official ? 'official' : t.lookalike ? 'lookalike' : t.blocked ? 'blocked' : t.listed ? 'listed' : 'unlisted';
    }
    return T;
  }

  // Search by symbol, name or address. Empty search: the official tokens, then the rest by pool size.
  // Returns { items, exact } (exact: the search was a full address; items is then that token or nothing).
  function search(T, q, look) {
    const all = [...T.values()];
    const s = String(q || '').trim();
    const byRank = (x, y) => RANK[x.status] - RANK[y.status] || y.liq - x.liq || fold(x.sym).localeCompare(fold(y.sym));
    if (!s) return { items: all.filter(t => t.status !== 'blocked' && t.status !== 'lookalike').sort(byRank), exact: false };
    if (isAddr(s)) { const t = T.get(s) || T.get(normId(s)); return { items: t ? [t] : [], exact: true }; }
    const k = fold(s), lk = look ? look(s) : '';
    const score = t => {
      const sym = fold(t.sym), name = fold(t.name);
      if (sym === k) return 100;
      if (lk && look(t.sym) === lk) return 90; // a copy that only looks like the name ("K0IN", "vUSDТ")
      if (sym.startsWith(k)) return 70;
      if (name.startsWith(k)) return 55;
      if (sym.includes(k)) return 45;
      if (name.includes(k)) return 35;
      if (k.length >= 4 && fold(t.id).startsWith(k)) return 25;
      return 0;
    };
    const items = all.map(t => [t, score(t)]).filter(x => x[1] > 0)
      .sort((x, y) => y[1] - x[1] || byRank(x[0], y[0])).map(x => x[0]);
    return { items, exact: false };
  }

  // a price as people read it: $1,234.56, $0.0155, $0.00000145
  function usd(x) {
    const n = Number(x);
    if (!(n > 0) || !Number.isFinite(n)) return '';
    if (n >= 1) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const d = Math.min(12, Math.max(2, Math.ceil(-Math.log10(n)) + 2));
    return '$' + n.toFixed(d).replace(/(\.\d*?[1-9])0+$/, '$1');
  }
  // pool depth: $9,499 or $12
  const depth = x => (x >= 1 ? '$' + Math.round(x).toLocaleString('en-US') : '<$1');

  // "Buy" and "Sell" links into the swap. The swap pre-fills official tokens only (js/swap.js), so others get none.
  function tradeLinks(t, official) {
    if (!t || t.status !== 'official') return null;
    const list = official || [], koin = (list.find(x => x.sym === 'KOIN') || {}).id, usdt = (list.find(x => x.sym === 'vUSDT') || {}).id;
    if (!koin || !usdt) return null;
    const other = t.id === koin ? usdt : koin;
    const e = encodeURIComponent;
    return { buy: `./?from=${e(other)}&to=${e(t.id)}`, sell: `./?from=${e(t.id)}&to=${e(other)}` };
  }

  const api = { build, search, usd, depth, tradeLinks, isAddr, normId, clean, RANK };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPFinder = api;
})(typeof window !== 'undefined' ? window : globalThis);
