// The Launch page takes only tokens with no sell tax (js/launch-rules.js, js/launch.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const L = require('../../js/launch-rules.js');
const P = require('../../js/launch.js');
global.window = {}; // js/official-tokens.js is a browser script
require('../../js/official-tokens.js');
const OFFICIAL = window.OFFICIAL_TOKENS;

const ID = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', FLOUR = '13bm6b223bAnXrUfWHSpx6u3RR2eUs1zrb';
const tpl = s => ({ id: ID, hash: L.TEMPLATE.code[0], uploadFlag: true, settings: { template: L.TEMPLATE.name, code_locked: true, buy_tax_bps: 0, sell_tax_bps: 0, decimals: 8, ...s } });
const js = fs.readFileSync(path.join(__dirname, '../../js/launch.js'), 'utf8');

test('a launch token with any sell tax is refused, down to 0.01%', () => {
  assert.strictEqual(L.SETTINGS.maxSellTaxBps, 0);
  for (const bps of [1, 200, 500, 1000, 'x']) {
    const r = L.checkToken(tpl({ sell_tax_bps: bps }));
    assert.deepStrictEqual([r.ok, r.kind, r.botOk, r.sellTax], [false, null, false, true], String(bps));
    assert.match(r.problems.join(' '), /sell tax/);
  }
});

test('no sell tax still passes, with or without a buy tax; a node that leaves out a zero counts as zero', () => {
  for (const s of [{}, { buy_tax_bps: 200 }, { sell_tax_bps: undefined }]) {
    const r = L.checkToken(tpl(s));
    assert.strictEqual(r.ok, true, JSON.stringify(s)); assert.ok(!r.sellTax);
  }
  assert.strictEqual(L.checkToken(tpl({ buy_tax_bps: 501 })).ok, false, 'the buy tax cap stays');
});

test('a token of the official list with a known tax is refused as the new token', () => {
  const flour = OFFICIAL.koinos.find(t => t.id === FLOUR);
  assert.ok(flour.taxBps > 0);
  const r = L.checkToken({ id: FLOUR, official: true, taxBps: flour.taxBps });
  assert.deepStrictEqual([r.ok, r.botOk, r.sellTax], [false, false, true]);
  assert.strictEqual(L.checkToken({ id: KOIN, official: true, taxBps: undefined }).ok, true);
});

test('the page: a taxed token is no base, is refused outright, and gets no request form or Create button', () => {
  const free = P.untaxed(OFFICIAL.koinos).map(t => t.id);
  assert.ok(!free.includes(FLOUR)); assert.ok(free.includes(KOIN));
  assert.strictEqual(L.checkPair(FLOUR, ID, free).ok, false);
  assert.strictEqual(L.checkPair(KOIN, ID, free).ok, true);
  for (const state of ['none', 'empty']) assert.deepStrictEqual(P.launchStep({ ok: false, blocked: true, state, wallet: 'o', owner: 'o' }), { step: 'refuse', create: false, form: false });
  assert.match(js, /const pair = L\(\)\.checkPair\(base, token, untaxed\(official\(\)\)\.map\(t => t\.id\)\);/);
  assert.match(js, /\$\('lnBase'\)\.innerHTML = untaxed\(official\(\)\)\.map\(/);
  assert.match(js, /taxBps: \(official\(\)\.find\(t => t\.id === token\) \|\| \{\}\)\.taxBps/);
  assert.match(js, /blocked: blocked \|\| \(res\.sellTax \? /, 'a sell tax refuses like a blocked token does');
  assert.match(js, /if \(!r\.res\.ok\) throw new Error\('The token no longer passes the check\. Nothing was sent\.'\);/, 'read again right before the deposit');
});
