// AB-003: a swap between two tokens is never routed THROUGH an unlisted token (its code would run inside the
// user's signed transaction). An unlisted token can only be the pay or get token the user picked themselves.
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
const pool = (id, a, b) => ({ venue: 'koindx', id, t: [a, b], r: [1000n, 1000n], fee: 25, usd: 1000 });

test('swap-unlisted-hop: listed -> listed never routes through an unlisted token', () => {
  const S = loadSwap();
  for (const id of ['KOIN', 'USDT']) S.addTok({ id, sym: id, listed: true });
  S.addTok({ id: 'SCAM', sym: 'USDT', listed: false }); // an unlisted token can call itself anything
  S.setPools([pool('p1', 'KOIN', 'SCAM'), pool('p2', 'SCAM', 'USDT'), pool('p3', 'KOIN', 'USDT')]);
  const routes = S.paths('KOIN', 'USDT');
  assert.ok(routes.length >= 1, 'the honest direct route is still found');
  const via = routes.filter(r => r.hops.some(h => h.to === 'SCAM' || h.from === 'SCAM'));
  assert.strictEqual(via.length, 0, 'no route goes through the unlisted SCAM token');
});

test('swap-unlisted-hop: an unlisted token the user picked as the end token is still reachable (with a warning)', () => {
  const S = loadSwap();
  S.addTok({ id: 'KOIN', sym: 'KOIN', listed: true }); S.addTok({ id: 'NEW', sym: 'NEW', listed: false });
  S.setPools([pool('p1', 'KOIN', 'NEW')]);
  assert.strictEqual(S.paths('KOIN', 'NEW').length, 1);
});

test('swap-unlisted-hop: the unlisted-token warning shows each token\'s full address, not just its symbol', () => {
  const s = fs.readFileSync(path.join(ROOT, 'js/swap.js'), 'utf8');
  assert.ok(s.includes('unlisted.map(id => `${tok(id).sym} (${id})`)'), 'warning must include the address');
});
