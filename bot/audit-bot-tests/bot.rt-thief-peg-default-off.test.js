// Audit Bot red-team (THIEF), A-Few-Pools 1f8ec10 (2026-12-15), lead AFP-RT-THIEF-2 (AB-069).
// The owner rule is "vUSDT/vUSDC 1:1 for the bot unless >10% apart (checked on chain before signing)", but the band
// check only ran while data/PEG-PROTECTOR-ON existed, and that file was absent by default. With the default, a loop
// from vUSDT to vUSDC was signed whatever the on-chain prices: if one bridge fails, holders of the failed coin sell it
// to the bot at ~1:1 until its float is gone. Safe behaviour: with NO switch file (the shipped default), a cross-peg
// loop whose coins are 40% apart on chain is NOT sent. Fixed by AB-069 (protector ON by default; OFF only while
// data/PEG-PROTECTOR-OFF exists).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot.js');

const E8 = 100000000n;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
// on chain: vUSDT = 20 KOIN, vUSDC = 12 KOIN (40% below): the bridge of vUSDC has failed
const pairs = [
  { id: 'PT', t0: VUSDT, t1: 'koin', r0: 1000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PC', t0: VUSDC, t1: 'koin', r0: 1000, r1: 12000, usd: 1200, feeBps: 25, d0: 8, d1: 8 },
];
const res = { PT: { a: 1000n * E8, b: 20000n * E8 }, PC: { a: 1000n * E8, b: 12000n * E8 } };

test('AFP-RT-THIEF-2: with the default settings, a vUSDT->vUSDC loop is not signed while the coins are 40% apart on chain', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-thief-peg-'));
  const chain = {
    async head() { return { height: 1 }; },
    async reserves(id) { return { ...res[id] }; },
    async token0(id) { return { PT: VUSDT, PC: VUSDC }[id]; },
  };
  // no switch option and no file in data/: the shipped default
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, pegBandPct: 10 } },
  { chain, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } } });
  bot.log = () => {};
  bot.scan = { koindx: pairs };
  bot.verified = async () => true;
  // the bot gives 10 vUSDT and gets 11 "vUSDC" (worth 6.6 vUSDT on chain): it books +1 profit
  const cross = { l: { start: VUSDT, end: VUSDC, edges: [{ p: { id: 'PT' }, to: 'koin' }, { p: { id: 'PC' }, to: VUSDC }] }, hops: [{ pool: 'PT' }, { pool: 'PC' }], reals: [],
    plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } };
  const r = await bot.loopReady(cross, () => true, bot.cfg.loops);
  assert.equal(r, null, 'the bot signs a vUSDT->vUSDC loop with vUSDC 40% below vUSDT on chain (peg protector OFF by default)');
});
