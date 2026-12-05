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
  // send() honours rcMax above 5 KOIN (capped at 30)
  assert.match(fs.readFileSync(path.join(ROOT, 'js/pools.js'), 'utf8'), /opts\.rcMax > 5e8 \? Math\.min\(opts\.rcMax, 30e8\) : 5e8/);
});
