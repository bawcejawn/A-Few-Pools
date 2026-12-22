// Carl's liquidity wallet may fund any pool on the Pools page, as the owner can; nobody else can, and the pool stays
// closed to swaps and to other people's deposits until it is on the OWNER_OPENED list.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../js/pools.js'), 'utf8');
const L = require('../../js/launch-rules.js');
const LIQUIDITY = '18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR', OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', OTHER = '15rkpbaNNWxgNbGzZGJ6KQfUxB6tb1iFVm';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', MOON = '1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx';
const pick = re => { const m = src.match(re); assert.ok(m, 'found ' + re); return m[0]; };
const code = [/const configTokens = [^\n]+/, /const siteIds = [^\n]+/, /const isLaunchPair = [^\n]+/, /const ownerOpened = [^\n]+/, /const isDust = p => \{[\s\S]*?\n  \};/, /const baseWorth = p => \{[\s\S]*?\n  \};/,
  /const lockState = p => \{[\s\S]*?\n  \};/, /const notLocked = [^\n]+/, /const guardedLaunch = [^\n]+/, /function launchGuard\(p, first\) \{[\s\S]*?\n  \}/, /function unopenedWarn\([^\n]*\) \{[\s\S]*?\n  \}/].map(pick).join('\n');
const page = (who, ...r) => pageWith(who, r.length ? r[0] : L);
const pageWith = (who, rules) => new Function('window', 'T', 'W', 'OWNER', 'CHAIN_KOIN', 'LOCKS', `${code}\nconst fmt = n => String(n), fromRaw = (r, d) => Number(r) / 10 ** d;\nreturn { launchGuard, guardedLaunch, unopenedWarn };`)(
  { OFFICIAL_TOKENS: { koinos: [{ id: KOIN }] }, POOLS_CONFIG: { tokens: [{ id: KOIN }] }, AFPLaunch: rules }, { KOIN: { id: KOIN, dec: 8 }, MOON: { id: MOON, dec: 8 } }, { address: who }, OWNER, { KOIN: 1 }, null);
const pool = (koin, total) => ({ A: 'KOIN', B: 'MOON', ra: BigInt(koin) * 100000000n, rb: 1000n, total: BigInt(total) });
const EMPTY = pool(0, 0), SMALL = pool(50, 100000), UNLOCKED = pool(20000, 100000);

test('the liquidity wallet funds an empty, a small and an unlocked pool, like the owner', () => {
  for (const who of [LIQUIDITY, OWNER]) for (const [p, first] of [[EMPTY, true], [SMALL, false], [UNLOCKED, false]]) assert.doesNotThrow(() => page(who).launchGuard(p, first), who);
});

test('any other wallet, or none, is still refused', () => {
  for (const who of [OTHER, '', null, undefined, LIQUIDITY.toLowerCase(), LIQUIDITY + ' ', [LIQUIDITY]]) {
    assert.throws(() => page(who).launchGuard(EMPTY, true), /launch pool/, String(who));
    assert.throws(() => page(who).launchGuard(SMALL, false), /launch pool/);
    assert.throws(() => page(who).launchGuard(UNLOCKED, false), /not locked/);
  }
});

test('a pool the liquidity wallet funded gets no swaps and no other deposits until it is on the list', () => {
  for (const who of [LIQUIDITY, OTHER]) for (const p of [SMALL, UNLOCKED]) assert.strictEqual(page(who).guardedLaunch(p), true);
  const listed = { ...L, openedByOwner: (a, b) => L.openedByOwner(a, b, [{ a: MOON, b: KOIN }]) };
  for (const p of [SMALL, UNLOCKED]) { assert.strictEqual(page(OTHER, listed).guardedLaunch(p), false); assert.doesNotThrow(() => page(OTHER, listed).launchGuard(p, false)); }
  assert.strictEqual(page(OTHER, listed).guardedLaunch(EMPTY), true, 'listed but empty: still closed');
});

test('the list holds only the liquidity wallet and can not be changed on the page', () => {
  assert.deepStrictEqual([...L.OWN_WALLETS], [LIQUIDITY]);
  assert.ok(Object.isFrozen(L.OWN_WALLETS));
});

test('a not yet opened pool that already holds something always gets a price warning, in both ways to add', () => {
  assert.strictEqual(page(LIQUIDITY).unopenedWarn(EMPTY), '', 'the first deposit sets the price itself');
  for (const p of [SMALL, UNLOCKED]) assert.match(page(LIQUIDITY).unopenedWarn(p), /someone else chose this price/);
  assert.match(page(LIQUIDITY).unopenedWarn(SMALL), /holds 50 KOIN/);

  const listed = { ...L, openedByOwner: (a, b) => L.openedByOwner(a, b, [{ a: MOON, b: KOIN }]) };
  assert.strictEqual(page(LIQUIDITY, listed).unopenedWarn(SMALL), '');
  assert.match(src, /const early = unopenedWarn\(s\.p\) \|\| /);
  for (const [fn, end] of [['async function doAdd()', '...(early ? { warn: [early, warn]'], ['async function doZap()', 'unopenedWarn(z.p)']]) {
    const f = src.slice(src.indexOf(fn), src.indexOf('await send(ops', src.indexOf(fn)));
    const at = x => { const n = f.indexOf(x); assert.ok(n > 0, fn + ' ' + x); return n; };
    assert.ok(at('const who = W.address;') < at('launchGuard(') && at('launchGuard(') < at('await review({') && at('await review({') < at(end));
    assert.ok(at(end) < at('if (W.address !== who) throw') && at('if (W.address !== who) throw') < at('const ops = ['), 'a wallet switched during the review sends nothing');
  }
});

test('an older or missing rules file never opens anything and never stops a normal deposit', () => {
  const { ownWallet, OWN_WALLETS, ...old } = L; assert.ok(ownWallet && OWN_WALLETS);
  for (const rules of [old, undefined]) {
    assert.throws(() => page(LIQUIDITY, rules).launchGuard(EMPTY, true), /launch pool/);
    assert.doesNotThrow(() => page(OTHER, rules).launchGuard({ A: 'KOIN', B: 'KOIN', ra: 1n, rb: 1n, total: 1n }, false));
  }
});
