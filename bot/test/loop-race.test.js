// 2026-12-21 race fixes. Chain data: after a gap opens, neither loop bot lands in the very next block; the first one in
// a later block wins, and each producer puts first the copy it heard of first (15NZhQ took ours first, 1GGxRh theirs).
// 1) a taken transaction is also handed to more nodes (more producers hear of it sooner);
// 2) a lost race no longer parks a good loop for 30 min;
// 3) what the other bot's trade really netted is read from its transfers (txGains).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { LoopCore, makeChain, txGains } = require('../src/chain');

const E8 = 100000000n;
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
function mkBot(loops = {}) {
  return new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 1, soloSharePct: 0, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-race-')), notifier, signer: fakeSigner });
}
function loop(bot, mid) {
  const hops = [
    { pool: 'A' + mid, from: 'koin', to: mid, rin: 10000n * E8, rout: 10100n * E8 },
    { pool: 'B' + mid, from: mid, to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: mid, p: { id: 'A' + mid } }, { to: 'koin', p: { id: 'B' + mid } }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
}
function racer(outcomes) {
  const bot = mkBot();
  bot.live = true; bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  bot.sign = async () => { const o = outcomes.shift(); if (o === 'revert') throw Object.assign(new Error('transaction reverted in its block 9'), { txId: '0xr', revertedInBlock: true }); return { id: '0xok', included: true }; };
  const logs = []; bot.log = m => logs.push(String(m)); bot.record = () => {};
  bot.loopBook = async () => {}; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {};
  return { bot, logs };
}
const parkedFor = (bot, it) => ((bot.badLoops && bot.badLoops.get(Bot.loopKey(it.l))) || 0) - Date.now();

test('a single loop that loses one race is not parked: it is priced again next block', async () => {
  const { bot, logs } = racer(['revert']);
  const a = loop(bot, 'X');
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  assert.ok(parkedFor(bot, a) <= 0, 'not parked');
  assert.ok(logs.some(l => /another trade got there first.*priced again from the new pools next block/.test(l)), logs.join('\n'));
});

test('reverts of the same loop in a row park it: 2 min, then failCooldownMin; a landing starts the count again', async () => {
  const { bot, logs } = racer(['revert', 'revert', 'revert', 'ok', 'revert']);
  const a = loop(bot, 'X');
  const go = async () => { bot.badLoops && bot.badLoops.delete(Bot.loopKey(a.l)); await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops }); };
  await go(); assert.ok(parkedFor(bot, a) <= 0);
  await go(); const p2 = parkedFor(bot, a); assert.ok(p2 > 100e3 && p2 <= 120e3, 'second in a row: 2 min, was ' + p2);
  await go(); const p3 = parkedFor(bot, a); assert.ok(p3 > 29 * 60e3 && p3 <= 30 * 60e3, 'third in a row: 30 min, was ' + p3);
  assert.ok(logs.some(l => /reverted in its block 3 times in a row .* parked 30 min/.test(l)), logs.join('\n'));
  await go(); // lands
  await go(); assert.ok(parkedFor(bot, a) <= 0, 'after a landing, a revert counts as the first again');
});

test('a revert long after the last one (past the long park) counts as the first again', async () => {
  const { bot } = racer(['revert', 'revert']);
  const a = loop(bot, 'X');
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  bot.revertRuns.get(Bot.loopKey(a.l)).at -= 41 * 60e3; // past failCooldownMin (30) + 10 min
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  assert.ok(parkedFor(bot, a) <= 0);
});

test('Bot.spreadUrls: default = the other rpc and verify nodes plus the public nodes; [] turns it off; a list is used as is', () => {
  assert.deepStrictEqual(Bot.spreadUrls({ rpc: ['http://127.0.0.1:8080', 'https://x.example'], verifyRpc: ['http://127.0.0.1:8081'], loops: {} }),
    ['https://x.example', 'http://127.0.0.1:8081', 'https://api.koinos.io', 'https://api.koinosblocks.com']);
  assert.deepStrictEqual(Bot.spreadUrls({ rpc: ['a'], loops: { spreadRpc: [] } }), []);
  assert.deepStrictEqual(Bot.spreadUrls({ rpc: ['a'], loops: { spreadRpc: ['http://n'] } }), ['http://n']);
});

test('makeChain: the spread list leaves out the first node, repeats and non-http entries', () => {
  const ch = makeChain(['http://127.0.0.1:8080'], [], { spreadUrls: ['http://127.0.0.1:8080', 'http://127.0.0.1:9', 'http://127.0.0.1:9', 'ftp://x', 5] });
  assert.deepStrictEqual(ch.spreadNodes, ['http://127.0.0.1:9']);
  assert.deepStrictEqual(makeChain(['http://127.0.0.1:8080']).spreadNodes, []);
});

test('spread: a node that refuses or is down never throws and is only counted', async () => {
  const ch = makeChain(['http://127.0.0.1:8080'], [], { spreadUrls: ['http://127.0.0.1:9'] });
  ch.spread({ id: '0x1', header: {}, operations: [], signatures: [] });
  for (let i = 0; i < 100 && ch.spreadStats.failed + ch.spreadStats.ok < 1; i++) await new Promise(r => setTimeout(r, 50));
  assert.deepStrictEqual(ch.spreadStats, { sent: 1, ok: 0, failed: 1 });
});

test('_send: a copy is spread only after the first node took the transaction', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/chain.js'), 'utf8');
  const body = src.slice(src.indexOf('async _send('));
  const took = body.indexOf('provider.sendTransaction(signed, true)'), rev = body.indexOf("if (receipt && receipt.reverted) throw"), sp = body.indexOf('this.spread(signed)');
  assert.ok(took > 0 && rev > took && sp > rev, 'spread comes after the send and after the refusal check');
});

// event helpers for txGains
const enc = (from, to, value) => {
  const out = []; const varint = v => { v = BigInt(v); while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } out.push(Number(v)); };
  const bytes = (f, b) => { out.push((f << 3) | 2); varint(b.length); out.push(...b); };
  if (from) bytes(1, utils.decodeBase58(from)); if (to) bytes(2, utils.decodeBase58(to)); out.push(3 << 3); varint(value);
  return Buffer.from(out).toString('base64');
};
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const SW = '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T', P1 = '1914pEZsFMmAUJ1BkPgRzhTSn8muxKgRYa', P2 = '1Gd4EH65yDLHpLtHjxwYmuFQZkEokR911d';
const tr = (token, from, to, v) => ({ name: 'token.transfer_event', source: token, data: enc(from, to, v) });
const sync = pool => ({ name: 'core.sync_event', source: pool, data: '' });

test('txGains: a loop swapper that netted KOIN is found; the pools it passed (they gain one token, lose another) are not', () => {
  const ev = [tr(KOIN, SW, P1, 100), tr(UP, P1, SW, 50), sync(P1), tr(UP, SW, P2, 50), tr(KOIN, P2, SW, 107), sync(P2)];
  assert.deepStrictEqual(txGains(ev), { [SW]: { [KOIN]: 7n } });
});

test('txGains: a plain swap (paid one token, got another) has no gainer; a contract that emitted events is never one', () => {
  assert.strictEqual(txGains([tr(KOIN, SW, P1, 100), tr(UP, P1, SW, 50), sync(P1)]), null);
  assert.strictEqual(txGains([tr(KOIN, SW, P1, 100), tr(KOIN, P1, P2, 120), sync(P1), sync(P2)]), null, 'P2 emitted an event');
  assert.strictEqual(txGains([]), null);
});

test('a revert just after the long park still counts as in a row: the loop is parked the long way again', async () => {
  const { bot } = racer(['revert', 'revert', 'revert', 'revert']);
  const a = loop(bot, 'X');
  const go = async () => { bot.badLoops && bot.badLoops.delete(Bot.loopKey(a.l)); await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops }); };
  await go(); await go(); await go();
  bot.revertRuns.get(Bot.loopKey(a.l)).at -= 31 * 60e3; // the 30 min park just ended
  await go(); assert.ok(parkedFor(bot, a) > 29 * 60e3);
});

test('a send not yet seen in a block does not reset the revert count', async () => {
  const { bot } = racer(['revert']);
  const a = loop(bot, 'X');
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  bot.sign = async () => ({ id: '0xlate', included: false });
  bot.loopTrade = bot.loopTrade.bind(bot);
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(bot.revertRuns.get(Bot.loopKey(a.l)).n, 1);
});

test('AB-098: a plain refusal parks the loop and ends the pass (no burst of more sends this block)', async () => {
  const bot = mkBot({ maxRounds: 10 });
  bot.live = true; bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  bot.sign = async () => { throw new Error('transaction reverted (min-return not met); nothing traded'); };
  bot.log = () => {}; bot.record = () => {};
  let checks = 0; bot.loopCheck = async () => { checks++; };
  const a = loop(bot, 'X');
  await bot.loopTrade({ best: { ...a, extra: [] }, known: () => true, c: bot.cfg.loops }, 0);
  assert.strictEqual(checks, 0, 'no further pricing round after a refusal');
  assert.ok(parkedFor(bot, a) > 29 * 60e3, 'the refused loop is parked');
});
