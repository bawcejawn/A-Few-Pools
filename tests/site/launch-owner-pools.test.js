// The pools the A Few Pools owner opened (js/launch-rules.js OWNER_OPENED): on the site they are open like any other
// pool and don't carry the "Launch" label; every other pool with an unknown token still does.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../../js/launch-rules.js');
const { shape } = require('../../js/pools-list.js');
global.window = global.window || {};
require('../../js/official-tokens.js');
const OFFICIAL = window.OFFICIAL_TOKENS.koinos.map(t => t.id);
const src = require('fs').readFileSync(require('path').join(__dirname, '../../js/pools.js'), 'utf8');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', MK = '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca', MOON = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx';

test('the list: whole addresses, one official token in each pair, no pair twice, frozen', () => {
  const seen = new Set();
  for (const p of L.OWNER_OPENED) {
    for (const id of [p.a, p.b]) assert.match(id, /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/);
    assert.match(p.opened, /^\d{4}-\d\d-\d\d$/);
    assert.strictEqual([p.a, p.b].filter(id => OFFICIAL.includes(id)).length, 1, `${p.a}/${p.b}`);
    const k = [p.a, p.b].sort().join('/'); assert.ok(!seen.has(k), k); seen.add(k);
    assert.ok(Object.isFrozen(p));
  }
  assert.ok(Object.isFrozen(L.OWNER_OPENED));
});

test('the four pools of 2026-12-22 count as opened by A Few Pools, however small; other pairs with the same tokens do not', () => {
  for (const a of [KOIN, UP]) for (const b of [DRUGS, MK]) {
    assert.ok(L.openedByOwner(a, b) && L.openedByOwner(b, a));
    assert.strictEqual(L.lockCoverage({ worth: 9, total: '70710678', locks: [], now: Date.now(), ownerOpened: L.openedByOwner(a, b) }).covered, true);
  }
  for (const [a, b] of [[DRUGS, MK], [KOIN, MOON], [UP, MOON], [KOIN, UP], [DRUGS, DRUGS]]) assert.strictEqual(L.openedByOwner(a, b), false);
});

test('they show in the list without the Launch label; an unknown pool keeps it, and a small one stays hidden', () => {
  const row = (idA, idB, koin) => ({ A: 'X', B: 'Y', idA, idB, koin, mine: false, owner: L.openedByOwner(idA, idB) });
  const o = { official: OFFICIAL, verified: [], minKoin: 2500, top: 10 };
  const r = shape([row(KOIN, DRUGS, 17), row(UP, MK, 90), row(KOIN, MOON, 9000), row(KOIN, MOON, 9)], o);
  assert.deepStrictEqual(r.rows.map(x => x.tag), ['', '', 'launch']);
  assert.strictEqual(r.small, 1);
  assert.strictEqual(shape([row(KOIN, DRUGS, 17)], { ...o, verified: [DRUGS] }).rows[0].tag, 'verified');
});

// the pool's own price is compared with a pool that is large enough, never with itself (js/pools.js ownPoolWarn)
const warnFn = src.match(/function ownPoolWarn\(p, full\) \{[\s\S]*?\n  \}/);
const own = (p, koin, depth, full) => {
  assert.ok(warnFn, 'ownPoolWarn found');
  const T = { KOIN: { dec: 8 }, MK: { dec: 8 } };
  return new Function('T', 'CHAIN_KOIN', 'CHAIN_DEPTH', 'window', 'ownerOpened', `
    const fromRaw = (r, d) => Number(r) / 10 ** d, fmt = (n, d) => String(+n.toFixed(d)), priceGapPct = (a, b) => (Math.max(a / b, b / a) - 1) * 100;
    const chainRatio = (a, b) => (CHAIN_KOIN[a] > 0 && CHAIN_KOIN[b] > 0 ? CHAIN_KOIN[a] / CHAIN_KOIN[b] : 0);
    ${warnFn[0]}; return ownPoolWarn;`)(T, { KOIN: 1, ...koin }, { KOIN: Infinity, ...depth }, { AFPLaunch: L }, () => p.listed !== false)(p, full);
};
const at = (k, m, o = {}) => ({ A: 'KOIN', B: 'MK', ra: BigInt(Math.round(k * 1e8)), rb: BigInt(Math.round(m * 1e8)), total: 1000n, ...o });

test('a small owner pool with no large price to compare with always warns, even when its own price is all there is', () => {
  assert.match(own(at(17, 0.25), { MK: 68 }, { MK: 17 }), /No large enough pool/);
  assert.match(own(at(9, 0.12), {}, {}), /No large enough pool/);
});
test('with KoinDX\'s pair as the reference: quiet near the market, a warning when far off', () => {
  assert.strictEqual(own(at(8.65, 0.1185), { MK: 74.2 }, { MK: 8819 }, true), '');
  assert.match(own(at(1, 1), { MK: 74.2 }, { MK: 8819 }, true), /away from the market price on chain/);
  assert.strictEqual(own(at(1, 1), { MK: 74.2 }, { MK: 8819 }), '', 'the two-token form says this itself');
});
test('no extra text for an empty pool or a pool A Few Pools did not open', () => {
  assert.strictEqual(own(at(0, 0, { total: 0n }), {}, {}, true), '');
  assert.strictEqual(own(at(17, 0.25, { listed: false }), {}, {}, true), '');
});
test('both ways to add read fresh chain prices before that check and put it in the review box', () => {
  assert.match(src, /const early = unopenedWarn\(s\.p\) \|\| ownPoolWarn\(s\.p\);/);
  const zap = src.slice(src.indexOf('async function doZap()'));
  assert.ok(zap.indexOf('await loadChainKoin()') > 0 && zap.indexOf('await loadChainKoin()') < zap.indexOf('warn: unopenedWarn(z.p) || ownPoolWarn(z.p, true)'));
});

test('KoinDX pairs for the new tokens: only when asked for, checked by their tokens on chain; the swap box and P2P fee keep their list', async () => {
  require('../../js/koinprice.js');
  const K = window.KoinPrice || globalThis.KoinPrice;
  const unofficial = new Set(L.OWNER_OPENED.flatMap(p => [p.a, p.b]).filter(id => !OFFICIAL.includes(id)));
  assert.deepStrictEqual(Object.keys(K.MORE_PAIRS).sort(), [...unofficial].sort(), 'every unofficial token on the list has its pair');
  for (const id of unofficial) assert.ok(!(id in K.KOIN_PAIRS));
  const asked = pairs => { const ids = []; return K.koinRates(async (m, q) => { ids.push(q.contract_id); throw new Error('x'); }, undefined, pairs).then(() => new Set(ids)); };
  const pair = K.MORE_PAIRS[MK];
  assert.ok(!(await asked()).has(pair));
  assert.ok((await asked({ ...K.KOIN_PAIRS, ...K.MORE_PAIRS })).has(pair));
  assert.match(src, /koinRates\([^\n]*\{ \.\.\.window\.KoinPrice\.KOIN_PAIRS, \.\.\.window\.KoinPrice\.MORE_PAIRS \}\)/);
});

test('a pool A Few Pools opened carries no lock tag; any other launch pool still says how much is locked', () => {
  const fn = src.match(/const lockInfo = p => \{[\s\S]*?\n    \};/)[0];
  const tag = c => new Function('lockState', 'window', 'esc', fn + ' return lockInfo({});')(() => c, { AFPLaunch: { lockPct: () => '1%', lockUntil: () => 'until 2027' } }, x => x);
  assert.strictEqual(tag({ ownerOpened: true }), '');
  assert.strictEqual(tag({ any: true, ownerOpened: true }), '');
  assert.strictEqual(tag(null), '');
  assert.match(tag({ any: true }), />1% locked, until 2027</);
  assert.match(tag({}), />0% locked</);
  assert.doesNotMatch(src, /Opened by A Few Pools, /);
});

test('creating a pool refuses near-copies of an official name by the symbol the chain gives, and takes the real tokens and DRUGS and MK', () => {
  const S = require('../../js/token-safety.js');
  const make = (safety, w = {}) => new Function('window', 'siteIds', 'T', 'isAddr', src.match(/const copycat = t => \{[\s\S]*?\n  \};/)[0] + ' return copycat;')({ ...window, AFPSafety: safety, ...w }, () => new Set(OFFICIAL), { MK: { sym: 'MK', id: MK }, KOIN: { sym: 'KOIN', id: KOIN } }, a => /^1/.test(a || ''));
  const copycat = make(S.blockReason ? S : window.AFPSafety);
  for (const raw of ['K0INDX', 'КOINDX', 'KOINDX\u200b', 'KOINDX', 'VНP', 'K0IN']) assert.ok(copycat({ sym: 'X', raw, id: MOON }), raw);
  for (const id of OFFICIAL) assert.strictEqual(copycat({ sym: 'KOINDX', id }), null);
  for (const [sym, id] of [['DRUGS', DRUGS], ['MK', MK], ['MOON', MOON]]) assert.strictEqual(copycat({ sym, raw: sym, id }), null, sym);
  assert.match(make(undefined)({ sym: 'MOON', id: MOON }), /did not load/);
  assert.match(make(S.blockReason ? S : window.AFPSafety, { OFFICIAL_TOKENS: undefined })({ sym: 'K0INDX', id: MOON }), /did not load/, 'no official list: refused');
  assert.match(copycat({ sym: 'MK·n1ai', raw: 'MK', id: MOON }), /not the real MK/, 'a second token named like one that has a pool here');
  const fn = src.slice(src.indexOf('async function doCreate()'), src.indexOf("op(pool, 'create_pool'"));
  assert.ok(fn.indexOf('copycat(t)') > 0, 'checked before anything is sent');
});
test('a pasted token gets its market price too when its pool is created with a first deposit', () => {
  const fn = src.slice(src.indexOf('async function doCreate()'));
  assert.ok(fn.indexOf('NEW_TOKENS = [A, B];') > 0 && fn.indexOf('NEW_TOKENS = [A, B];') < fn.indexOf('await loadChainKoin()'));
  assert.match(src, /byId\(id\) \|\| NEW_TOKENS\.find\(x => x\.id === id\)/);
});
