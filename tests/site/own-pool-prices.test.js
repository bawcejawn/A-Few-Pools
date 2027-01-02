// Carl, 2027-01-02: a token's shown price comes from our pool when ours holds more liquidity than KoinDX's for that token;
// where KoinDX's is deeper, its price stays. Display only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
require('../../js/koin-value.js'); require('../../js/koinprice.js'); require('../../js/embed.js');
const KV = globalThis.KoinValue, KP = globalThis.KoinPrice, E = globalThis.AFPEmbed;
const F = require('../../js/token-finder.js');
const K = KV.KOIN, UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', KDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', USDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const near = (a, b) => assert.ok(Math.abs(a / b - 1) < 1e-9, `${a} is not ${b}`);
const pool = (id, koin, tok, venue) => ({ a: K, b: id, ra: koin, rb: tok, venue });

test('our pool deeper: our price, even when a KoinDX pool over half as deep says less', () => {
  near(KV.prices([pool(UP, 1000, 500, 'A Few Pools'), pool(UP, 900, 900, 'KoinDX')]).get(UP).koin, 2);
});
test('KoinDX deeper: its price stays', () => {
  near(KV.prices([pool(UP, 300, 150, 'A Few Pools'), pool(UP, 1000, 1000, 'KoinDX')]).get(UP).koin, 1);
});
test('KoinDX deeper but ours over half as deep: the lower of the two, as before (no single pool can push a price up)', () => {
  near(KV.prices([pool(UP, 900, 900, 'A Few Pools'), pool(UP, 1000, 900, 'KoinDX')]).get(UP).koin, 1);
});
test('fake depth: a KoinDX pool can not push the price away from ours, just deeper or 50 times deeper', () => {
  for (const k of [1001, 2500, 50000]) near(KV.prices([pool(UP, 1000, 1000, 'A Few Pools'), pool(UP, k, 0.001, 'KoinDX')]).get(UP).koin, 1);
  near(KV.prices([pool(UP, 1000, 1000, 'A Few Pools'), pool(UP, 50000, 1e9, 'KoinDX')]).get(UP).koin, 1);
  near(KV.prices([pool(UP, 1000, 1000, 'A Few Pools'), pool(UP, 5000, 4500, 'KoinDX')]).get(UP).koin, 5000 / 4500); // a normal gap: KoinDX's
  near(KV.prices([pool(UP, 20, 1, 'A Few Pools'), pool(UP, 5000, 5000, 'KoinDX')]).get(UP).koin, 1); // our dust pool has no say
});
test('fake depth: our pool with a token whose price was faked on KoinDX does not count as "ours"', () => {
  const px = KV.prices([pool('UP', 1000, 1000, 'KoinDX'), pool('UP', 300, 300, 'A Few Pools'),
    { a: 'UP', b: 'DRUGS', ra: 100, rb: 100, venue: 'A Few Pools' }, pool('DRUGS', 1001, 0.001, 'KoinDX')]);
  near(px.get('UP').koin, 1);
});

const ours = { prices_usd: { KOIN: 0.01, vUSDC: 1, UP: 0.02, KOINDX: 0.011 }, pools: [
  { token_a: { symbol: 'KOIN', id: K, amount: '35000' }, token_b: { symbol: 'vUSDC', id: USDC, amount: '350' }, usd: 700, priced: 'both' },
  { token_a: { symbol: 'KOIN', id: K, amount: '20000' }, token_b: { symbol: 'UP', id: UP, amount: '10000' }, usd: 400, priced: 'both' },
  { token_a: { symbol: 'KOIN', id: K, amount: '3300' }, token_b: { symbol: 'KOINDX', id: KDX, amount: '3000' }, usd: 60, priced: 'both' },
] };
const pairs = [[UP, 5000, 2700], [KDX, 9000, 9000]].map(([id, k, t]) => ({ id: 'p' + id, token0: { id: 'koin', symbol: 'KOIN' }, token1: { id, symbol: 'T' }, reserve0: k, reserve1: t, reserveUSD: 2 * k * 0.01 }));
test('Tokens page, dollars: ours when ours is deeper, KoinDX\'s when that one is, the same rule as in KOIN', () => {
  const T = F.build({ official: [{ id: USDC, sym: 'vUSDC' }], pairs, ours, kv: KV });
  near(T.get(UP).price, 0.02); near(T.get(UP).koin, 2);
  near(T.get(KDX).price, 0.01); near(T.get(KDX).koin, 1);
  near(T.get(K).price, 0.01); near(T.get(USDC).price, 1);
});

test('Pools page, dollars: a token\'s KOIN price times KOIN\'s dollar price; KOIN and vUSDT as before', () => {
  const s = src('js/pools.js'), from = s.indexOf('  const usdPx = sym =>'), body = s.slice(from, s.indexOf('\n  };', from) + 5);
  const T = { KOIN: { id: K }, UP: { id: UP }, vUSDT: { id: 'u', usd: 1 }, vUSDC: { id: USDC }, KOINDX: { id: KDX }, ODD: { id: 'o' } }; // vUSDC has no fixed price, like js/pools-config.js
  const map = KV.prices([pool(UP, 20000, 10000, 'A Few Pools'), pool(KDX, 3300, 3000, 'A Few Pools'), pool(KDX, 9000, 9000, 'KoinDX'), pool('u', 1040, 10, 'KoinDX'), pool(USDC, 990, 10, 'KoinDX')]);
  const make = usd => new Function('T', 'pxOf', 'koinMap', 'KOIN_USD', body + 'return usdPx;')(T, x => ({ KOIN: 0.01, vUSDT: 1, UP: 0.02, KOINDX: 0.011, ODD: 5 })[x], () => map, usd);
  const px = make(0.01);
  near(px('UP'), 0.02); near(px('KOINDX'), 0.01); near(px('KOIN'), 0.01); near(px('vUSDT'), 1); near(px('vUSDC'), 0.99); near(px('ODD'), 5);
  near(make(0)('KOINDX'), 0.011); // no KOIN dollar price: the old way
});
test('what sets deposit warnings and swap limits still uses its own prices', () => {
  const p = src('js/pools.js');
  assert.match(p, /const pa = pxOf\(s\.p\.A\), pb = pxOf\(s\.p\.B\), ref = chainRatio/);
  assert.match(src('js/swap.js'), /A\(\)\.pxOf\(p\.A\)/);
});

test('chart: opens on our KOIN/stablecoin pool only when it holds more stablecoin than KoinDX\'s', () => {
  const s = src('js/pools-insights.js'), from = s.indexOf('  function ownMarketKey'), body = s.slice(from, s.indexOf('\n  }\n', from) + 4);
  const key = new Function('A', body + 'return ownMarketKey;')(() => ({ T: { vUSDC: { dec: 8 }, vUSDT: { dec: 8 } }, fromRaw: Number,
    pools: [{ A: 'KOIN', B: 'UP', ra: 9e9, rb: 9e9 }, { A: 'KOIN', B: 'vUSDT', ra: 1, rb: 12 }, { A: 'KOIN', B: 'vUSDC', ra: 1, rb: 350 }] }));
  assert.equal(key({ usd: 9 }), 'KOIN/vUSDC');
  assert.equal(key({ usd: 400 }), '');
  assert.equal(key({ usd: 340 }, 'MKT'), '', 'nearly equal: the chart on screen stays');
  assert.equal(key({ usd: 360 }, 'KOIN/vUSDC'), 'KOIN/vUSDC');
  assert.match(s, /m \? ownMarketKey\(m, sel\.value\) \|\| MKT :/);
});

test('swap box: the rate of whichever pool holds more KOIN', () => {
  const r = E.deeper({ a: { koin: 1, koinSide: 10 }, b: { koin: 1, koinSide: 10 } }, { a: { koin: 2, koinSide: 20 }, b: { koin: 2, koinSide: 5 }, c: { koin: 3, koinSide: 1 } });
  assert.deepEqual([r.a.koin, r.b.koin, r.c.koin], [2, 1, 3]);
  assert.deepEqual(E.deeper(undefined, {}), {});
});
test('swap box: the page reads both and keeps the deeper', () => {
  assert.match(src('js/embed.js'), /g\.KoinPrice\.ownRates\(call\)[\s\S]{0,120}rates: deeper\(rates, own\)/);
});
test('swap box: our pool is read from the chain either way round; another pair\'s answer is left out', async () => {
  const vi = n => { const o = []; n = BigInt(n); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return o; };
  const ld = (f, b) => [f << 3 | 2, b.length, ...b];
  const ans = (a, b, ra, rb) => ({ result: Buffer.from([8, 1, ...ld(2, KP.unbase58(a)), ...ld(3, KP.unbase58(b)), 32, ...vi(ra * 1e8), 40, ...vi(rb * 1e8)]).toString('base64') });
  const get = a => KP.ownRates(async () => a, undefined, [UP]);
  assert.deepEqual(await get(ans(K, UP, 20, 10)), { [UP]: { koin: 2, koinSide: 20 } });
  assert.deepEqual(await get(ans(UP, K, 10, 20)), { [UP]: { koin: 2, koinSide: 20 } });
  assert.deepEqual(await get(ans(K, KDX, 20, 10)), {});
  assert.deepEqual(await get({ result: '' }), {});
});
