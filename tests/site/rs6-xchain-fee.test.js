// RUN 6 audit, the cross-chain page's fee rules: AB-280 (a retry is never held back by a fee), AB-281 (the swap lock's
// published settings are what the page checks), AB-282 (an unknown ETH price is never "no fee"), AB-283 (the words match).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// the pages load the pinned koilib bundle first; the swap code needs it
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const js = read('js/xchain-page.js');
const cut = (from, to) => { const a = js.indexOf(from); const b = js.indexOf(to, a); assert.ok(a > 0 && b > a, from); return js.slice(a, b); };
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const KOIN_CAP = 1000n * 10n ** 8n;
const ETHER = 10n ** 18n;
const NATIVE = `0x${'0'.repeat(40)}`;
const ETH = { kind: 'evm', network: 'mainnet', symbol: 'ETH', tokens: { USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' } };
const plain = (x) => JSON.parse(JSON.stringify(x));

function siteConfig() {
  const ctx = {};
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(`${read('js/pools-config.js')}\n;globalThis.OUT = globalThis.POOLS_CONFIG ?? POOLS_CONFIG;`, ctx);
  return plain(ctx.OUT);
}

// the page's own fee checks, cut out of the page and run with the real fee rules and the real "may be public" rule
async function pageChecks() {
  const { evmLockFee } = await imp('js/p2p-fee.js');
  const { secretMayBePublic } = await imp('kt/tools/cross-chain-swap/src/swap.js');
  const ctx = { evmLockFee, secretMayBePublic, isMainnet: (c) => c.network === 'mainnet', amountText: (x) => String(x) };
  vm.createContext(ctx);
  vm.runInContext(`${cut('function withFeeChecks(', '// Plain words for an EVM lock\'s fee')}\nthis.out = { withFeeChecks, evmFeeProblems };`, ctx);
  return ctx.out;
}
const claimPlan = () => ({ actions: [{ id: 'claim-want' }, { id: 'refund-give' }], warnings: [] });
const maker = (lock, more = {}) => ({ role: 'maker', want: ETH, takerLock: { state: 1, token: NATIVE, ...lock }, wantMeta: { decimals: 18 }, prices: { ethUsd: 3000 }, offer: { hashlock: 'ab' }, makerLock: { state: 1 }, ...more });
const ids = (plan) => Array.from(plan.actions, (a) => a.id);

test('AB-280: before the first claim a wrong fee stops it; once the secret may be public the retry is always offered', async () => {
  const { withFeeChecks } = await pageChecks();
  const bad = { amount: ETHER, fee: 0n };
  const first = withFeeChecks(claimPlan(), maker(bad));
  assert.deepStrictEqual(ids(first), ['refund-give']);
  assert.match(first.warnings.join(' '), /Don't claim: .*already sent a claim for this swap, tick the box/);
  const retry = withFeeChecks(claimPlan(), maker(bad, { claimTried: true }));
  assert.deepStrictEqual(ids(retry), ['claim-want', 'refund-give']);
  assert.strictEqual(retry.warnings.length, 0, 'no "wait and refund" words either');
  // the maker's own lock was already claimed with the secret: public for sure
  const seen = withFeeChecks(claimPlan(), maker(bad, { makerLock: { state: 2, hashlock: 'ab', secret: 'cd' } }));
  assert.ok(ids(seen).includes('claim-want'));
});

test('AB-280: a claim that left the wallet counts as tried in the open swap at once, without a reload', () => {
  const line = js.match(/const mark = \(\) => \{([^\n]*)\};/)[1];
  const ctx = { sent: false, state: { claimsSent: new Set() }, offer: { hashlock: 'ab' }, s: { claimTried: false }, box: { checked: false } };
  ctx.$ = () => ctx.box;
  vm.createContext(ctx);
  vm.runInContext(line, ctx);
  assert.strictEqual(ctx.sent, true);
  assert.strictEqual(ctx.s.claimTried, true);
  assert.ok(ctx.state.claimsSent.has('ab'));
});

test('AB-281: one published place holds the lock\'s settings; the page checks a new lock against all of them', async () => {
  const cfg = siteConfig();
  assert.deepStrictEqual(cfg.koinosSwapLock, { feeBps: 15, caps: [{ token: KOIN, cap: String(KOIN_CAP) }], tokens: [KOIN] }, 'Carl chose 1,000 KOIN (2026-12-21)');
  const f = await imp('js/p2p-fee.js');
  assert.deepStrictEqual(f.koinosLockSettings({}, cfg), { feeTo: cfg.feeTo, feeBps: 15, caps: cfg.koinosSwapLock.caps, tokens: [KOIN] });
  assert.deepStrictEqual(f.koinosLockSettings({ mainnet: false }, cfg), { feeTo: cfg.feeTo, feeBps: 15 }, 'test chains have other token addresses');
  for (const bad of [undefined, {}, { feeBps: 15, caps: [], tokens: [] }, { feeBps: 16, caps: [], tokens: [KOIN] }, { feeBps: 15, tokens: [KOIN] }, { feeBps: 15, caps: [], tokens: [KOIN] },
    { feeBps: 15, caps: [{ token: KOIN, cap: '0' }], tokens: [KOIN] }, { feeBps: 15, caps: [{ token: 'x', cap: '1' }], tokens: [KOIN] }]) {
    assert.throws(() => f.koinosLockSettings({}, { ...cfg, koinosSwapLock: bad }), /not published/);
  }
  assert.match(js, /const koinosLockFees = \(chain\) => koinosLockSettings\(\{ mainnet: isMainnet\(chain\) \}\);/);
});

test('AB-281: making or taking a swap reads the lock strictly; opening one never blocks coins already locked', async () => {
  const seen = [];
  const chain = { kind: 'koinos', label: 'Koinos', network: 'mainnet', rpc: 'x' };
  const ctx = {
    assertListedContract: () => {}, kProvider: () => ({}), isMainnet: () => true, KT_HTLC_TEMPLATE: 'koinos-tools-htlc/3',
    koinosLockFees: () => 'PUBLISHED', readKoinosHtlc: async (a) => { seen.push(plain({ fees: a.fees, purpose: a.purpose })); return { ok: true, template: 'afp-htlc/1', address: a.address, ...ctx.lists }; },
    lists: { caps: [], tokens: [] },
  };
  vm.createContext(ctx);
  const src = js.slice(js.indexOf('async function checkContract('));
  vm.runInContext(`${src.slice(0, src.indexOf('\n}\n') + 2)}\nthis.out = checkContract;`, ctx);
  await ctx.out(chain, KOIN);
  await ctx.out(chain, KOIN, { opening: true });
  assert.deepStrictEqual(seen, [{ fees: 'PUBLISHED' }, { purpose: 'claim' }]);
  // an older kt/ copy says nothing about caps and tokens: no new lock, but opening (claim, refund) still works
  for (const lists of [{}, { caps: [] }, { tokens: [] }]) {
    ctx.lists = lists;
    await assert.rejects(ctx.out(chain, KOIN), /were not checked\. Nothing was sent/);
    assert.strictEqual(await ctx.out(chain, KOIN, { opening: true }), KOIN);
  }
  // only opening a swap may use the lenient read
  assert.strictEqual(js.match(/checkContract\([^\n]*opening: true/g).length, 2);
  const take = cut('    take: async () => {', '    \'claim-want\': async');
  assert.ok(take.indexOf('await checkContract(s.give, offer.give.contract);') > 0 && take.indexOf('await checkContract(s.want, offer.want.contract);') < take.indexOf('await lockOn('), 'before the taker locks');
});

test('AB-281: the words say what the lock keeps: 0.15% rounded down, at most the cap', async () => {
  const { koinosClaimFee, koinCapText } = await imp('js/p2p-fee.js');
  const cfg = siteConfig();
  const rules = { feeBps: 15, caps: cfg.koinosSwapLock.caps };
  assert.strictEqual(koinosClaimFee(666n, KOIN, rules), 0n);
  assert.strictEqual(koinosClaimFee(100n * 10n ** 8n, KOIN, rules), 15000000n);
  assert.strictEqual(koinosClaimFee(10n ** 15n, KOIN, rules), KOIN_CAP, 'capped');
  assert.strictEqual(koinosClaimFee(10n ** 15n, 'other', rules), 15n * 10n ** 11n, 'a cap is for its own token');
  assert.strictEqual(koinosClaimFee(10n ** 15n, KOIN, { feeBps: 15 }), 15n * 10n ** 11n, 'no cap read: the plain 0.15%');
  assert.strictEqual(koinCapText(cfg), '1,000 KOIN');
  assert.strictEqual(koinCapText({ koinosSwapLock: { caps: [{ token: KOIN, cap: '123456750000000' }] } }), '1,234,567.5 KOIN');
  assert.strictEqual(koinCapText({}), '');
});

test('AB-282: with no ETH price a lock is never "no fee": the plain 0.15% up to 1 ETH, unknown above', async () => {
  const { evmLockFee } = await imp('js/p2p-fee.js');
  const fee = (amount, prices, chain = ETH, token = NATIVE) => evmLockFee({ chain, token, amount, decimals: 18 }, prices);
  for (const none of [{}, undefined, { ethUsd: null }, { ethUsd: 0 }, { ethUsd: NaN }, { ethUsd: -1 }]) {
    assert.strictEqual(fee(ETHER, none), (ETHER * 15n) / 10000n);
    assert.strictEqual(fee(ETHER + 1n, none), null);
  }
  assert.strictEqual(fee(100n * ETHER, { ethUsd: 3000 }), 5n * 10n ** 15n, 'known price: $15');
  // coins that are not charged stay 0 whatever the price, and need no price
  assert.strictEqual(fee(100n * ETHER, {}, { ...ETH, symbol: 'BNB' }), 0n);
  assert.strictEqual(fee(100n * ETHER, {}, ETH, `0x${'1'.repeat(40)}`), 0n);
  assert.match(cut('async function lockOn(', 'readEvmLock(chain.rpc, contract, lockIdFromReceipt'), /if \(fee === null\) throw new Error\([^\n]*Nothing was sent\.'\);[\s\S]*buildEvmLock\(/);
});

test('AB-282: checking someone\'s lock with no ETH price: "cannot check" and the person decides; a skipped fee is still refused', async () => {
  const { withFeeChecks, evmFeeProblems } = await pageChecks();
  const amount = 100n * ETHER;
  const honest = 5n * 10n ** 15n; // $15 at $3,000
  const p = withFeeChecks(claimPlan(), maker({ amount, fee: honest }, { prices: {} }));
  assert.ok(ids(p).includes('claim-want'), 'the claim is not held back');
  assert.match(p.warnings.join(' '), /can't be read right now, so this page cannot check/);
  const zero = withFeeChecks(claimPlan(), maker({ amount, fee: 0n }, { prices: {} }));
  assert.ok(!ids(zero).includes('claim-want'));
  assert.match(evmFeeProblems(ETH, { token: NATIVE, amount, fee: 1n }, { decimals: 18 }, {}).join(' '), /less than this page sets/);
  assert.match(evmFeeProblems(ETH, { token: NATIVE, amount, fee: (amount * 15n) / 10000n + 1n }, { decimals: 18 }, {}).join(' '), /over 0\.15%/);
  // up to 1 ETH the fee is known without a price, so there is nothing to warn about
  const small = withFeeChecks(claimPlan(), maker({ amount: ETHER, fee: (ETHER * 15n) / 10000n }, { prices: {} }));
  assert.deepStrictEqual([ids(small).length, small.warnings.length], [2, 0]);
  // the taker gets the same words before locking
  const taker = withFeeChecks({ actions: [{ id: 'take' }], warnings: [] }, { role: 'taker', give: ETH, giveMeta: { decimals: 18 }, makerLock: { state: 1, token: NATIVE, amount, fee: honest }, prices: {}, offer: { hashlock: 'ab' } });
  assert.deepStrictEqual([ids(taker), taker.warnings.length], [['take'], 1]);
});

test('AB-283: every place names the same cap, the coins that pay nothing, and the contract the page really uses', async () => {
  const { koinCapText } = await imp('js/p2p-fee.js');
  const cap = koinCapText(siteConfig());
  const evm = await imp('kt/tools/cross-chain-swap/src/evm.js');
  const feeTemplate = Object.values(evm.RUNTIME_CODE).find((t) => /^afp-htlc-fee\//.test(t));
  assert.strictEqual(feeTemplate, 'afp-htlc-fee/3');
  const page = read('cross-chain.html');
  const doc = read('docs/p2p-swaps.md');
  for (const [name, text] of [['cross-chain.html', page], ['docs/p2p-swaps.md', doc], ['js/p2p-fee.js', read('js/p2p-fee.js')]]) {
    assert.ok(text.includes(cap), `${name}: ${cap}`);
    assert.match(text, /BNB, POL, AVAX/, name);
    assert.ok(text.includes(feeTemplate), `${name}: ${feeTemplate}`);
    assert.doesNotMatch(text, /afp-htlc-fee\/2|one extra KOIN transfer/, name);
  }
  assert.match(js, /pays 0\.15% of it, at most \$\{koinCapText\(\)\}/);
});

// the Terms must say what the sealed lock does before anyone can use it on mainnet
const termsOk = (cfg, terms, cap) => cfg.crossChain.mainnet !== true || (terms.includes(cap) && !/KOIN claimed, at most \$15/.test(terms));
test('AB-283: cross-chain can\'t be switched on for mainnet until the Terms name the KOIN limit', async () => {
  const { koinCapText } = await imp('js/p2p-fee.js');
  const cfg = siteConfig();
  const cap = koinCapText(cfg);
  assert.ok(termsOk(cfg, read('terms.html'), cap), `terms.html must say "${cap}" before crossChain.mainnet is true`);
  const on = { crossChain: { mainnet: true } };
  assert.strictEqual(termsOk(on, '0.15% of the KOIN claimed, at most $15', cap), false);
  assert.strictEqual(termsOk(on, `0.15% of the KOIN claimed, at most ${cap}`, cap), true);
});
