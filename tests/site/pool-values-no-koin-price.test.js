// Pools page values. 2026-12-11: after the 10 Dec bridge exploit KOIN has no trustworthy dollar price (KOIN_USD = 0),
// so values are shown in KOIN. 2026-12-15 (Carl): visitors can also pick KOIN themselves (KOIN | USD), and every pool
// shows a value: each token is valued at what it trades for in KOIN in the pools (js/koin-value.js), both sides of a
// pool count (never one side doubled, never one side left out). Only a pair no pool links to KOIN (BUN/FLOUR) has none.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const s = fs.readFileSync(path.join(root, 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const kvSrc = fs.readFileSync(path.join(root, 'js', 'koin-value.js'), 'utf8');

const ID = { KOIN: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', vUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', vUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', vETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', UP: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', RLE: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', BUN: '1BunBunBunBunBunBunBunBunBunBun11', FLOUR: '1FLourFLourFLourFLourFLourFLour11' };
const T = { KOIN: { id: ID.KOIN, dec: 8 }, vUSDT: { id: ID.vUSDT, dec: 8, usd: 1 }, vUSDC: { id: ID.vUSDC, dec: 8, usd: 1 }, vETH: { id: ID.vETH, dec: 8 }, UP: { id: ID.UP, dec: 8 }, RLE: { id: ID.RLE, dec: 8 }, BUN: { id: ID.BUN, dec: 8 }, FLOUR: { id: ID.FLOUR, dec: 8 } };
const raw = x => BigInt(Math.round(x * 1e8));
// reserves read from the chain on 2026-12-11 (rounded), plus a BUN/FLOUR pair
const POOLS = [
  { A: 'KOIN', B: 'vUSDT', ra: raw(653.5199), rb: raw(1.3644) },
  { A: 'vUSDT', B: 'vUSDC', ra: raw(0.000001), rb: raw(0.000001) },
  { A: 'KOIN', B: 'UP', ra: raw(9125.2227), rb: raw(6837753.9922) },
  { A: 'UP', B: 'RLE', ra: raw(3273098.8427), rb: raw(38770371.3393) },
  { A: 'BUN', B: 'FLOUR', ra: raw(1000), rb: raw(2000) },
];

function kv(unit) {
  const store = { v: unit || null };
  const ctx = { localStorage: { getItem: () => store.v, setItem: (k, v) => { store.v = v; } } };
  ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(kvSrc, ctx);
  return ctx.KoinValue;
}
function load(KOIN_USD, unit) {
  const block = s.match(/  const usdOf = [^\n]+\n  const poolUsd = [^\n]+\n[\s\S]*?const money = [^\n]+/)[0];
  const volVal = s.match(/  const volVal = [^\n]+/)[0];
  const fn = new Function('T', 'POOLS', 'KOIN_USD', 'window', `
    const fromRaw = (r, d) => Number(r) / 10 ** d;
    const fmt = (x, d = 4) => (+x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
    const usd = x => x ? '$' + (+x).toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 2 : 0, minimumFractionDigits: x < 10 ? 2 : 0 }) : '—';
    let MARKET = {}, MARKET_KOINPX = 0, KDX_RAW = [];
    const mkt = () => 0;
    const pxOf = sym => { const t = T[sym]; if (t.usd) return t.usd; if (sym === 'KOIN') return KOIN_USD;
      const p = POOLS.find(q => (q.A === 'KOIN' && q.B === sym) || (q.B === 'KOIN' && q.A === sym));
      if (p && KOIN_USD) { const k = fromRaw(p.A === 'KOIN' ? p.ra : p.rb, 8), o = fromRaw(p.A === 'KOIN' ? p.rb : p.ra, 8); if (o > 0) return KOIN_USD * k / o; }
      return mkt(sym); };
    ${block}
    ${volVal}
    return { poolUsd, poolVal, money, inKoin, koinOf, volVal, valOf };`);
  return fn(T, POOLS, KOIN_USD, { KoinValue: kv(unit) });
}

test('no KOIN dollar price: values are in KOIN whatever was picked, and every linked pool counts both sides', () => {
  for (const unit of ['USD', 'KOIN']) {
    const m = load(0, unit);
    assert.strictEqual(m.inKoin(), true, unit);
    const usdt = 653.5199 / 1.3644;
    assert.ok(Math.abs(m.koinOf('vUSDT') - usdt) < 1e-9, 'vUSDT: what it trades for in KOIN in its KOIN pool');
    assert.ok(Math.abs(m.poolVal(POOLS[0]) - 2 * 653.5199) < 1e-6, 'KOIN/vUSDT: both sides at the pool price');
    assert.strictEqual(m.poolVal(POOLS[1]), 0, 'vUSDT/vUSDC dust (under 10 KOIN) prices nothing, so no value rather than half');
    assert.ok(Math.abs(m.poolVal(POOLS[2]) - 2 * 9125.2227) < 1e-3, 'KOIN/UP = twice its KOIN side');
    const up = 9125.2227 / 6837753.9922;
    assert.ok(Math.abs(m.poolVal(POOLS[3]) - 2 * 3273098.8427 * up) < 1e-3, 'UP/RLE: RLE priced through this pool, so both sides count');
    assert.strictEqual(m.poolVal(POOLS[4]), 0, 'BUN/FLOUR: no route to KOIN, no value');
    assert.strictEqual(m.money(0), '—');
    assert.strictEqual(m.money(0.001), '< 0.01 KOIN', 'dust is not shown as 0.00');
    assert.strictEqual(m.money(1307.0398), '1,307 KOIN');
    assert.strictEqual(m.volVal({ usd: 5, koin: 7 }), 7);
  }
});

test('with a KOIN dollar price: USD by default, KOIN when picked; no pool is shown at half or double', () => {
  const m = load(0.015, 'USD');
  assert.strictEqual(m.inKoin(), false);
  for (const p of POOLS.slice(0, 3)) assert.strictEqual(m.poolVal(p), m.poolUsd(p), `${p.A}/${p.B} keeps its dollar value`);
  const up = 9125.2227 / 6837753.9922;
  assert.ok(Math.abs(m.poolVal(POOLS[3]) - 2 * 3273098.8427 * up * 0.015) < 1e-3, 'UP/RLE: RLE gets KOIN price x KOIN dollar price');
  assert.strictEqual(m.poolVal(POOLS[4]), 0, 'BUN/FLOUR has no value in USD either');
  assert.strictEqual(m.money(1234), '$1,234');
  assert.strictEqual(m.volVal({ usd: 5, koin: 7 }), 5);
  const k = load(0.015, 'KOIN');
  assert.strictEqual(k.inKoin(), true);
  assert.strictEqual(k.money(1234), '1,234 KOIN');
  assert.ok(Math.abs(k.poolVal(POOLS[2]) - 2 * 9125.2227) < 1e-3);
});

test('the table, totals, 24h volume and pool stats all use the unit-aware value; labels follow the unit', () => {
  assert.ok(/\$\{money\(poolVal\(p\)\)\}<\/td>/.test(s), 'pools table liquidity cell');
  assert.ok(/title="\$\{KVAL \? KVAL\.NO_ROUTE/.test(s), 'a pool with no value says why');
  assert.ok(/\$\('sTvl'\)\.textContent = money\(POOLS\.reduce\(\(a, p\) => a \+ poolVal\(p\), 0\)\)/.test(s), 'total liquidity');
  assert.ok(/\$\('sVol'\)\.textContent = VOL \? money\(Object\.values\(VOL\)\.reduce\(\(a, v\) => a \+ volVal\(v\), 0\)\)/.test(s), '24h volume total');
  assert.ok(/const liq = poolVal\(p\)/.test(s), 'pool stats table');
  assert.ok(/v\.koin \+= kin \|\| kout/.test(s), 'volume is also counted in KOIN');
  for (const id of ['sTvlL', 'sVolL', 'stLiqL', 'sUnitNote']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(/function paintUnits\(\)/.test(s) && /paintUnits\(\);\n\s*\$\('sTvl'\)/.test(s), 'labels are repainted with the totals');
  assert.ok(/addEventListener\('afp:unit', \(\) => \{ try \{ renderAll\(\); \}/.test(s), 'switching KOIN | USD redraws the page');
});

test('deposits: the first-deposit fill and the price warning use chain KOIN prices, so they work with no dollar price (AB-112)', () => {
  assert.ok(/ref = chainRatio\(s\.p\.A, s\.p\.B\);\s*if \(s\.first && ref > 0\)/.test(s));
  assert.ok(/const gap = ref > 0 \? priceGapPct\(at, ref\) : 0;/.test(s));
  assert.doesNotMatch(s, /const mA = pxOf\(s\.p\.A\), mB = pxOf\(s\.p\.B\);/);
});

test('the small-pool filter uses the KOIN value of both sides when there is no price (not one side doubled)', () => {
  assert.ok(/kpx \? poolUsd\(p\) \/ 2 \/ kpx : \(\(fromRaw\(p\.ra, T\[p\.A\]\.dec\) \* koinOf\(p\.A\) \+ fromRaw\(p\.rb, T\[p\.B\]\.dec\) \* koinOf\(p\.B\)\) \/ 2 \|\| null\)/.test(s));
});
