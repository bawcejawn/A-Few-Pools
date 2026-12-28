// 2026-12-22: after a gap opens, both loop bots land 6 to 8 s later. To see where OUR time goes, every loop send
// records (ledger lat) and, for a loop worth loops.gapLogKoin+, logs: time from the bot seeing the block to sending,
// pricing and checks, waiting behind an earlier send, the node taking it, and the wait for its block.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore, makeChain } = require('../src/chain');

const E8 = 100000000n;
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
function mkBot() {
  return new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, gapLogKoin: 1 },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-speed-')), notifier, signer: fakeSigner });
}
function loop(bot, gap) {
  const hops = [
    { pool: 'A', from: 'koin', to: 'X', rin: 10000n * E8, rout: gap * E8 },
    { pool: 'B', from: 'X', to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: 'X', p: { id: 'A' } }, { to: 'koin', p: { id: 'B' } }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
}
function rig(bot, result) {
  bot.live = true; bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  bot.sign = result;
  const logs = [], recs = []; bot.log = m => logs.push(String(m)); bot.record = r => recs.push(r);
  bot.loopBook = async () => {}; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {};
  bot.sawHead = { height: 500, at: Date.now() - 1200 }; bot.passAt = Date.now() - 300;
  return { logs, recs };
}

test('a landed loop worth 1+ KOIN: one speed line with every part, and the parts in its ledger row', async () => {
  const bot = mkBot();
  const { logs } = rig(bot, async () => ({ id: '0xa', included: true, block: 503, timing: { queueMs: 40, submitMs: 120, toBlockMs: 6100 } }));
  const a = loop(bot, 10500n);
  assert.ok(a.value > E8, 'fixture: worth over 1 KOIN');
  let booked; bot.loopBook = async g => { booked = g; };
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  const line = logs.find(l => l.startsWith('speed:'));
  assert.ok(line, logs.join('\n'));
  assert.match(line, /landed in block 503: sent \d+ ms after the bot saw block 500 \(pricing and checks \d+ ms, waiting behind an earlier send 40 ms\), node took it in 120 ms, then 6100 ms to its block/);
  const lat = booked.info.lat;
  assert.ok(lat.sinceSeenMs >= 1200 && lat.sinceSeenMs < 5000);
  assert.strictEqual(lat.seenHeight, 500); assert.strictEqual(lat.queueMs, 40); assert.strictEqual(lat.submitMs, 120); assert.strictEqual(lat.nodeToBlockMs, 6100);
  assert.ok(Number.isFinite(lat.toBlockMs) && Number.isFinite(lat.priceMs), 'the old fields stay');
});

test('a reverted loop gets the same line (that is the race we lost) and its timing in the revert record', async () => {
  const bot = mkBot();
  const { logs, recs } = rig(bot, async () => { throw Object.assign(new Error('transaction reverted in its block 42120504'), { txId: '0xr', revertedInBlock: true, block: 42120504, timing: { queueMs: 0, submitMs: 90, toBlockMs: 7000 } }); });
  await bot.loopTrade({ best: { ...loop(bot, 10500n), extra: [] }, known: () => true, c: bot.cfg.loops });
  assert.ok(logs.some(l => /^speed: loop worth ~\+[\d.]+ KOIN reverted in block 42120504: .* node took it in 90 ms, then 7000 ms/.test(l)), logs.join('\n'));
  const r = recs.find(x => x.kind === 'loop-reverted-in-block');
  assert.strictEqual(r.lat.submitMs, 90); assert.strictEqual(r.lat.seenHeight, 500);
});

test('a small loop is not logged (ledger only); no timing from the node prints "?" and never throws', async () => {
  const bot = mkBot();
  const { logs } = rig(bot, async () => ({ id: '0xs', included: true }));
  let booked; bot.loopBook = async g => { booked = g; };
  await bot.loopTrade({ best: { ...loop(bot, 10001n), extra: [] }, known: () => true, c: bot.cfg.loops });
  assert.ok(!logs.some(l => l.startsWith('speed:')));
  assert.strictEqual(booked.info.lat.submitMs, undefined);
  bot.cfg.loops.gapLogKoin = 0;
  const lat = bot.speedNote([{ l: { start: 'koin' }, plan: { profit: 5n } }], undefined, Date.now());
  assert.strictEqual(lat.queueMs, undefined);
  assert.ok(logs.some(l => /waiting behind an earlier send \?/.test(l)));
});

test('chain.send: queue wait, node time and block wait are measured; a refusal carries its timing too', async () => {
  const koilib = require('koilib');
  const orig = koilib.Transaction.prepareTransaction;
  koilib.Transaction.prepareTransaction = async () => { await new Promise(r => setTimeout(r, 20)); throw new Error('node said no'); };
  try {
    const ch = makeChain(['http://127.0.0.1:9']);
    ch.mana = async () => 1000n * E8;
    const signer = { getAddress: () => fakeSigner.getAddress() };
    const e = await ch.send(signer, []).catch(x => x);
    assert.match(String(e.message), /node said no/);
    assert.ok(e.timing && Number.isFinite(e.timing.queueMs), 'timing on the error');
  } finally { koilib.Transaction.prepareTransaction = orig; }
});

test('a group\'s checks run side by side (8 loops wait about one check, not eight), with the same keep/drop rules', async () => {
  const bot = mkBot();
  const sent = [];
  rig(bot, async ops => { sent.push(ops.length); return { id: '0xg', included: true }; });
  const order = [];
  bot.loopReady = async (it, known, c) => {
    order.push('start:' + it.tag);
    await new Promise(r => setTimeout(r, 100));
    order.push('end:' + it.tag);
    if (it.fail) return null;
    return { ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } };
  };
  const mk = (tag, extra = {}) => ({ ...loop(bot, 10500n), tag, ...extra });
  const extras = [mk('b'), mk('c', { fail: true }), mk('d', { regrouped: true }), mk('e'), mk('f'), mk('g'), mk('h')];
  const t0 = Date.now();
  let booked = [];
  bot.loopBook = async g => { booked.push(g.tag); };
  await bot.loopTrade({ best: { ...mk('a'), extra: extras }, known: () => true, c: bot.cfg.loops });
  const took = Date.now() - t0;
  assert.ok(took < 500, `8 checks of 100 ms took ${took} ms (one after another would be 800+)`);
  assert.deepStrictEqual(order.slice(0, 8).map(x => x.split(':')[0]), Array(8).fill('start'), 'all started before any finished');
  // c failed its checks: left out; d was priced behind c (regrouped): left out too; the rest go
  assert.deepStrictEqual(booked, ['a', 'b', 'e', 'f', 'g', 'h']);
});

test('the best loop failing its checks still sends nothing; a check that throws still stops the pass, in loop order', async () => {
  const bot = mkBot();
  const sent = [];
  rig(bot, async () => { sent.push(1); return { id: '0x', included: true }; });
  bot.loopReady = async it => (it.tag === 'a' ? null : it.tag === 'b' ? (() => { throw new Error('node read failed'); })() : { ...it, minOut: 1n, pathIds: [], info: { venues: ['koindx'] } });
  const mk = tag => ({ ...loop(bot, 10500n), tag });
  await bot.loopTrade({ best: { ...mk('a'), extra: [mk('b'), mk('c')] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sent.length, 0, 'best failed: nothing sent, and the later throw is not reached (as before)');
  bot.loopReady = async it => (it.tag === 'b' ? (() => { throw new Error('node read failed'); })() : { ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  await assert.rejects(bot.loopTrade({ best: { ...mk('a'), extra: [mk('b'), mk('c')] }, known: () => true, c: bot.cfg.loops }), /node read failed/);
  assert.strictEqual(sent.length, 0);
});

test('code pins checked side by side: one read per contract per block, and a failed read is not cached', async () => {
  const bot = mkBot();
  const reads = new Map();
  let failNext = false;
  bot.chain = {
    lastHead: { height: 77 },
    async codeHash(t) {
      reads.set(t, (reads.get(t) || 0) + 1);
      await new Promise(r => setTimeout(r, 30));
      if (failNext) throw new Error('node down');
      return 'c'.repeat(64);
    },
  };
  bot.pinsLoad = () => (bot._pins = bot._pins || { tokens: {} });
  bot.pinsSave = () => {};
  const ROUTER = '1Router', PAIR = '1PairXX';
  const hops = [{ pool: PAIR, venue: 'koindx' }];
  const ok = await Promise.all([1, 2, 3, 4].map(() => bot.codePinsOk(['koin', 'X'], [ROUTER, ...hops.map(h => h.pool)])));
  assert.deepStrictEqual(ok, [true, true, true, true]);
  for (const [t, n] of reads) assert.strictEqual(n, 1, `${t} read ${n} times in one block`);
  // next block, the node fails once: that read is not kept, the one after reads again
  bot.chain.lastHead = { height: 78 };
  failNext = true;
  assert.strictEqual(await bot.codePinsOk(['koin', 'X'], [ROUTER]), false);
  failNext = false;
  bot.pinBlocked = new Map();
  const before = reads.get(ROUTER);
  assert.strictEqual(await bot.codePinsOk(['koin', 'X'], [ROUTER]), true);
  assert.strictEqual(reads.get(ROUTER), before + 1, 'read again after a failed read');
});
