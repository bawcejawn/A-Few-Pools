// Copycat / known-scam block (idea #29 follow-up, Carl 2026-12-04: "don't let anyone swap through any honey pots or
// known scam tokens"). A token on no list that reads like an official or KoinDX-listed token's symbol, or an address on
// the BLOCKED list, is never offered, never routed (pay, get or middle), never swept and never in a built transaction.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('../../js/token-safety.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const TRUSTED = [{ sym: 'KOIN', id: '1KOIN' }, { sym: 'vUSDT', id: '1USDT' }, { sym: 'VHP', id: '1VHP' }];

test('copycat symbols are blocked, look-alike letters included', () => {
  for (const sym of ['KOIN', 'koin', 'K.O.I.N', 'KOlN', 'K0IN', 'vusdt', 'V-USDT', 'V H P'])
    assert.match(S.blockReason({ sym, id: '1fake', listed: false }, TRUSTED) || '', /not the real/, sym);
  assert.match(S.blockReason({ sym: 'K0IN', id: '1fake' }, TRUSTED), /real one is 1KOIN/);
});

test('real tokens and honest new names are not blocked', () => {
  assert.strictEqual(S.blockReason({ sym: 'KOIN', id: '1KOIN', listed: true }, TRUSTED), null, 'the real one');
  assert.strictEqual(S.blockReason({ sym: 'KOIN', id: '1KOIN', listed: false }, TRUSTED), null, 'same address is never its own copy');
  assert.strictEqual(S.blockReason({ sym: 'KOIN', id: '1other', listed: true }, TRUSTED), null, 'listed tokens are not judged by name');
  assert.strictEqual(S.blockReason({ sym: 'KOIN', id: '1other', official: true }, TRUSTED), null);
  for (const sym of ['MOON', 'KOINX', 'USDT', '', undefined]) assert.strictEqual(S.blockReason({ sym, id: '1new' }, TRUSTED), null, String(sym));
  assert.strictEqual(S.blockReason(null, TRUSTED), null);
});

test('the scam list blocks even listed tokens, and cannot be changed by page scripts', () => {
  assert.ok(Object.isFrozen(S.BLOCKED));
  const code = src('js/token-safety.js').replace('Object.freeze({})', "Object.freeze({ '1scam': 'honeypot: buying works, selling fails.' })");
  const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(code, ctx);
  const X = ctx.window.AFPSafety;
  assert.match(X.blockReason({ sym: 'NICE', id: '1scam', listed: true, official: true }, TRUSTED), /^Blocked: honeypot/);
  assert.strictEqual(X.blockReason({ sym: 'NICE', id: '1fine', listed: false }, TRUSTED), null);
});

test('a blocked token gets a red blocked card', () => {
  const c = S.card({ sym: 'KOIN', id: '1fake', blocked: 'Blocked: copy' }, []);
  assert.strictEqual(c.level, 'blocked');
  assert.match(c.lines[1].text, /will not swap it, route through it or sell it/);
});

function engine() {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.OFFICIAL_TOKENS = { koinos: [{ sym: 'KOIN', id: 'KOIN' }, { sym: 'vUSDT', id: 'USDT' }], isOfficial: (net, id) => id === 'KOIN' || id === 'USDT' };
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true };
  vm.runInContext(src('js/swap.js'), ctx);
  const T = ctx.AFPSwapTest;
  T.addTok({ id: 'KOIN', sym: 'KOIN', dec: 8, listed: true });
  T.addTok({ id: 'USDT', sym: 'vUSDT', dec: 8, listed: true });
  T.addTok({ id: '1fakeKOIN', sym: 'K0IN', dec: 8, listed: false });
  T.addTok({ id: '1moon', sym: 'MOON', dec: 8, listed: false });
  return { ctx, T };
}
const pool = (id, a, b) => ({ venue: 'koindx', id, t: [a, b], r: [10n ** 12n, 10n ** 12n], fee: 25, usd: 5000 });

test('the router never uses a copycat, even where it would be the only path', () => {
  const { ctx, T } = engine();
  T.setPools([pool('p1', 'USDT', '1fakeKOIN'), pool('p2', '1fakeKOIN', '1moon')]);
  assert.strictEqual(T.paths('USDT', '1moon').length, 0, 'no route through the fake KOIN');
  assert.strictEqual(ctx.AFPSwapEngine.allowListed('1fakeKOIN'), false, 'dust sweep never sells it');
  assert.strictEqual(ctx.AFPSwapEngine.allowListed('USDT'), true);
  const h = T.safetyHtml(['1fakeKOIN']);
  assert.match(h, /K0IN is blocked/); assert.match(h, /not the real KOIN/);
  assert.match(T.safetyHtml(['1moon']), /Check MOON before you trade/, 'an honest unlisted token keeps the normal card');
});

test('no transaction is built with a blocked token anywhere in it', async () => {
  const { ctx } = engine();
  const r = { parts: [{ amt: 1n, out: 1n, route: { hops: [{ pool: pool('p1', 'USDT', '1fakeKOIN'), from: 'USDT', to: '1fakeKOIN' }] } }], out: 1n };
  await assert.rejects(ctx.AFPSwapEngine.legOps(r, null), /K0IN \(1fakeKOIN\): Blocked: this is not the real KOIN/);
  await assert.rejects(ctx.AFPSwapEngine.batchOps([{ r, base: null }]), /Blocked/);
});

test('pastes and the picker go through the block', () => {
  const s = src('js/swap.js');
  const paste = s.slice(s.indexOf('if (b.dataset.paste)'), s.indexOf('pick(t.id);', s.indexOf('if (b.dataset.paste)')));
  assert.ok(paste.indexOf('blockFor(t)') > 0 && paste.indexOf('blockFor(t)') < paste.indexOf('addTok('), 'swap box paste checks before adding');
  const add = s.slice(s.indexOf('addCustom: async'), s.indexOf('isCustom:'));
  assert.ok(add.indexOf('blockFor(t)') > 0 && add.indexOf('blockFor(t)') < add.indexOf('addTok('), 'rebalance paste checks before adding');
  const lp = s.slice(s.indexOf('function listPicker'), s.indexOf('async function pick('));
  assert.strictEqual((lp.match(/!blockedWhy\(t\.id\)/g) || []).length, 3, 'all three picker lists hide blocked tokens');
  assert.match(s, /const middleOk = \(id[^)]*\) => [^\n]*!blockedWhy\(id\)/);
  assert.match(s, /async function legOps\([^\n]*\n\s*assertNotBlocked\(r\);/);
});

test('Cyrillic, Greek and full-width look-alike letters are caught', () => {
  for (const sym of ['КОIN', 'kоin', 'ΚΟΙΝ', 'ＫＯＩＮ', 'vUSDТ'])
    assert.match(S.blockReason({ sym, id: '1fake', listed: false }, TRUSTED) || '', /not the real/, sym);
  assert.strictEqual(S.blockReason({ sym: 'ДОГ', id: '1new' }, TRUSTED), null, 'other non-Latin names are not copies');
});

test('if token-safety.js did not load, only listed tokens can be in a transaction (fail closed)', async () => {
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  ctx.OFFICIAL_TOKENS = { koinos: [], isOfficial: () => false };
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true, addAbi() {}, provider: {}, wallet: 'ME', slipBps: () => 50n,
    PERIPHERY: 'PERI', periphery: { id: 'PERI' }, op: async (c, name) => ({ name }) };
  ctx.Contract = function (o) { this.id = o.id; };
  vm.runInContext(src('js/swap.js'), ctx);
  const T = ctx.AFPSwapTest;
  T.addTok({ id: 'A', sym: 'AAA', dec: 8, listed: true }); T.addTok({ id: 'B', sym: 'BBB', dec: 8, listed: true }); T.addTok({ id: '1moon', sym: 'MOON', dec: 8, listed: false });
  const r = (a, b) => ({ parts: [{ amt: 1000n, out: 1n, route: { hops: [{ pool: pool('p', a, b), from: a, to: b }] } }], out: 1n });
  await assert.rejects(ctx.AFPSwapEngine.legOps(r('A', '1moon'), null), /safety check did not load/);
  assert.strictEqual(T.safetyHtml(['A']), '', 'no card script: no card, but no block either for listed tokens');
});
