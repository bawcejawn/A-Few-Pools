// KOIN or USD: the site-wide choice of how values are shown (Carl, 2026-12-15), and KOIN prices for every token
// read only from real pool reserves (A Few Pools and KoinDX). Runs in the browser (window.KoinValue) and in Node.
// - The choice is kept in this browser only (localStorage 'afp.valueUnit'); nothing is sent anywhere.
// - A token's KOIN price comes from the route to KOIN with the most KOIN behind it (its weakest pool's KOIN side),
//   direct or through other tokens, at most MAX_HOPS steps, ours or KoinDX's pools (AB-112: a thin direct pool no
//   longer beats a deep market). The value shown is the median of the routes at least half as deep as the deepest.
//   Nothing is guessed: a token no pool links to KOIN has no price, with the reason.
//   (BUN and FLOUR are only paired with each other, so they show no value.)
// - Our pool comes first (Carl, 2027-01-02: "if our pools hold more liquidity, that's where the value should derive
//   from"): when our KOIN pool of a token is at least as deep as the deepest route, it alone sets the price. Only the
//   direct pool counts: a swap in one small pool of ours must not reach another token. When another route is deeper the
//   median above stays, except that a price more than FAR times ours is not believed while our pool holds at least
//   OWN_MIN KOIN: anyone can open a KoinDX pool at any price. Never the other way (ours the higher one): a swap can push
//   our own pool up too, so of two prices far apart the lower one is shown.
// - A pool only sets a price when its priced side holds at least MIN_DEPTH KOIN worth: anyone can open a 1 KOIN pool
//   at any price, and that must not set a token's value (or inflate the totals).
// - A pool's value is both of its sides at those prices, or none at all: never one side counted twice or alone.
// Display only: no trade, fee, route or bot rule reads these prices.
(function (g) {
  const KEY = 'afp.valueUnit';
  const MAX_HOPS = 4;
  const MIN_DEPTH = 10; // KOIN
  const OWN = 'A Few Pools'; // the venue name of our own pools
  const OWN_MIN = 1000; // KOIN
  const FAR = 1.25;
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
  // way), venue, ours }. ours: true = priced by our own pools. KOIN itself is { koin: 1, hops: 0 }.
  function prices(pairs, koinId) {
    const K = koinId || KOIN, all = routes(pairs, K);
    for (const p of pairs || []) {
      if (p.venue !== OWN || (p.a !== K && p.b !== K)) continue;
      const id = p.a === K ? p.b : p.a, k = num(p.a === K ? p.ra : p.rb), q = num(p.a === K ? p.rb : p.ra), v = all.get(id);
      if (id === K || !v || !(k >= MIN_DEPTH) || !(q > 0)) continue;
      const koin = k / q;
      if (k >= v.depth || (k >= OWN_MIN && v.koin > koin * FAR)) all.set(id, { koin, hops: 1, depth: k, venue: OWN, routes: 1, ours: true });
    }
    return all;
  }
  function routes(pairs, K) {
    const ps = (pairs || []).map(p => ({ a: p.a, b: p.b, ra: num(p.ra), rb: num(p.rb), venue: p.venue || '' }))
      .filter(p => p.a && p.b && p.a !== p.b && p.ra > 0 && p.rb > 0);
    // AB-112: the route with the most KOIN behind it wins, however many steps (at most MAX_HOPS): a route's depth is
    // the KOIN on the priced side of its weakest pool. A thin direct KOIN pool (anyone can open one with 10 KOIN at any
    // price) no longer beats a deep market through another token. Found one step count at a time from the previous
    // round's prices (so a route never runs longer than MAX_HOPS), and a route never passes through the token it prices.
    let best = new Map([[K, { koin: 1, hops: 0, depth: Infinity, venue: '', path: new Set([K]) }]]);
    const step = (src, to, rf, rt, venue) => {
      if (!src || src.path.has(to) || src.hops >= MAX_HOPS) return null;
      const side = rf * src.koin;
      if (!(side >= MIN_DEPTH) || !Number.isFinite(side)) return null; // a dust pool says nothing about a token's worth
      const koin = side / rt;
      if (!(koin > 0) || !Number.isFinite(koin)) return null;
      return { koin, hops: src.hops + 1, depth: Math.min(src.depth, side), venue, path: new Set([...src.path, to]) };
    };
    for (let hop = 1; hop <= MAX_HOPS; hop++) {
      const next = new Map(best);
      let changed = false;
      for (const p of ps) {
        for (const [from, rf, to, rt] of [[p.a, p.ra, p.b, p.rb], [p.b, p.rb, p.a, p.ra]]) {
          if (to === K) continue;
          const c = step(best.get(from), to, rf, rt, p.venue);
          const cur = next.get(to);
          if (c && (!cur || c.depth > cur.depth)) { next.set(to, c); changed = true; }
        }
      }
      best = next;
      if (!changed) break;
    }
    // Known limit: only one route per token is kept, so a token priced from a neighbour whose route later became deeper
    // but longer (MAX_HOPS reached) keeps its earlier price; the median below falls back to that. Display only.
    // the price shown: the middle (median) of the routes into a token that are at least half as deep as its deepest
    // one, so one pool at the edge of that set can't move it on its own (AB-112: "median of the deepest pools")
    const out = new Map([[K, { koin: 1, hops: 0, depth: Infinity, venue: '' }]]);
    for (const [id, top] of best) {
      if (id === K) continue;
      const cands = [];
      for (const p of ps) {
        for (const [from, rf, to, rt] of [[p.a, p.ra, p.b, p.rb], [p.b, p.rb, p.a, p.ra]]) {
          if (to !== id) continue;
          const c = step(best.get(from), to, rf, rt, p.venue);
          if (c && c.depth >= top.depth / 2) cands.push(c.koin);
        }
      }
      cands.sort((x, y) => x - y);
      const m = cands.length ? cands[Math.floor((cands.length - 1) / 2)] : top.koin; // even count: the LOWER middle, never an average (with two routes an average lets either one move it by any amount)
      out.set(id, { koin: m, hops: top.hops, depth: top.depth, venue: top.venue, routes: cands.length || 1 });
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
