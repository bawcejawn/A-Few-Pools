// A split swap (e.g. 50 KOIN -> UP over 3 routes, one of them KOIN -> RLE on KoinDX -> UP on A Few Pools) has
// 4 approve + swap pairs. Mainnet receipts show such transactions use 6-8+ KOIN of mana, but every swap was sent with
// the site's default 5 KOIN mana limit, so the node refused it and Kondor's check never cleared (2026-12-05).
// The swap box must ask for a mana limit sized to the transaction, like the rebalance page does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');

function loadSwap() {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/swap.js'), 'utf8'), ctx, { filename: 'swap.js' });
  return ctx.AFPSwapTest;
}
const hop = (venue, from, to) => ({ from, to, pool: { venue } });
const part = (...hops) => ({ route: { hops } });

test('swap-mana-limit: one direct route gets at least the usual 5 KOIN limit, with room over its estimate', () => {
  const S = loadSwap();
  const r = { parts: [part(hop('own', 'KOIN', 'UP'))], fee: null };
  // a 2-op swap of a KoinCity token like RLE used ~5.7 KOIN on mainnet, more than the old 5 KOIN limit
  assert.ok(S.swapRcMax(r) >= 8e8 && S.swapRcMax(r) >= 2 * S.swapMana(r) * 1e8 - 1);
});

test('swap-mana-limit: the 3-route split Carl tried asks for more than 5 KOIN of mana', () => {
  const S = loadSwap();
  const r = { parts: [part(hop('koindx', 'KOIN', 'UP')), part(hop('own', 'KOIN', 'UP')), part(hop('koindx', 'KOIN', 'RLE'), hop('own', 'RLE', 'UP'))], fee: null };
  assert.ok(S.swapMana(r) >= 8, 'four approve + swap pairs need about 8 KOIN or more');
  assert.ok(S.swapRcMax(r) >= 2 * 8e8, 'the limit leaves room (twice the estimate)');
  assert.ok(S.swapRcMax(r) <= 30e8, 'never above the 30 KOIN the send() allows');
});

test('swap-mana-limit: consecutive KoinDX hops are one swap call (one pair), not two', () => {
  const S = loadSwap();
  const one = { parts: [part(hop('koindx', 'KOIN', 'RLE'), hop('koindx', 'RLE', 'UP'))] };
  const two = { parts: [part(hop('koindx', 'KOIN', 'RLE'), hop('own', 'RLE', 'UP'))] };
  assert.ok(S.swapMana(two) > S.swapMana(one));
});

test('swap-mana-limit: the swap box passes the limit to send() and shows the mana in the review', () => {
  const s = fs.readFileSync(path.join(ROOT, 'js/swap.js'), 'utf8');
  assert.match(s, /await A\(\)\.send\(ops, `Swap [^\n]*\{ rcMax: swapRcMax\(r\), manaNeed: swapMana\(r\) \}\)/);
  assert.match(s, /rows\.push\(\['Mana used'/);
});

// Every send on the Pools page (pools.js send: swaps, liquidity, dust, rebalance, Baskets, votes...) sizes its mana
// limit to the transaction. Carl (2026-12-05): no send may be held up by a site-side mana cap when the wallet has the
// mana. But KOIN the transaction moves can't also be held as its mana, so the limit stays below the KOIN left behind
// (a KOIN Max keeps MANA_KEEP = 5), and it is never lower than the old flat min(mana, 5 KOIN).
function limits() {
  const src = fs.readFileSync(path.join(ROOT, 'js/pools.js'), 'utf8');
  const cap = src.match(/const rcCap = \(rc, nOps, rcMax\) => [^\n]+/), lim = src.match(/const manaLimit = \(rc, ops, rcMax\) => \{[\s\S]*?\n  \};/);
  assert.ok(cap && lim, 'pools.js defines rcCap and manaLimit');
  const ctx = { KOIN_OUT: new Map() };
  vm.runInNewContext(cap[0].replace('const ', 'var ') + '\n' + lim[0].replace('const ', 'var '), ctx);
  return ctx;
}
const K = 1e8;
test('swap-mana-limit: pools.js send() never caps mana below what the transaction needs', () => {
  const { rcCap } = limits(), lots = 5600 * K;
  assert.ok(rcCap(lots, 1) >= 8 * K, 'a one-operation send gets at least 8 KOIN');
  assert.ok(rcCap(lots, 8) >= 16 * K, 'an 8-operation split swap (~7-12 KOIN) gets room');
  assert.strictEqual(rcCap(lots, 40), 30 * K, 'never more than 30 KOIN');
  assert.strictEqual(rcCap(lots, 2, 20 * K), 20 * K, "a caller's own rcMax raises it");
  assert.strictEqual(rcCap(lots, 2, 90 * K), 30 * K, "a caller's rcMax is capped at 30 KOIN too");
  assert.strictEqual(rcCap(3 * K, 8), 3 * K, 'never more than the wallet has');
});
test('swap-mana-limit: the limit leaves the KOIN the transaction moves free, and is never below the old 5 KOIN rule', () => {
  const ctx = limits(), ops = Array.from({ length: 8 }, () => ({}));
  // Carl's split: 50 KOIN out of a wallet with 5,600 mana: plenty left, the full sized limit
  ctx.KOIN_OUT.set(ops[0], 20n * 100000000n); ctx.KOIN_OUT.set(ops[2], 15n * 100000000n); ctx.KOIN_OUT.set(ops[4], 15n * 100000000n);
  assert.strictEqual(ctx.manaLimit(5600 * K, ops), ctx.rcCap(5600 * K, 8));
  // a KOIN Max: 100 mana, 95 KOIN out (MANA_KEEP 5): the limit is the 5 left, as before (not 8+, which would fail the transfer)
  const max = [{}, {}]; ctx.KOIN_OUT.set(max[0], 95n * 100000000n);
  assert.strictEqual(ctx.manaLimit(100 * K, max), 5 * K);
  // 12 KOIN left after the swap: the limit fits in it
  const mid = [{}, {}]; ctx.KOIN_OUT.set(mid[0], 88n * 100000000n);
  assert.strictEqual(ctx.manaLimit(100 * K, mid), 8 * K);
  // nothing in KOIN moves (a vote, a vETH swap): the full sized limit
  assert.strictEqual(ctx.manaLimit(100 * K, [{}]), 8 * K);
  // never below the old rule, even when the KOIN moved leaves less than 5
  const all = [{}]; ctx.KOIN_OUT.set(all[0], 99n * 100000000n);
  assert.strictEqual(ctx.manaLimit(100 * K, all), 5 * K);
  // a caller's rcMax keeps its old floor: KOIN received mid-route (vETH -> KOIN -> UP) and approved again counts as
  // moved, but a swap that asked for 9 KOIN with 20 KOIN of mana still gets 9, as before this change
  const mid2 = [{}, {}, {}, {}]; ctx.KOIN_OUT.set(mid2[2], 500n * 100000000n);
  assert.strictEqual(ctx.manaLimit(20 * K, mid2, 9 * K), 9 * K);
  assert.strictEqual(ctx.manaLimit(6 * K, mid2, 9 * K), 6 * K, 'and never above the wallet');
});
test('swap-mana-limit: pools.js tracks KOIN the wallet approves or transfers, and send() uses manaLimit', () => {
  const p = fs.readFileSync(path.join(ROOT, 'js/pools.js'), 'utf8');
  assert.match(p, /rc_limit: String\(manaLimit\(rc, ops, opts\.rcMax\)\)/);
  assert.match(p, /\(fn === 'approve' \|\| fn === 'transfer'\) && W\.address && \(args\.owner \|\| args\.from\) === W\.address && contract\.getId\(\) === T\.KOIN\.id\) KOIN_OUT\.set\(operation, BigInt\(args\.value \|\| 0\)\)/);
  assert.ok(!/rc_limit: String\(Math\.min\(rc, /.test(p), 'the old flat cap is no longer the limit itself (only its floor)');
});
