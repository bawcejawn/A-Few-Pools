// 2026-12-28 (Carl: "the other bot just kicks our butt"): on Dec 27 a KOIN>WINK>DRUGS>KOIN gap worth 88 KOIN sat open for
// hours in two small pools and our bot never tried it; the other bot took it. Two holes are closed:
// (1) pools KoinDX values at under loops.minPoolUsd (or $0) now also count by their value in KOIN (loops.minPoolKoin);
// (2) a gap that KoinDX's stale reserves hide is found by the slow sweep of on-chain reserves (loops.sweepMin), and
//     those exact reserves survive the next scan.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// pools A and B: KOIN / X. apiRes = what KoinDX's API says, res = the chain. usd = the API's reserveUSD.
function setup({ usd = '1000', loops = {}, api = null } = {}) {
  const res = { A: [10000n, 10000n], B: [10000n, 10000n] };
  const apiRes = api || { A: [10000n, 10000n], B: [10000n, 10000n] };
  const answer = () => ({ result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: String(apiRes[id][0]), reserve1: String(apiRes[id][1]), reserveUSD: usd })) });
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : answer()) });
  let height = 100;
  const chain = {
    reads: 0,
    async head() { return { height, id: '0xh' + height } },
    async reserves(id) { chain.reads++; const r = res[id] || [10000n, 10000n]; return { a: r[0] * E8, b: r[1] * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n },
    async mana() { return 1000n * E8 },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send() { return { id: '0xtx', receipt: {} } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
    async poolMoves() { return new Map() },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, nearEdge: 0.999, ...loops },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-small-')), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  const next = () => { height++; chain.lastHead = { height, id: '0xh' + height }; };
  return { bot, chain, res, apiRes, next, done: () => { global.fetch = origFetch; } };
}

test('a pool is valued in KOIN from its reserves: KOIN side, or a token priced by its deepest KOIN pool', () => {
  const K = ADDR.KOIN, W = '1WINK', D = '1DRUGS', T = '1TINY';
  const pools = [
    { id: 'KD', t0: K, t1: D, r0: 20844, r1: 35.65 },     // DRUGS ~585 KOIN
    { id: 'KW', t0: K, t1: W, r0: 8254, r1: 324486582 },
    { id: 'WD', t0: W, t1: D, r0: 21194231, r1: 0.928 },  // the Dec 27 pool: ~0.93 DRUGS = ~543 KOIN a side
    { id: 'KT', t0: K, t1: T, r0: 10, r1: 1 },            // 10 KOIN: too small to set T's price
    { id: 'TD', t0: T, t1: D, r0: 1e9, r1: 0.0001 },
  ];
  const v = Bot.poolKoinValues(pools, 200);
  assert.strictEqual(v.get('KD'), 2 * 20844);
  assert.ok(Math.abs(v.get('WD') - 2 * Math.min(21194231 * 8254 / 324486582, 0.928 * 20844 / 35.65)) < 1e-6, String(v.get('WD')));
  assert.ok(v.get('WD') > 1000 && v.get('WD') < 1100, 'about 1,085 KOIN');
  assert.ok(!v.has('TD'), 'T has no price and the pool has no KOIN side: no value at all');
  assert.strictEqual(v.get('KT'), 20, 'its own KOIN side still counts');
});

test('pools KoinDX values at $0 join the loop list by their KOIN value (they were left out before)', async () => {
  const { bot, res, next, done } = setup({ usd: '0', api: { A: [10000n, 10000n], B: [12000n, 10000n] } });
  try {
    res.B = [12000n, 10000n]; // a standing gap, on chain and in the API
    next();
    const f = await bot.loopFind();
    assert.ok(f && f.best, 'found');
    assert.deepStrictEqual(f.best.l.edges.map(e => e.p.id).sort(), ['A', 'B']);
  } finally { done(); }
});

test('loops.minPoolKoin 0 turns the KOIN value off: $0 pools stay out, as before', async () => {
  const { bot, res, next, done } = setup({ usd: '0', loops: { minPoolKoin: 0 }, api: { A: [10000n, 10000n], B: [12000n, 10000n] } });
  try {
    res.B = [12000n, 10000n];
    next();
    assert.ok(!(await bot.loopFind()), 'left out');
  } finally { done(); }
});

test('a gap that KoinDX\'s stale reserves hide is found once the sweep has read the chain, and the next scan keeps it', async () => {
  const { bot, chain, res, next, done } = setup({ api: { A: [10000n, 10000n], B: [10000n, 10000n] } });
  try {
    res.B = [12000n, 10000n]; // the chain moved long ago; the API never caught up, and no block shows a move now
    next();
    assert.ok(!(await bot.loopFind()), 'the API alone hides it');
    const run = bot._sweepRun;
    assert.ok(run, 'the pass started the sweep in the background (a scan is there, on our own node)');
    bot._sweptAt = 0;
    assert.strictEqual(bot.sweepReserves(), null, 'one sweep at a time');
    const s = await run;
    assert.deepStrictEqual([s.pools, s.read, s.changed], [2, 2, 1]);
    next();
    const f = await bot.loopFind();
    assert.ok(f && f.best, 'found after the sweep');
    bot.lastLoopScan = 0; next(); // the next scan reads the same stale API
    const g = await bot.loopFind();
    assert.ok(g && g.best, 'the chain reserves replace the stale API numbers at the scan');
    assert.ok(chain.reads >= 2);
  } finally { done(); }
});

test('the sweep never runs again within loops.sweepMin, and 0 turns it off', async () => {
  const a = setup();
  try { a.next(); await a.bot.loopFind(); await a.bot._sweepRun; const t = a.bot._sweptAt; assert.ok(t, 'loopFind started one'); a.next(); await a.bot.loopFind(); assert.strictEqual(a.bot._sweptAt, t); } finally { a.done(); }
  const b = setup({ loops: { sweepMin: 0 } });
  try { b.next(); await b.bot.loopFind(); assert.strictEqual(b.bot.sweepReserves(), null); assert.ok(!b.bot._sweptAt); } finally { b.done(); }
});

test('a move seen in a later block wins over an older sweep read', () => {
  const { bot, done } = setup();
  try {
    assert.ok(bot.noteChainRes('B', 12000, 10000, 105));
    assert.strictEqual(bot.noteChainRes('B', 10000, 10000, 100), false, 'a sweep that started at block 100 is older');
    assert.strictEqual(bot.chainRes.get('B').r0, 12000);
  } finally { done(); }
});

test('a cheap KOIN pool can\'t make a flood of junk pools look big (review finding)', () => {
  const K = ADDR.KOIN, T = '1ATTACK', J = '1JUNK', D = '1DRUGS';
  const pools = [
    { id: 'KT', t0: K, t1: T, r0: 150, r1: 1 },          // 150 KOIN gives T a price of 150 KOIN
    { id: 'KD', t0: K, t1: D, r0: 20844, r1: 35.65 },
    { id: 'TJ', t0: T, t1: J, r0: 1e6, r1: 1e6 },         // "worth" 150 million KOIN by T's price
    { id: 'TD', t0: T, t1: D, r0: 1e6, r1: 10 },
  ];
  const v = Bot.poolKoinValues(pools, 200);
  assert.ok(!v.has('TJ'), 'one side unpriced and no KOIN: no value');
  assert.strictEqual(v.get('TD'), 2 * 150, 'the T side counts at most its KOIN pool\'s 150 KOIN');
});

test('blocks the move read could not cover forget the chain reserves (they would hide newer moves)', () => {
  const { bot, done } = setup();
  try {
    bot.noteChainRes('B', 12000, 10000, 100);
    bot.noteMovesRes(new Map(), 101, { height: 110 });
    assert.strictEqual(bot.chainRes.size, 1, 'covered: kept');
    bot.noteMovesRes(new Map(), 101, { height: 130 });
    assert.strictEqual(bot.chainRes.size, 0, 'more than 20 blocks: forgotten');
    bot.noteChainRes('B', 12000, 10000, 100);
    bot.scan = { koindx: [] };
    bot.noteMovesRes(new Map([['B', { a: 1n, b: 2n }]]), 130, { height: 131 });
    assert.ok(!bot.chainRes.has('B'), 'a moved pool whose decimals are unknown is forgotten');
  } finally { done(); }
});

test('the sweep reads only our own node: never a public node, nor after a fail-over to one', async () => {
  const a = setup();
  try {
    a.next(); await a.bot.loopFind(); await a.bot._sweepRun;
    a.bot._sweptAt = 0; a.bot.cfg.rpc = ['https://api.koinos.io'];
    assert.strictEqual(a.bot.sweepReserves(), null, 'public node');
    a.bot.cfg.rpc = ['http://127.0.0.1:8080']; a.bot.chain.node = 'https://api.koinos.io';
    assert.strictEqual(a.bot.sweepReserves(), null, 'failed over');
    a.bot.chain.node = 'http://127.0.0.1:8080';
    assert.ok(a.bot.sweepReserves(), 'own node again');
  } finally { a.done(); }
});

test('a sweep that ends after a new scan drops its reads (the scan\'s figures may be newer)', async () => {
  const { bot, res, next, done } = setup();
  try {
    next(); await bot.loopFind(); await bot._sweepRun;
    res.B = [12000n, 10000n];
    bot._sweptAt = 0; bot.chainRes.clear();
    const run = bot.sweepReserves();
    bot.scan = { ...bot.scan }; // a new scan arrives while the sweep reads
    const s = await run;
    assert.ok(s.dropped);
    assert.strictEqual(bot.chainRes.size, 0);
  } finally { done(); }
});

test('a move that lands while the first sweep reads wins over the sweep\'s older read (review finding)', async () => {
  const { bot, res, next, done } = setup();
  try {
    next(); await bot.loopFind(); await bot._sweepRun; // scan + one sweep
    bot.chainRes.clear(); bot._sweptAt = 0;
    const h0 = bot.chain.lastHead.height;
    const run = bot.sweepReserves();              // reads at block h0 (B still 10000/10000 on chain here)
    bot.noteMovesRes(new Map([['B', { a: 12000n * E8, b: 10000n * E8 }]]), h0 + 1, { height: h0 + 1 });
    await run;
    assert.strictEqual(bot.chainRes.get('B').r0, 12000, 'the move (block ' + (h0 + 1) + ') stays');
  } finally { done(); }
});
