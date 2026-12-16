// KOIN or USD: the site-wide choice of how values are shown (Carl, 2026-12-15), and KOIN prices for every token
// read only from real pool reserves (A Few Pools and KoinDX). Runs in the browser (window.KoinValue) and in Node.
// - The choice is kept in this browser only (localStorage 'afp.valueUnit'); nothing is sent anywhere.
// - A token's KOIN price comes from its own KOIN pool when it has one (the deepest one, ours or KoinDX's). A token with
//   no KOIN pool is priced through the deepest pool it shares with a token that already has a KOIN price, one step at
//   a time, at most MAX_HOPS steps. Nothing is guessed: a token no pool links to KOIN has no price, with the reason.
//   (BUN and FLOUR are only paired with each other, so they show no value.)
// - A pool only sets a price when its priced side holds at least MIN_DEPTH KOIN worth: anyone can open a 1 KOIN pool
//   at any price, and that must not set a token's value (or inflate the totals).
// - A pool's value is both of its sides at those prices, or none at all: never one side counted twice or alone.
// Display only: no trade, fee, route or bot rule reads these prices.
(function (g) {
  const KEY = 'afp.valueUnit';
  const MAX_HOPS = 4;
  const MIN_DEPTH = 10; // KOIN
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const store = () => { try { return g.localStorage || null; } catch (e) { return null; } };
  function get() { const s = store(); let v = null; try { v = s && s.getItem(KEY); } catch (e) {} return v === 'KOIN' ? 'KOIN' : 'USD'; }
  function set(u) {
    const v = u === 'KOIN' ? 'KOIN' : 'USD', s = store();
    try { if (s) s.setItem(KEY, v); } catch (e) {}
    if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') g.dispatchEvent(new g.CustomEvent('afp:unit', { detail: { unit: v } }));
    return v;
  }
  const num = x => { const n = typeof x === 'bigint' ? Number(x) : +x; return Number.isFinite(n) && n > 0 ? n : 0; };
  // pairs: [{ a, b, ra, rb, venue? }] with token ids and reserves in whole tokens.
  // Returns Map id -> { koin (KOIN per 1 token), hops, depth (KOIN held on the priced side of the weakest pool on the
  // way), venue }. KOIN itself is { koin: 1, hops: 0 }.
  function prices(pairs, koinId) {
    const K = koinId || KOIN;
    const ps = (pairs || []).map(p => ({ a: p.a, b: p.b, ra: num(p.ra), rb: num(p.rb), venue: p.venue || '' }))
      .filter(p => p.a && p.b && p.a !== p.b && p.ra > 0 && p.rb > 0);
    const out = new Map([[K, { koin: 1, hops: 0, depth: Infinity, venue: '' }]]);
    // one step at a time: a direct KOIN pool always wins over a route through another token (fewer steps = fewer
    // pools that can be pushed around); among routes with as many steps, the one with the most KOIN behind it wins
    for (let hop = 1; hop <= MAX_HOPS; hop++) {
      const found = new Map();
      for (const p of ps) {
        for (const [from, rf, to, rt] of [[p.a, p.ra, p.b, p.rb], [p.b, p.rb, p.a, p.ra]]) {
          const src = out.get(from);
          if (!src || src.hops !== hop - 1 || out.has(to)) continue;
          const side = rf * src.koin, depth = Math.min(src.depth, side);
          if (side < MIN_DEPTH) continue; // a dust pool says nothing about what a token is worth
          const cur = found.get(to);
          if (!cur || depth > cur.depth) found.set(to, { koin: side / rt, hops: hop, depth, venue: p.venue });
        }
      }
      if (!found.size) break;
      for (const [id, v] of found) out.set(id, v);
    }
    return out;
  }
  // a pool's value in KOIN: both sides at their KOIN prices, or null (with why) when a side has none
  function poolKoin(px, p) {
    const a = px.get(p.a), b = px.get(p.b);
    if (!a || !b) return { koin: null, why: NO_ROUTE };
    return { koin: num(p.ra) * a.koin + num(p.rb) * b.koin };
  }
  const NO_ROUTE = 'No pool with at least 10 KOIN behind it links this token to KOIN, so it has no value here (none is guessed).';
  // "12.5 KOIN", "< 0.01 KOIN", "—"
  function fmtKoin(x) {
    if (x == null || !Number.isFinite(x)) return '—';
    if (x === 0) return '0 KOIN';
    const a = Math.abs(x), s = x < 0 ? '-' : '';
    if (a < 0.01) return s + '< 0.01 KOIN';
    return s + a.toLocaleString('en-US', { maximumFractionDigits: a >= 100 ? 0 : 2 }) + ' KOIN';
  }
  g.KoinValue = { KEY, KOIN, MAX_HOPS, MIN_DEPTH, NO_ROUTE, get, set, prices, poolKoin, fmtKoin };
})(typeof window !== 'undefined' ? window : globalThis);
