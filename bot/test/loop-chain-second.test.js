// 2026-12-22: the bot waited for each transaction's block (about 7 s) before sending the next. With
// loops.chainExtras: true, several loops ready at once go as TWO transactions: the best loop alone, and the rest right
// behind it with the next nonce, sent as soon as the node has taken the first. A node that refuses the second one
// (older nodes count only nonces already in a block) turns this off for 6 hours.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { LoopCore, nonceOf, nonceB64 } = require('../src/chain');

const E8 = 100000000n;
const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
function mkBot(loops = {}) {
  return new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, scanEverySec: 60, maxRounds: 3, chainExtras: true, ...loops },
    paper: { startKoin: 1000 },
  }, { chain: {}, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-chain2-')), notifier, signer: fakeSigner });
}
function loop(bot, mid, gap = 10100n) {
  const hops = [
    { pool: 'A' + mid, from: 'koin', to: mid, rin: 10000n * E8, rout: gap * E8 },
    { pool: 'B' + mid, from: mid, to: 'koin', rin: 10000n * E8, rout: 10000n * E8 },
  ];
  const b = LoopCore.bestSize(hops, 1000n * E8);
  const plan = bot.planSegments(hops, b.amountIn);
  return { l: { start: 'koin', edges: [{ to: mid, p: { id: 'A' + mid } }, { to: 'koin', p: { id: 'B' + mid } }] }, hops, reals: [], b, plan, value: plan.profit, minProfit: 100000n };
}
// a bot whose sign() records each send: { n ops, after (the first tx it was chained to), at submit order }
function rig(bot, behave = () => ({})) {
  bot.live = true; bot.address = fakeSigner.getAddress();
  bot.loopReady = async it => ({ ...it, minOut: it.plan.amountOut, pathIds: ['koin', 'X', 'koin'], info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({}); bot.chain = { swapOp: async () => ({}), balance: async () => 0n };
  const sends = [], logs = [], booked = [];
  let checks = 0;
  bot.sign = async (ops, rc, onLate, opts = {}) => {
    const i = sends.length, signed = { id: '0xs' + i, header: { nonce: nonceB64(41 + i) } };
    const b = behave(i, opts) || {};
    sends.push({ ops: ops.length, after: opts.after ? opts.after.id : null, submittedBeforeFirstDone: null });
    if (b.refuse) throw new Error(b.refuse);
    if (opts.onSubmitted) opts.onSubmitted(signed);
    if (b.wait) await b.wait;
    if (b.revert) throw Object.assign(new Error('transaction reverted in its block 9'), { txId: signed.id, revertedInBlock: true });
    return { id: signed.id, included: true };
  };
  bot.log = m => logs.push(String(m)); bot.record = () => {};
  bot.loopBook = async g => { booked.push(g.l.edges[0].to); }; bot.loopReconcile = async () => {}; bot.markGaps = () => {}; bot.pinClean = () => {};
  bot.loopCheck = async () => { checks++; };
  return { sends, logs, booked, checks: () => checks };
}

test('nonce helpers: read and write a header nonce (value_type uint64, field 5)', () => {
  assert.strictEqual(nonceOf('KNMW'), 2899n, 'a mainnet nonce read with api.koinos.io');
  for (const n of [0n, 1n, 127n, 128n, 300n, 2899n, 1n << 40n]) assert.strictEqual(nonceOf(nonceB64(n)), n);
  assert.throws(() => nonceOf(''), /unreadable nonce/);
});

test('on: the best loop goes alone and the rest go right behind it, before the first one is in a block', async () => {
  const bot = mkBot();
  let landFirst; const firstInBlock = new Promise(r => { landFirst = r; });
  const { sends, booked, checks } = rig(bot, i => (i === 0 ? { wait: firstInBlock } : {}));
  const a = loop(bot, 'X', 10300n), b = loop(bot, 'Y'), d = loop(bot, 'Z');
  const done = bot.loopTrade({ best: { ...a, extra: [b, d] }, known: () => true, c: bot.cfg.loops });
  for (let i = 0; i < 50 && sends.length < 2; i++) await new Promise(r => setImmediate(r));
  assert.strictEqual(sends.length, 2, 'the second transaction went out while the first still waited for its block');
  assert.strictEqual(sends[0].after, null);
  assert.strictEqual(sends[1].after, '0xs0', 'chained to the first one (next nonce)');
  assert.strictEqual(sends[0].ops, a.plan.segs.length * 2, 'the first transaction holds the best loop alone');
  landFirst();
  await done;
  assert.deepStrictEqual(booked.sort(), ['X', 'Y', 'Z']);
  assert.strictEqual(checks(), 1, 'one more pricing round, once, after both');
});

test('off by default (and when set false): one transaction for the group, as before', async () => {
  for (const v of [undefined, false]) {
    const bot = mkBot({ chainExtras: v });
    const { sends } = rig(bot);
    const a = loop(bot, 'X'), b = loop(bot, 'Y');
    await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
    assert.strictEqual(sends.length, 1, String(v)); assert.strictEqual(sends[0].after, null);
  }
});

test('a node that refuses the second one for its nonce: nothing else breaks, and it is off for 6 h', async () => {
  const bot = mkBot();
  const { sends, logs, booked } = rig(bot, i => (i === 1 ? { refuse: 'invalid transaction nonce - current nonce: 0x29' } : {}));
  const a = loop(bot, 'X'), b = loop(bot, 'Y');
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.deepStrictEqual(booked, ['X'], 'the best loop still landed and was booked');
  assert.ok(bot.chainOffUntil > Date.now() + 5.9 * 3600e3);
  assert.ok(logs.some(l => /did not take a second transaction/.test(l)), logs.join('\n'));
  assert.ok(!(bot.badLoops && bot.badLoops.size), 'nothing parked');
  // next time: one transaction again
  const n = sends.length;
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sends.length, n + 1);
});

test('the first one refused at the node: the second is never sent; no further round', async () => {
  const bot = mkBot();
  const { sends, checks } = rig(bot, i => (i === 0 ? { refuse: 'transaction reverted (min-return not met); nothing traded' } : {}));
  const a = loop(bot, 'X'), b = loop(bot, 'Y');
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(checks(), 0);
});

test('the extras revert in their block: only the best loop is booked; no "next send alone" flag; the best is not parked', async () => {
  const bot = mkBot();
  const { booked, logs } = rig(bot, i => (i === 1 ? { revert: true } : {}));
  const a = loop(bot, 'X'), b = loop(bot, 'Y'), d = loop(bot, 'Z');
  await bot.loopTrade({ best: { ...a, extra: [b, d] }, known: () => true, c: bot.cfg.loops });
  assert.deepStrictEqual(booked, ['X']);
  assert.ok(!bot.soloNext);
  assert.ok(logs.some(l => /extra loops \(2, sent right behind the best loop\) reverted/.test(l)), logs.join('\n'));
});

test('a node failure on either transaction is passed up once both are done (the tick retries)', async () => {
  const bot = mkBot();
  rig(bot, i => (i === 1 ? { refuse: 'fetch failed' } : {}));
  const a = loop(bot, 'X'), b = loop(bot, 'Y');
  await assert.rejects(bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops }), /fetch failed/);
});

test('with the switch on, a big loop no longer drops its extras (they ride in the second transaction)', () => {
  const bot = mkBot(); bot.live = true; bot.fastLoops = () => true;
  const W = { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n };
  const big = loop(bot, 'X', 11000n), small = loop(bot, 'Y', 10010n);
  assert.strictEqual(bot.batchExtras(big, [big, small], W).length, 1);
  bot.cfg.loops.chainExtras = false;
  assert.strictEqual(bot.batchExtras(big, [big, small], W).length, 0, 'off: the 80% rule still sends the big one alone');
});

test('chain._send: chained to a taken transaction, the header carries its nonce + 1; otherwise the node picks it', async () => {
  const koilib = require('koilib');
  const { makeChain } = require('../src/chain');
  const orig = koilib.Transaction.prepareTransaction;
  const seen = [];
  koilib.Transaction.prepareTransaction = async tx => { seen.push(tx.header); throw new Error('stop here'); };
  try {
    const ch = makeChain(['http://127.0.0.1:9']);
    ch.mana = async () => 1000n * E8;
    const signer = { getAddress: () => fakeSigner.getAddress() };
    await assert.rejects(ch._send(signer, [], 1n, { after: { header: { nonce: nonceB64(41n) } } }), /stop here/);
    await assert.rejects(ch._send(signer, [], 1n), /stop here/);
    assert.strictEqual(nonceOf(seen[0].nonce), 42n);
    assert.strictEqual(seen[1].nonce, undefined);
    // the chained send is not queued behind the first one's wait, but later sends wait for both
    let releaseFirst, n = 0;
    ch._send = (s, o, m, opts) => (opts && opts.after ? Promise.resolve('second') : n++ === 0 ? new Promise(r => { releaseFirst = () => r('first'); }) : Promise.resolve('third'));
    const p1 = ch.send(signer, []); await new Promise(r => setImmediate(r));
    const p2 = ch.send(signer, [], undefined, { after: { header: { nonce: nonceB64(1n) } } });
    assert.strictEqual(await p2, 'second', 'went out while the first still waited');
    let thirdDone = false; const p3 = ch.send(signer, []).then(v => { thirdDone = true; return v; });
    await new Promise(r => setImmediate(r)); assert.strictEqual(thirdDone, false, 'a later send waits for the first');
    releaseFirst(); assert.strictEqual(await p1, 'first'); assert.strictEqual(await p3, 'third');
  } finally { koilib.Transaction.prepareTransaction = orig; }
});

test('two in flight: ONE balance check over both (a shortfall in one cannot hide behind the other), then both booked', async () => {
  const bot = mkBot();
  const { booked } = rig(bot);
  const real = Bot.prototype.loopReconcile.bind(bot); let calls = 0; bot.loopReconcile = async (...a) => { calls++; return real(...a); };
  const a = loop(bot, 'X', 10300n), b = loop(bot, 'Y');
  const planned = a.plan.profit + b.plan.profit;
  let reads = 0; const rise = planned / 2n; // the two together made only half the plan
  bot.chain.balance = async () => (reads++ === 0 ? 1000n * E8 : 1000n * E8 + rise);
  const seen = []; bot.loopBook = async g => { seen.push(g.realProfit); booked.push(g.l.edges[0].to); };
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.strictEqual(calls, 1, 'one check for both');
  assert.strictEqual(reads, 2, 'one balance before both, one after both');
  assert.deepStrictEqual(booked.sort(), ['X', 'Y']);
  assert.ok(seen.reduce((s, v) => s + v, 0n) <= rise, 'booked no more than the balance rose');
});

test('the best loop landed but the second was not in a block in time: back to one transaction for 6 h', async () => {
  const bot = mkBot();
  const { logs } = rig(bot);
  const orig = bot.sign; bot.sign = async (ops, rc, onLate, opts = {}) => { const r = await orig(ops, rc, onLate, opts); return opts.after ? { ...r, included: false } : r; };
  const a = loop(bot, 'X'), b = loop(bot, 'Y');
  await bot.loopTrade({ best: { ...a, extra: [b] }, known: () => true, c: bot.cfg.loops });
  assert.ok(bot.chainOffUntil > Date.now() + 5.9 * 3600e3);
  assert.ok(logs.some(l => /second transaction .* was not in a block in time/.test(l)), logs.join('\n'));
  assert.ok(bot.unsettled && bot.unsettled.size === 1, 'the late one is still watched and booked if it lands');
});

test('chain.spread: the copies of a chained transaction go out only after the first one\'s copies were answered', async () => {
  const { makeChain } = require('../src/chain');
  const ch = makeChain(['http://127.0.0.1:9'], [], { spreadUrls: ['http://127.0.0.1:10'] });
  const t1 = { id: '0x1' };
  const done = ch.spread(t1);
  assert.ok(t1.spreadDone, 'kept on the signed transaction');
  assert.ok(!Object.keys(t1).includes('spreadDone'), 'not enumerable: never sent to a node');
  await done; // answered (here: refused, node down) - never rejects
  assert.deepStrictEqual(ch.spreadStats, { sent: 1, ok: 0, failed: 1 });
});
