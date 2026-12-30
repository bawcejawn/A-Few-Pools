// 2026-12-30: Carl's bot (4db2f6f) went silent after its start with KoinDX down: each other-token loop priced asked
// KoinDX for prices again (with retries, ~7 s each). One pass must ask at most once.
// (setup copied from loop-scan-background.test.js)
// 2026-12-30 (Carl's bot log 12-23..12-29, and his restart at 10:25 PM ET with KoinDX's API giving 502):
// (1) the minute's KoinDX download ran inside a block's pricing pass (one pass took 5.4 s): with a list in memory it
//     now runs in the background and the pass prices the current list at once;
// (2) a fresh start while KoinDX is down had no loops at all: the last good list is kept on disk and used then,
//     with the 1:1 peg groups closed (fail closed) and every code check still run;
// (3) "a note for you" was queued 3 times in one minute: an email already on its way is not sent again.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { Notifier } = require('../src/notify');

const E8 = 100000000n;
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
const notifier = { async send() { return true }, dailyDue() { return null } };

function setup({ dataDir, own = false } = {}) {
  const res = { A: [10000n, 10000n], B: [12000n, 10000n] }; // a gap between A and B, on chain and in the API
  const answer = () => ({ result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' })) });
  const origFetch = global.fetch;
  const api = { down: false, hold: null, calls: 0 };
  global.fetch = async url => {
    api.calls++;
    if (api.hold) await api.hold;
    if (api.down) return { ok: false, status: 502, json: async () => ({}) };
    return { ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : answer()) };
  };
  let height = 100;
  const chain = {
    async head() { return { height, id: '0xh' + height } },
    async reserves(id) { const r = res[id] || [10000n, 10000n]; return { a: r[0] * E8, b: r[1] * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN || t === X ? 5000n * E8 : 0n },
    async mana() { return 1000n * E8 },
    async poolMoves() { return new Map() },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, nearEdge: 0.999, sweepMin: 0 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-scanbg-')), notifier, signer: { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' } });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  if (own) { // two of our own KOIN/X pools with a gap between them (read on chain like any pool)
    res['own:C:koin:x'] = [10000n, 10000n]; res['own:C:koin:x2'] = [12000n, 10000n];
    bot.ownPoolsLive = async () => [['own:C:koin:x', 10000, 10000], ['own:C:koin:x2', 12000, 10000]].map(([id, r0, r1]) => ({ id, venue: 'own', feeBps: 30, t0: 'koin', t1: X, d0: 8, d1: 8, r0, r1, usd: 1e9 }));
  }
  const next = () => { height++; chain.lastHead = { height, id: '0xh' + height }; };
  return { bot, api, next, done: () => { global.fetch = origFetch; } };
}


test('KoinDX down: one pass with other-token loops asks KoinDX for prices at most once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-prices-'));
  fs.writeFileSync(path.join(dir, 'koindx-pairs.json'), JSON.stringify({ at: new Date().toISOString(), listed: [], pairs: [
    { id: 'A', t0: 'koin', t1: X, d0: 8, d1: 8, k0: 8, k1: 8, r0: 10000, r1: 10000, usd: 0 }, { id: 'B', t0: 'koin', t1: X, d0: 8, d1: 8, k0: 8, k1: 8, r0: 12000, r1: 10000, usd: 0 }] }));
  require('../src/bot').resetPriceCache();
  const b = setup({ dataDir: dir });
  b.bot.cfg.loops.starts = ['koin', X]; // the bot holds X (a start token), so X loops are priced
  b.bot._fetchListed = async () => new Set(['koin', X]);
  const of = global.fetch; let asked = 0;
  global.fetch = async (u, o) => { if (String(u).includes('api.koindx.com')) asked++; return of(u, o); };
  try {
    b.api.down = true; b.next();
    const t = Date.now();
    await b.bot.loopFind();
    assert.ok(b.bot.cycles.some(l => l.start === X), 'X loops are watched');
    b.next(); await b.bot.loopFind(); b.next(); await b.bot.loopFind();
    assert.ok(asked <= 6, `KoinDX's pool list asked ${asked} times in three passes (the scan once and the prices once, 3 tries each)`);
    assert.ok(Date.now() - t < 30e3, 'three passes in under 30 s');
  } finally { global.fetch = of; b.done(); require('../src/bot').resetPriceCache(); }
});

test('a block pass that runs over a minute says so in the log', async () => {
  const b = setup({});
  try {
    const lines = []; b.bot.log = m => lines.push(m);
    b.bot.busy = true; b.bot.tickAt = Date.now() - 75e3;
    await b.bot.tick();
    assert.ok(lines.some(m => /block pass started 75 s ago is still running/.test(m)), lines.join('\n'));
    b.bot.tickAt = Date.now() - 10e3; lines.length = 0; b.bot.logged = new Map();
    await b.bot.tick();
    assert.ok(!lines.some(m => /still running/.test(m)), 'not for a short pass');
  } finally { b.done(); }
});
