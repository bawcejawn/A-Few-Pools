// Shared loop-finding math. Runs in the browser (window.LoopCore) and in Node (globalThis.LoopCore).
// Amounts are integer "raw" units (token amount x 10^decimals) as BigInt, matching the contracts.
(function (g) {
  const FEE_N = 9975n, FEE_D = 10000n; // KoinDX: 0.25% fee per hop

  // Same formula the KoinDX pair contract uses (Uniswap v2 style, integer math)
  function amountOut(x, rin, rout) {
    if (x <= 0n || rin <= 0n || rout <= 0n) return 0n;
    const xi = x * FEE_N;
    return (xi * rout) / (rin * FEE_D + xi);
  }

  // Our own pools (contracts/pool): fee fixed per pool, rounded up, same math as the contract's _quote
  function amountOutOwn(x, rin, rout, feeBps) {
    if (x <= 0n || rin <= 0n || rout <= 0n) return 0n;
    const fee = (x * BigInt(feeBps) + 9999n) / 10000n;
    const xin = x - fee;
    if (xin <= 0n) return 0n;
    const out = (xin * rout) / (rin + xin);
    return out >= rout ? 0n : out;
  }

  // one hop: KoinDX pair by default, or one of our pools when h.venue === 'own'
  function hopOut(h, x) {
    return h.venue === 'own' ? amountOutOwn(x, h.rin, h.rout, h.feeBps) : amountOut(x, h.rin, h.rout);
  }

  // One hop that remembers what it did to the pool (st: Map pool -> reserves by token), so a loop that goes
  // into a pool and later back out of it (KOIN > vUSDT ... vUSDT > KOIN) prices the second hop on the moved pool.
  // Hops without pool/from/to (e.g. the single VHP hop) are priced as given.
  function step(h, x, st) {
    if (!st || !h.pool || h.from == null || h.to == null) return hopOut(h, x);
    let r = st.get(h.pool);
    if (!r) { r = { [h.from]: h.rin, [h.to]: h.rout }; st.set(h.pool, r); }
    const out = hopOut({ ...h, rin: r[h.from], rout: r[h.to] }, x);
    // our pools: the LP part of the fee stays in the reserves and only the owner part is set aside (contracts/pool
    // swap: reserve += amountIn - ownerFee, ownerFee = floor(fee * owner_share_bps / 10000)). With the pool's owner
    // share known (h.ownerShareBps, read with its reserves) the pool is carried exactly; without it, only what is
    // swapped is counted (as before)
    let kept = x;
    if (h.venue === 'own') {
      const fee = (x * BigInt(h.feeBps) + 9999n) / 10000n;
      kept = Number.isInteger(h.ownerShareBps) && h.ownerShareBps >= 0 && h.ownerShareBps <= 10000 ? x - fee * BigInt(h.ownerShareBps) / 10000n : x - fee;
    }
    r[h.from] += kept; r[h.to] -= out;
    return out;
  }

  // hops: [{rin, rout, venue?, feeBps?, pool?, from?, to?}] reserves as BigInt
  function simulate(hops, x, st = new Map()) {
    for (const h of hops) x = step(h, x, st);
    return x;
  }

  // Size that maximises (out - in). Profit is concave in size, so ternary search works.
  function bestSize(hops, cap) {
    let lo = 1n, hi = cap > 1n ? cap : 1n;
    const p = x => simulate(hops, x) - x;
    while (hi - lo > 8n) {
      const m1 = lo + (hi - lo) / 3n, m2 = hi - (hi - lo) / 3n;
      if (p(m1) < p(m2)) lo = m1; else hi = m2;
    }
    let best = lo, bp = p(lo);
    for (let x = lo; x <= hi; x++) { const v = p(x); if (v > bp) { bp = v; best = x; } }
    return { amountIn: best, amountOut: simulate(hops, best), profit: bp };
  }

  // pairs: [{id, t0, t1, d0, d1, r0, r1, usd}] with r0/r1 as floats in whole tokens (from the KoinDX API)
  // Returns candidate loops that start and end at one of `starts`, up to maxHops pools long.
  function findLoops(pairs, starts, opts = {}) {
    const maxHops = opts.maxHops || 4, minEdge = opts.minEdge || 1.002, minUsd = opts.minUsd ?? 0.5;
    const allow = opts.allowToken || (() => true);
    // revisit: a token in the middle may appear twice (never the same pool twice), so a price gap between two
    // pools of the same pair is found, e.g. KOIN > vUSDT > vETH (pool 1) > vUSDT (pool 2) > KOIN
    const maxVisits = opts.revisit ? 2 : 1;
    // equiv: tokens counted as the same for closing a loop (e.g. vUSDT and vUSDC at 1:1, both 8 decimals):
    // a loop from vUSDT may end in vUSDC, its profit being vUSDC out minus vUSDT in
    const group = opts.equiv || new Map();
    const same = (a, b) => a === b || (group.has(a) && group.get(a) === group.get(b));
    const adj = new Map();
    for (const p of pairs) {
      if (!(p.r0 > 0 && p.r1 > 0) || p.usd < minUsd) continue;
      if (!adj.has(p.t0)) adj.set(p.t0, []);
      if (!adj.has(p.t1)) adj.set(p.t1, []);
      adj.get(p.t0).push({ p, from: p.t0, to: p.t1, rate: p.r1 / p.r0 });
      adj.get(p.t1).push({ p, from: p.t1, to: p.t0, rate: p.r0 / p.r1 });
    }
    const out = [];
    for (const S of starts) {
      // 2026-12-30 (speed): the fewest pools from each token back to S (or its 1:1 twin), ignoring which pools are
      // used: a lower bound, so a branch that can't close within maxHops is never walked. The loops found, and their
      // order, are exactly the same as before; only branches that could never close are skipped. The path is one array
      // that grows and shrinks (a copy only for a loop that is kept), not a new array at every step.
      const dist = new Map();
      let ring = [...adj.keys()].filter(t => same(t, S));
      for (const t of ring) dist.set(t, 0);
      for (let d = 1; ring.length && d <= maxHops; d++) {
        const nx = [];
        for (const t of ring) for (const e of adj.get(t) || []) if (!dist.has(e.to)) { dist.set(e.to, d); nx.push(e.to); }
        ring = nx;
      }
      const path = [];
      const walk = (tok, used, seen, rate) => {
        if (path.length >= maxHops) return;
        for (const e of adj.get(tok) || []) {
          // a pool is used once, or (revisit) a second time in the other direction, not right after itself
          const u = used.get(e.p.id);
          if (u !== undefined && !(opts.revisit && u === e.to && path.length && path[path.length - 1].p.id !== e.p.id)) continue;
          const r = rate * e.rate * (1 - (e.p.feeBps ?? 25) / 10000);
          if (same(e.to, S)) {
            // a loop back to the same token needs 2+ pools; to a 1:1 twin one pool is enough (the peg trade itself)
            if ((path.length >= 1 || e.to !== S) && r > minEdge) out.push({ start: S, end: e.to, edges: [...path, e], edge: r });
            continue;
          }
          if ((seen.get(e.to) || 0) >= maxVisits || !allow(e.to)) continue;
          const back = dist.get(e.to);
          if (back === undefined || path.length + 1 + back > maxHops) continue; // can't get back to S in time
          used.set(e.p.id, u === undefined ? e.from : null); seen.set(e.to, (seen.get(e.to) || 0) + 1);
          path.push(e);
          walk(e.to, used, seen, r);
          path.pop();
          if (u === undefined) used.delete(e.p.id); else used.set(e.p.id, u);
          seen.set(e.to, seen.get(e.to) - 1);
        }
      };
      walk(S, new Map(), new Map([[S, maxVisits]]), 1);
    }
    return out;
  }

  // Rough float estimate of the best profit for ranking before on-chain verification
  function estimate(loop) {
    const hops = loop.edges.map(e => {
      const fwd = e.from === e.p.t0;
      const dIn = fwd ? e.p.d0 : e.p.d1, dOut = fwd ? e.p.d1 : e.p.d0;
      return {
        rin: BigInt(Math.floor((fwd ? e.p.r0 : e.p.r1) * 10 ** dIn)),
        rout: BigInt(Math.floor((fwd ? e.p.r1 : e.p.r0) * 10 ** dOut)),
        venue: e.p.venue, feeBps: e.p.feeBps,
      };
    });
    const cap = hops[0].rin;
    return bestSize(hops, cap);
  }

  g.LoopCore = { amountOut, amountOutOwn, hopOut, step, simulate, bestSize, findLoops, estimate };
})(typeof window !== 'undefined' ? window : globalThis);
