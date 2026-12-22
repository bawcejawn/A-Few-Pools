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

test('6 reads as G', () => {
  assert.match(String(S.blockReason({ sym: 'E66S', id: FAKE }, [{ sym: 'EGGS', id: '1RealEggs' }])), /not the real EGGS/);
});

test('a character nobody can see never hides a copy, and is refused in any unlisted symbol', () => {
  for (const c of ['\u3164', '\u2800', '\uFFA0', '\u115F', '\u1160', '\u200B', '\u2060', '\u00AD', '\u202E']) {
    for (const sym of ['K' + c + 'OIN', c + 'KOIN', 'KOIN' + c]) assert.match(String(why(sym)), /not the real KOIN/, JSON.stringify(sym));
    assert.match(String(why('MO' + c + 'ON')), /nobody can see/, c.codePointAt(0).toString(16));
  }
  // these three also occur in honest names (Persian words, emoji, flags): only a copy is refused
  for (const c of ['\u200C', '\u200D', '\u{E0041}']) assert.match(String(why('K' + c + 'OIN')), /not the real KOIN/, c.codePointAt(0).toString(16));
  assert.strictEqual(S.lookQ('K\u3164OIN'), 'koin');
  assert.strictEqual(why('MO\u3164ON', { listed: true }), null, 'a listed token is not judged by its name');
});

test('honest names stay usable', () => {
  for (const sym of ['MOON', 'KOINX', 'USDT', 'v2.TOKEN', 'X-1', 'UP5', 'MK2', 'ROCK9', 'CAT\u2764\uFE0F', '\u{1F468}\u200D\u{1F33E}FARM', 'ДОГ', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', '代币', '']) assert.strictEqual(why(sym), null, sym);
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
  return { E: ctx.AFPSwapEngine, S: ctx.AFPSwapTest, saved, ctx };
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

test('padding does not push the copied name out of the check', async () => {
  await assert.rejects(engine(' '.repeat(200) + 'KO\u23D0N').E.addCustom(FAKE), /not the real KOIN/);
});

test('a token the page already knows is read again when it is pasted', async () => {
  const stored = JSON.stringify([{ id: FAKE, sym: 'KON', name: 'n', dec: 8 }]);
  const a = engine('KO\u23D0N', stored); await a.S.loadTokens();
  await assert.rejects(a.E.addCustom(FAKE), /not the real KOIN/);
  const b = engine('MOON', stored.replace('KON', 'MOON')); await b.S.loadTokens();
  assert.strictEqual((await b.E.addCustom(FAKE)).sym, 'MOON');
});

test('a token found in a pool keeps its raw symbol for the check, also from the cache', async () => {
  const s = src('js/pools.js');
  const cut = (a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)) + b.length);
  const ctx = vm.createContext({});
  const P = vm.runInContext(`(() => { const T = {}, CFG = { tokens: [] }, plainAbis = {}, TOKEN_ABI = {}, byId = id => CFG.tokens.find(t => t.id === id);
    ${cut('  const B58 = ', ';\n')} ${cut('  const own = (o, k)', ';\n')}
    ${cut('  function cacheToken(t) {', '\n  }\n')} ${cut('  function addToken(t) {', '\n  }\n')}
    return { T, addToken, cacheToken }; })()`, ctx);
  const raw = 'KO\u23D0N', found = { id: FAKE, sym: 'KON', dec: 8, name: 'n', raw };
  assert.strictEqual(P.addToken(found).raw, raw);
  assert.strictEqual(P.cacheToken(found).raw, raw);
  assert.ok(!('raw' in P.cacheToken({ ...found, raw: { a: 1 } })), 'only text is taken from the cache');
  // and the swap box judges it by that symbol
  const { E, S: Sw, ctx: page } = engine(raw);
  page.AFP.T = { KOIN: { id: T[0].id, sym: 'KOIN', dec: 8 }, KON: P.T.KON }; page.AFP.siteIds = () => new Set([T[0].id]);
  await Sw.loadTokens();
  assert.strictEqual(E.allowListed(FAKE), false);
  await assert.rejects(E.sureDec(FAKE), /not the real KOIN/, 'Rebalance reads every target with this, before it plans');
  await E.sureDec(T[0].id);
  await assert.rejects(E.addCustom(FAKE), /not the real KOIN/);
});

// Rebalance sends several transactions: every target must be read before the first one is planned or signed
test('Rebalance reads the start token and every target before it plans anything', async () => {
  const s = src('js/rebalance.js'), go = s.slice(s.indexOf('  async function go() {'), s.indexOf('// fresh prices right before the review'));
  const run = async bad => {
    const read = [], planned = [];
    const E = () => ({ sureDec: async id => { read.push(id); if (id === bad) throw new Error('not the real KOIN'); }, balance: async () => null });
    const A = () => ({ ensureConnected: async () => true, toRaw: () => { planned.push(1); return 1n; } });
    const f = vm.runInNewContext(`(() => { const FROM = 'S', ROWS = [{ to: 'A' }, { to: 'S' }, { to: 'B' }], problems = () => '', $ = () => ({ value: '1' }), dec = () => 8, tok = () => ({}), fmtAmt = String; ${go} } return go; })()`, { A, E });
    let err = null; try { await f(); } catch (e) { err = e; }
    return { read, planned, err };
  };
  const ok = await run(null);
  assert.ifError(ok.err); assert.deepStrictEqual(ok.read, ['S', 'A', 'B']);
  const bad = await run('B');
  assert.match(String(bad.err), /not the real KOIN/); assert.strictEqual(bad.planned.length, 0, 'nothing planned');
});

test('a token known only from KoinDX pool data is read from the chain when it is pasted', async () => {
  const { E, S: Sw } = engine('KO\u23D0N');
  Sw.addTok({ id: FAKE, sym: 'KON', name: 'n', dec: 8 });
  await assert.rejects(E.addCustom(FAKE), /not the real KOIN/);
});
