// My Baskets (Carl 2026-12-05): a bought Basket is tracked in this browser as a basket of its tokens, with the gain on
// each token and on the whole Basket (in the token you paid with or in US dollars); selling a token takes it out of
// every Basket that holds it, in proportion. The rest of the wallet shows as one more basket (top 10 holdings).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const ctx = { BigInt, Math, JSON, Number, String, Date }; ctx.globalThis = ctx;
vm.createContext(ctx); vm.runInContext(src('js/my-baskets.js'), ctx);
const M = ctx.AFPMyBaskets;
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const E8 = 100000000n;
// prices: KOIN per token; KOIN = $0.05
const prices = (k = {}) => ({ koin: id => (id === KOIN ? 1 : k[id] || 0), usd: () => 0.05 });

// 100 KOIN in: 40 kept as KOIN, 60 into UP at 0.5 KOIN each -> 120 UP
const buy = () => M.make({ name: 'AltKoins', from: KOIN, fromSym: 'KOIN', fromDec: 8, koinPerFrom: 1, koinUsd: 0.05, legs: [
  { to: KOIN, sym: 'KOIN', dec: 8, spent: String(40n * E8), before: '0', after: '0' },
  { to: UP, sym: 'UP', dec: 8, spent: String(60n * E8), before: String(5n * E8), after: String(125n * E8) },
] }, 1800000000000);

test('a buy records what really arrived (balance after minus before) and what was spent on each token', () => {
  const b = buy();
  assert.strictEqual(b.name, 'AltKoins');
  assert.strictEqual(b.legs[0].got, String(40n * E8), 'the kept KOIN counts as itself');
  assert.strictEqual(b.legs[1].got, String(120n * E8), 'UP: 125 after - 5 before');
  assert.strictEqual(b.legs[1].held, b.legs[1].got);
  assert.strictEqual(M.make({ from: KOIN, fromDec: 8, legs: [{ to: UP, dec: 8, spent: '1', before: '5', after: '5' }] }), null, 'nothing arrived: nothing recorded');
});

test('gain on each token and the whole Basket, in the token paid with and in US dollars', () => {
  const b = buy();
  // UP doubled to 1 KOIN: 120 UP = 120 KOIN for 60 spent; Basket 160 for 100
  const s = M.summary(b, prices({ [UP]: 1 }), 'paid');
  assert.strictEqual(s.cost, 100); assert.strictEqual(s.worth, 160);
  assert.ok(Math.abs(s.gain - 0.6) < 1e-9);
  assert.ok(Math.abs(s.rows[1].gain - 1) < 1e-9, 'UP +100%');
  assert.strictEqual(s.rows[0].gain, 0, 'KOIN kept as KOIN: 0% in KOIN');
  // in dollars, with KOIN still $0.05: same +60%; if KOIN were $0.10 now, the dollar gain would be bigger
  const u = M.summary(b, { koin: prices({ [UP]: 1 }).koin, usd: () => 0.1 }, 'usd');
  assert.ok(Math.abs(u.cost - 5) < 1e-9); assert.ok(Math.abs(u.worth - 16) < 1e-9); assert.ok(Math.abs(u.gain - 2.2) < 1e-9);
  // a token with no price: no made-up number
  assert.strictEqual(M.summary(b, prices({}), 'paid').gain, null);
});

test('selling a token takes it out of every Basket holding it, in proportion, and its value then still counts', () => {
  const a = buy(), b = buy();
  b.legs[1].held = String(60n * E8); // the second Basket holds 60 UP, the first 120: 180 tracked
  const list = [a, b];
  // the wallet now has 90 UP: 90 sold, at 1 KOIN each -> 60 from the first Basket, 30 from the second
  assert.strictEqual(M.applySales(list, { [UP]: 90n * E8, [KOIN]: null }, prices({ [UP]: 1 })), true);
  assert.strictEqual(a.legs[1].held, String(60n * E8)); assert.strictEqual(b.legs[1].held, String(30n * E8));
  assert.ok(Math.abs(a.legs[1].soldKoin - 60) < 1e-9); assert.ok(Math.abs(a.legs[1].soldFrom - 60) < 1e-9); assert.ok(Math.abs(a.legs[1].soldUsd - 3) < 1e-9);
  // the gain is unchanged by selling at today's price: 60 held + 60 sold = 120 for 60 spent
  assert.ok(Math.abs(M.summary(a, prices({ [UP]: 1 }), 'paid').rows[1].gain - 1) < 1e-9);
  // more in the wallet than in the Baskets (bought elsewhere): the Baskets don't grow; an unknown balance changes nothing
  assert.strictEqual(M.applySales(list, { [UP]: 500n * E8 }, prices({ [UP]: 1 })), false);
  assert.strictEqual(M.applySales(list, { [UP]: null }, prices({ [UP]: 1 })), false);
  // everything sold: held goes to 0, never below
  M.applySales(list, { [UP]: 0n }, prices({ [UP]: 2 }));
  assert.strictEqual(a.legs[1].held, '0'); assert.strictEqual(b.legs[1].held, '0');
});

test('sold out: the Basket stays as a closed record of its buy and sells, with the realized gain or loss', () => {
  const b = buy();
  // UP sold at 0.25 KOIN (half the buy price), the 40 KOIN moved away too
  assert.strictEqual(M.applySales([b], { [UP]: 0n, [KOIN]: 0n }, prices({ [UP]: 0.25 }), 1800000500000), true);
  assert.strictEqual(b.closedAt, 1800000500000);
  const s = M.summary(b, prices({ [UP]: 9 }), 'paid');
  assert.strictEqual(s.worth, 0, 'nothing left: later price moves do not change it');
  assert.ok(Math.abs(s.sold - 70) < 1e-9, '120 UP x 0.25 + 40 KOIN');
  assert.ok(Math.abs(s.gain + 0.3) < 1e-9, 'sold for 70 after paying 100: -30%');
  // a Basket with something left is not closed
  const open = buy(); M.applySales([open], { [UP]: 0n, [KOIN]: null }, prices({ [UP]: 1 }));
  assert.strictEqual(open.closedAt, undefined);
});

test('hide (archive): a hidden Basket stays hidden after saving, and can be shown again', () => {
  const a = buy(), b = buy();
  const list = M.setHidden([a, b], a.id);
  assert.strictEqual(list[0].hidden, true); assert.ok(!list[1].hidden);
  const saved = M.clean(JSON.parse(JSON.stringify(list)));
  assert.strictEqual(saved[0].hidden, true, 'kept through saving');
  assert.strictEqual(M.setHidden(saved, a.id)[0].hidden, false, 'shown again');
  assert.match(src('index.html'), /id="myBkShowHidden" hidden>Show hidden Baskets<\/button>/);
});

test('your wallet: up to 10 biggest holdings by value, not counting what your Baskets hold', () => {
  const b = buy();
  const bal = { [UP]: 220n * E8, [KOIN]: 1000n * E8, [VHP]: 0n };
  for (let i = 0; i < 12; i++) bal['1Tok' + 'x'.repeat(28) + i] = 1n * E8;
  const meta = id => ({ sym: id === UP ? 'UP' : id === KOIN ? 'KOIN' : id.slice(-3), dec: 8 });
  const pf = M.portfolio([b], bal, meta, prices({ [UP]: 1, ...Object.fromEntries(Object.keys(bal).filter(k => k.startsWith('1Tok')).map(k => [k, 0.01])) }));
  assert.strictEqual(pf.rows.length, 10);
  assert.strictEqual(pf.rows[0].sym, 'KOIN'); assert.strictEqual(pf.rows[0].held, 1000 - 40, 'the Basket\'s 40 KOIN are not counted twice');
  assert.strictEqual(pf.rows[1].held, 100, '220 UP minus the 120 in the Basket');
  assert.ok(Math.abs(pf.mix.reduce((s, r) => s + +r.pct, 0) - 100) < 1e-9, 'the mix adds up to 100%');
  assert.strictEqual(M.portfolio([], {}, meta, prices()), null);
});

test('saved records are checked: odd entries are dropped, names are cut to 40 letters', () => {
  const good = buy(); good.name = 'x'.repeat(60);
  const out = M.clean([good, { id: 'b', name: 'n', from: 'nope' }, null, { ...buy(), legs: [{ to: UP, sym: 'UP', dec: 8, spent: '1', got: '1', held: '-5' }] }]);
  assert.strictEqual(out.length, 1); assert.strictEqual(out[0].name.length, 40);
});

test('prices come from the deepest KOIN pool (KoinDX or A Few Pools)', () => {
  const A = { KDX_RAW: [
    { token0: { id: KOIN }, token1: { id: UP }, reserve0: '100', reserve1: '200' },
    { token0: { id: UP }, token1: { id: KOIN }, reserve0: '1000', reserve1: '1000' },
  ], T: {}, pools: [] };
  assert.strictEqual(M.koinPrice(UP, A), 1, 'the deeper pool wins');
  assert.strictEqual(M.koinPrice(KOIN, A), 1); assert.strictEqual(M.koinPrice(VHP, A), 0);
});

test('the page: My Baskets panel on the Baskets page, recorded by Rebalance without ever stopping a trade', () => {
  const idx = src('index.html');
  assert.match(idx, /<div class="panel myBk" id="myBk" hidden>/);
  assert.ok(idx.indexOf('js/my-baskets.js?v=') > 0 && idx.indexOf('js/my-baskets.js?v=') < idx.indexOf('js/rebalance.js?v='));
  const rb = src('js/rebalance.js');
  assert.match(rb, /trackEnd\(from, amt, legs, sentLegs, before\); \/\/ not awaited/);
  assert.match(rb, /catch \(e\) \{ console\.warn\('my baskets', e\); \}/);
  const my = src('js/my-baskets.js');
  assert.doesNotMatch(my, /\.send\(|\.op\(|signTransaction|transfer/, 'read-only: it never builds or sends a transaction');
  assert.doesNotMatch(my.replace(/^\s*\/\/.*$/gm, ''), /\bAPR\b|APY|shares?\b(?! of)/i);
});
