// Create a pool (Owner page): official tokens with no pool here yet (KOINDX) are picked by name (Carl, 2026-12-30). The
// owner wallet opens the pool; the liquidity wallet and everyone else can then add, and swaps use it, with no list to edit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const src = read('js/pools.js');
const L = require('../../js/launch-rules.js');
const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', KDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg';
const grab = (a, b) => { const i = src.indexOf(a); assert.ok(i > 0, a); return src.slice(i, src.indexOf(b, i) + b.length); };

// runs the real doCreate with a fake chain and wallet; returns the operations it would send
async function create() {
  const sent = [], looked = [];
  const el = { cA: 'KOIN', cB: KDX, cFee: '300', cAmtA: '1', cAmtB: '14' };
  const env = {
    $: id => (el[id] = typeof el[id] === 'object' ? el[id] : { value: el[id] || '' }),
    T: { KOIN: { sym: 'KOIN', id: KOIN, dec: 8 } }, W: { address: OWNER }, CONTRACT: 'POOL', TOKEN_ABI: {}, plainAbis: {}, provider: {},
    window: { AFPLaunch: L, POOLS_CONFIG: { tokens: [{ id: KOIN }] } },
    isAddr: x => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(x || ''),
    lookupToken: async id => { looked.push(id); return { id, sym: 'KOINDX', raw: 'KOINDX', name: 'Koindx Token', dec: 8 }; },
    blocked: () => false, copycat: () => null, esc: x => x, fmt: n => String(n), short: x => x,
    toRaw: (v, d) => (v ? BigInt(Math.round(Number(v) * 10 ** d)) : 0n), fromRaw: (r, d) => Number(r) / 10 ** d,
    pool: { functions: { get_pool: async () => ({ result: {} }) } }, Contract: class { constructor(o) { this.id = o.id; } },
    upgradeCheck: async () => {}, loadChainKoin: async () => {}, chainRatio: () => 14, priceGapPct: () => 0,
    review: async () => true, op: async (c, name, args) => ({ name, args }), send: async ops => { sent.push(ops); },
    afterCreate: () => {}, loadMarket: async () => {}, refresh: async () => {},
  };
  const code = `let NEW_TOKENS = [];
    const isqrt = n => { let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
    ${src.match(/const firstShares = [^\n]+/)[0]} ${grab('async function doCreate()', '\n  }\n')} return doCreate;`;
  await new Function(...Object.keys(env), code)(...Object.values(env))();
  return { ops: sent[0], looked };
}

// the page's own rules for launch pools, with a given wallet connected
function page(who) {
  global.window = global.window || {}; require('../../js/official-tokens.js');
  const parts = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/, /const ownerOpened = [^\n]+/, /const isDust = p => \{[\s\S]*?\n  \};/, /const guardedLaunch = [^\n]+/, /function launchGuard\(p, first\) \{[\s\S]*?\n  \}/].map(r => src.match(r)[0]);
  return new Function('window', 'T', 'W', 'OWNER', `const notLocked = p => isLaunchPair(p);
    ${parts.join('\n')} return { guarded: guardedLaunch, launchGuard };`)({ AFPLaunch: L, OFFICIAL_TOKENS: window.OFFICIAL_TOKENS, POOLS_CONFIG: { tokens: [{ id: KOIN }] } }, { KOIN: { id: KOIN, dec: 8 }, KOINDX: { id: KDX, dec: 8 } }, { address: who }, OWNER);
}
test('KOINDX picked by name: its official address is read from the chain, and pool and deposit go in one transaction', async () => {
  const { ops, looked } = await create();
  assert.deepStrictEqual(looked, [KDX]);
  assert.deepStrictEqual(ops.map(o => o.name), ['create_pool', 'approve', 'approve', 'add_liquidity']);
  assert.deepStrictEqual([ops[0].args.token_a, ops[0].args.token_b, ops[3].args.token_b, ops[3].args.from], [KOIN, KDX, KDX, OWNER]);
});
test('a KOINDX pool needs no list: it is open to deposits and swaps however small it is', () => {
  const { guarded, launchGuard } = page('1BvsYEMFwWuRy6YrKSGP1HPGngQY3ig134');
  const p = { A: 'KOIN', B: 'KOINDX', ra: 100000000n, rb: 1400000000n, total: 370000000n };
  assert.strictEqual(guarded(p), false);
  assert.doesNotThrow(() => launchGuard({ ...p, ra: 0n, rb: 0n, total: 0n }, true));
});
test('the pickers list official tokens that have no pool here by their official address', () => {
  global.window = global.window || {}; require('../../js/official-tokens.js');
  const line = src.match(/const officialNew = [^\n]+/)[0];
  const list = have => new Function('window', 'byId', line + ' return officialNew();')(window, id => (have.includes(id) ? {} : undefined));
  assert.ok(list([KOIN]).some(t => t.sym === 'KOINDX' && t.id === KDX));
  assert.ok(!list([KOIN, KDX]).some(t => t.id === KDX), 'once it has a pool it is listed by symbol');
  assert.match(src, /\$\('cA'\)\.innerHTML = opt\(syms, ca\) \+ more\(ca\) \+ other\(ca\);/);
});
test('switching tokens never leaves the amount filled in for the token before; a typed amount stays', () => {
  const el = { cPx: {}, cAmtA: { value: '100' }, cAmtB: { value: '' } }; let px = 0.000006;
  const code = src.slice(src.indexOf("let cAuto = '';"), src.indexOf('// an official token with no pool here yet has no price'));
  const cFill = new Function('$', 'cPrice', 'fmt', 'document', 'cLabel', code + ' return cFill;')(id => el[id], () => px, String, {}, () => {});
  cFill(false); assert.strictEqual(el.cAmtB.value, '0.0006');
  px = 0; cFill(false); assert.strictEqual(el.cAmtB.value, '', 'KOINDX picked, its price is still being read');
  px = 14; cFill(true); assert.strictEqual(el.cAmtB.value, '1400');
  el.cAmtB.value = '1390'; cFill(true); assert.strictEqual(el.cAmtB.value, '1390');
  px = 0; cFill(false); assert.strictEqual(el.cAmtB.value, '1390');
});
