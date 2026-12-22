// Pools table rows (js/pools-list.js): top pools first, search, small launch pools hidden. Carl 2026-12-06.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { shape } = require('../../js/pools-list.js');
const ROOT = path.join(__dirname, '..', '..');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const L1 = '1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD', L2 = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const official = [KOIN, USDT, UP];
const pool = (A, idA, B, idB, koin, mine = false) => ({ A, idA, B, idB, koin, mine });
const base = { top: 2, minKoin: 1000, official, verified: [L2] };
const pools = [
  pool('KOIN', KOIN, 'vUSDT', USDT, 50000),
  pool('KOIN', KOIN, 'UP', UP, 20000),
  pool('KOIN', KOIN, 'MOON', L1, 12000),
  pool('KOIN', KOIN, 'TINY', L2, 200),
  pool('KOIN', KOIN, 'DUST', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', 50, true),
];

test('only the top pools show at first; Show all lifts the limit', () => {
  const r = shape(pools, base);
  assert.deepStrictEqual(r.rows.map(x => x.p.B), ['vUSDT', 'UP']);
  assert.strictEqual(r.more, 2); assert.strictEqual(r.small, 1, 'TINY is under the launch minimum');
  assert.deepStrictEqual(shape(pools, { ...base, showAll: true }).rows.map(x => x.p.B), ['vUSDT', 'UP', 'MOON', 'DUST']);
});

test('small launch pools stay out unless you hold shares, search their address, or ask for them', () => {
  const all = shape(pools, { ...base, showAll: true });
  assert.ok(!all.rows.some(x => x.p.B === 'TINY'));
  assert.ok(all.rows.some(x => x.p.B === 'DUST'), 'you hold shares in it');
  assert.deepStrictEqual(shape(pools, { ...base, query: L2 }).rows.map(x => x.p.B), ['TINY']);
  assert.ok(shape(pools, { ...base, showAll: true, showSmall: true }).rows.some(x => x.p.B === 'TINY'));
  assert.strictEqual(shape([pool('KOIN', KOIN, 'X', L1, null)], base).small, 1, 'no price: counted as small');
});

test('search by symbol (any case, part of it, A/B) through every pool', () => {
  assert.deepStrictEqual(shape(pools, { ...base, query: 'moo' }).rows.map(x => x.p.B), ['MOON']);
  assert.deepStrictEqual(shape(pools, { ...base, query: 'koin/up' }).rows.map(x => x.p.B), ['UP']);
  assert.strictEqual(shape(pools, { ...base, query: 'zzz' }).rows.length, 0);
});

test('tags: official pairs none, verified tokens Verified, the rest Launch', () => {
  const r = shape(pools, { ...base, showAll: true, showSmall: true });
  const tag = b => r.rows.find(x => x.p.B === b).tag;
  assert.strictEqual(tag('vUSDT'), ''); assert.strictEqual(tag('UP'), '');
  assert.strictEqual(tag('TINY'), 'verified'); assert.strictEqual(tag('MOON'), 'launch');
});

test('the Pools page uses it: search box, buttons, top count from the launch settings', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(idx, /id="pFind"/); assert.match(idx, /id="pListNote"/);
  assert.ok(idx.indexOf('js/pools-list.js') > 0 && idx.indexOf('js/pools-list.js') < idx.indexOf('js/pools.js'));
  const p = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
  assert.match(p, /official: \[\.\.\.siteIds\(\)\], verified:/, "the site's own pairs count as official (not tokens found in launched pools, AB-071)");
  assert.match(p, /window\.AFPPoolsList\.shape\(rows, \{ query: \(\$\('pFind'\) \|\| \{\}\)\.value, showAll: LIST\.all, showSmall: LIST\.small, top: S5\.topPools \|\| 10, minKoin: S5\.minKoin \? window\.AFPLaunch\.openFloor\(\) : 0/);
});
