// 2026-12-30 (Carl's log 12-23..12-29): "building the loop list took 1.0-1.5 s" in the very pass that follows a pool
// move, so the gap waited for it. findLoops now skips branches that can't get back to the start in time and keeps one
// path array. It must find EXACTLY the same loops, in the same order: checked here against the old code on many
// random pool graphs (revisit on/off, 1:1 twins, blocked tokens, 3 to 6 pools).
const test = require('node:test');
const assert = require('node:assert');
require('../../js/loopcore.js');
const NEW = globalThis.LoopCore;

// the findLoops of main 1d8c2aa (before this change), verbatim
function oldFindLoops(pairs, starts, opts = {}) {
  const maxHops = opts.maxHops || 4, minEdge = opts.minEdge || 1.002, minUsd = opts.minUsd ?? 0.5;
  const allow = opts.allowToken || (() => true);
  const maxVisits = opts.revisit ? 2 : 1;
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
    const walk = (tok, path, used, seen, rate) => {
      if (path.length >= maxHops) return;
      for (const e of adj.get(tok) || []) {
        const u = used.get(e.p.id);
        if (u !== undefined && !(opts.revisit && u === e.to && path.length && path[path.length - 1].p.id !== e.p.id)) continue;
        const r = rate * e.rate * (1 - (e.p.feeBps ?? 25) / 10000);
        if (same(e.to, S)) {
          if ((path.length >= 1 || e.to !== S) && r > minEdge) out.push({ start: S, end: e.to, edges: [...path, e], edge: r });
          continue;
        }
        if ((seen.get(e.to) || 0) >= maxVisits || !allow(e.to)) continue;
        used.set(e.p.id, u === undefined ? e.from : null); seen.set(e.to, (seen.get(e.to) || 0) + 1);
        walk(e.to, [...path, e], used, seen, r);
        if (u === undefined) used.delete(e.p.id); else used.set(e.p.id, u);
        seen.set(e.to, seen.get(e.to) - 1);
      }
    };
    walk(S, [], new Map(), new Map([[S, maxVisits]]), 1);
  }
  return out;
}

function rnd(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
function graph(seed, nTok) {
  const r = rnd(seed), toks = ['koin', 'A', 'B', 'U', 'V', ...Array.from({ length: nTok }, (_, i) => 'T' + i)];
  const price = Object.fromEntries(toks.map(t => [t, t === 'koin' ? 1 : 10 ** (r() * 4 - 2)]));
  const pools = []; let id = 0;
  const n = Math.floor(toks.length * (1.3 + r()));
  for (let i = 0; i < n; i++) {
    const a = toks[Math.floor(r() * (r() < 0.5 ? 5 : toks.length))], b = toks[Math.floor(r() * toks.length)];
    if (a === b) continue;
    const k = 100 + r() * 5000;
    pools.push({ id: 'P' + id++, t0: a, t1: b, r0: k / price[a], r1: k / price[b] * (1 + (r() - 0.5) * 0.06), usd: r() * 10, feeBps: r() < 0.3 ? 100 : 30 });
  }
  if (r() < 0.3) pools.push({ id: 'Pzero', t0: 'koin', t1: 'A', r0: 0, r1: 5, usd: 9 });
  return pools;
}
const key = l => l.start + '>' + l.end + ':' + l.edges.map(e => e.p.id + '>' + e.to).join('|') + '@' + l.edge;

test('findLoops finds exactly the loops the old code found, in the same order (200 random graphs)', () => {
  let total = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const r = rnd(seed * 7);
    const pools = graph(seed, 6 + Math.floor(r() * 14));
    const opts = {
      maxHops: 3 + Math.floor(r() * 4), revisit: r() < 0.6, minEdge: r() < 0.5 ? 0 : 0.99, minUsd: r() < 0.5 ? 0 : 1,
      equiv: r() < 0.4 ? new Map([['U', 'stable'], ['V', 'stable']]) : undefined,
      allowToken: r() < 0.3 ? (t => t !== 'T1' && t !== 'B') : undefined,
    };
    const starts = r() < 0.5 ? ['koin'] : ['koin', 'A', 'U'];
    const a = oldFindLoops(pools, starts, opts).map(key), b = NEW.findLoops(pools, starts, opts).map(key);
    assert.deepStrictEqual(b, a, 'seed ' + seed);
    total += a.length;
  }
  assert.ok(total > 1000, 'the graphs really have loops: ' + total);
});

test('the same loops on a larger graph, and the new code does far less work', () => {
  const pools = graph(4242, 160);
  const opts = { maxHops: 5, revisit: true, minEdge: 0 };
  const t0 = process.hrtime.bigint(); const a = oldFindLoops(pools, ['koin', 'A'], opts); const t1 = process.hrtime.bigint();
  const b = NEW.findLoops(pools, ['koin', 'A'], opts); const t2 = process.hrtime.bigint();
  assert.deepStrictEqual(b.map(key), a.map(key));
  assert.ok(a.length > 300, String(a.length));
  // timing on a shared machine is noisy: only a generous bound (it measured about 4x faster)
  assert.ok(t2 - t1 < t1 - t0, `new ${(t2 - t1) / 1000000n} ms, old ${(t1 - t0) / 1000000n} ms`);
});
