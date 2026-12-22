// W2 (Carl's loop-bot spec, 2026-12-15): the other loop bot sent up to 5 loops in one transaction and made ~4x our
// KOIN on Dec 13. Groups now take up to 5 loops (loops.batchMax), loops from any start token, and loops that share a
// pool: each is priced and sized again on the pools as the loops before it leave them, so its minimum return is right.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore } = require('../src/chain');

const E8 = 100000000n;
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG';
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };

function mkBot(loops = {}) {
  return new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    // soloSharePct 0: these tests are about how groups are built; a big loop going alone has its own tests (loop-solo)
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, soloSharePct: 0, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-groups-')), notifier, signer: fakeSigner });
}

// a two-hop loop start > mid > start through pools pa (mid cheap) and pb (mid dear); reserves in whole tokens
function loop(bot, start, mid, pa, ra, pb, rb, cap = 1000n * E8, minProfit = 100000n) {
  const hops = [
    { pool: pa, from: start, to: mid, rin: ra[0] * E8, rout: ra[1] * E8 },
    { pool: pb, from: mid, to: start, rin: rb[0] * E8, rout: rb[1] * E8 },
  ];
  const b = LoopCore.bestSize(hops, cap);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start, edges: [{ to: mid }, { to: start }] }, hops, reals: [], b, plan, value: plan.profit, minProfit };
}
const W = { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n };

test('up to 5 loops ride together with loops.batchMax 5, the worth-most first', () => {
  const bot = mkBot({ batchMax: 5 });
  const pays = [];
  for (let i = 0; i < 7; i++) pays.push(loop(bot, 'koin', 'T' + i, 'A' + i, [10000n, 10100n + 10n * BigInt(i)], 'B' + i, [10000n, 10000n]));
  const best = pays[6];
  const ex = bot.batchExtras(best, pays, W);
  assert.strictEqual(ex.length, 4, 'lead + 4 = 5 loops');
  assert.deepStrictEqual(ex.map(x => x.hops[0].pool), ['A5', 'A4', 'A3', 'A2']);
  assert.strictEqual(mkBot({ batchMax: 4 }).batchExtras(best, pays, W).length, 3, 'loops.batchMax still sets it');
});

test('loops from other start tokens ride in a KOIN-led group, and their size is not counted against KOIN', () => {
  const bot = mkBot();
  const k = loop(bot, 'koin', 'X', 'KA', [10000n, 10500n], 'KB', [10000n, 10000n]);
  // a DRUGS loop far bigger than the KOIN the bot can spare: it spends DRUGS, not KOIN
  const d = loop(bot, DRUGS, 'Y', 'DA', [100000n, 105000n], 'DB', [100000n, 100000n], 100000n * E8);
  assert.ok(d.plan.amountIn > bot.loopSpendable(W), 'the DRUGS loop is bigger than the KOIN that can be spent');
  const ex = bot.batchExtras(k, [k, d], W);
  assert.deepStrictEqual(ex.map(x => x.l.start), [DRUGS]);
  assert.ok(!ex[0].regrouped, 'no shared pool: priced as read');
});

test('a loop that shares a pool is priced and sized again on the pool as the loop before it leaves it', () => {
  const bot = mkBot();
  // both loops buy X cheap in pool S (shared); each sells it in its own dear pool
  const a = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P1', [10000n, 10000n]);
  const b = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P2', [10000n, 10000n]);
  const ex = bot.batchExtras(a, [a, b], W);
  assert.strictEqual(ex.length, 1, 'the second loop still pays after the first, so it rides along');
  const r = ex[0];
  assert.ok(r.regrouped);
  assert.ok(r.plan.profit < b.plan.profit, 'it pays less than it did alone (the first loop took part of the gap)');
  assert.ok(r.plan.amountIn <= b.plan.amountIn, 'never bigger than it was alone');
  // its expected return is exactly what the pools give after the first loop
  const st = new Map();
  LoopCore.simulate(a.hops, a.plan.amountIn, st);
  assert.strictEqual(LoopCore.simulate(b.hops, r.plan.amountIn, st), r.plan.amountOut);
  assert.ok(r.value < b.value, 'its value is scaled down with its profit');
  // without the group the same price would be wrong: alone it shows more than it can get after the first loop
  assert.ok(LoopCore.simulate(b.hops, r.plan.amountIn) > r.plan.amountOut);
});

test('a shared-pool loop that no longer pays its minimum after the loops before it is left out', () => {
  const bot = mkBot();
  // the same loop twice (same pools): the first closes the gap
  const a = loop(bot, 'koin', 'X', 'S', [10000n, 10200n], 'P', [10000n, 10000n]);
  const b = loop(bot, 'koin', 'X', 'S', [10000n, 10200n], 'P', [10000n, 10000n]);
  assert.strictEqual(bot.batchExtras(a, [a, b], W).length, 0);
});

test('loops.batchSharedPools false: loops that share a pool never ride together (the old rule)', () => {
  const bot = mkBot({ batchSharedPools: false });
  const a = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P1', [10000n, 10000n]);
  const b = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P2', [10000n, 10000n]);
  assert.strictEqual(bot.batchExtras(a, [a, b], W).length, 0);
});

test('a shared pool with no exact reserves is never re-priced (the loop waits)', () => {
  const bot = mkBot();
  const a = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P1', [10000n, 10000n]);
  const b = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P2', [10000n, 10000n]);
  a.hops = a.hops.map(h => ({ pool: h.pool })); // the lead's reserves unknown
  assert.strictEqual(bot.batchExtras(a, [a, b], W).length, 0);
});

test('one loop left out at sending: later loops priced on its moves are left out too, the rest still go', async () => {
  const bot = mkBot();
  const sent = [];
  const lead = loop(bot, 'koin', 'X', 'L1', [10000n, 10600n], 'L2', [10000n, 10000n]);
  const e1 = loop(bot, 'koin', 'Y', 'S', [10000n, 10400n], 'P1', [10000n, 10000n]);
  const e2 = loop(bot, 'koin', 'Z', 'Q1', [10000n, 10300n], 'Q2', [10000n, 10000n]);
  const e3 = loop(bot, 'koin', 'Y', 'S', [10000n, 10400n], 'P2', [10000n, 10000n]);
  lead.extra = bot.batchExtras(lead, [lead, e1, e2, e3], W);
  assert.deepStrictEqual(lead.extra.map(x => [x.hops[1].pool, !!x.regrouped]), [['P1', false], ['P2', true], ['Q2', false]]);
  bot.loopReady = async it => (it.hops[1].pool === 'P1' ? null : { ...it, pathIds: ['koin', 'm', 'koin'], minOut: it.plan.amountOut, info: { venues: ['koindx'] } });
  bot.live = true; bot.guardOn = false;
  bot.spendOp = async () => ({ kind: 'spend' });
  bot.chain = { swapOp: async (o, i, m, p) => ({ kind: 'swap', amountIn: i, minOut: m }) };
  bot.sign = async ops => { sent.push(ops); return { id: '0xt', receipt: {} }; };
  bot.loopBook = async () => {};
  await bot.loopTrade({ best: lead, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sent.length, 1);
  const ins = sent[0].filter(o => o.kind === 'swap').map(o => o.amountIn);
  assert.deepStrictEqual(ins, [lead.plan.amountIn, e2.plan.amountIn], 'the lead and the independent loop go; the re-priced one waits');
});

test('a 1:1 stablecoin loop (ends in the other coin) spends its start token: no later loop from that token rides along', () => {
  const bot = mkBot();
  const USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx', USDC = '1USDCxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const k = loop(bot, 'koin', 'X', 'KA', [10000n, 10800n], 'KB', [10000n, 10000n]);
  const peg = loop(bot, USDT, USDC, 'SA', [10000n, 10600n], 'SB', [10000n, 10000n]);
  peg.hops = [peg.hops[0]]; peg.l = { start: USDT, end: USDC, edges: [{ to: USDC }] };
  const again = loop(bot, USDT, 'Y', 'UA', [10000n, 10400n], 'UB', [10000n, 10000n]);
  assert.deepStrictEqual(bot.batchExtras(k, [k, peg, again], W).map(x => x.l.start), [USDT], 'the second vUSDT loop waits');
  // a vUSDT loop that gives its vUSDT back first, then the 1:1 loop: both fit
  const ex = bot.batchExtras(k, [k, { ...again, value: 10n ** 12n }, peg], W);
  assert.strictEqual(ex.length, 2);
});

test('a shared pool that is one of our own pools is never re-priced (its fee stays partly in the pool)', () => {
  const bot = mkBot();
  const a = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P1', [10000n, 10000n]);
  const b = loop(bot, 'koin', 'X', 'S', [10000n, 11000n], 'P2', [10000n, 10000n]);
  b.hops = b.hops.map(h => (h.pool === 'S' ? { ...h, venue: 'own', feeBps: 30 } : h));
  assert.strictEqual(bot.batchExtras(a, [a, b], W).length, 0);
});

test('reserves are carried swap by swap as the transaction sends them (a cushion between swaps counts)', () => {
  const bot = mkBot({ segmentSlippageFastPct: 1 });
  // each loop: into X on one of our pools (its own), back to KOIN on the shared KoinDX pool S. Two swaps in the
  // transaction; the second is handed only the first's minimum (1% cushion), so S moves by that, not the full amount
  const mk = po => {
    const hops = [
      { pool: po, from: 'koin', to: 'X', rin: 10000n * E8, rout: 11000n * E8, venue: 'own', feeBps: 0 },
      { pool: 'S', from: 'X', to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
    ];
    const b = LoopCore.bestSize(hops, 1000n * E8);
    const plan = bot.planSegments(hops, b.amountIn);
    return { l: { start: 'koin', edges: [{ to: 'X' }, { to: 'koin' }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
  };
  const a = mk('O1'), b = mk('O2');
  assert.strictEqual(a.plan.segs.length, 2);
  assert.ok(a.plan.segs[1].amountIn < LoopCore.simulate([a.hops[0]], a.plan.amountIn), 'the second swap gets less than the first gives');
  const r = bot.batchExtras(a, [a, b], W)[0];
  assert.ok(r && r.regrouped);
  const sAfter = 10000n * E8 + a.plan.segs[1].amountIn;
  assert.strictEqual(r.hops[1].rin, sAfter, 'S as the first loop\'s swaps really leave it');
});

test('groups take up to 8 loops by default (Carl 2026-12-15: mana is not a concern), and at most 20 swaps in all', () => {
  const bot = mkBot();
  const pays = [];
  for (let i = 0; i < 12; i++) pays.push(loop(bot, 'koin', 'T' + i, 'A' + i, [10000n, 10100n + 10n * BigInt(i)], 'B' + i, [10000n, 10000n]));
  const best = pays[11];
  assert.strictEqual(bot.batchExtras(best, pays, W).length, 7, 'lead + 7 = 8 loops');
  // 2 hops each: 20 hops = 10 loops, so 8 is the limit here; with loops.batchMaxHops 10, only 5 loops fit
  assert.strictEqual(mkBot({ batchMaxHops: 10 }).batchExtras(best, pays, W).length, 4);
  assert.strictEqual(mkBot({ batchMax: 20 }).batchExtras(best, pays, W).length, 9, 'the default: 20 hops = 10 loops (pool v5 swaps cost more)');
  assert.strictEqual(mkBot({ batchMax: 20, batchMaxHops: 30 }).batchExtras(best, pays, W).length, 11, '12 loops x 2 hops = 24, under 30');
});
