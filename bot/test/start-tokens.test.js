// Carl 2026-12-15: "we just need to be sure we aren't missing loops or profits because we are ... distracted with less
// profitable actions." Before, any KOIN loop, however small, went ahead of every loop that starts from another token
// (UP, DRUGS, ...). Now the loop worth the most in KOIN goes first; the VHP-buy choice still compares with KOIN loops.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE } = require('../src/code-check'); // AB-205: the router's code is fixed in the bot
const isPair = id => !/^1/.test(id); // B-04: the test's KoinDX pairs run the KoinDX pair code

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-starts-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', MK = '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca';
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Y = '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// KOIN loop through X (gap koinGap %), DRUGS loop through Y (gap drugsGap %); DRUGS worth 1 KOIN each
function setup({ koinGap = 1, drugsGap = 20, drugsBal = 1000n * E8, listed = [X, Y, DRUGS] } = {}) {
  const pool = (id, t0, t1) => ({ id, token0: { id: t0, decimals: 8 }, token1: { id: t1, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' });
  const pools = [pool('KA', 'koin', X), pool('KB', 'koin', X), pool('DA', DRUGS, Y), pool('DB', DRUGS, Y)];
  const res = { KA: [10000n, 10000n + 100n * BigInt(koinGap)], KB: [10000n + 100n * BigInt(koinGap), 10000n], DA: [10000n, 10000n + 100n * BigInt(drugsGap)], DB: [10000n + 100n * BigInt(drugsGap), 10000n] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [...listed.map(address => ({ address })), { address: 'koin' }] } : { result: pools }) });
  const sent = [];
  const chain = {
    sent,
    async head() { return { height: Date.now() } },
    async reserves(id) { const [a, b] = res[id]; return { a: a * E8, b: b * E8 } },
    async token0(id) { return id.startsWith('K') ? ADDR.KOIN : DRUGS },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 1000n * E8 : t === DRUGS ? drugsBal : 0n },
    async mana() { return 1000n * E8 },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async guardAllowanceOp(b, token, caller) { return { kind: 'guard', token, caller } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send(signer, ops) { sent.push(ops); return { id: '0xtx' + sent.length, receipt: {} } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
    async codeHash(id) { return id === ADDR.PERIPHERY ? ROUTER_CODE : isPair(id) ? PAIR_CODE : 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc' },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin', DRUGS, MK], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, trialLoops: 0, soloSharePct: 0 }, // soloSharePct 0: grouping as before (loop-solo tests the big-loop-alone rule); trial sizes for new tokens: code-pins.test.js
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOn = true;
  bot.prices = async () => new Map([[ADDR.KOIN, 1], [DRUGS, 1], [X, 1], [Y, 1]]);
  bot.records = [];
  const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain, done: () => { global.fetch = origFetch; } };
}
const firstPath = chain => chain.sent[0].filter(o => o.kind === 'swap')[0].path;

test('a DRUGS loop worth far more goes ahead of a small KOIN loop', async () => {
  const { bot, chain, done } = setup({ koinGap: 1, drugsGap: 20 });
  try {
    const f = await bot.loopFind();
    assert.strictEqual(f.best.l.start, DRUGS, 'the bigger loop is first');
    assert.ok(f.bestKoin && f.bestKoin.l.start === 'koin', 'the best KOIN loop is still known (for the VHP-buy choice)');
    await bot.loopTrade(f);
    assert.strictEqual(firstPath(chain)[0], DRUGS);
    // W2: the KOIN loop (other pools) rides in the same transaction, after the DRUGS loop
    const paths = chain.sent[0].filter(o => o.kind === 'swap').map(o => o.path[0]);
    assert.deepStrictEqual(paths, [DRUGS, 'koin']);
  } finally { done(); }
});

test('a KOIN loop worth more still goes first', async () => {
  const { bot, done } = setup({ koinGap: 20, drugsGap: 1 });
  try { assert.strictEqual((await bot.loopFind()).best.l.start, 'koin'); } finally { done(); }
});

test('without DRUGS in the wallet, its loops are not taken (the KOIN loop runs)', async () => {
  const { bot, done } = setup({ koinGap: 1, drugsGap: 20, drugsBal: 0n });
  try { assert.strictEqual((await bot.loopFind()).best.l.start, 'koin'); } finally { done(); }
});

test('a start token with no price never counts as worth more (its loop cannot jump the queue)', async () => {
  const { bot, done } = setup({ koinGap: 1, drugsGap: 20 });
  bot.prices = async () => new Map([[ADDR.KOIN, 1]]);
  try { assert.strictEqual((await bot.loopFind()).best.l.start, 'koin'); } finally { done(); }
});

test('start tokens are code-scanned first (MK, not on the KoinDX list, is never crowded out)', async () => {
  const { bot, done } = setup();
  let ids = null;
  const orig = bot.codeTokensOk.bind(bot);
  bot.codeTokensOk = async (k, isKnown, extra) => { ids = extra; return orig(k, isKnown, extra); };
  try {
    await bot.loopFind();
    assert.ok(ids.includes(MK), 'MK is in the first batch of the code scan');
    assert.ok(!ids.includes('koin'));
  } finally { done(); }
});

test('the low-mana warning now fires below 300 KOIN of mana (was 50)', async () => {
  const { bot, done } = setup();
  const sentAlerts = [];
  bot.notifier = { async send(kind, key) { sentAlerts.push(key); return true }, dailyDue() { return null } };
  bot.cfg.lowBalanceKoin = 100;
  bot.wallet = async () => ({ koin: 20000n * E8, mana: 250n * E8, vhp: 0n });
  try {
    await bot.lowBalanceCheck();
    assert.deepStrictEqual(sentAlerts, ['mana']);
  } finally { done(); }
});

test('an other-token loop must be worth 25%+ more than the KOIN loops it would push back; a tie goes to KOIN', async () => {
  for (const [kg, dg, want] of [[10, 10, 'koin'], [10, 11, 'koin'], [10, 13, DRUGS]]) {
    const { bot, done } = setup({ koinGap: kg, drugsGap: dg });
    try { assert.strictEqual((await bot.loopFind()).best.l.start, want, `KOIN gap ${kg}%, DRUGS gap ${dg}%`); } finally { done(); }
  }
});

test('own node, a KOIN loop pays 1+ KOIN: the VHP buy waits, and the loop worth the most goes first (W1: VHP not read)', async () => {
  const { bot, done } = setup({ koinGap: 10, drugsGap: 30 });
  try {
    let traded = null, bought = false;
    bot.isPaused = async () => false; bot.sweepVhp = async () => {};
    bot.vhpPlan = async () => ({ gain: 1n });
    bot.vhpBuy = async () => { bought = true; };
    bot.loopTrade = async f => { traded = f.best && f.best.l.start; };
    await bot.tick();
    assert.strictEqual(bought, false, 'the buy waits');
    // nothing competes for the KOIN this block, so the bigger DRUGS loop goes (the KOIN loop follows next round)
    assert.strictEqual(traded, DRUGS);
    assert.ok(bot.lastGoodLoopAt > 0, 'a paying KOIN loop keeps the loop float, even while a DRUGS loop is the biggest');
  } finally { done(); }
});

test('code pins: a DRUGS loop on trial is sized at most 25 KOIN worth until it has traded cleanly', async () => {
  const { bot, done } = setup({ koinGap: 1, drugsGap: 20 });
  bot.cfg.loops.trialLoops = 5;
  try {
    const f = await bot.loopFind();
    const d = [f.best, ...(f.best.extra || [])].find(x => x.l.start === DRUGS);
    assert.ok(d, 'the DRUGS loop is still found');
    assert.ok(d.plan.amountIn <= 25n * E8, `DRUGS put in: ${d.plan.amountIn}`);
    assert.deepStrictEqual(d.trialToks, [DRUGS]);
  } finally { done(); }
});
