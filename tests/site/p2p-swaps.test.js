// Escrow swap + Cross-chain swap pages (escrow.html, cross-chain.html), their 0.3% fee, the offer board and the
// copied Koinos Tools code in kt/. Run: node --test tests/site/p2p-swaps.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// The pages load the pinned koilib browser bundle first; load the same files here so kt/koilib-global.js works.
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const JUNK = '1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'.slice(0, 34);
const ANN = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const BOB = '1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe';

test('fee: 0.3% rounded down, never negative', async () => {
  const f = await imp('js/p2p-fee.js');
  assert.strictEqual(f.FEE_BPS, 30n);
  assert.strictEqual(f.feeOf(100000000n), 300000n);
  assert.strictEqual(f.feeOf(333n), 0n);
  assert.strictEqual(f.feeOf(-5n), 0n);
  assert.deepStrictEqual(Object.values(f.FEE_TOKENS).sort(), ['KOIN', 'UP', 'VHP', 'vETH', 'vUSDC', 'vUSDT']);
});

test('fee wallet comes from the site config and must be an address', async () => {
  const f = await imp('js/p2p-fee.js');
  assert.strictEqual(f.feeWallet({ feeTo: FEE_TO }), FEE_TO);
  assert.throws(() => f.feeWallet({ feeTo: '' }), /not set/);
  assert.throws(() => f.feeWallet({}), /not set/);
  assert.match(read('js/pools-config.js'), new RegExp(`feeTo:\\s*'${FEE_TO}'`));
});

test('escrow take fee: token received first, else token paid, else none', async () => {
  const f = await imp('js/p2p-fee.js');
  const recv = f.escrowTakeFee({ giveToken: KOIN, giveAmount: 1000000000n, getToken: JUNK, getAmount: 5n }, BOB, FEE_TO);
  assert.deepStrictEqual(recv, { token: KOIN, amount: 3000000n, from: BOB, to: FEE_TO, side: 'receive', symbol: 'KOIN' });
  const pay = f.escrowTakeFee({ giveToken: JUNK, giveAmount: 5n, getToken: VUSDT, getAmount: 200000000n }, BOB, FEE_TO);
  assert.strictEqual(pay.side, 'pay');
  assert.strictEqual(pay.token, VUSDT);
  assert.strictEqual(pay.amount, 600000n);
  assert.strictEqual(f.escrowTakeFee({ giveToken: JUNK, giveAmount: 9n, getToken: JUNK, getAmount: 9n }, BOB, FEE_TO), null);
  assert.strictEqual(f.escrowTakeFee({ giveToken: KOIN, giveAmount: 100n, getToken: VUSDT, getAmount: 100n }, BOB, FEE_TO), null, 'a fee that rounds to 0 is skipped');
  assert.strictEqual(f.escrowTakeFee(null, BOB, FEE_TO), null);
});

test('cross-chain claim fee: mainnet KOIN only, receiver only, none on test networks', async () => {
  const f = await imp('js/p2p-fee.js');
  const lock = { token: KOIN, amount: 2000000000n, receiver: ANN };
  assert.strictEqual(f.claimFee(lock, BOB, FEE_TO, 'harbinger'), null);
  assert.deepStrictEqual(f.claimFee(lock, ANN, FEE_TO, 'mainnet'), { token: KOIN, amount: 6000000n, from: ANN, to: FEE_TO, symbol: 'KOIN' });
  assert.throws(() => f.claimFee(lock, BOB, FEE_TO, 'mainnet'), /only the receiver/);
  assert.throws(() => f.claimFee({ ...lock, token: VUSDT }, ANN, FEE_TO, 'mainnet'), /Only KOIN/);
  assert.match(f.feeWords({ amount: 3000000n, symbol: 'KOIN' }), /^0\.3% fee: 0\.03 KOIN to A Few Pools/);
  assert.match(f.feeWords(null), /No A Few Pools fee/);
});

test('kt escrow signing: Kondor\'s re-encoded operations pass only when the signed id is ours (Koinos Tools PR 113)', async () => {
  const e = await imp('kt/tools/escrow/src/escrow.js');
  const { Transaction } = await imp('kt/koilib-global.js');
  const ESC = '1AtomicxFzn5XbFpSbsW2D1xj4Vo291vE2';
  const operations = [{ call_contract: { contract_id: ESC, entry_point: 1, args: 'AAE' } }];
  const built = await Transaction.prepareTransaction({ header: { chain_id: 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==', rc_limit: '1000', nonce: 'KAE=', payer: ANN }, operations: JSON.parse(JSON.stringify(operations)) });
  const target = { payer: ANN, operations };
  const kondor = { ...built, operations: [{ call_contract: { args: 'AAE=', entry_point: 1, contract_id: ESC } }], signatures: ['sig'] };
  const kept = await e.signedAsBuilt(kondor, target, { header: built.header });
  assert.deepStrictEqual(kept.operations, operations);
  const other = await Transaction.prepareTransaction({ header: { chain_id: built.header.chain_id, rc_limit: '1000', nonce: 'KAE=', payer: ANN }, operations: [{ call_contract: { contract_id: ESC, entry_point: 2, args: 'AAE' } }] });
  await assert.rejects(e.signedAsBuilt({ ...other, operations: kondor.operations, signatures: ['sig'] }, target, {}), /operations were changed/);
  assert.throws(() => e.checkWalletRc('2000', 1000n), /Mana limit/);
  assert.match(read('kt/tools/escrow/src/escrow.js'), /if \(transaction\.transaction\.id !== wantId\) throw/);
});

test('board: post arguments are checked for every kind', async () => {
  const b = await imp('js/p2p-board.js');
  assert.deepStrictEqual(b.KIND, { escrow: 1, crossChain: 2, message: 3 });
  const e = b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, note: 'hi', days: 30 });
  assert.deepStrictEqual(e, { lister: ANN, kind: 1, ref_contract: KOIN, ref_id: '7', note: 'hi', days: 30 });
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: '', refId: 7n, days: 3 }), /not an escrow deal/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, days: 31 }), /1 to 30 days/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 1, refContract: KOIN, refId: 7n, days: 0 }), /1 to 30 days/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: '', days: 3 }), /needs its offer/);
  assert.throws(() => b.postArgs({ lister: ANN, kind: 2, note: 'x'.repeat(1001), days: 3 }), /too long/);
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 2, note: 'ask', days: 3 }).ref_id, '0');
  assert.throws(() => b.postArgs({ lister: ANN, kind: 3, note: 'link', refId: 0n, days: 3 }), /listing it answers/);
  assert.strictEqual(b.postArgs({ lister: ANN, kind: 3, note: 'link', refId: 4n, days: 3 }).ref_id, '4');
  assert.throws(() => b.postArgs({ lister: ANN, kind: 9, note: 'x', days: 3 }), /Unknown/);
});

test('board: the fee is one token transfer from the payer to the fee wallet', async () => {
  const b = await imp('js/p2p-board.js');
  const ops = await b.feeOperation({ token: VUSDT, amount: 600000n, from: BOB, to: FEE_TO });
  assert.strictEqual(ops.length, 1);
  assert.strictEqual(ops[0].call_contract.contract_id, VUSDT);
  assert.strictEqual(ops[0].call_contract.entry_point, 0x27f576ca);
  assert.deepStrictEqual(await b.feeOperation(null), []);
});

test('board: open means not cancelled and not expired', async () => {
  const b = await imp('js/p2p-board.js');
  const l = b.normalizeListing({ id: '3', lister: ANN, kind: 2, note: 'n', created: '10', expires: '100' });
  assert.strictEqual(l.id, 3n);
  assert.ok(b.isOpen(l, 50n));
  assert.ok(!b.isOpen(l, 100n));
  assert.ok(!b.isOpen({ ...l, cancelled: true }, 50n));
});

test('board: the page ABI and wasm pin match the contract build', async () => {
  const b = await imp('js/p2p-board.js');
  const wasm = fs.readFileSync(path.join(ROOT, 'contracts/offers/build/release/offers.wasm'));
  assert.strictEqual(crypto.createHash('sha256').update(wasm).digest('hex'), b.OFFERS_WASM_SHA256);
  const ctx = { window: {} };
  vm.runInNewContext(read('js/offersabi.js'), ctx);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.window.OFFERS_ABI)), JSON.parse(read('contracts/offers/build/offers-abi.json')));
  const src = read('contracts/offers/assembly/Offers.ts');
  assert.match(src, /authorize[\s\S]*return new authority\.authorize_result\(false\)|authorize_result\(false\)/, 'nobody can upgrade or spend as the board');
});

test('site config: everything is off until Carl uploads and a PR fills the addresses', () => {
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  assert.strictEqual(c.escrow, '');
  assert.strictEqual(c.offers, '');
  assert.strictEqual(c.crossChain.mainnet, false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.crossChain.deployments)), {});
});

test('kt/: every copied file keeps the MIT notice, and the LICENSE is there', () => {
  assert.match(read('kt/LICENSE'), /MIT License/);
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  const files = walk('kt').filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 20, `found ${files.length}`);
  for (const f of files) {
    assert.match(read(f), /Copied from Koinos Tools \(github\.com\/bawcejawn\/Koinos-Tools, MIT licence, see kt\/LICENSE\)/, f);
    assert.doesNotMatch(read(f), /^\s*(import|export)[^;\n]*from ['"]koilib['"]/m, `${f}: bare koilib import would not load in a browser`);
  }
});

test('fees ride in the same transaction (escrow take, Koinos claim)', () => {
  assert.match(read('kt/tools/escrow/src/escrow.js'), /operations = operations\.concat\(clone\(extraOperations\)\)/);
  assert.match(read('kt/tools/cross-chain-swap/src/koinos.js'), /if \(action === 'claim'\) operations = operations\.concat\(clone\(extraOperations\)\)/);
  assert.match(read('js/escrow-page.js'), /extraOperations: await feeOperation\(fee\)/);
  assert.match(read('js/xchain-page.js'), /claimFee\(/);
  assert.match(read('kt/tools/cross-chain-swap/src/chains.js'), /19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK/);
});

for (const page of ['escrow.html', 'cross-chain.html']) {
  test(`${page}: pinned libraries, no inline scripts, ignores ?ref=book`, () => {
    const html = read(page);
    for (const v of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js', 'vendor/kondor-js-1.3.0.min.js']) {
      assert.ok(html.includes(`src="${v}"`), `${page} loads ${v}`);
      assert.match(read('vendor/SHA256SUMS'), new RegExp(v.replace('vendor/', '').replace(/\./g, '\\.')));
    }
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts (the CSP blocks them)');
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /src="js\/terms-gate\.js\?v=\d+"/, 'the Terms of Use gate is loaded');
    const js = read(page === 'escrow.html' ? 'js/escrow-page.js' : 'js/xchain-page.js');
    assert.doesNotMatch(js, /get\(['"]ref['"]\)/, 'the page never reads ?ref');
    // every wallet connect asks for the Terms; every send checks them first
    const connects = page === 'escrow.html' ? 1 : 2;
    assert.strictEqual((js.match(/await termsAgreed\('connect'\)/g) || []).length, connects);
    const sends = (js.match(/await (sendEscrowAction|sendBoardAction|sendKoinosAction|sendEvmTx|claimSwap)\(|return (claimSwap|sendBoardAction)\(/g) || []).length;
    assert.ok(sends > 0);
    assert.ok((js.match(/await termsAgreed\('beforeSend'\)/g) || []).length >= (page === 'escrow.html' ? 3 : 4));
  });
}

test('menus list both pages (site + phone app)', () => {
  for (const f of ['js/site-nav.js', 'js/app.js']) {
    const s = read(f);
    assert.ok(s.includes("'escrow.html'") && s.includes("'cross-chain.html'"), f);
  }
});

test('escrow on mainnet: only the escrow in pools-config, and none yet means nothing is sent', async () => {
  const e = await imp('kt/tools/escrow/src/escrow.js');
  assert.strictEqual(e.DEPLOYMENTS.mainnet, null, 'POOLS_CONFIG.escrow is empty');
  const provider = { getChainId: async () => e.MAINNET_CHAIN_ID };
  const signer = { getAddress: () => ANN };
  await assert.rejects(e.sendEscrowAction({ provider, nodeUrl: 'https://api.koinos.io', signer, escrow: BOB, network: 'mainnet', action: 'cancel', id: 1n }), /not live yet\. Nothing was sent/);
  const page = read('js/escrow-page.js');
  assert.match(page, /if \(\$\('network'\)\.value === 'mainnet'\) \{\s*if \(!DEPLOYMENTS\.mainnet\) throw/);
  assert.match(page, /params\.get\('escrow'\) \?\? ''\) && \$\('network'\)\.value !== 'mainnet'\)/, 'a link can not swap in another escrow on mainnet');
});

test('board: only the maker\'s own listing counts for an escrow deal; a reply offer must match the listing', () => {
  const page = read('js/escrow-page.js');
  assert.match(page, /state\.listings\[`\$\{ctx\.escrow\}\|\$\{deal\.id\}\|\$\{deal\.maker\}`\]/);
  const x = read('js/xchain-page.js');
  assert.match(x, /state\.expectAsk\.link === \$\('link'\)\.value\) checkAgainstAsk\(/);
  const h = x.slice(x.indexOf("$('open').addEventListener"));
  assert.ok(h.indexOf('checkAgainstAsk(state.expectAsk') > 0 && h.indexOf('checkAgainstAsk(state.expectAsk') < h.indexOf('await openSwap('), 'checked before anything is opened');
});

test('no mainnet fees before the Terms of Use name them', () => {
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  const on = !!c.escrow || !!c.offers || c.crossChain.mainnet === true;
  if (!on) return;
  const terms = read('terms.html');
  assert.match(terms, /Escrow swap[\s\S]*0\.3%/, 'terms.html must describe the 0.3% Escrow / Cross-chain swap fee');
  assert.match(terms, /listing[\s\S]*1 vUSDT/i, 'terms.html must describe the 1 vUSDT listing fee');
});
