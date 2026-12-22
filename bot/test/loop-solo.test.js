// 2026-12-21: a +95 KOIN loop rode in a group of 6 and reverted twice in its block: a small extra loop's pool had been
// moved one block earlier, so the whole all-or-nothing transaction failed, and the other loop bot took the gap.
// A loop worth most of the group (loops.soloSharePct, default 80%) now goes alone; the extras wait for the next round.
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
function mkBot(loops = {}) {
  return new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-solo-')), notifier, signer: fakeSigner });
}
function loop(bot, mid, pa, ra, pb, rb) {
  const hops = [
    { pool: pa, from: 'koin', to: mid, rin: ra[0] * E8, rout: ra[1] * E8 },
    { pool: pb, from: mid, to: 'koin', rin: rb[0] * E8, rout: rb[1] * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: mid }, { to: 'koin' }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
}
const W = { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n };

test('a big loop worth 80%+ of the group goes alone; the small ones wait', () => {
  const bot = mkBot();
  bot.fastLoops = () => true;
  const big = loop(bot, 'X', 'A', [10000n, 11000n], 'B', [10000n, 10000n]);
  const small = [1, 2, 3].map(i => loop(bot, 'Y' + i, 'C' + i, [10000n, 10010n], 'D' + i, [10000n, 10000n]));
  assert.ok(big.value > 10n * small.reduce((s, x) => s + x.value, 0n), 'fixture: the big loop dwarfs the rest');
  assert.deepStrictEqual(bot.batchExtras(big, [big, ...small], W), []);
  // off (0): grouped as before
  const off = mkBot({ soloSharePct: 0 }); off.fastLoops = () => true;
  assert.strictEqual(off.batchExtras(big, [big, ...small], W).length, 3);
});

test('loops of similar worth still ride together', () => {
  const bot = mkBot();
  bot.fastLoops = () => true;
  const pays = [0, 1, 2, 3].map(i => loop(bot, 'T' + i, 'A' + i, [10000n, 10100n + 5n * BigInt(i)], 'B' + i, [10000n, 10000n]));
  assert.strictEqual(bot.batchExtras(pays[3], pays, W).length, 3);
});

test('an odd soloSharePct (not a number, over 100) leaves grouping as before', () => {
  for (const v of ['x', 150, -5]) {
    const bot = mkBot({ soloSharePct: v }); bot.fastLoops = () => true;
    const big = loop(bot, 'X', 'A', [10000n, 11000n], 'B', [10000n, 10000n]);
    const small = loop(bot, 'Y', 'C', [10000n, 10010n], 'D', [10000n, 10000n]);
    assert.strictEqual(bot.batchExtras(big, [big, small], W).length, 1, String(v));
  }
});

test('loopTrade: a group that reverts in its block sets the next send to go alone', async () => {
  const bot = mkBot({ soloSharePct: 0 });
  bot.live = true; bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  bot.sign = async () => { throw Object.assign(new Error('transaction reverted in its block 9'), { txId: '0xr', revertedInBlock: true }); };
  const logs = []; bot.log = m => logs.push(String(m)); bot.record = () => {};
  const a = loop(bot, 'X', 'A', [10000n, 10100n], 'B', [10000n, 10000n]);
  const b = loop(bot, 'Y', 'C', [10000n, 10100n], 'D', [10000n, 10000n]);
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(bot.soloNext, true);
  assert.ok(logs.some(l => /next block the best loop goes alone/.test(l)), logs.join('\n'));
});

test('the flag strips the extras at the send itself, once, and only when something is signed', async () => {
  const bot = mkBot({ soloSharePct: 0 });
  bot.live = true; bot.address = fakeSigner.getAddress();
  let ready = true;
  bot.loopReady = async it => (ready ? { ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } } : null);
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  const sent = []; bot.sign = async ops => { sent.push(ops.length); return { id: '0x' + sent.length, included: true }; };
  bot.log = () => {}; bot.record = () => {}; bot.loopBook = async () => {}; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {};
  const a = loop(bot, 'X', 'A', [10000n, 10100n], 'B', [10000n, 10000n]);
  const b = loop(bot, 'Y', 'C', [10000n, 10100n], 'D', [10000n, 10000n]);
  bot.soloNext = true;
  // the best loop fails its checks: nothing is sent, the flag stays for the next real send
  ready = false;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sent.length, 0); assert.strictEqual(bot.soloNext, true);
  ready = true;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.deepStrictEqual(sent, [2], 'one loop alone: one router swap and its spend');
  assert.strictEqual(bot.soloNext, false);
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.deepStrictEqual(sent, [2, 4], 'then grouped again');
});
