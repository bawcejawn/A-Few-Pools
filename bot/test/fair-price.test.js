// Fair prices (Carl 2026-12-10): the peg check and the price book read pool reserves on KoinDX AND our own pools
// (liquidity-weighted median, $100 floor, outliers dropped), never KoinDX's reserveUSD. Regression for the live log
// "peg check: vUSDT/vUSDC 11.21% apart is outside the 10.00% band on KoinDX" while the pools agreed within 1%.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot, bookFrom, priceBook, resetPriceCache } = require('../src/bot');
const { ADDR } = require('../src/chain');
const Fair = require('../src/fairprice');
require('../../js/koinprice.js'); // the site's KOIN price (globalThis.KoinPrice), to check both agree

const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
const X = '1XTokenWithDeepKoinPoolxxxxxxxxxxx', THIN = '1ThinTokenxxxxxxxxxxxxxxxxxxxxxxxx';
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fair-'));
// these tests are about the peg protector's band, so it is ON (data/PEG-PROTECTOR-ON; the default is OFF)
const protectorOn = d => { fs.writeFileSync(path.join(d, 'PEG-PROTECTOR-ON'), 'on'); return d; };
// KOIN at about $0.016 (62.5 KOIN per $1)
const kpool = (id, stable, usdSide, koinPerUsd = 62.5, usd = 2 * usdSide) => ({ id, t0: 'koin', t1: stable, r0: usdSide * koinPerUsd, r1: usdSide, usd, feeBps: 30 });
// what the live chain looked like on 2026-12-10, with KoinDX's drained KOIN/vUSDT pool pushed 12% after a small trade
// and KoinDX's reserveUSD figures saying vUSDC is 11% off (they are ignored now)
const koindxPairs = () => [
  kpool('KDX-T', VUSDT, 56, 62.5 * 1.12, 112),             // drained: ~$112, pushed 12%
  kpool('KDX-C', VUSDC, 275, 62.5, 2 * 275 * 0.89),          // reserveUSD would make vUSDC $0.89
  { id: 'KDX-TC', t0: VUSDC, t1: VUSDT, r0: 2.5, r1: 2.9, usd: 5, feeBps: 30 }, // $5 pool far off: ignored
];
const ownPools = () => [
  { ...kpool('own:T', VUSDT, 187), venue: 'own', usd: 1e9 }, // our pools carry usd 1e9 (a placeholder): never used as a price
  { ...kpool('own:C', VUSDC, 213), venue: 'own', usd: 1e9 },
  { id: 'own:TC', venue: 'own', t0: VUSDT, t1: VUSDC, r0: 199.9, r1: 200.2, usd: 1e9, feeBps: 30 },
];
function bot(over = {}, chain = {}) {
  const b = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [VUSDT, VUSDC], minProfitKoin: 0.0001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true, includeUnlisted: false, allowTokens: [], ...over },
  }, { chain: { async head() { return { height: 1 }; }, ...chain }, dataDir: protectorOn(tmp()), notifier });
  b.logs = []; b.log = m => b.logs.push(String(m));
  return b;
}
const holds = peg => Bot.pegHolds(peg, { start: VUSDT, end: VUSDC });

test('the live case: a drained KoinDX pool and KoinDX reserveUSD no longer break the peg; our pools count', () => {
  const b = bot();
  const peg = b.pegEquiv(koindxPairs(), ownPools());
  assert.ok(holds(peg), 'pools agree within 1%: vUSDT and vUSDC stay 1:1 for loops');
  assert.ok(!b.logs.some(l => /peg check/.test(l)), 'and no peg warning is logged');
  // the old way (KoinDX reserveUSD of each token's deepest pair) said 11% apart for these same pools
  const old = new Map(); for (const p of koindxPairs()) for (const [t, r] of [[p.t0, p.r0], [p.t1, p.r1]]) if (!old.get(t) || p.usd > old.get(t).usd) old.set(t, { usd: p.usd, price: p.usd / 2 / r });
  assert.ok(old.get(VUSDT).price / old.get(VUSDC).price - 1 > 0.1, 'fixture: KoinDX reserveUSD alone shows more than 10% apart');
});

test('KoinDX pools alone still work (our pools unreadable): the deeper KoinDX pool outweighs the drained one', () => {
  const pairs = [kpool('KDX-T', VUSDT, 56, 62.5 * 1.12, 112), kpool('KDX-T2', VUSDT, 400), kpool('KDX-C', VUSDC, 275)];
  assert.ok(holds(bot().pegEquiv(pairs, [])));
});

test('a real depeg in every pool still breaks the peg (Carl 10% band unchanged), and the log says why', () => {
  const b = bot();
  const off = 1.15; // vUSDT worth 15% less KOIN everywhere
  const pairs = [kpool('KDX-T', VUSDT, 300, 62.5 / off), kpool('KDX-C', VUSDC, 300)];
  const own = [{ ...kpool('own:T', VUSDT, 200, 62.5 / off), usd: 1e9 }, { ...kpool('own:C', VUSDC, 200), usd: 1e9 }, { id: 'own:TC', t0: VUSDT, t1: VUSDC, r0: 230, r1: 200, usd: 1e9 }];
  assert.ok(!holds(b.pegEquiv(pairs, own)));
  assert.ok(b.logs.some(l => /peg check: vUSDT\/vUSDC 1[45]\.\d\d% apart is outside the 10\.00% band in the KoinDX and A Few Pools pools/.test(l)), b.logs.join('\n'));
  assert.ok(holds(bot({ pegBandPct: 20 }).pegEquiv(pairs, own)), 'the band is still a setting');
});

test('pools under $100 never price anything: with only tiny pools the peg fails closed', () => {
  const tiny = [kpool('a', VUSDT, 20), kpool('b', VUSDC, 20), { id: 'c', t0: VUSDT, t1: VUSDC, r0: 40, r1: 40, usd: 80 }];
  assert.ok(!holds(bot().pegEquiv(tiny, [])));
  assert.ok(!holds(bot().pegEquiv([], [])), 'no pools at all: fail closed');
  assert.ok(!holds(bot().pegEquiv(null, undefined)), 'bad input: fail closed, no throw');
});

test('one big pool far from the rest is dropped as an outlier, not followed', () => {
  // three vUSDT pools: two agree, one ($600, the single deepest) is 30% off; vUSDC pools agree
  const pairs = [kpool('t1', VUSDT, 300), kpool('t2', VUSDT, 300), kpool('t3', VUSDT, 400, 62.5 * 1.3), kpool('c1', VUSDC, 500)];
  const r = Fair.koinRates(pairs, 0.016);
  assert.ok(Math.abs(r.get(VUSDT).koin / 62.5 - 1) < 0.001, 'median of the two that agree');
});

test('scan: our pools are read for the peg; if they fail the bot keeps going on KoinDX pools (no crash, no restart)', async () => {
  const own = ownPools();
  for (const fail of [false, true]) {
    const b = bot({}, { async ownPools() { if (fail) throw new Error('node down'); return own; }, async discoverOwnPairs() { return []; } });
    b.cfg.ownPools = { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', pairs: [['koin', VUSDT], ['koin', VUSDC], [VUSDT, VUSDC]], discover: false };
    // KoinDX alone: the drained pool against one fair pool, 12% apart; our pools tip it back inside the band
    b._fetchPairs = async () => [kpool('KDX-T', VUSDT, 56, 62.5 * 1.12, 112), kpool('KDX-C', VUSDC, 275)];
    b._fetchListed = async () => new Set(['koin', VUSDT, VUSDC]);
    b.codeTokensOk = async () => new Set();
    b.lastLoopScan = 0;
    await b.loopFind(0).catch(() => {});
    assert.ok(b.scan && b.scan.peg instanceof Map, 'the scan finished');
    assert.strictEqual(holds(b.scan.peg), !fail, fail ? 'KoinDX alone (drained pool 12% off): fail closed' : 'with our pools the peg holds');
  }
});

test('price book: KOIN in dollars matches the site, fair KOIN rates for tokens with a deep pool, others keep KoinDX', () => {
  const ethPool = { id: 'E', t0: VETH, t1: VUSDT, r0: 0.2, r1: 300, usd: 600 };   // ETH $1500
  const kEth = { id: 'KE', t0: 'koin', t1: VETH, r0: 300 * 62.5 * 2, r1: 0.4, usd: 1200 }; // KOIN $0.016 via vETH
  const xPool = { id: 'KX', t0: X, t1: 'koin', r0: 1000, r1: 10000, usd: 2 * 10000 * 0.02 }; // X = 10 KOIN (reserveUSD says KOIN $0.02)
  const thin = { id: 'KTH', t0: THIN, t1: 'koin', r0: 100, r1: 500, usd: 2 * 500 * 0.016 }; // $16 pool: too thin
  const pairs = [...koindxPairs(), ethPool, kEth, xPool, thin];
  const book = bookFrom(pairs, ownPools());
  const site = globalThis.KoinPrice.fromPools([...pairs, ...ownPools()].map(p => ({ id: p.id, a: p.t0 === 'koin' ? ADDR.KOIN : p.t0, b: p.t1 === 'koin' ? ADDR.KOIN : p.t1, ra: p.r0, rb: p.r1 })));
  assert.ok(Math.abs(book.get(ADDR.KOIN) / site.price - 1) < 1e-9, `bot ${book.get(ADDR.KOIN)} vs site ${site.price}`);
  assert.ok(Math.abs(book.get(X) / book.get(ADDR.KOIN) - 10) < 1e-9, 'X: 10 KOIN, from its pool');
  assert.ok(Math.abs(book.get(VUSDC) / book.get(VUSDT) - 1) < 0.02, 'the stablecoins are near each other (KoinDX reserveUSD said 11%)');
  assert.ok(Math.abs(book.get(THIN) / book.get(ADDR.KOIN) - 5) < 1e-9, 'a thin token keeps KoinDX\'s KOIN rate');
  // no fair KOIN price (no stablecoin pool deep enough): the book is KoinDX's figures, as before
  const old = bookFrom([xPool, thin], []);
  assert.ok(Math.abs(old.get(ADDR.KOIN) - 0.02) < 1e-12 && Math.abs(old.get(X) - 0.2) < 1e-12);
  assert.strictEqual(bookFrom([], []).size, 0);
});

test('a direct vUSDT/vUSDC pool, however deep, can never decide the peg alone (anyone can open one at any rate)', () => {
  const off = 1.15; // a real 15% depeg in every KOIN pool
  const pairs = [kpool('T', VUSDT, 300, 62.5 / off), kpool('C', VUSDC, 300)];
  for (const n of [1, 3]) { // one big fake 1:1 pool, or several
    const fakes = Array.from({ length: n }, (_, i) => ({ id: 'fake' + i, t0: VUSDT, t1: VUSDC, r0: 50000, r1: 50000, usd: 100000 }));
    assert.ok(!holds(bot().pegEquiv([...pairs, ...fakes], [])), n + ' fake pool(s)');
  }
  assert.ok(!holds(bot().pegEquiv([{ id: 'only', t0: VUSDT, t1: VUSDC, r0: 5000, r1: 5000, usd: 10000 }], [])), 'no KOIN route: fail closed');
});

test('VHP by address (KoinDX) and as "vhp" (our pools) is one token', () => {
  const r = Fair.koinRates([{ id: 'a', t0: ADDR.VHP, t1: 'koin', r0: 10000, r1: 10000 }, { id: 'b', t0: 'vhp', t1: ADDR.KOIN, r0: 10000, r1: 10000 }], 0.016);
  assert.deepStrictEqual([...r.keys()], ['vhp']);
  assert.strictEqual(r.get('vhp').used, 2);
});

test('our pool with a token of unknown decimals is left out of prices', () => {
  const odd = { id: 'own:odd', venue: 'own', t0: 'koin', t1: X, r0: 100000, r1: 1, usd: 1e9 }; // X: decimals not known to be 8 (and a wild price)
  const book = bookFrom(koindxPairs(), [...ownPools(), odd]);
  assert.ok(!book.has(X));
  const kdx8 = [...koindxPairs(), { id: 'kx', t0: X, t1: 'koin', r0: 1000, r1: 10000, usd: 0, d0: 8, d1: 8, k0: 8, k1: 8 }];
  const fair = { ...odd, r1: 10000 }; // 10 KOIN per X, like KoinDX
  const b8 = bookFrom(kdx8, [fair]);
  assert.ok(Math.abs(b8.get(X) / b8.get(ADDR.KOIN) - 10) < 1e-9, 'KoinDX says X has 8 decimals: our pool counts');
  assert.strictEqual(Fair.koinRates([...kdx8, fair], 0.016).get(X).used, 2);
  // KoinDX gave no decimals (fetchPairs fills d0/d1 with 8 for routing, but k0/k1 keep what KoinDX really said)
  const noDec = [...koindxPairs(), { id: 'kx', t0: X, t1: 'koin', r0: 1000, r1: 10000, usd: 0, d0: 8, d1: 8, k0: NaN, k1: NaN }];
  const bn = bookFrom(noDec, [odd]);
  assert.ok(Math.abs(bn.get(X) / bn.get(ADDR.KOIN) - 10) < 1e-9, 'decimals unknown: our pool is left out, KoinDX\'s price stands');
});

test('the peg log says when our pools could not be read', async () => {
  const b = bot({}, { async ownPools() { throw new Error('node down'); } });
  b.cfg.ownPools = { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', pairs: [['koin', VUSDT]], discover: false };
  b._fetchPairs = async () => [kpool('KDX-T', VUSDT, 300, 62.5 * 1.2), kpool('KDX-C', VUSDC, 300)];
  b._fetchListed = async () => new Set(['koin', VUSDT, VUSDC]);
  b.codeTokensOk = async () => new Set();
  b.lastLoopScan = 0;
  await b.loopFind(0).catch(() => {});
  assert.ok(b.logs.some(l => /band in the KoinDX pools \(ours could not be read this time\)/.test(l)), b.logs.join('\n'));
});

test('price book: our pools are merged in, a failing read falls back to KoinDX, and it is cached 10 minutes', async () => {
  resetPriceCache();
  let calls = 0;
  const fetchFn = async () => { calls++; return [kpool('KDX-T', VUSDT, 56, 62.5 * 1.5, 112), kpool('KDX-C', VUSDC, 150)]; };
  const withOwn = await priceBook(async () => ownPools(), fetchFn);
  assert.ok(Math.abs(withOwn.get(VUSDT) / withOwn.get(VUSDC) - 1) < 0.01, 'our pools outweigh the drained one');
  assert.strictEqual(await priceBook(async () => { throw new Error('x'); }, fetchFn), withOwn, 'cached');
  assert.strictEqual(calls, 1);
  resetPriceCache();
  const alone = await priceBook(async () => { throw new Error('node down'); }, fetchFn);
  assert.ok(alone.get(ADDR.KOIN) > 0, 'our pools unreadable: still a book from KoinDX');
  resetPriceCache();
});

test('inToken and koinValue use the bot\'s price book (prices())', async () => {
  const b = bot();
  b._prices = async () => new Map([[ADDR.KOIN, 0.016], [VUSDT, 1]]);
  assert.strictEqual(await b.inToken(VUSDT, 100000000n), BigInt(Math.ceil(1e8 * 0.016)));
  assert.strictEqual(await b.koinValue(VUSDT, 100000000n), BigInt(Math.floor(1e8 / 0.016)));
  b._prices = async () => { throw new Error('down'); };
  assert.strictEqual(await b.koinValue(VUSDT, 1n), 0n, 'no price: 0, never a throw');
});

test('edge cases: no KoinDX KOIN figure keeps KoinDX\'s book unmixed; a one-token group with no price fails closed', () => {
  const noKoin = [{ id: 'q', t0: X, t1: THIN, r0: 10, r1: 10, usd: 40 }];
  const own = [{ ...kpool('own:T', VUSDT, 300), usd: 1e9 }, { ...kpool('own:C', VUSDC, 300), usd: 1e9 }];
  const b = bookFrom(noKoin, own);
  assert.deepStrictEqual([...b.keys()].sort(), [THIN, X].sort());
  assert.strictEqual(b.get(X), 2);
  const one = bot({ pegged: [['1NoPriceTokenxxxxxxxxxxxxxxxxxxxxx']] });
  assert.strictEqual(one.pegEquiv(koindxPairs(), ownPools()).size, 0);
  const koinOnly = bot({ pegged: [[VUSDT]] });
  assert.ok(koinOnly.pegEquiv(koindxPairs(), ownPools()).has(VUSDT), 'a priced single token is its own group');
});
