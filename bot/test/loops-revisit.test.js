const test = require('node:test');
const assert = require('node:assert');
const { LoopCore } = require('../src/chain');

// vETH is cheap on one vUSDT/vETH pool and dear on another; there is no KOIN/vETH pool.
// The only way to take that gap and end in KOIN is KOIN > vUSDT > vETH > vUSDT > KOIN (vUSDT twice, 4 pools).
const pairs = [
  { id: 'kdx-koin-usdt', venue: 'koindx', t0: 'koin', t1: 'usdt', r0: 100000, r1: 100000, usd: 200000, feeBps: 25 },
  { id: 'kdx-usdt-eth', venue: 'koindx', t0: 'usdt', t1: 'eth', r0: 16000, r1: 10, usd: 32000, feeBps: 25 },
  { id: 'own-usdt-eth', venue: 'own', t0: 'eth', t1: 'usdt', r0: 10, r1: 25000, usd: 50000, feeBps: 30 },
];

test('cross-pool gap on one pair: found when a token may be passed twice, never through the same pool twice', () => {
  assert.strictEqual(LoopCore.findLoops(pairs, ['koin'], { maxHops: 5, minUsd: 1 }).length, 0, 'old rule (each token once) cannot see it');
  const found = LoopCore.findLoops(pairs, ['koin'], { maxHops: 5, minUsd: 1, revisit: true });
  assert.ok(found.length >= 1, 'found with revisit');
  for (const l of found) {
    const uses = new Map();
    for (const e of l.edges) { const k = e.p.id; uses.set(k, [...(uses.get(k) || []), e.from + '>' + e.to]); }
    for (const [k, u] of uses) {
      assert.ok(u.length <= 2, k + ' used more than twice');
      if (u.length === 2) assert.strictEqual(u[1], u[0].split('>').reverse().join('>'), k + ' second use must be the other direction');
    }
    assert.strictEqual(l.edges[l.edges.length - 1].to, 'koin', 'ends in KOIN');
    const mid = l.edges.slice(0, -1).map(e => e.to);
    assert.ok(!mid.includes('koin'), 'KOIN only at the ends');
  }
  const l = found[0];
  assert.deepStrictEqual(['koin', ...l.edges.map(e => e.to)], ['koin', 'usdt', 'eth', 'usdt', 'koin']);
  assert.notStrictEqual(l.edges[1].p.id, l.edges[2].p.id);
  assert.strictEqual(l.edges[0].p.id, l.edges[3].p.id, 'in and back out of the KOIN/vUSDT pool');
});

test('a pool used twice is priced on its moved reserves (no double counting)', () => {
  const E = 100000000n;
  const h = (pool, from, to, rin, rout, venue = 'koindx', feeBps = 25) => ({ pool, from, to, rin: rin * E, rout: rout * E, venue, feeBps });
  const hops = [
    h('kdx-koin-usdt', 'koin', 'usdt', 100000n, 100000n),
    h('kdx-usdt-eth', 'usdt', 'eth', 16000n, 10n),
    h('own-usdt-eth', 'eth', 'usdt', 10n, 25000n, 'own', 30),
    h('kdx-koin-usdt', 'usdt', 'koin', 100000n, 100000n),
  ];
  const x = 1000n * E;
  const naive = hops.reduce((v, hp) => LoopCore.hopOut(hp, v), x);
  const real = LoopCore.simulate(hops, x);
  assert.notStrictEqual(real, naive, 'the second pass is priced on the moved pool, not the stale one');
  // sanity: in and straight back out of one pool can never show a profit (only fees are lost)
  for (const amt of [1n, 10n * E, 5000n * E, 90000n * E]) {
    const rt = LoopCore.simulate([hops[0], hops[3]], amt);
    assert.ok(rt <= amt, 'round trip through one pool must not profit: ' + amt + ' -> ' + rt);
  }
  const b = LoopCore.bestSize(hops, 100000n * E);
  assert.ok(b.profit > 0n && b.amountOut === LoopCore.simulate(hops, b.amountIn));
});

test('revisit search stays fast on a big pool list', () => {
  const toks = Array.from({ length: 40 }, (_, i) => i ? 't' + i : 'koin');
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const big = [];
  for (let i = 0; i < 160; i++) {
    const a = toks[Math.floor(rnd() * toks.length)], b = toks[Math.floor(rnd() * toks.length)];
    if (a === b) continue;
    big.push({ id: 'p' + i, venue: i % 5 ? 'koindx' : 'own', t0: a, t1: b, r0: 1000 + rnd() * 1e5, r1: 1000 + rnd() * 1e5, usd: 1000, feeBps: 25 });
  }
  const t = Date.now();
  LoopCore.findLoops(big, ['koin'], { maxHops: 5, minUsd: 1, minEdge: 0.995, revisit: true });
  assert.ok(Date.now() - t < 5000, 'took ' + (Date.now() - t) + ' ms');
});

test('vUSDT and vUSDC count 1:1: a loop may start in one and end in the other, even through a single pool', () => {
  const equiv = new Map([['usdt', 0], ['usdc', 0]]);
  const pairs = [
    { id: 'peg', venue: 'koindx', t0: 'usdt', t1: 'usdc', r0: 10000, r1: 10400, usd: 20000, feeBps: 25 }, // vUSDC cheap vs vUSDT
    { id: 'kdx-koin-usdt', venue: 'koindx', t0: 'koin', t1: 'usdt', r0: 100000, r1: 100000, usd: 200000, feeBps: 25 },
  ];
  assert.strictEqual(LoopCore.findLoops(pairs, ['usdt'], { maxHops: 5, minUsd: 1 }).length, 0, 'without the 1:1 rule there is no loop');
  const found = LoopCore.findLoops(pairs, ['usdt'], { maxHops: 5, minUsd: 1, equiv });
  const one = found.find(l => l.edges.length === 1);
  assert.ok(one && one.end === 'usdc', 'the peg trade itself: vUSDT -> vUSDC');
  assert.ok(!LoopCore.findLoops(pairs, ['usdc'], { maxHops: 5, minUsd: 1, equiv }).some(l => l.edges.length === 1), 'the other way loses at this price');
});
