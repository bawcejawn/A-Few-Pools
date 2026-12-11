// 2026-12-11: after the 10 Dec bridge exploit no KOIN pool of bridged dollar tokens holds $100, so KOIN has no
// trustworthy dollar price (KOIN_USD = 0). The Pools page then showed $2.73 total liquidity (vUSDT counted as $1
// on its own) and "—" everywhere else. With no KOIN price, values are shown in KOIN and bridged tokens count for
// nothing; with a KOIN price, the dollar values are exactly what they were before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');

const ID = { KOIN: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', vUSDT: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', vUSDC: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', vETH: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', UP: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', RLE: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ' };
const T = { KOIN: { id: ID.KOIN, dec: 8 }, vUSDT: { id: ID.vUSDT, dec: 8, usd: 1 }, vUSDC: { id: ID.vUSDC, dec: 8, usd: 1 }, vETH: { id: ID.vETH, dec: 8 }, UP: { id: ID.UP, dec: 8 }, RLE: { id: ID.RLE, dec: 8 } };
const raw = x => BigInt(Math.round(x * 1e8));
// reserves read from the chain on 2026-12-11 (rounded)
const POOLS = [
  { A: 'KOIN', B: 'vUSDT', ra: raw(653.5199), rb: raw(1.3644) },
  { A: 'vUSDT', B: 'vUSDC', ra: raw(0.000001), rb: raw(0.000001) },
  { A: 'KOIN', B: 'UP', ra: raw(9125.2227), rb: raw(6837753.9922) },
  { A: 'UP', B: 'RLE', ra: raw(3273098.8427), rb: raw(38770371.3393) },
];

function load(KOIN_USD) {
  const block = s.match(/  const usdOf = [^\n]+\n  const poolUsd = [^\n]+\n[\s\S]*?const money = [^\n]+/)[0];
  const ids = s.match(/  const KP_IDS = [^\n]+/)[0];
  const volVal = s.match(/  const volVal = [^\n]+/)[0];
  const fn = new Function('T', 'POOLS', 'KOIN_USD', 'window', `
    const fromRaw = (r, d) => Number(r) / 10 ** d;
    const fmt = (x, d = 4) => (+x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
    const usd = x => x ? '$' + (+x).toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 2 : 0, minimumFractionDigits: x < 10 ? 2 : 0 }) : '—';
    let MARKET = {}, MARKET_KOINPX = 0;
    const mkt = () => 0;
    const pxOf = sym => { const t = T[sym]; if (t.usd) return t.usd; if (sym === 'KOIN') return KOIN_USD;
      const p = POOLS.find(q => (q.A === 'KOIN' && q.B === sym) || (q.B === 'KOIN' && q.A === sym));
      if (p && KOIN_USD) { const k = fromRaw(p.A === 'KOIN' ? p.ra : p.rb, 8), o = fromRaw(p.A === 'KOIN' ? p.rb : p.ra, 8); if (o > 0) return KOIN_USD * k / o; }
      return mkt(sym); };
    ${ids}
    ${block}
    ${volVal}
    return { poolUsd, poolVal, money, inKoin, koinOf, volVal };`);
  return fn(T, POOLS, KOIN_USD, {});
}

test('no KOIN dollar price: pools are valued in KOIN and bridged tokens count for nothing', () => {
  const m = load(0);
  assert.strictEqual(m.inKoin(), true);
  assert.strictEqual(m.koinOf('vUSDT'), 0, 'a depegged bridged token has no KOIN value');
  assert.strictEqual(m.koinOf('vETH'), 0);
  assert.ok(Math.abs(m.poolVal(POOLS[0]) - 653.5199) < 1e-6, 'KOIN/vUSDT = only its KOIN side: the bridged side is not counted, not doubled');
  assert.strictEqual(m.poolVal(POOLS[1]), 0, 'a pool of only bridged tokens shows no value');
  assert.ok(Math.abs(m.poolVal(POOLS[2]) - 2 * 9125.2227) < 1e-3, 'KOIN/UP = twice its KOIN side');
  const up = 9125.2227 / 6837753.9922;
  assert.ok(Math.abs(m.poolVal(POOLS[3]) - 3273098.8427 * up) < 1e-3, 'UP/RLE: the UP side through the KOIN/UP pool; RLE with no KOIN price is not counted');
  assert.strictEqual(m.money(m.poolVal(POOLS[0])), '654 KOIN');
  assert.strictEqual(m.money(0), '—');
  assert.strictEqual(m.money(0.001), '< 0.01 KOIN', 'dust is not shown as 0.00');
  assert.strictEqual(m.volVal({ usd: 5, koin: 7 }), 7);
});

test('with a KOIN dollar price nothing changes: the same dollar values as before', () => {
  const m = load(0.015);
  assert.strictEqual(m.inKoin(), false);
  for (const p of POOLS) assert.strictEqual(m.poolVal(p), m.poolUsd(p));
  assert.strictEqual(m.money(1234), '$1,234');
  assert.strictEqual(m.volVal({ usd: 5, koin: 7 }), 5);
});

test('the table, totals, 24h volume and pool stats all use the unit-aware value; labels follow the unit', () => {
  assert.ok(/<td>\$\{money\(poolVal\(p\)\)\}<\/td>/.test(s), 'pools table liquidity cell');
  assert.ok(/\$\('sTvl'\)\.textContent = money\(POOLS\.reduce\(\(a, p\) => a \+ poolVal\(p\), 0\)\)/.test(s), 'total liquidity');
  assert.ok(/\$\('sVol'\)\.textContent = VOL \? money\(Object\.values\(VOL\)\.reduce\(\(a, v\) => a \+ volVal\(v\), 0\)\)/.test(s), '24h volume total');
  assert.ok(/const liq = poolVal\(p\)/.test(s), 'pool stats table');
  assert.ok(/v\.koin \+= kin \|\| kout/.test(s), 'volume is also counted in KOIN');
  for (const id of ['sTvlL', 'sVolL', 'stLiqL', 'sUnitNote']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(/function paintUnits\(\)/.test(s) && /paintUnits\(\);\n\s*\$\('sTvl'\)/.test(s), 'labels are repainted with the totals');
});

test('deposits, warnings and start prices still use pxOf (display-only change)', () => {
  assert.ok(/const pa = pxOf\(s\.p\.A\), pb = pxOf\(s\.p\.B\);/.test(s));
  assert.ok(/const mA = pxOf\(s\.p\.A\), mB = pxOf\(s\.p\.B\);/.test(s));
});

test('the small-pool filter uses the KOIN value of a pool side when there is no price (not half a pool)', () => {
  assert.ok(/kpx \? poolUsd\(p\) \/ 2 \/ kpx : \(Math\.max\(valOf\(p\.A, p\.ra\), valOf\(p\.B, p\.rb\)\) \|\| null\)/.test(s));
});
