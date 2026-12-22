// The pools the A Few Pools owner opened (js/launch-rules.js OWNER_OPENED): on the site they are open like any other
// pool and don't carry the "Launch" label; every other pool with an unknown token still does.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../../js/launch-rules.js');
const { shape } = require('../../js/pools-list.js');
global.window = global.window || {};
require('../../js/official-tokens.js');
const OFFICIAL = window.OFFICIAL_TOKENS.koinos.map(t => t.id);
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
