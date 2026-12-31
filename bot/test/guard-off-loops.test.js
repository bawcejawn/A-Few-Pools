// AB-068: with the Bot Guard off, a live loop only passes through KOIN and the pinned core tokens (UP, vETH, vUSDT,
// vUSDC), and each one's code is read on chain again right before signing. With the Guard on, nothing changes.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE } = require('../src/code-check'); // AB-205: the router's code is fixed in the bot
// code pins (2026-12-15) also read the KoinDX router and the loop's two pairs before every trade
const PIN_CONTRACTS = [ADDR.PERIPHERY, 'P1', 'P2'];

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDT_CODE = 'e7015d50bdf5cf1efc1e515084c55d9d1b2d888080b55e8480afea156375657b';
const X = '1L1stedTokenxxxxxxxxxxxxxxxxxxxxx';

// B-04: the test's KoinDX pairs (P1, P2) run the KoinDX pair code
function mk({ guardOn = false, code = async () => VUSDT_CODE } = {}) {
  const reads = [];
  const chain = { async codeHash(id) { reads.push(id); const c = await code(id); return id === ADDR.PERIPHERY && c === VUSDT_CODE ? ROUTER_CODE : /^P\d$/.test(id) && c === VUSDT_CODE ? PAIR_CODE : c; }, async verify() { return { ok: true, sources: 3, bad: [] }; } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardoff-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, includeUnlisted: false, allowTokens: [] } },
  { chain, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = guardOn; bot.verified = async () => true;
  return { bot, reads };
}
const loop = mid => ({ l: { start: 'koin', edges: [{ p: { id: 'P1' }, to: mid }, { p: { id: 'P2' }, to: 'koin' }] }, hops: [{ pool: 'P1' }, { pool: 'P2' }], reals: [],
  plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } });
const known = () => true;

test('Guard off: a loop through vUSDT running its pinned code goes, and the code was read right before', async () => {
  const { bot, reads } = mk();
  assert.ok(await bot.loopReady(loop(VUSDT), known, bot.cfg.loops));
  // read for the Guard-off pin list, then for the code pin every loop token has (Guard on or off, 2026-12-15)
  assert.deepStrictEqual(reads, [VUSDT, VUSDT, ...PIN_CONTRACTS]);
});

test('Guard off: vUSDT with new code, or a code read that fails, is not sent', async () => {
  assert.strictEqual(await mk({ code: async () => 'ee'.repeat(32) }).bot.loopReady(loop(VUSDT), known, { keepProfitPct: 50 }), null);
  assert.strictEqual(await mk({ code: async () => { throw new Error('node down'); } }).bot.loopReady(loop(VUSDT), known, { keepProfitPct: 50 }), null);
  assert.strictEqual(await mk({ code: async () => '' }).bot.loopReady(loop(VUSDT), known, { keepProfitPct: 50 }), null);
});

test('Guard off: any other token (even a listed one) is never on a loop path, and never read', async () => {
  const { bot, reads } = mk();
  assert.strictEqual(await bot.loopReady(loop(X), known, { keepProfitPct: 50 }), null);
  assert.deepStrictEqual(reads, []);
  assert.strictEqual(bot.guardOffToken(X), false);
  for (const t of ['koin', '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT, '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj']) assert.ok(bot.guardOffToken(t), t);
  assert.strictEqual(bot.guardOffToken('constructor'), false, 'no prototype keys');
});

test('Guard on: listed tokens loop as before (the Guard stops any other contract from moving the bot\'s funds)', async () => {
  const { bot, reads } = mk({ guardOn: true });
  assert.ok(await bot.loopReady(loop(X), known, { keepProfitPct: 50 }));
  assert.deepStrictEqual(reads, [X, ...PIN_CONTRACTS], 'only the code-pin reads (2026-12-15: every loop token and swap contract is pinned, Guard on or off)');
});

test('paper mode is not limited (nothing is signed)', async () => {
  const { bot } = mk();
  bot.live = false;
  assert.ok(await bot.loopReady(loop(X), known, { keepProfitPct: 50 }));
});

test('Guard off: fee claims and liquidity adds only touch pools whose two tokens are pinned and run their pinned code now', async () => {
  const { bot, reads } = mk();
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  assert.strictEqual(await bot.guardOffPoolOk({ tokenA: KOIN, tokenB: VUSDT }), true);
  assert.deepStrictEqual(reads, [VUSDT]);
  assert.strictEqual(await bot.guardOffPoolOk({ tokenA: KOIN, tokenB: X }), false);
  assert.strictEqual(await mk({ code: async () => 'ee'.repeat(32) }).bot.guardOffPoolOk({ tokenA: KOIN, tokenB: VUSDT }), false);
  const on = mk({ guardOn: true });
  assert.strictEqual(await on.bot.guardOffPoolOk({ tokenA: KOIN, tokenB: X }), true, 'Guard on: as before');
  assert.deepStrictEqual(on.reads, []);
});

test('Guard off: feeCheck leaves an unpinned pool unclaimed; compound skips it', async () => {
  const { bot } = mk();
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', C = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
  const claimed = [];
  Object.assign(bot.chain, {
    async ownFees() { return [{ tokenA: KOIN, tokenB: X, feesA: 10n * E8, feesB: 10n * E8, reserveA: 100n * E8, reserveB: 100n * E8, totalShares: 100n * E8 }]; },
    async feeSettings() { return { fee_to: BOT, collector: BOT }; },
    async claimOp(c, a, b) { claimed.push(b); return {}; },
  });
  bot.cfg.ownPools = { contract: C, pairs: [] }; bot.cfg.fees = { claimUsd: 0 };
  bot.ownPairs = async () => [[KOIN, X]];
  bot.sign = async () => { throw new Error('must not sign'); };
  bot.isPaused = async () => false;
  await bot.feeCheck(() => 1).catch(e => { if (/must not sign/.test(e.message)) throw e; });
  assert.deepStrictEqual(claimed, []);
  const balReads = []; bot.chain.balance = async t => { balReads.push(t); return 10n * E8; };
  await bot.compound({ contract: C }, await bot.chain.ownFees());
  assert.deepStrictEqual(balReads, [], 'the unpinned pool is skipped before anything is read or signed');
});

test('the Guard is read again on a timer: installing it opens listed tokens, removing it closes them', async () => {
  const { bot } = mk();
  let g = true; bot.chain.guardActive = async () => g;
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, false, 'AB-093: one "on" answer is not believed yet');
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, true, 'two in a row: on');
  bot.chain.guardActive = async (a, o) => { assert.ok(o && o.strict, 'strict read'); throw new Error('node down'); };
  await assert.rejects(bot.guardRecheck());
  assert.strictEqual(bot.guardOn, true, 'a failed read keeps the Guard on');
  bot.chain.guardActive = async () => g;
  g = false; await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, true, 'one "off" answer is not believed yet');
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, false, 'two in a row: off');
  assert.strictEqual(await bot.loopReady(loop(X), known, { keepProfitPct: 50 }), null);
});

test('VHP, a system token like KOIN, may be on a Guard-off loop path without a code read', async () => {
  const { bot, reads } = mk();
  assert.ok(bot.guardOffToken('vhp') && bot.guardOffToken('12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq'));
  assert.ok(await bot.loopReady(loop('vhp'), known, { keepProfitPct: 50 }));
  assert.deepStrictEqual(reads, PIN_CONTRACTS, 'VHP itself is never read (only the swap contracts\' code pins)');
});
