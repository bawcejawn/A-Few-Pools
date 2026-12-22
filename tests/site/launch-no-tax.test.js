// The Launch page takes only tokens with no buy tax and no sell tax (js/launch-rules.js, js/launch.js).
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

test('a launch token with any buy or sell tax is refused, down to 0.01%', () => {
  assert.strictEqual(L.SETTINGS.maxTaxBps, 0);
  for (const side of ['buy_tax_bps', 'sell_tax_bps']) for (const bps of [1, 200, 500, 1000, 'x']) {
    const r = L.checkToken(tpl({ [side]: bps }));
    assert.deepStrictEqual([r.ok, r.kind, r.botOk, r.taxed], [false, null, false, true], side + ' ' + bps);
    assert.match(r.problems.join(' '), /It has a tax/);
  }
});

test('no tax still passes; a node that leaves out a zero counts as zero', () => {
  for (const s of [{}, { buy_tax_bps: undefined, sell_tax_bps: undefined }]) {
    const r = L.checkToken(tpl(s));
    assert.strictEqual(r.ok, true, JSON.stringify(s)); assert.strictEqual(r.taxed, false);
  }
});

test('a token of the official list with a known tax is refused as the new token', () => {
  const flour = OFFICIAL.koinos.find(t => t.id === FLOUR);
  assert.ok(flour.taxBps > 0);
  const r = L.checkToken({ id: FLOUR, official: true, taxBps: flour.taxBps });
  assert.deepStrictEqual([r.ok, r.botOk, r.taxed], [false, false, true]);
  assert.strictEqual(L.checkToken({ id: KOIN, official: true, taxBps: undefined }).ok, true);
});

test('official and verified tokens are held to the same rule by what they report themselves', () => {
  const code = L.TEMPLATE.code[0], list = [{ id: ID, sym: 'X', code, taxBps: 0 }], taxedList = [{ id: ID, sym: 'X', code, taxBps: 100 }];
  for (const settings of [{ sell_tax_bps: 1 }, { buy_tax_bps: 1 }]) {
    assert.strictEqual(L.checkToken({ id: ID, official: true, settings }).ok, false);
    assert.strictEqual(L.checkToken({ id: ID, hash: code, settings }, L.SETTINGS, list).ok, false);
  }
  assert.strictEqual(L.checkToken({ id: ID, hash: code }, L.SETTINGS, taxedList).ok, false);
  assert.strictEqual(L.checkToken({ id: ID, hash: code }, L.SETTINGS, [{ id: ID, sym: 'X', code }]).ok, false, 'an entry that says nothing about tax');
  assert.strictEqual(L.checkToken({ id: ID, hash: code }, L.SETTINGS, list).ok, true);
});

test('an odd tax note never counts as no tax', () => {
  assert.deepStrictEqual(P.untaxed([{ taxBps: '2%' }, { taxBps: {} }, { taxBps: 5 }, { id: 'ok' }, { id: 'zero', taxBps: 0 }]).map(t => t.id), ['ok', 'zero']);
});

test('the owner\'s Create button reads the token again between the review box and the send', () => {
  const c = js.slice(js.indexOf('async function create()'), js.indexOf("document.addEventListener('DOMContentLoaded'"));
  const at = x => { const n = c.indexOf(x); assert.ok(n > 0, x); return n; };
  assert.ok(at('A().review(') < at('await readAll(base, token)'));
  assert.ok(at("if (!now.res.ok || now.blocked || now.state !== 'none') throw") < at('A().send('));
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
  assert.match(js, /blocked: blocked \|\| \(res\.taxed \? /, 'a tax refuses like a blocked token does');
  assert.match(js, /if \(!r\.res\.ok\) throw new Error\('The token no longer passes the check\. Nothing was sent\.'\);/, 'read again right before the deposit');
});
