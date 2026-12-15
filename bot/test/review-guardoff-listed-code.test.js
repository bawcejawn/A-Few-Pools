// Review (A-Few-Pools 77b1bd6), area BOT. Finding RB-02.
// With the Bot Guard OFF the bot still trades loops through any token on KoinDX's token list (bot.js:610-611,
// known() = listed.has(id)). That list is third-party data fetched every hour (bot.js:1991-1995). The token's
// transfer code runs inside a transaction signed by the hot key; on Koinos an account without an authority contract
// is authorized by the transaction's signature at ANY call depth, so a listed token whose admin uploads new code can
// call koin.transfer(from = bot) and empty the bot. Code-scanned tokens are re-read right before signing
// (loopReady, bot.js:794-801); listed tokens never are ("check at the last moment" and "third-party data adds,
// never overrides" are not met for them).
// SAFE behaviour asserted: live with the Guard off, a loop through a listed token whose code is not one the owner
// pinned (read on chain at signing) is not sent.
// Fixed by AB-068 (GUARD_OFF_CODE in bot/src/bot.js).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const X = '1L1stedTokenWithNewCodexxxxxxxxxx';

test('review RB-02: Guard off: a loop through a listed token with unpinned code is not sent', async () => {
  const codeReads = [];
  const chain = {
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async codeHash(id) { codeReads.push(id); return 'ee'.repeat(32); }, // freshly uploaded, unknown code
    async launchInfo(id) { codeReads.push(id); return { hash: 'ee'.repeat(32), uploadFlag: true, settings: null }; },
    async send() { throw new Error('must not sign'); },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-guardoff-'));
  const notifier = { state: {}, async send() { return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, includeUnlisted: false, allowTokens: [] } },
  { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = false;
  bot.scan = { koindx: [], listed: new Set([X]), peg: new Map(), codeOk: new Set() };
  const l = { start: 'koin', end: 'koin', edges: [{ p: { id: 'P1' }, to: X }, { p: { id: 'P2' }, to: 'koin' }] };
  const it = { l, hops: [{ pool: 'P1' }, { pool: 'P2' }], reals: [{ a: 1n, b: 1n }, { a: 1n, b: 1n }],
    plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } };
  const known = id => id === 'koin' || bot.scan.listed.has(id);
  const r = await bot.loopReady(it, known, bot.cfg.loops);
  assert.strictEqual(r, null, 'RB-02: with the Bot Guard off the bot prepared a signed loop through a listed token whose code was never pinned or re-read');
});
