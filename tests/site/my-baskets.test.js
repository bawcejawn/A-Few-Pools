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

// (arrays made inside the test sandbox are compared as JSON)
const same = (a, b, m) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m);
// Views (Carl 2026-12-09): All together, By Basket (every purchase of a Basket inside it), Each purchase; Combine and Split.
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
const named = (name, at, from = KOIN) => { const b = M.make({ name, from, fromSym: from === KOIN ? 'KOIN' : 'VHP', fromDec: 8, koinPerFrom: 1, koinUsd: 0.05, legs: [
  { to: UP, sym: 'UP', dec: 8, spent: String(10n * E8), before: '0', after: String(20n * E8) },
] }, at); return b; };

test('By Basket: buying the same Basket twice shows as one Basket with two purchases, newest first', () => {
  const list = [named('AltKoins', 1), named('Stable', 2), named('AltKoins', 3)];
  const gs = M.groups(list);
  same(gs.map(x => [x.key, x.items.length]), [['AltKoins', 2], ['Stable', 1]]);
  assert.strictEqual(gs[0].items[0].at, 3, 'newest purchase first');
  assert.strictEqual(gs[0].combined, false);
});

test('adding purchases up: the same token is one row, gain over all of them, sales included', () => {
  const a = named('A', 1), b = named('B', 2); // 10 KOIN -> 20 UP each (0.5 KOIN per UP)
  b.legs[0].held = String(10n * E8); b.legs[0].soldFrom = 5; b.legs[0].soldKoin = 5; // sold 10 UP for 5 KOIN
  const c = M.combine([a, b], prices({ [UP]: 1 }), 'paid');
  assert.strictEqual(c.rows.length, 1);
  assert.strictEqual(c.rows[0].held, 30);
  assert.strictEqual(c.cost, 20); assert.strictEqual(c.worth, 30); assert.strictEqual(c.sold, 5);
  assert.ok(Math.abs(c.gain - 0.75) < 1e-9, '(30 + 5) / 20 - 1');
  assert.strictEqual(c.unit.sym, 'KOIN');
  // a missing price: no made-up total
  assert.strictEqual(M.combine([a, b], prices({}), 'paid').gain, null);
});

test('purchases paid with different tokens are added up in KOIN, never mixing units', () => {
  const a = named('A', 1), v = named('V', 2, VHP); v.koinPerFrom = 2; // paid 10 VHP worth 20 KOIN
  const c = M.combine([a, v], prices({ [UP]: 1, [VHP]: 2 }), 'paid');
  assert.strictEqual(c.unit.base, 'koin');
  assert.strictEqual(c.cost, 30, '10 KOIN + 10 VHP x 2');
  assert.strictEqual(c.worth, 40, '40 UP at 1 KOIN');
  const u = M.combine([a, v], prices({ [UP]: 1, [VHP]: 2 }), 'usd');
  assert.strictEqual(u.unit.base, 'usd'); assert.ok(Math.abs(u.cost - 1.5) < 1e-9);
});

test('Combine shows chosen Baskets under one name; Split puts them back; nothing else changes', () => {
  const list = [named('AltKoins', 1), named('Stable', 2), named('AltKoins', 3), named('Other', 4)];
  const merged = M.setGroup(list, ['AltKoins', 'Stable'], '  My long-term  ');
  const gs = M.groups(merged);
  same(gs.map(x => [x.key, x.items.length]), [['Other', 1], ['My long-term', 3]]);
  assert.strictEqual(gs[1].combined, true);
  same(merged.map(b => b.legs), list.map(b => b.legs), 'tokens and amounts untouched');
  assert.strictEqual(M.setGroup(list, ['AltKoins'], '   '), list, 'no name: nothing changes');
  // saved and read back (the name is kept, trimmed and capped)
  const back = M.clean(JSON.parse(JSON.stringify(merged)));
  assert.strictEqual(back[0].group, 'My long-term');
  assert.strictEqual(M.clean([{ ...merged[0], group: 'x'.repeat(80) }])[0].group.length, 40);
  assert.strictEqual(M.clean([{ ...merged[0], group: 5 }])[0].group, '');
  const undone = M.split(merged, 'My long-term');
  same(M.groups(undone).map(x => x.key), ['Other', 'AltKoins', 'Stable'], 'newest purchase first');
});

test('Hide on a Basket hides all its purchases; pressing again shows them all', () => {
  const list = [named('A', 1), named('A', 2), named('B', 3)];
  const h = M.setGroupHidden(list, 'A');
  same(h.map(b => b.hidden), [true, true, undefined]);
  assert.strictEqual(M.groups(h).find(x => x.key === 'A').hidden, true);
  same(M.setGroupHidden(h, 'A').map(b => b.hidden), [false, false, undefined]);
});

test('the Baskets page has the three views and the Combine controls', () => {
  const html = src('index.html');
  for (const id of ['myBkView', 'myBkCombine', 'myBkPickBar', 'myBkPickName', 'myBkPickGo', 'myBkPickCancel']) assert.ok(html.includes(`id="${id}"`), id);
  for (const v of ['all', 'basket', 'each']) assert.ok(html.includes(`data-view="${v}"`), v);
});

test('Combine refuses a name already used by a Basket that was not picked', () => {
  const list = [named('A', 1), named('B', 2), named('C', 3)];
  assert.strictEqual(M.nameTaken(list, ['A', 'B'], 'C'), true);
  assert.strictEqual(M.setGroup(list, ['A', 'B'], 'C'), list, 'refused: C would be pulled in');
  assert.strictEqual(M.nameTaken(list, ['A', 'B'], 'A'), false, 'reusing a picked name is fine');
  same(M.groups(M.setGroup(list, ['A', 'B'], 'A')).map(x => [x.key, x.items.length]), [['C', 1], ['A', 2]]);
});

test('buying a Basket you combined again adds the new purchase to the combined one', () => {
  const old = M.setGroup([named('AltKoins', 1), named('Stable', 2)], ['AltKoins', 'Stable'], 'Mine');
  assert.strictEqual(M.inheritGroup(old, named('AltKoins', 5)).group, 'Mine');
  assert.strictEqual(M.inheritGroup(old, named('Other', 5)).group, undefined);
});

test('in KOIN, a sale counts at the KOIN it was sold for', () => {
  const b = named('A', 1); b.legs[0].held = '0'; b.legs[0].soldKoin = 12; b.legs[0].soldFrom = 99; b.legs[0].soldUsd = 0.6;
  const s = M.summary(b, prices({ [UP]: 1 }), 'koin');
  assert.strictEqual(s.sold, 12); assert.strictEqual(s.cost, 10); assert.ok(Math.abs(s.gain - 0.2) < 1e-9);
});
