// 2026-12-22 (Carl's first log with the second transaction on): the best loop went alone and landed, but the second
// transaction (5 extra loops) was refused by the node ("KOINDX: INSUFFICIENT_OUTPUT_AMOUNT"). The node test-runs a
// transaction on the pools as they are in its last block, WITHOUT the first transaction still waiting. Extras that
// share a pool with the best loop were priced on the pools as the best loop leaves them, so they fail that test run.
// Then groups stopped for 30 min and each later loop waited ~10 s for the one before it to land.
// Now: with the second transaction on, it never holds a loop that goes through a pool of the best loop, and a refused
// group pauses groups for loops.groupPauseMin (Carl's bot: 1 min, doubling while it repeats), not 30 min.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore, nonceB64 } = require('../src/chain');

const E8 = 100000000n;
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const W = { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n };
function mkBot(loops = {}) {
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, soloSharePct: 0, chainExtras: true, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-chain-ind-')), notifier, signer: fakeSigner });
  bot.live = true; bot.fastLoops = () => true;
  return bot;
}
// koin > mid > koin through pools pa (mid cheap by gap) and pb (1:1). Reverse: koin > mid in pb at 1:1, back in pa
function loop(bot, mid, pa, pb, gap = 10100n, reverse = false) {
  const hops = reverse ? [
    { pool: pb, from: 'koin', to: mid, rin: 10000n * E8, rout: 10000n * E8 },
    { pool: pa, from: mid, to: 'koin', rin: 10000n * E8, rout: gap * E8 },
  ] : [
    { pool: pa, from: 'koin', to: mid, rin: 10000n * E8, rout: gap * E8 },
    { pool: pb, from: mid, to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: mid, p: { id: pa } }, { to: 'koin', p: { id: pb } }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 1000n };
}

test('second transaction on: an extra that shares a pool with the best loop is left out (the node checks it on the pools before the best loop)', () => {
  const bot = mkBot();
  const best = loop(bot, 'X', 'A', 'B', 10400n);
  const sharesBest = loop(bot, 'X', 'C', 'B', 10300n, true); // buys X in B, which the best loop moves (X cheaper there)
  const free = loop(bot, 'Z', 'D', 'E', 10200n);
  const ex = bot.batchExtras(best, [best, sharesBest, free], W);
  assert.deepStrictEqual(ex.map(x => x.hops[0].pool), ['D']);
  bot.cfg.loops.chainExtras = false;
  assert.strictEqual(bot.batchExtras(best, [best, sharesBest, free], W).length, 2, 'fixture: off, the shared one joins');
  assert.ok(!ex[0].regrouped);
});

test('second transaction on: extras that share a pool with EACH OTHER still ride together (one transaction, run in order)', () => {
  const bot = mkBot();
  const best = loop(bot, 'X', 'A', 'B', 10400n);
  const e1 = loop(bot, 'Y', 'D', 'E', 10300n), e2 = loop(bot, 'Y', 'F', 'E', 10300n, true); // e2 buys Y in E, where e1 sold it
  const ex = bot.batchExtras(best, [best, e1, e2], W);
  assert.strictEqual(ex.length, 2);
  assert.ok(ex[1].regrouped, 'priced again on the pools as the first extra leaves them');
});

test('second transaction off: a loop sharing the best loop\'s pool still joins the one transaction, priced again (as before)', () => {
  const bot = mkBot({ chainExtras: false });
  const best = loop(bot, 'X', 'A', 'B', 10400n);
  const sharesBest = loop(bot, 'X', 'C', 'B', 10300n, true);
  const ex = bot.batchExtras(best, [best, sharesBest], W);
  assert.strictEqual(ex.length, 1);
  assert.ok(ex[0].regrouped);
});

function rig(bot, behave) {
  bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  const sends = [], logs = [], booked = [];
  bot.sign = async (ops, rc, onLate, opts = {}) => {
    const i = sends.length, signed = { id: '0xs' + i, header: { nonce: nonceB64(41 + i) } };
    sends.push({ ops: ops.length, after: opts.after ? opts.after.id : null });
    const b = behave(i) || {};
    if (b.refuse) throw new Error(b.refuse);
    if (opts.onSubmitted) opts.onSubmitted(signed);
    return { id: signed.id, included: true };
  };
  bot.log = m => logs.push(String(m)); bot.record = () => {};
  bot.loopBook = async g => { booked.push(g.l.edges[0].to); }; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {};
  bot.loopCheck = async () => {};
  return { sends, logs, booked };
}
const REFUSED = '{"error":"KOINDX: INSUFFICIENT_OUTPUT_AMOUNT","code":1,"logs":["transaction reverted: KOINDX: INSUFFICIENT_OUTPUT_AMOUNT"]}';

test('the second transaction refused: groups pause about 1 minute (not 30), and the log says what really happened', async () => {
  const bot = mkBot({ failCooldownMin: 30 }); // groupPauseMin not set: 1 min after a refused second transaction
  const { logs, booked } = rig(bot, i => (i === 1 ? { refuse: REFUSED } : {}));
  const a = loop(bot, 'X', 'A', 'B', 10400n), b = loop(bot, 'Y', 'D', 'E'), d = loop(bot, 'Z', 'F', 'G');
  const t0 = Date.now();
  await bot.loopTrade({ best: { ...a, extra: [b, d] }, known: () => true, c: bot.cfg.loops });
  assert.deepStrictEqual(booked, ['X'], 'the best loop landed');
  assert.ok(bot.batchOffUntil > t0 + 50e3 && bot.batchOffUntil <= Date.now() + 60e3, `pause ${(bot.batchOffUntil - t0) / 1e3} s`);
  assert.ok(logs.some(l => /^LOOP second transaction \(2 extra loops\) refused .*the best loop went alone in its own transaction; groups again in 1 min/.test(l)), logs.join('\n'));
  assert.ok(!logs.some(l => /sending the best loop alone now/.test(l)));
});

test('a refused one-transaction group: best loop alone now, groups pause 1 min, doubling while refusals repeat, reset by a group that goes', async () => {
  const bot = mkBot({ chainExtras: false, groupPauseMin: 1 });
  let refuseGroups = true;
  const { sends, logs } = rig(bot, () => null);
  bot.sign = async ops => { sends.push(ops.length); if (refuseGroups && ops.length > 2) throw new Error(REFUSED); return { id: '0x' + sends.length, included: true }; };
  const a = loop(bot, 'X', 'A', 'B', 10400n), b = loop(bot, 'Y', 'D', 'E');
  const pause = () => Math.round((bot.batchOffUntil - Date.now()) / 60e3);
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sends.length, 2, 'group refused, then the best loop alone right away');
  assert.strictEqual(pause(), 1);
  assert.ok(logs.some(l => /one loop per transaction for 1 min/.test(l)), logs.join('\n'));
  bot.batchOffUntil = 0;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(pause(), 2, 'second refusal in a row: 2 min');
  bot.batchOffUntil = 0; refuseGroups = false;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(bot.batchRefusals, 0, 'a group that went starts the count again');
  bot.cfg.loops.groupPauseMin = 5; refuseGroups = true; bot.batchOffUntil = 0;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(pause(), 5, 'loops.groupPauseMin sets it');
  delete bot.cfg.loops.groupPauseMin; bot.batchRefusals = 0; bot.batchOffUntil = 0;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(pause(), 30, 'not set: loops.failCooldownMin (30) as before');
});

test('the second transaction with ONE extra refused: nothing parked, honest log', async () => {
  const bot = mkBot();
  const { logs } = rig(bot, i => (i === 1 ? { refuse: REFUSED } : {}));
  const a = loop(bot, 'X', 'A', 'B', 10400n), b = loop(bot, 'Y', 'D', 'E');
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.ok(!(bot.badLoops && bot.badLoops.size), 'nothing parked');
  assert.ok(logs.some(l => /^LOOP second transaction \(1 extra loop\) refused/.test(l)), logs.join('\n'));
});

test('second transaction on: our own pool contract with a DIFFERENT pair is not a shared pool; balances still follow the 1:1 rule', () => {
  const bot = mkBot();
  const best = loop(bot, 'X', 'x:17JXKT:koin:X', 'B', 10400n);
  const otherPair = loop(bot, 'Y', 'x:17JXKT:koin:Y', 'E', 10300n);
  assert.deepStrictEqual(bot.batchExtras(best, [best, otherPair], W).map(x => x.hops[0].pool), ['x:17JXKT:koin:Y']);
  // the best loop spends vUSDT and ends in vUSDC: a vUSDT loop can't ride behind it, a vUSDC one can
  const S = loop(bot, 'X', 'SA', 'SB', 10400n); S.l = { ...S.l, start: 'vusdt', end: 'vusdc' };
  const t = loop(bot, 'Y', 'TA', 'TB', 10300n); t.l = { ...t.l, start: 'vusdt' };
  const c = loop(bot, 'Z', 'CA', 'CB', 10300n); c.l = { ...c.l, start: 'vusdc' };
  assert.deepStrictEqual(bot.batchExtras(S, [S, t, c], W).map(x => x.l.start), ['vusdc']);
});
