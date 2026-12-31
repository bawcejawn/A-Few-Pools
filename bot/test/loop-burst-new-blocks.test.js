// 2026-12-31 (Carl's log, 2:07 AM): after a loop landed, the bot went on to the next loop in the same pass (up to
// loops.maxRounds sends, each waiting for its block), but those later rounds never read the new blocks. A pool someone
// else moved meanwhile was not added to the loop list, so a fresh gap waited until the burst of small loops ended
// (60+ s), and other bots took it. Now each later round reads the new blocks first, as a new pass does.
// Each test fails on the code before the change.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-burst-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// pools A and B: 10000 KOIN / 10000 X each; a loop through both does not pay until someone trades B
function setup() {
  const res = { A: [10000n, 10000n], B: [10000n, 10000n] };
  const api = { result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' })) };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : api) });
  let height = 100;
  const moved = new Map();
  const chain = {
    heads: 0,
    async head() { this.heads++; this.lastHead = { height, id: '0xh' + height }; return this.lastHead; },
    async reserves(id) { const r = res[id]; return { a: r[0] * E8, b: r[1] * E8 }; },
    async token0() { return ADDR.KOIN; },
    async ownPools() { return []; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n; },
    async mana() { return 1000n * E8; },
    async poolMoves(from, head) { assert.strictEqual(head.height, height); const m = new Map(moved); moved.clear(); return m; },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 10, nearEdge: 0.999 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  const block = () => { height++; };
  const trade = () => { res.B = [12000n, 10000n]; moved.set('B', { a: res.B[0] * E8, b: res.B[1] * E8 }); };
  return { bot, chain, block, trade, done: () => { global.fetch = origFetch; } };
}

test('a later round of a pass reads the new blocks: a gap opened meanwhile is found right away', async () => {
  const { bot, chain, block, trade, done } = setup();
  try {
    await chain.head(); bot.sawHead = { height: 100, at: Date.now() };
    assert.ok(!(await bot.loopFind(0)), 'nothing pays at the start of the pass');
    // the bot's own loop lands a block later; meanwhile someone traded pool B hard
    trade(); block();
    const f = await bot.loopFind(1);
    assert.ok(f && f.best, 'the fresh gap is priced in this round, not after the burst');
    assert.deepStrictEqual(f.best.l.edges.map(e => e.p.id), ['A', 'B']);
    assert.strictEqual(bot.sawHead.height, 101, 'the speed log counts this round from the block it saw');
    assert.strictEqual(bot.movesFrom, 102, 'the block read in this round is not read again');
  } finally { done(); }
});

test('a later round on the same block reads nothing new, and a failed head read only skips the look', async () => {
  const { bot, chain, done } = setup();
  try {
    await chain.head(); bot.sawHead = { height: 100, at: 1 };
    await bot.loopFind(0);
    let reads = 0; const pm = chain.poolMoves; chain.poolMoves = async (...a) => { reads++; return pm.apply(chain, a); };
    await bot.loopFind(1);
    assert.strictEqual(reads, 0, 'same block: no block read');
    assert.deepStrictEqual(bot.sawHead, { height: 100, at: 1 });
    chain.head = async () => { throw new Error('fetch failed'); };
    await bot.loopFind(1); // no throw: the round prices the list it has
  } finally { done(); }
});
