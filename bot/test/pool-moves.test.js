// W3 / spec A3 (verified 2026-12-15): the loop list was built once a minute from the KoinDX API's numbers (loops within
// 0.5% of paying), and only that list was priced each block. A pool that someone moved hard between two scans could
// open a loop that was not on the list, so it waited up to a minute (about 20 blocks) while other bots took it.
// Now each block's receipts say which pools moved (KoinDX core.sync_event) and the list is rebuilt from them at once.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-moves-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// pools A and B: 10000 KOIN / 10000 X each. A loop through both pays 0.995 (the fees) at the scan: outside the 0.999
// band of this test's loop list (loops.nearEdge), like a loop a few % from paying on the PC
function setup({ moves = true, decimals = 8 } = {}) {
  const res = { A: [10000n, 10000n], B: [10000n, 10000n] };
  const api = () => ({ result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' })) });
  const origFetch = global.fetch;
  let apiNow = api(); // the API answer is the one from the last scan (it lags the chain)
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : apiNow) });
  let height = 100;
  const moved = new Map();
  const sent = [];
  const chain = {
    sent, moveReads: 0,
    async head() { return { height, id: '0xh' + height } },
    async reserves(id) { const r = res[id] || [10000n, 10000n]; return { a: r[0] * E8, b: r[1] * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n },
    async mana() { return 1000n * E8 },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send(signer, ops) { sent.push(ops); return { id: '0xtx', receipt: {} } },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  if (moves) chain.poolMoves = async (from, head) => { chain.moveReads++; chain.lastFrom = from; assert.strictEqual(head.height, height); const m = new Map(moved); moved.clear(); return m; };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, nearEdge: 0.999 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  const next = () => { height++; chain.lastHead = { height, id: '0xh' + height }; };
  // someone trades pool B hard in the next block: B becomes 12000 KOIN / 10000 X (the loop now pays ~8%)
  const trade = () => { res.B = [12000n, 10000n]; moved.set('B', { a: res.B[0] * E8, b: res.B[1] * E8 }); };
  const dust = () => { moved.set('B', { a: res.B[0] * E8 + 1000n, b: res.B[1] * E8 - 1000n }); };
  return { bot, chain, next, trade, dust, done: () => { global.fetch = origFetch; } };
}

test('a pool moved between scans: the loop it opens is found in the very next block, not a minute later', async () => {
  const { bot, next, trade, done } = setup();
  try {
    next();
    assert.ok(!(await bot.loopFind()), 'nothing to price at the scan');
    trade(); next();
    const f = await bot.loopFind(); // scan not due (60 s): before, this priced only the old list
    assert.ok(f.best, 'the loop is found in the next block');
    assert.deepStrictEqual(f.best.l.edges.map(e => e.p.id), ['A', 'B'], 'buy X in A, sell it in B');
    assert.strictEqual(bot.stats.poolMoves, 1);
  } finally { done(); }
});

test('without the block read (old way) the same loop waits for the next scan', async () => {
  const { bot, next, trade, done } = setup({ moves: false });
  try {
    next(); await bot.loopFind();
    trade(); next();
    assert.ok(!(await bot.loopFind()), 'the old list did not have it');
  } finally { done(); }
});

test('every block is read once: the next read starts after the last block read', async () => {
  const { bot, chain, next, done } = setup();
  try {
    next(); await bot.loopFind(); // scan at 101: moves are watched from 102
    next(); await bot.loopFind();
    assert.strictEqual(chain.lastFrom, 102);
    next(); next(); await bot.loopFind(); // a block was skipped by the bot: both are read
    assert.strictEqual(chain.lastFrom, 103);
    const reads = chain.moveReads;
    await bot.loopFind(); // same block again: nothing to read
    assert.strictEqual(chain.moveReads, reads);
  } finally { done(); }
});

test('a failed block read changes nothing and is tried again from the same block', async () => {
  const { bot, chain, next, trade, done } = setup();
  try {
    next(); await bot.loopFind();
    const ok = chain.poolMoves;
    chain.poolMoves = async () => { throw new Error('fetch failed'); };
    trade(); next();
    assert.ok(!(await bot.loopFind()), 'no crash, list unchanged');
    chain.poolMoves = ok; next();
    assert.ok((await bot.loopFind()).best, 'caught up next block');
    assert.strictEqual(chain.lastFrom, 102, 'the failed block was not skipped');
  } finally { done(); }
});

test('our own pool moved: the loop list is rebuilt from its new reserves', async () => {
  const { bot, chain, next, done } = setup();
  try {
    let own = [{ id: 'own:C:k:x', venue: 'own', feeBps: 30, t0: 'koin', t1: X, d0: 8, d1: 8, r0: 10000, r1: 10000, usd: 1e9 }];
    bot.ownPoolsLive = async () => own;
    next(); await bot.loopFind();
    const before = bot.cycles;
    next(); await bot.loopFind();
    assert.strictEqual(bot.cycles, before, 'unchanged pools: the list is kept (no extra work)');
    own = [{ ...own[0], r0: 10500 }];
    next(); await bot.loopFind();
    assert.notStrictEqual(bot.cycles, before, 'rebuilt');
  } finally { done(); }
});

test('poolMoves reads the pools\' new reserves from the blocks\' receipts (real event bytes), skipping reverted ones', async () => {
  const koilib = require('koilib');
  const { makeChain } = require('../src/chain');
  const P = koilib.Provider.prototype, orig = P.call;
  const asked = [];
  // a real KoinDX core.sync_event (pair 1EEydZ..., 2026-12-15): reserve0 90558172507, reserve1 21455291237
  const ev = (source, data) => ({ source, name: 'core.sync_event', data });
  P.call = async function (m, p) {
    asked.push([m, p]);
    return { block_items: [
      { receipt: { transaction_receipts: [{ events: [ev('1EEyd', 'CNuawK3RAhDlhtf2Tw=='), { source: '1EEyd', name: 'token.transfer_event', data: 'AA==' }] }] } },
      { receipt: { transaction_receipts: [{ reverted: true, events: [ev('1Rev', 'CAEQAg==')] }, { events: [ev('1Two', 'CAEQAg=='), ev('1Zero', 'EAI=')] }] } },
    ] };
  };
  try {
    const m = await makeChain(['http://a']).poolMoves(95, { height: 130, id: '0xhead' });
    assert.deepStrictEqual(m.get('1EEyd'), { a: 90558172507n, b: 21455291237n });
    assert.deepStrictEqual(m.get('1Two'), { a: 1n, b: 2n });
    assert.ok(!m.has('1Rev'), 'a reverted transaction moved nothing');
    assert.deepStrictEqual(m.get('1Zero'), { a: 0n, b: 2n }, 'a side drained to 0 (left out of the bytes) reads as 0');
    assert.strictEqual(asked[0][0], 'block_store.get_blocks_by_height');
    assert.deepStrictEqual(asked[0][1], { head_block_id: '0xhead', ancestor_start_height: '111', num_blocks: 20, return_block: false, return_receipt: true }, 'at most the last 20 blocks, one call');
  } finally { P.call = orig; }
});

test('a dust trade (under 0.1% of a reserve) does not rebuild the list; a real move does', async () => {
  const { bot, next, dust, trade, done } = setup();
  try {
    next(); await bot.loopFind();
    const before = bot.cycles;
    dust(); next(); await bot.loopFind();
    assert.strictEqual(bot.cycles, before, 'no rebuild for dust');
    trade(); next(); await bot.loopFind();
    assert.notStrictEqual(bot.cycles, before);
  } finally { done(); }
});

test('a pool whose decimals KoinDX did not give is never patched (its API reserves use a scale we do not know)', async () => {
  const { bot, next, trade, done } = setup({ decimals: null });
  try {
    next(); await bot.loopFind();
    trade(); next(); await bot.loopFind();
    assert.ok(!bot.stats.poolMoves, 'left for the next scan');
  } finally { done(); }
});
