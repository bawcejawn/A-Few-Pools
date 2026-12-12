// AB-038: vUSDT and vUSDC count 1:1 for closing a loop only while KoinDX's prices for them stay inside the peg band.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'peg-'));
// these tests are about the peg protector's band, so it is ON (data/PEG-PROTECTOR-ON; the default is OFF)
const protectorOn = d => { fs.writeFileSync(path.join(d, 'PEG-PROTECTOR-ON'), 'on'); return d; };
// KOIN at $0.05: a pool's usd = 2 x its KOIN side x 0.05, so each stablecoin's KoinDX price = its pool's KOIN rate
const pairs = (usdcKoin) => [
  { id: 'PT', t0: VUSDT, t1: 'koin', r0: 1000, r1: 20000, usd: 2 * 20000 * 0.05, feeBps: 25, d0: 8, d1: 8 },   // vUSDT = $1.00
  { id: 'PC', t0: VUSDC, t1: 'koin', r0: 1000, r1: usdcKoin, usd: 2 * usdcKoin * 0.05, feeBps: 25, d0: 8, d1: 8 },
];
function loopBot(usdcKoin, over = {}) {
  const res = { PT: { a: 1000n * E8, b: 20000n * E8 }, PC: { a: 1000n * E8, b: BigInt(usdcKoin) * E8 } };
  const t0 = { PT: VUSDT, PC: VUSDC };
  const sent = [];
  const c = {
    sent, async head() { return { height: Date.now() }; }, async reserves(id) { return { ...res[id] }; }, async token0(id) { return t0[id]; },
    async balance(t) { return t === VUSDT || t === VUSDC ? 100n * E8 : 1000n * E8; }, async mana() { return 100000n * E8; }, async allowance() { return 0n; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [VUSDT, VUSDC], minProfitKoin: 0.0001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true, includeUnlisted: false, allowTokens: [], ...over },
  }, { chain: c, dataDir: protectorOn(tmp()), notifier });
  bot.scan = { koindx: pairs(usdcKoin), listed: new Set([VUSDT, VUSDC, 'koin', ADDR.KOIN]) };
  bot.scan.peg = bot.pegEquiv(bot.scan.koindx);
  bot.lastLoopScan = Date.now();
  bot.paper.tokens = { [VUSDT]: 100n * E8, [VUSDC]: 100n * E8 }; // paper wallet holds both stablecoins
  bot.inToken = async () => 1n; bot.koinValue = async (t, v) => v; // no network price book in tests
  return bot;
}
const crossEnd = l => l.end && l.end !== l.start;

test('peg band: inside 10% (the default) the two stablecoins are one group; outside it, or with no price, they are not', () => {
  const inside = loopBot(20150);  // vUSDC $1.0075: 0.75% apart
  assert.ok(!Bot.pegHolds(loopBot(20300, { pegBandPct: 1 }).scan.peg, { start: VUSDT, end: VUSDC }), 'a tighter band is a setting');
  assert.ok(Bot.pegHolds(inside.scan.peg, { start: VUSDT, end: VUSDC }));
  assert.ok(Bot.pegHolds(loopBot(21000).scan.peg, { start: VUSDT, end: VUSDC }), 'a 5% depeg: loops keep closing the gap');
  assert.ok(Bot.pegHolds(loopBot(21900).scan.peg, { start: VUSDT, end: VUSDC }), '9.5% apart: still inside');
  const outside = loopBot(23000); // vUSDC $1.15: 15% apart (vUSDT has lost its peg against it, maybe a broken bridge)
  assert.ok(!Bot.pegHolds(outside.scan.peg, { start: VUSDT, end: VUSDC }));
  assert.ok(!Bot.pegHolds(outside.scan.peg, { start: VUSDC, end: VUSDT }));
  assert.ok(Bot.pegHolds(outside.scan.peg, { start: VUSDT, end: VUSDT }), 'a loop back to its own start token is always fine');
  const noPrice = loopBot(20000); noPrice.scan.peg = noPrice.pegEquiv([pairs(20000)[0]]);
  assert.ok(!Bot.pegHolds(noPrice.scan.peg, { start: VUSDT, end: VUSDC }), 'missing price: fail closed');
  const wide = loopBot(23000, { pegBandPct: 20 });
  assert.ok(Bot.pegHolds(wide.scan.peg, { start: VUSDT, end: VUSDC }), 'the band is a setting (loops.pegBandPct)');
});

test('peg band broken: no vUSDT<->vUSDC loop is found or traded, even one already being watched', async () => {
  const ok = loopBot(20300); // 1.5% apart in the pools but band set to 2%: the peg loop exists and is watched
  ok.cfg.loops.pegBandPct = 2; ok.scan.peg = ok.pegEquiv(ok.scan.koindx);
  await ok.loopFind(0);
  assert.ok(ok.cycles.some(crossEnd), 'fixture: a vUSDT->KOIN->vUSDC loop is watched while the peg holds');
  const before = await ok.loopFind(0);
  assert.ok(before && before.best && crossEnd(before.best.l), 'fixture: while the peg holds that loop is the one chosen');
  // the peg breaks at the next scan, but the loops being watched are kept between scans: none may still trade
  ok.scan.peg = ok.pegEquiv(pairs(26000));
  const res = await ok.loopFind(0);
  assert.ok(ok.cycles.some(crossEnd), 'the old cross-peg loop is still in the watch list');
  assert.ok(!(res && res.best && crossEnd(res.best.l)), 'but it is never chosen');
  const broken = loopBot(26000);
  await broken.loopFind(0);
  assert.ok(!(broken.cycles || []).some(crossEnd), 'no cross-peg loop is even watched once the band is broken');
});

test('peg band fails closed: a bad band setting or a 3-token group with one price missing means no 1:1', () => {
  for (const band of [NaN, -1, 'x']) {
    const b = loopBot(20000, { pegBandPct: band });
    assert.ok(!Bot.pegHolds(b.scan.peg, { start: VUSDT, end: VUSDC }), 'band ' + band);
  }
  const OTHER = '1OtherStableCoinxxxxxxxxxxxxxxxxx';
  const three = loopBot(20000, { pegged: [[VUSDT, VUSDC, OTHER]] });
  assert.ok(!Bot.pegHolds(three.scan.peg, { start: VUSDT, end: VUSDC }), 'no price for the third token: the whole group is off');
});

test('KoinDX unreachable at a scan: the old peg result is dropped, so no cross-peg loop runs on it', async () => {
  const b = loopBot(20150);
  assert.ok(Bot.pegHolds(b.scan.peg, { start: VUSDT, end: VUSDC }));
  b.lastLoopScan = 0; // a scan is due
  const realFetch = globalThis.fetch; globalThis.fetch = async () => { throw new Error('offline'); };
  try { await b.loopFind(0).catch(() => {}); } finally { globalThis.fetch = realFetch; }
  assert.ok(!Bot.pegHolds(b.scan.peg, { start: VUSDT, end: VUSDC }));
});
