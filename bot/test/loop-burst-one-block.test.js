// 2026-12-22 (Carl's overnight log): the second transaction worked, but most paying loops were vUSDT>...>vUSDC
// through our own pools. Each one either went through a pool the loop before it moved (our own pools were never
// carried, so they couldn't be priced again) or needed the vUSDT the loop before it spent, so each waited ~5-10 s
// for the one before it to land, and the other bot got in between. Now:
//  - our pools are carried exactly (the LP part of the fee stays in the reserves, only the owner part is set aside);
//  - a loop from a coin an earlier 1:1 loop spent is sized on what is left;
//  - with the second transaction on, an extra through a pool of the best loop rides in it when it also passes on the
//    pools without the best loop's swaps (what the node checks before the best loop is in a block).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore } = require('../src/chain');

const E8 = 100000000n;
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const W = { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n };
function mkBot(loops = {}) {
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, soloSharePct: 0, chainExtras: false, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-burst-')), notifier, signer: fakeSigner });
  bot.live = true; bot.fastLoops = () => true;
  return bot;
}
// a loop from hop specs [pool, from, to, rin, rout, venue?] (whole tokens), sized on cap
function mk(bot, start, end, specs, cap, ownerShareBps) {
  const hops = specs.map(([pool, from, to, rin, rout, venue]) => ({ pool, from, to, rin: rin * E8, rout: rout * E8, ...(venue === 'own' ? { venue: 'own', feeBps: 100, ...(ownerShareBps != null ? { ownerShareBps } : {}) } : {}) }));
  const b = LoopCore.bestSize(hops, cap);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start, end: end === start ? undefined : end, edges: specs.map(s => ({ to: s[2], p: { id: s[0] } })) }, hops, reals: [], b, plan, value: plan.profit, minProfit: 1000n, cap };
}

test('LoopCore: our pool is carried as the contract leaves it (LP fee stays, owner part set aside); unknown share: as before', () => {
  const h = { pool: 'P', from: 'a', to: 'b', rin: 1000000n * E8, rout: 1000000n * E8, venue: 'own', feeBps: 100 };
  const x = 1000000n; // fee = ceil(1% of x) = 10000, owner part 20% = 2000
  const st = new Map(), st0 = new Map();
  const out = LoopCore.step({ ...h, ownerShareBps: 2000 }, x, st);
  assert.strictEqual(st.get('P').a, h.rin + x - 2000n, 'reserve in += amountIn - ownerFee (contracts/pool swap)');
  assert.strictEqual(st.get('P').b, h.rout - out);
  LoopCore.step(h, x, st0);
  assert.strictEqual(st0.get('P').a, h.rin + x - 10000n, 'no owner share read: only what is swapped, as before');
  const st1 = new Map(); LoopCore.step({ ...h, ownerShareBps: 0 }, x, st1);
  assert.strictEqual(st1.get('P').a, h.rin + x, 'owner share 0: the whole fee stays in the pool');
});

test('one transaction: a second loop through the same OWN pool rides along, priced again, once the owner share is known', () => {
  for (const share of [undefined, 2000]) {
    const bot = mkBot();
    // both buy X cheap in our pool OWN (koin > X), sell it in their own KoinDX pool
    const best = mk(bot, 'koin', 'koin', [['OWN', 'koin', 'X', 10000n, 11000n, 'own'], ['B', 'X', 'koin', 10000n, 10000n]], 100n * E8, share);
    const two = mk(bot, 'koin', 'koin', [['OWN', 'koin', 'X', 10000n, 11000n, 'own'], ['C', 'X', 'koin', 10000n, 10000n]], 90n * E8, share);
    const ex = bot.batchExtras(best, [best, two], W);
    if (share == null) assert.strictEqual(ex.length, 0, 'owner share not read: waits, as before');
    else {
      assert.strictEqual(ex.length, 1, 'carried exactly: rides along');
      assert.ok(ex[0].regrouped);
      assert.ok(ex[0].plan.profit < two.plan.profit, 'priced on the pool as the best loop leaves it');
    }
  }
});

test('1:1 stablecoin loops: a second vUSDT loop rides along on the vUSDT the first one leaves', () => {
  const bot = mkBot();
  const cap = 2n * E8; // the bot holds 2 vUSDT
  const best = mk(bot, 'vusdt', 'vusdc', [['S1', 'vusdt', 'vusdc', 10n, 11n]], cap);
  const two = mk(bot, 'vusdt', 'vusdc', [['S2', 'vusdt', 'vusdc', 10n, 10n + 1n]], cap);
  assert.ok(best.plan.amountIn > 0n && best.plan.amountIn < cap, 'fixture: the best loop uses part of the vUSDT');
  const ex = bot.batchExtras(best, [best, two], W);
  assert.strictEqual(ex.length, 1);
  assert.ok(ex[0].plan.amountIn <= cap - best.plan.amountIn, `sized on what is left: ${ex[0].plan.amountIn} <= ${cap - best.plan.amountIn}`);
  // nothing left, or the balance it was sized on unknown: it waits (as before)
  const all = mk(bot, 'vusdt', 'vusdc', [['S1', 'vusdt', 'vusdc', 10n, 11n]], 1n * E8);
  const big = mk(bot, 'vusdt', 'vusdc', [['S3', 'vusdt', 'vusdc', 100n, 200n]], 1n * E8); // takes all 1 vUSDT
  assert.strictEqual(big.plan.amountIn, 1n * E8, 'fixture');
  assert.strictEqual(bot.batchExtras(big, [big, all], W).length, 0, 'nothing left');
  const unknown = { ...two, cap: undefined };
  assert.strictEqual(bot.batchExtras(best, [best, unknown], W).length, 0, 'balance unknown');
});

test('second transaction: an extra through a pool of the best loop rides in it when it passes with AND without the best loop', () => {
  const bot = mkBot({ chainExtras: true });
  // the best loop and `same` both buy X cheap in A; `same` gets a worse price behind the best (it was priced so),
  // and on the pools without the best it gets more: the node's test run passes
  const best = mk(bot, 'koin', 'koin', [['A', 'koin', 'X', 10000n, 12000n], ['B', 'X', 'koin', 10000n, 10000n]], 100n * E8);
  const same = mk(bot, 'koin', 'koin', [['A', 'koin', 'X', 10000n, 12000n], ['C', 'X', 'koin', 10000n, 10000n]], 100n * E8);
  // `back` buys X in B, where the best loop SELLS X (cheaper only after the best): without the best it fails
  const back = mk(bot, 'koin', 'koin', [['B', 'koin', 'X', 10000n, 10000n], ['D', 'X', 'koin', 10000n, 10050n]], 100n * E8);
  const ex = bot.batchExtras(best, [best, same, back], W);
  assert.deepStrictEqual(ex.map(x => x.hops[1].pool), ['C']);
  // check it the way the node does: every swap of `same`, at its planned amounts, on the pools as read (no best)
  const st = new Map();
  for (const sg of ex[0].plan.segs) assert.ok(LoopCore.simulate(sg.hops.map((h, i) => ({ ...h, rin: same.hops[ex[0].plan.segs.indexOf(sg) + i].rin, rout: same.hops[ex[0].plan.segs.indexOf(sg) + i].rout })), sg.amountIn, st) >= sg.minOut);
  // and in the block, behind the best: it was priced there
  const st2 = new Map();
  for (const sg of best.plan.segs) LoopCore.simulate(sg.hops, sg.amountIn, st2);
  for (const sg of ex[0].plan.segs) assert.ok(LoopCore.simulate(sg.hops.map(h => ({ ...h, rin: same.hops.find(o => o.pool === h.pool).rin, rout: same.hops.find(o => o.pool === h.pool).rout })), sg.amountIn, st2) >= sg.minOut);
});

test('second transaction: a 1:1 loop sized on the coin left passes the node\'s test run too (it holds the full balance then)', () => {
  const bot = mkBot({ chainExtras: true });
  const cap = 2n * E8;
  const best = mk(bot, 'vusdt', 'vusdc', [['S1', 'vusdt', 'vusdc', 10n, 11n]], cap);
  const two = mk(bot, 'vusdt', 'vusdc', [['S2', 'vusdt', 'vusdc', 10n, 11n]], cap);
  const ex = bot.batchExtras(best, [best, two], W);
  assert.strictEqual(ex.length, 1);
  assert.ok(ex[0].plan.amountIn + best.plan.amountIn <= cap);
});

test('second transaction: the check without the best loop never uses pools that already hold the best loop (A>B, C>B, B>D)', () => {
  const bot = mkBot({ chainExtras: true });
  // best sells X into B; E1 also sells X into B (priced behind the best); E2 buys X in B (cheap only after both)
  const best = mk(bot, 'koin', 'koin', [['A', 'koin', 'X', 10000n, 12000n], ['B', 'X', 'koin', 10000n, 10000n]], 100n * E8);
  const e1 = mk(bot, 'koin', 'koin', [['C', 'koin', 'X', 10000n, 12000n], ['B', 'X', 'koin', 10000n, 10000n]], 100n * E8);
  const e2 = mk(bot, 'koin', 'koin', [['B', 'koin', 'X', 10000n, 10000n], ['D', 'X', 'koin', 10000n, 10030n]], 100n * E8);
  const ex = bot.batchExtras(best, [best, e1, e2], W);
  // whatever rides, each must pass on the pools without the best loop, in order (the node's test run of the 2nd tx)
  const pre = new Map();
  for (const it of ex) {
    const read = it.origHops || it.hops; let i = 0;
    for (const sg of it.plan.segs) {
      const got = LoopCore.simulate(sg.hops.map(h => { const o = read[i++]; return { ...h, rin: o.rin, rout: o.rout }; }), sg.amountIn, pre);
      assert.ok(got >= sg.minOut, `${it.hops.map(h => h.pool).join('>')}: ${got} < ${sg.minOut}`);
    }
  }
  assert.ok(!ex.some(x => x.hops[0].pool === 'B'), 'E2 needs the best loop: it waits');
});
