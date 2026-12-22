// Red team 2026-12-22: names that look like a listed token but passed the copycat check.
// 1. digits read as letters (5 = S, 3 = E, 8 = B, 7 = T, 4 = A) and characters nobody can see (js/token-safety.js);
// 2. a pasted token's symbol lost its odd characters before the check saw it, so the look-alike was already gone
//    (js/pools.js lookupToken now also gives the raw symbol, js/swap.js checks both).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('../../js/token-safety.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const T = ['KOIN', 'VHP', 'vETH', 'vUSDT', 'vUSDC', 'UP', 'RLE', 'KOINDX', 'BUN', 'FLOUR', 'DRUGS', 'MK'].map((sym, i) => ({ sym, id: '1Real' + i }));
const FAKE = '1NHcY1gpZAA7JL4mUsk8tVAhwCHAFQaiKB';
const why = (sym, x = {}) => S.blockReason({ sym, id: FAKE, official: false, listed: false, ...x }, T);

test('a digit that reads as a letter does not hide a copy', () => {
  for (const [sym, real] of Object.entries({ vU5DC: 'vUSDC', vU5DT: 'vUSDT', VU5D7: 'vUSDT', vE7H: 'vETH', v3TH: 'vETH', RL3: 'RLE', '8UN': 'BUN', DRUG5: 'DRUGS', 'vＵ５ＤＣ': 'vUSDC' })) {
    assert.match(String(why(sym)), new RegExp(`not the real ${real}`), sym);
  }
});

test('a character nobody can see never hides a copy, and is refused in any unlisted symbol', () => {
  for (const c of ['\u3164', '\u2800', '\uFFA0', '\u115F', '\u1160', '\u200B', '\u2060', '\u00AD', '\u202E', '\u{E0041}']) {
    for (const sym of ['K' + c + 'OIN', c + 'KOIN', 'KOIN' + c]) assert.match(String(why(sym)), /not the real KOIN/, JSON.stringify(sym));
    assert.match(String(why('MO' + c + 'ON')), /nobody can see/, c.codePointAt(0).toString(16));
  }
  assert.strictEqual(S.lookQ('K\u3164OIN'), 'koin');
  assert.strictEqual(why('MO\u3164ON', { listed: true }), null, 'a listed token is not judged by its name');
});

test('honest names stay usable', () => {
  for (const sym of ['MOON', 'KOINX', 'USDT', 'v2.TOKEN', 'X-1', 'UP5', 'MK2', 'ROCK9', 'CAT\u2764\uFE0F', '\u{1F468}\u200D\u{1F33E}FARM', 'ДОГ', '代币', '']) assert.strictEqual(why(sym), null, sym);
  for (const t of T) assert.strictEqual(S.blockReason({ sym: t.sym, id: t.id }, T), null, t.sym);
});

// the real lookupToken (js/pools.js) on a token contract that answers `symbol`
function lookup(symbol) {
  const s = src('js/pools.js'), from = s.indexOf('  async function lookupToken(id) {'), to = s.indexOf('\n  }\n', from) + 4;
  const Contract = function () { this.functions = { symbol: async () => ({ result: { value: symbol } }), decimals: async () => ({ result: { value: 8 } }), name: async () => ({ result: { value: 'n' } }) }; };
  return vm.runInNewContext(`(() => { const byId = () => null, TOKEN_CACHE = {}, utils = {}, provider = {}, short = x => x; ${s.slice(from, to)}; return lookupToken; })()`, { Contract });
}
function engine(symbol, stored = '[]') {
  const saved = {};
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: k => (k === 'afp-custom-tokens' ? stored : null), setItem: (k, v) => { saved[k] = v; } },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => ({ json: async () => ({ tokens: [] }) }) };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: T[0].id }] };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.OFFICIAL_TOKENS = { koinos: T, isOfficial: (net, id) => T.some(t => t.id === id) };
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true, provider: {}, lookupToken: lookup(symbol) };
  vm.runInContext(src('js/swap.js'), ctx);
  return { E: ctx.AFPSwapEngine, S: ctx.AFPSwapTest, saved };
}
// what the page used to see: KON, KIN, KOIN, TOKEN
const HIDDEN = { 'KO\u23D0N': 'KOIN', 'K\u26AAIN': 'KOIN', 'K\u041EIN': 'KOIN', '\u0474\u0415\u0422\u04BB': 'vETH' };

test('a pasted look-alike is refused although its shown name lost the odd character', async () => {
  for (const [sym, real] of Object.entries(HIDDEN)) {
    const { E, saved } = engine(sym);
    await assert.rejects(E.addCustom(FAKE), new RegExp(`was not added[\\s\\S]*not the real ${real}`), sym);
    assert.deepStrictEqual(saved, {}, 'and not remembered');
  }
  const ok = engine('MOON');
  assert.strictEqual((await ok.E.addCustom(FAKE)).sym, 'MOON');
  assert.ok(!('raw' in JSON.parse(ok.saved['afp-custom-tokens'])[0]), 'the raw name is not stored');
});

test('a symbol the page would show as a trusted name is refused too', async () => {
  await assert.rejects(engine('KOIN\u2665\u2665').E.addCustom(FAKE), /not the real KOIN/);
});

test('a look-alike remembered from an earlier visit is caught before anything is built with it', async () => {
  const stored = JSON.stringify([{ id: FAKE, sym: 'KON', name: 'n', dec: 8 }]);
  const hop = { pool: { venue: 'koindx', id: 'p', t: [T[3].id, FAKE], r: [10n ** 12n, 10n ** 12n], fee: 25, usd: 5000 }, from: T[3].id, to: FAKE };
  const r = { parts: [{ amt: 1n, out: 1n, route: { hops: [hop] } }], out: 1n };
  const a = engine('KO\u23D0N', stored); await a.S.loadTokens();
  await assert.rejects(a.E.legOps(r, null), /not the real KOIN/);
  const b = engine('KO\u23D0N', stored); await b.S.loadTokens();
  await assert.rejects(b.E.sureDec(FAKE), /not the real KOIN/);
  const c = engine('KON', stored); await c.S.loadTokens();
  await c.E.sureDec(FAKE);
  assert.strictEqual(c.E.isCustom ? !!c.E.isCustom(FAKE) : true, true, 'an honest one still works');
});
