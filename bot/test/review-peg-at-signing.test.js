// Review (A-Few-Pools 77b1bd6), area BOT. Finding RB-03 (AB-038 follow-up).
// The vUSDT/vUSDC 1:1 rule is decided only from KoinDX API numbers at the last scan (bot.js:330-346, scan.peg set
// at bot.js:594, up to loops.scanEverySec old). Every-block mode re-prices the loop's pools on chain, but the peg itself
// is never re-checked on chain before signing. If vUSDC falls 30% on chain while the API (or the last scan) still
// shows 1:1, loops vUSDT > ... > vUSDC look very profitable and are sent: the bot swaps its vUSDT into the failing coin.
// Owner rule: 1:1 unless one falls >10% below the other; "check at the last moment"; "third-party data adds, never
// overrides".
// SAFE behaviour asserted: with the stablecoin pools 30% apart ON CHAIN, no loop that starts in one stablecoin and
// ends in the other is traded, whatever the scan's API numbers said.
// Fixed by AB-069 (pegOnChain in bot/src/bot.js loopReady).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
// these tests are about the peg protector's band, so it is ON (the default is OFF)
const protectorOn = d => { const f = require('path').join(d, 'PEG-PROTECTOR-ON'); require('fs').writeFileSync(f, 'on'); return f; };
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';

test('review RB-03: the peg is re-checked on chain before a cross-peg loop is sent', async () => {
  // API (scan) view: both stablecoins at 20 KOIN each (1:1)
  const apiPairs = [
    { id: 'PT', t0: VUSDT, t1: 'koin', r0: 1000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
    { id: 'PC', t0: VUSDC, t1: 'koin', r0: 1000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  ];
  // chain view now: vUSDC crashed to 14 KOIN (30% below vUSDT)
  const res = { PT: { a: 1000n * E8, b: 20000n * E8 }, PC: { a: 1000n * E8, b: 14000n * E8 } };
  const t0 = { PT: VUSDT, PC: VUSDC };
  const chain = {
    async head() { return { height: Date.now() }; }, async reserves(id) { return { ...res[id] }; }, async token0(id) { return t0[id]; },
    async balance() { return 100n * E8; }, async mana() { return 100000n * E8; }, async allowance() { return 0n; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-peg-'));
  const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [VUSDT, VUSDC], minProfitKoin: 0.0001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true, includeUnlisted: false, allowTokens: [] } },
  { chain, dataDir: dir, pegProtectorFile: protectorOn(dir), notifier });
  bot.scan = { koindx: apiPairs, listed: new Set([VUSDT, VUSDC, 'koin', ADDR.KOIN]) };
  bot.scan.peg = bot.pegEquiv(apiPairs); // the API says: inside the band
  bot.lastLoopScan = Date.now();
  bot.paper.tokens = { [VUSDT]: 100n * E8, [VUSDC]: 100n * E8 };
  bot.inToken = async () => 1n; bot.koinValue = async (t, v) => v;
  const booked = [];
  bot.loopBook = async g => { booked.push(g.l); }; // record what would be traded (no network price book)
  await bot.loopCheck(0);
  const cross = booked.filter(l => l.end && l.end !== l.start);
  assert.strictEqual(cross.length, 0, `RB-03: ${cross.length} cross-peg loop(s) traded while the stablecoins were 30% apart on chain`);
});
