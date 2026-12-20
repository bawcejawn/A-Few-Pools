// Escrow on Base and Ethereum (escrow.html + js/escrow-evm.js + kt/tools/escrow): the accepted contract build, the
// fee, the mainnet switch, the token list, and what the page shows. Run: node --test tests/site/escrow-evm.test.js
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
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const FEE = '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb';
const ESC = '0x1111111111111111111111111111111111111111';

test('the page accepts only the published escrow build, and the deploy file is that build', async () => {
  const sha = read('kt/tools/escrow/evm/runtime-fee.sha256').trim();
  assert.strictEqual(sha, 'bafd13f68b2b03d1dcc3c65a1620e0158fcbcb0f62a6b9d653754d5e05391985', 'Koinos Tools AB-154 (version 3)');
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  assert.deepStrictEqual(lib.ESCROW_RUNTIME, {
    '4c4e8066ddc1760eae672aa0695cecd8fb676e6d8e9e1d85700f6187e1fa592d': 'afp-escrow-fee/1', // the live Base escrow (pinned, retired by AB-124): cancel and return only
    [sha]: 'afp-escrow-fee/3', // new escrows are version 3 (version 2 was never deployed and is not accepted)
  });
  assert.strictEqual(lib.TAKES_DEALS, 'afp-escrow-fee/3');
  assert.strictEqual(lib.RETIRED_TEMPLATE, 'afp-escrow-fee/1');
  const build = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json'));
  assert.strictEqual(build.template, 'afp-escrow-fee/3');
  assert.strictEqual(crypto.createHash('sha256').update(Buffer.from(build.runtime.slice(2), 'hex')).digest('hex'), sha);
  assert.ok(build.bytecode.includes(build.runtime.slice(2)), 'the creation code deploys exactly that runtime');
  assert.match(read('kt/tools/escrow/src/evm-escrow.js'), /Copied from Koinos Tools/);
});

test('fee: 0.15% of each side; USDC and USDT at most 30 a side; other tokens uncapped; test networks free', async () => {
  const { escrowEvmFees } = await imp('js/p2p-fee.js');
  const usdc = (n) => ({ amount: BigInt(n) * 10n ** 6n, sym: 'USDC', decimals: 6 });
  const eth = (n) => ({ amount: BigInt(n) * 10n ** 18n, sym: 'ETH', decimals: 18 });
  const small = escrowEvmFees({ network: 'mainnet', want: usdc(3000), sell: eth(1) });
  assert.deepStrictEqual([small.payFee, small.getFee, small.usdMicro], [4_500_000n, 1_500_000_000_000_000n, 4_500_000n]);
  const big = escrowEvmFees({ network: 'mainnet', want: usdc(30000), sell: eth(10) });
  assert.deepStrictEqual([big.payFee, big.getFee], [30_000_000n, 15_000_000_000_000_000n], 'USDC capped at 30, ETH 0.15% uncapped');
  const usdt = escrowEvmFees({ network: 'mainnet', want: { amount: 100_000n * 10n ** 6n, sym: 'USDT', decimals: 6 }, sell: usdc(100_000) });
  assert.deepStrictEqual([usdt.payFee, usdt.getFee], [30_000_000n, 30_000_000n], 'USDT and USDC both at most 30');
  const odd = escrowEvmFees({ network: 'mainnet', want: { amount: 10n ** 18n, sym: 'PEPE', decimals: 18 }, sell: usdc(10) });
  assert.deepStrictEqual([odd.payFee, odd.getFee], [1_500_000_000_000_000n, 15_000n], 'any other token pays 0.15% too');
  const t = escrowEvmFees({ network: 'test', want: usdc(3000), sell: eth(1) });
  assert.deepStrictEqual([t.payFee, t.getFee], [0n, 0n], 'the Terms: nothing charged on test networks');
  // never above what the contract allows (0.15% of each side), uncapped sides included
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  assert.ok(small.payFee <= lib.maxEscrowFee(usdc(3000).amount) && small.getFee <= lib.maxEscrowFee(eth(1).amount));
  assert.ok(big.payFee <= lib.maxEscrowFee(usdc(30000).amount) && big.getFee <= lib.maxEscrowFee(eth(10).amount));
  assert.strictEqual(big.getFee, lib.maxEscrowFee(eth(10).amount), 'an uncapped side lands exactly on the contract limit');
  assert.ok(odd.payFee <= lib.maxEscrowFee(10n ** 18n) && odd.getFee <= lib.maxEscrowFee(usdc(10).amount));
  assert.ok(usdt.payFee <= lib.maxEscrowFee(100_000n * 10n ** 6n) && usdt.getFee <= lib.maxEscrowFee(usdc(100_000).amount));
  assert.match(read('escrow.html'), /id="evm-custom-addr"[\s\S]*id="evm-custom-add"/);
  assert.match(read('escrow.html'), /fake "USDC"/);
});
test('mainnet switch: a chain is live only with a listed escrow AND its fee wallet; a typed address never counts on mainnet', async () => {
  globalThis.POOLS_CONFIG = { crossChain: { feeTo: {} }, escrowEvm: {} };
  const { chainProblem, escrowFor } = await imp('js/escrow-evm.js');
  assert.match(chainProblem('evm-8453', { escrowEvm: {}, crossChain: { feeTo: {} } }), /not on Base yet/);
  assert.match(chainProblem('evm-8453', { escrowEvm: { 'evm-8453': ESC }, crossChain: { feeTo: {} } }), /fee wallet is not set/);
  assert.strictEqual(chainProblem('evm-8453', { escrowEvm: { 'evm-8453': ESC }, crossChain: { feeTo: { 'evm-8453': FEE } } }), '');
  assert.strictEqual(escrowFor('evm-8453', { escrowEvm: {} }, ESC), '', 'mainnet: only the site\'s own address');
  assert.strictEqual(escrowFor('evm-84532', { escrowEvm: {} }, ESC), ESC, 'test network: the typed one');
  assert.strictEqual(chainProblem('evm-84532', {}), '');
  const cfg = read('js/pools-config.js');
  assert.match(cfg, /escrowEvm: \{\}, /, 'no EVM escrow is listed (AB-108, 2026-12-16): the first Base escrow pays a fee wallet that is not Carl\'s');
  assert.strictEqual(chainProblem('evm-8453'), 'The escrow is not on Base yet.', 'the page offers nothing on Base with the real site config');
  assert.strictEqual(escrowFor('evm-8453', undefined, '0xeE974e00E1bc9cF38bB6315c801076a9183e08a7'), '', 'the old Base escrow can\'t be typed in on mainnet either');
});

test('token list: known tokens only (no rebasing or fee tokens), valid addresses, amounts without a 64-bit cap', async () => {
  const { EVM_ESCROW_TOKENS, EVM_ESCROW_CHAINS, parseUnits, formatUnits } = await imp('js/escrow-evm.js');
  assert.deepStrictEqual(EVM_ESCROW_CHAINS, ['evm-8453', 'evm-1']);
  for (const [key, list] of Object.entries(EVM_ESCROW_TOKENS)) {
    for (const t of list) {
      assert.match(t.address, /^0x[0-9a-fA-F]{40}$/, `${key} ${t.sym}`);
      assert.ok(['ETH', 'USDC', 'USDT', 'WETH'].includes(t.sym), `${key}: ${t.sym} is not one of the priced tokens`);
      assert.strictEqual(t.decimals, t.sym === 'USDC' || t.sym === 'USDT' ? 6 : 18);
    }
  }
  assert.strictEqual(EVM_ESCROW_TOKENS['evm-8453'].find((t) => t.sym === 'USDC').address, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
  assert.strictEqual(parseUnits('25.5', 18), 25_500_000_000_000_000_000n, 'more than a Koinos u64 can hold');
  assert.throws(() => parseUnits('1.1234567', 6), /At most 6 decimals/);
  assert.throws(() => parseUnits('1e5', 6), /plain number/);
  assert.strictEqual(formatUnits(1_500_000n, 6), '1.5');
});

test('escrow.html: the Base and Ethereum card, its nodes allowed, exact approvals, the Terms name the fee', () => {
  const html = read('escrow.html');
  for (const id of ['net-koinos', 'net-evm', 'evm-card', 'koinos-card', 'evm-chain', 'evm-newest', 'evm-review', 'evm-deploy']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /connect-src [^;]*https:\/\/mainnet\.base\.org[^;]*https:\/\/ethereum-rpc\.publicnode\.com|connect-src [^;]*https:\/\/ethereum-rpc\.publicnode\.com[^;]*https:\/\/mainnet\.base\.org/);
  assert.match(html, /<script type="module" src="js\/escrow-evm\.js\?v=\d+"><\/script>/);
  assert.ok(html.indexOf('js/escrow-page.js') < html.indexOf('js/escrow-evm.js'), 'loads after the Koinos page so it can add MetaMask to its connect hook');
  const js = read('js/escrow-evm.js');
  assert.match(js, /buildEvmApprove\(token, state\.contract, amount\)/, 'approves exactly the amount the next step pulls');
  assert.doesNotMatch(js, /f{64}|MaxUint|2n \*\* 256n/i, 'never an unlimited approval');
  assert.match(js, /readEvmDeal\(state\.chain\.rpc, state\.contract, deal\.id\); \/\/ fresh terms/, 'take uses terms read from the chain');
  assert.match(js, /const want = isMainnet\(state\.chain\) \? evmFeeWallet\(key\) : undefined;\s*const checking = state\.contract;\s*const c = await checkEvmEscrow\(state\.chain\.rpc, checking, want === undefined \? \{ anyFeeWallet: true, expectChainId: state\.chain\.chainId \} : \{ feeTo: want, expectChainId: state\.chain\.chainId \}\)/, 'code and fee wallet checked (any fee wallet only on test networks; the library refuses it on mainnets)');
  assert.match(js, /wrapped\.kinds = \[\.\.\.\(Array\.isArray\(base\?\.kinds\) \? base\.kinds : \[\]\), 'mm', 'mm-off'\]/, 'keeps the Koinos kinds');
  assert.match(read('terms.html'), /On Base and Ethereum the escrow contract pays the fee to the operator's fee wallet on that chain/);
});

test('a step reviewed on one chain or escrow is never sent to another (review must-fix)', async () => {
  const { sameEscrow } = await imp('js/escrow-evm.js');
  const st = { ok: true, key: 'evm-8453', contract: ESC };
  assert.doesNotThrow(() => sameEscrow('evm-8453', { to: ESC.toUpperCase().replace('0X', '0x') }, st));
  assert.throws(() => sameEscrow('evm-31337', { to: ESC }, st), /changed since you reviewed/);
  assert.throws(() => sameEscrow('evm-8453', { to: FEE }, st), /changed since you reviewed/);
  assert.throws(() => sameEscrow('evm-8453', { to: ESC }, { ...st, ok: false }), /changed since you reviewed/);
  const js = read('js/escrow-evm.js');
  assert.match(js, /state\.pending = null; \/\/ a deal reviewed on another chain/, 'a chain change drops the reviewed deal');
  assert.match(js, /if \(have > 0n && tokenOf\(token\)\?\.sym === 'USDT'\) await send\(buildEvmApprove\(token, state\.contract, 0n\)/, 'USDT: allowance to 0 first');
  assert.match(js, /ESCROW_RUNTIME\[runtimeSha\] !== TAKES_DEALS/, 'deploy checks the build before any gas');
  assert.match(js, /checkEvmEscrowCreation\(chain\.rpc, c\.address, r\.hash, \{ bytecode: build\.bytecode, feeTo \}\)/, 'after a deploy: the creation transaction carried exactly the published code (AB-101)');
});

test('kt sendWalletTx: swap locks (with or without fee) need the mainnet switch; a creation must create a contract', async () => {
  const e = await imp('kt/tools/cross-chain-swap/src/evm.js');
  const R = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
  const base = { network: 'mainnet', chainId: 8453, label: 'Base', key: 'evm-8453' };
  const asked = [];
  const wallet = { request: async ({ method }) => { asked.push(method); throw new Error('must not be asked'); } };
  for (const fee of [undefined, 15n]) {
    const tx = e.buildEvmLock(ESC, { receiver: R, token: e.NATIVE, amount: 10000n, hashlock: 'aa'.repeat(32), deadlineMs: 1_900_000_000_000, fee });
    await assert.rejects(e.sendWalletTx({ wallet, url: 'http://x', chain: base, from: R, tx }), /switched off/);
  }
  assert.deepStrictEqual(asked, []);
  const saved = globalThis.fetch;
  const node = (receipt) => async (_u, init) => {
    const { method } = JSON.parse(init.body);
    const result = method === 'eth_chainId' ? '0x7a69' : method === 'eth_getTransactionReceipt' ? receipt : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const ok = { request: async ({ method }) => (method === 'eth_chainId' ? '0x7a69' : method === 'eth_accounts' ? [R] : `0x${'11'.repeat(32)}`) };
  const local = { network: 'test', chainId: 31337, label: 'local', key: 'evm-31337' };
  try {
    globalThis.fetch = node({ status: '0x1', to: null, contractAddress: ESC });
    const r = await e.sendWalletTx({ wallet: ok, url: 'http://x', chain: local, from: R, tx: { data: '0x6080', value: '0x0' }, sleep: async () => {} });
    assert.strictEqual(r.receipt.contractAddress, ESC);
    globalThis.fetch = node({ status: '0x1', to: ESC });
    await assert.rejects(e.sendWalletTx({ wallet: ok, url: 'http://x', chain: local, from: R, tx: { data: '0x6080', value: '0x0' }, sleep: async () => {} }), /did not create a contract/);
  } finally {
    globalThis.fetch = saved;
  }
});

// Audit AB-108 (Carl 2026-12-16): Carl could not find this address in his wallets. It must never be a fee wallet again.
const OLD_WALLET = '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF';
const OLD_BASE_ESCROW = '0xeE974e00E1bc9cF38bB6315c801076a9183e08a7'; // its fee wallet is OLD_WALLET, fixed for good

test('AB-108: every EVM fee (Uniswap swap fee, EVM escrow, cross-chain) goes to the one Terms 7A address, on every EVM mainnet', () => {
  globalThis.window = globalThis;
  delete globalThis.POOLS_CONFIG;
  vm.runInThisContext(read('js/pools-config.js'));
  const c = globalThis.POOLS_CONFIG;
  assert.deepStrictEqual(Object.keys(c.crossChain.feeTo).sort(), ['evm-1', 'evm-10', 'evm-137', 'evm-42161', 'evm-43114', 'evm-56', 'evm-8453']);
  for (const v of Object.values(c.crossChain.feeTo)) assert.strictEqual(v, FEE);
  assert.strictEqual(c.ethFeeTo, FEE, 'the Uniswap swap fee wallet is the same address');
  assert.match(read('terms.html'), new RegExp(`<code>${FEE}</code>`), 'Terms 7A names it');
  assert.strictEqual(c.crossChain.mainnet, false);
  assert.deepStrictEqual(c.crossChain.deployments, {});
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.escrowEvm)), {}, 'no EVM escrow is listed until a new one paying FEE is put on a chain');
});

test('AB-108: the old wallet appears nowhere in the site, its Terms or its docs; the old Base escrow only in the Terms note', () => {
  const html = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
  const js = fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);
  for (const f of html.concat(js, ['README.md', 'docs/p2p-swaps.md'])) {
    const text = read(f).toLowerCase();
    assert.ok(!text.includes(OLD_WALLET.toLowerCase()) && !text.includes('0x4e89'), `${f} names the old EVM fee wallet`);
    if (f !== 'terms.html') assert.ok(!text.includes(OLD_BASE_ESCROW.toLowerCase()) && !text.includes('0xee97'), `${f} names the old Base escrow`);
  }
});

// The pin list is empty since Koinos Tools 6c0315f (AB-108/AB-128: the old Base escrow and its fee wallet are gone).
// The mainnet pin rules are checked with a pin list that only tests can pass (the test-only key, AB-120).
let TEST_KEY = null;
async function testKey() {
  if (!TEST_KEY) {
    // this file sets window (koilib needs it); the key is a Node-only thing, so window is hidden for this one call
    const { registerTestKey } = await imp('kt/tools/cross-chain-swap/src/chains.js');
    const w = globalThis.window;
    delete globalThis.window;
    try { TEST_KEY = registerTestKey(Object.freeze({ testOnly: 'A Few Pools tests only' })); } finally { globalThis.window = w; }
  }
  return TEST_KEY;
}
const PIN_E = '0x2222222222222222222222222222222222222222';
const stubNode = (code, feeTo, chainId = '0x2105') => async (url, opts) => {
  const b = JSON.parse(opts.body);
  const result = b.method === 'eth_chainId' ? chainId : b.method === 'eth_getCode' ? code : `0x${feeTo.slice(2).toLowerCase().padStart(64, '0')}`;
  return { ok: true, json: async () => ({ jsonrpc: '2.0', id: b.id, result }) };
};

test('the page refuses an escrow whose code or fee wallet is not ours (checkEvmEscrow with a stand-in node)', async () => {
  const { checkEvmEscrow } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const runtime = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json')).runtime;
  const T = { testOnly: await testKey(), deployments: { 8453: { escrow: PIN_E, feeTo: FEE } } };
  const W = FEE;
  const E = PIN_E;
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode(runtime, W) })).ok, true);
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode('0x', W) })).ok, false, 'no code');
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode(`${runtime}00`, W) })).ok, false, 'other code');
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode(runtime, '0x1111111111111111111111111111111111111111') })).ok, false, 'another fee wallet');
  // Base is a mainnet: the same published code at any other address is refused (it could hold planted deals)
  const copy = await checkEvmEscrow('http://x', ESC, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode(runtime, W) });
  assert.strictEqual(copy.ok, false);
  assert.match(copy.reason, new RegExp(`only the escrow ${PIN_E}`));
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 1, ...T }, { fetchFn: stubNode(runtime, W, '0x1') })).reason, /not on this chain yet/, 'Ethereum has no escrow yet');
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: OLD_WALLET, expectChainId: 8453, ...T }, { fetchFn: stubNode(runtime, OLD_WALLET) })).reason, /fee wallet is not the one/);
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, ...T }, { fetchFn: stubNode(runtime, W, null) })).reason, /did not say which chain/);
  // a pin that does not pay EVM_FEE_WALLET is never used
  const badPin = { testOnly: T.testOnly, deployments: { 8453: { escrow: PIN_E, feeTo: OLD_WALLET } } };
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: OLD_WALLET, expectChainId: 8453, ...badPin }, { fetchFn: stubNode(runtime, OLD_WALLET) })).reason, /does not pay this site's fee wallet/);
  // a page passing its own pin list without the test-only key changes nothing
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: W, expectChainId: 8453, deployments: T.deployments }, { fetchFn: stubNode(runtime, W) })).reason, /not on this chain yet/);
  // AB-150: a check that does not say which chain the page is on is refused before the node is asked
  assert.match((await checkEvmEscrow('http://x', E, { feeTo: W }, { fetchFn: async () => { throw new Error('must not be asked'); } })).reason, /page did not say which chain/);
  assert.strictEqual((await checkEvmEscrow('http://x', ESC, { anyFeeWallet: true, expectChainId: 84532 }, { fetchFn: stubNode(runtime, W, '0x14a34') })).ok, true, 'a test network takes any address');
});

test('EVM: the node must be on the picked chain; a fresh deploy is checked by build only and is not used until pinned', async () => {
  const { checkEvmEscrow, checkEvmEscrowBuild } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const runtime = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json')).runtime;
  const T = { testOnly: await testKey(), deployments: { 8453: { escrow: PIN_E, feeTo: FEE } } };
  const W = FEE;
  assert.match((await checkEvmEscrow('http://x', PIN_E, { feeTo: W, expectChainId: 1, ...T }, { fetchFn: stubNode(runtime, W, '0x2105') })).reason, /different chain than the one picked/);
  assert.match((await checkEvmEscrow('http://x', ESC, { expectChainId: 31337 }, { fetchFn: stubNode(runtime, W, '') })).reason, /did not say which chain/, 'an empty answer is not a test chain');
  assert.strictEqual((await checkEvmEscrowBuild('http://x', ESC, { feeTo: W }, { fetchFn: stubNode(runtime, W, '0x1') })).ok, true, 'a new escrow on Ethereum checks out by build');
  assert.strictEqual((await checkEvmEscrow('http://x', ESC, { feeTo: W, expectChainId: 1 }, { fetchFn: stubNode(runtime, W, '0x1') })).ok, false, '...but is not used for deals until pinned');
  const js = read('js/escrow-evm.js');
  assert.match(js, /const c = await checkEvmEscrowBuild\(chain\.rpc, r\.receipt\.contractAddress, \{ feeTo \}\);/);
  assert.strictEqual((js.match(/checkEvmEscrowBuild\(/g) || []).length, 1, 'the build-only check is used for the deploy confirmation and nowhere else');
});

test('the pinned EVM escrows match the site config exactly (address and fee wallet)', async () => {
  const { ESCROW_DEPLOYMENTS, EVM_FEE_WALLET } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const { CHAINS } = await imp('kt/tools/cross-chain-swap/src/chains.js');
  const ctx = { window: {} };
  vm.runInNewContext(read('js/pools-config.js'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  const fromConfig = Object.entries(c.escrowEvm).filter(([, a]) => a).map(([key, a]) => [String(CHAINS[key].chainId), { escrow: a, feeTo: c.crossChain.feeTo[key] }]);
  // AB-108/AB-128: no exception any more (Koinos Tools 6c0315f dropped the old Base escrow)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ESCROW_DEPLOYMENTS)), Object.fromEntries(fromConfig));
  assert.strictEqual(EVM_FEE_WALLET, FEE, 'the EVM fee wallet in kt/ is the site\'s (AB-108)');
});

test('AB-108: the old Base escrow is refused on Base: it is not pinned, and its fee wallet is not the site\'s', async () => {
  const { checkEvmEscrow, ESCROW_DEPLOYMENTS } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const runtime = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json')).runtime;
  assert.ok(!JSON.stringify(ESCROW_DEPLOYMENTS).toLowerCase().includes(OLD_BASE_ESCROW.toLowerCase()), 'not pinned');
  const r = await checkEvmEscrow('http://x', OLD_BASE_ESCROW, { feeTo: FEE, expectChainId: 8453 }, { fetchFn: stubNode(runtime, OLD_WALLET) });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /not on this chain yet/);
});

test('custom tokens: kept per chain in this browser only, checked on load, at most 20, never priced, a tick every time', async () => {
  const { customTokens, saveCustomToken } = await imp('js/escrow-evm.js');
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
  const s = mem();
  const PEPE = '0x6982508145454Ce325dDbE47a25d4ec3d2311933';
  saveCustomToken('evm-1', { sym: 'PEPE', address: PEPE, decimals: 18 }, s);
  assert.deepStrictEqual(customTokens('evm-1', s), [{ sym: 'PEPE', address: PEPE, decimals: 18 }]);
  assert.deepStrictEqual(customTokens('evm-8453', s), [], 'per chain');
  saveCustomToken('evm-1', { sym: 'PEPE', address: PEPE.toLowerCase(), decimals: 18 }, s);
  assert.strictEqual(customTokens('evm-1', s).length, 1, 'the same address once');
  for (let i = 0; i < 19; i++) saveCustomToken('evm-1', { sym: `T${i}`, address: `0x${(i + 1).toString(16).padStart(40, '0')}`, decimals: 6 }, s);
  assert.throws(() => saveCustomToken('evm-1', { sym: 'X', address: `0x${'ab'.repeat(20)}`, decimals: 6 }, s), /At most 20/);
  // whatever is stored is checked again on load: bad entries are dropped
  const bad = mem();
  bad.setItem('afp-evm-custom-tokens', JSON.stringify({ 'evm-1': [
    { sym: 'OK', address: PEPE, decimals: 18 },
    { sym: 'x'.repeat(13), address: PEPE, decimals: 6 },
    { sym: 'ETH', address: '0x0000000000000000000000000000000000000000', decimals: 18 },
    { sym: 'D', address: PEPE, decimals: 99 },
    { sym: 'A', address: 'not an address', decimals: 6 },
    { sym: 'Ü', address: PEPE, decimals: 6 },
  ] }));
  assert.deepStrictEqual(customTokens('evm-1', bad).map((t) => t.sym), ['OK']);
  bad.setItem('afp-evm-custom-tokens', '{not json');
  assert.deepStrictEqual(customTokens('evm-1', bad), []);
  const src = read('js/escrow-evm.js');
  assert.match(src, /const priced = \(t\) => \(t\.custom \? '' : t\.sym\);/, 'a custom token is never priced, even if it calls itself USDC');
  assert.match(src, /if \(\(f\.give\.custom \|\| f\.get\.custom\) && !\$\('evm-make-custom-ok'\)\?\.checked\) throw/);
  assert.match(src, /if \(tick && !tick\.checked\) throw new Error\('Tick the box about the custom token first/);
  assert.match(read('escrow.html'), /id="evm-custom-addr"[\s\S]*id="evm-custom-add"/);
  assert.match(read('escrow.html'), /fake "USDC"/);
});

test('custom tokens: never treated as USDC or USDT (no cap for a fake USDC), never change a listed token, always shown with their address', async () => {
  const { escrowEvmFees } = await imp('js/p2p-fee.js');
  const { mergeTokens, customTokens } = await imp('js/escrow-evm.js');
  const usdc = (n) => ({ amount: BigInt(n) * 1_000_000n, sym: 'USDC', decimals: 6 });
  const fake = (n) => ({ amount: BigInt(n) * 1_000_000n, sym: '', decimals: 6 }); // how the page passes a custom side
  const f = escrowEvmFees({ network: 'mainnet', want: fake(1_000_000), sell: usdc(1_000_000) });
  assert.strictEqual(f.payFee, 1_500_000_000n, 'the custom side is never treated as USDC: 0.15% uncapped');
  assert.strictEqual(f.getFee, 30_000_000n, 'the real USDC side: at most 30');
  const LISTED = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const merged = mergeTokens([{ sym: 'USDC', address: LISTED, decimals: 6 }], [{ sym: 'USDC', address: LISTED.toLowerCase(), decimals: 18 }, { sym: 'USDC', address: '0x' + '12'.repeat(20), decimals: 6 }]);
  assert.deepStrictEqual(merged[0], { sym: 'USDC', address: LISTED, decimals: 6 }, 'a custom entry never changes the listed one');
  assert.strictEqual(merged.length, 2);
  assert.strictEqual(merged[1].custom, true);
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  store.setItem('afp-evm-custom-tokens', JSON.stringify({ 'evm-1': [{ sym: '   ', address: '0x' + '34'.repeat(20), decimals: 6 }, { sym: 'USDC ', address: '0x' + '35'.repeat(20), decimals: 6 }, { sym: 'A B', address: '0x' + '36'.repeat(20), decimals: 6 }] }));
  assert.deepStrictEqual(customTokens('evm-1', store).map((x) => x.sym), ['A B'], 'blank names and trailing spaces are refused');
  const src = read('js/escrow-evm.js');
  assert.match(src, /const label = \(t\) => \(t\.custom \? `\$\{t\.sym\} \(custom \$\{short\(t\.address\)\}\)` : t\.sym\);/);
  assert.match(src, /const fmt = [^\n]*label\(t\)/, 'amounts on cards and reviews name a custom token with its address');
  assert.match(src, /I checked it: add it as a custom token/, 'a deal card shows the token first, adds it only on a second press');
});

test('AB-102 + AB-110 (copied Koinos Tools library): the fee wallet is always checked, node answers are read strictly', async () => {
  const { ESCROW_SEL, checkEvmEscrow, readEvmDeal, buildEvmTake } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const { buildEvmApprove, readEvmToken, SEL } = await imp('kt/tools/cross-chain-swap/src/evm.js');
  const { CHAINS } = await imp('kt/tools/cross-chain-swap/src/chains.js');
  const runtime = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json')).runtime;
  const W = (v) => BigInt(v).toString(16).padStart(64, '0');
  const A = (a) => a.slice(2).toLowerCase().padStart(64, '0');
  const THIEF = '0xbad0000000000000000000000000000000000bad';
  const node = ({ chainId = '0x7a69', feeAnswer = `0x${A(FEE)}`, deal }) => async (_u, init) => {
    const { method, params } = JSON.parse(init.body);
    const result = method === 'eth_chainId' ? chainId : method === 'eth_getCode' ? runtime : params[0].data === ESCROW_SEL.feeTo ? feeAnswer : deal;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  // a copy paying a thief: refused when the page forgets the fee wallet; "any" only on a test network
  assert.match((await checkEvmEscrow('http://x', ESC, { expectChainId: 31337 }, { fetchFn: node({ feeAnswer: `0x${A(THIEF)}` }) })).reason, /did not say which fee wallet/);
  assert.strictEqual((await checkEvmEscrow('http://x', ESC, { anyFeeWallet: true, expectChainId: 31337 }, { fetchFn: node({}) })).ok, true);
  assert.strictEqual((await checkEvmEscrow('http://x', ESC, { anyFeeWallet: true, expectChainId: 1 }, { fetchFn: node({ chainId: '0x1' }) })).ok, false);
  // dirty or extra words from a lying node
  for (const feeAnswer of [`0x${'ff'.repeat(12)}${FEE.slice(2).toLowerCase()}`, `0x${A(FEE)}${A(THIEF)}`]) {
    assert.strictEqual((await checkEvmEscrow('http://x', ESC, { feeTo: FEE, expectChainId: 31337 }, { fetchFn: node({ feeAnswer }) })).ok, false);
  }
  const words = [A(FEE), A('0x0000000000000000000000000000000000000000'), A(ESC), W(1), A(ESC), W(2), W(1_800_000_000), W(1), W(0), W(1), W(0), W(0)];
  assert.strictEqual((await readEvmDeal('http://x', ESC, 1n, { fetchFn: node({ deal: `0x${words.join('')}` }) })).state, 'open');
  await assert.rejects(readEvmDeal('http://x', ESC, 1n, { fetchFn: node({ deal: `0x${words.join('')}${W(0)}` }) }), /No deal/);
  await assert.rejects(readEvmDeal('http://x', ESC, 1n, { fetchFn: node({ deal: `0x${['ff'.repeat(12) + FEE.slice(2).toLowerCase(), ...words.slice(1)].join('')}` }) }), /No deal/);
  // amounts must be BigInts; approvals never unlimited (0 still clears an old USDT allowance)
  assert.throws(() => buildEvmTake(ESC, { id: 1n, state: 'open', deadlineMs: Date.now() + 1e7, maker: FEE, sellToken: ESC, sellAmount: '1000', wantToken: ESC, wantAmount: '100' }, { payFee: 0n, getFee: 0n, template: 'afp-escrow-fee/3' }), /not read from the chain/);
  assert.throws(() => buildEvmApprove(ESC, ESC, 2n ** 256n - 1n), /never unlimited/);
  assert.strictEqual(buildEvmApprove(ESC, ESC, 0n).data.slice(-64), '0'.repeat(64));
  // token decimals and symbols from a lying node
  const tok = (decimals, symbol) => async (_u, init) => {
    const { method, params } = JSON.parse(init.body);
    const result = method === 'eth_getCode' ? '0x6000' : params[0].data === SEL.decimals ? decimals : symbol;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const str = (s) => { const h = Buffer.from(s).toString('hex'); return `0x${W(32)}${W(h.length / 2)}${h.padEnd(64, '0')}`; };
  await assert.rejects(readEvmToken('http://x', CHAINS['evm-31337'], ESC, { fetchFn: tok('-1', str('X')) }), /strange decimals/);
  const t = await readEvmToken('http://x', CHAINS['evm-31337'], ESC, { fetchFn: tok(`0x${W(6)}`, str('<b>"&')) });
  assert.ok(!/[<>"'&]/.test(t.symbol), t.symbol);
});

test('audit AB-101 (v2 sync): the creation check after a deploy wants exactly the published creation code + fee wallet, in a transaction that made this address', async () => {
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  const build = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json'));
  const HASH = `0x${'ab'.repeat(32)}`;
  const want = lib.escrowDeployData(build.bytecode, FEE);
  const nodeOf = ({ tx, receipt }) => async (_url, init) => {
    const { method } = JSON.parse(init.body);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: method === 'eth_getTransactionByHash' ? tx : receipt }), { headers: { 'content-type': 'application/json' } });
  };
  const ok = { tx: { to: null, input: want }, receipt: { status: '0x1', contractAddress: ESC } };
  const check = (o, feeTo = FEE) => lib.checkEvmEscrowCreation('http://n', ESC, HASH, { bytecode: build.bytecode, feeTo }, { fetchFn: nodeOf(o) });
  assert.deepStrictEqual(await check(ok), { ok: true });
  assert.match((await check({ ...ok, tx: { to: null, input: `${want}00` } })).reason, /not made with the published code/, 'anything extra in the creation input');
  assert.match((await check(ok, '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF')).reason, /not made with the published code/, 'another fee wallet');
  assert.match((await check({ ...ok, tx: { to: FEE, input: want } })).reason, /did not create a contract by itself/, 'made by another contract (a factory)');
  assert.match((await check({ ...ok, receipt: { status: '0x1', contractAddress: FEE } })).reason, /did not create this address/);
});

test('audit AB-124 (v3 sync): the old Base escrow (version 1) makes and takes no deals on this page; cancel and return stay', async () => {
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  const js = read('js/escrow-evm.js');
  assert.match(js, /state\.template = c\.template;/, 'the checked version is kept');
  assert.match(js, /if \(key !== state\.key \|\| checking !== state\.contract\) return;/, 'a late check for another chain or escrow is dropped');
  assert.match(js, /\$\('evm-review'\)\.disabled = !ready \|\| state\.template !== TAKES_DEALS;/, 'no new deal on version 1');
  assert.match(js, /if \(open && listed && state\.template === TAKES_DEALS && /, 'no Take button on version 1');
  assert.match(js, /buildEvmMake\([^)]*template: state\.template/, 'make names the version');
  assert.match(js, /buildEvmTake\([^)]*template: state\.template/, 'take names the version');
  assert.ok(/state\.ok = false;\n  state\.template = '';/.test(js), 'a chain change forgets the version');
  // the library itself refuses both on version 1, and an unknown version
  const deal = { id: 1n, state: 'open', deadlineMs: Date.now() + 1e7, maker: FEE, sellToken: ESC, sellAmount: 1000n, wantToken: ESC, wantAmount: 100n, taker: null };
  for (const template of [lib.RETIRED_TEMPLATE, '', undefined]) {
    assert.throws(() => lib.buildEvmTake(ESC, deal, { payFee: 0n, getFee: 0n, template }), /old escrow|Check the escrow first/);
    assert.throws(() => lib.buildEvmMake(ESC, { sellToken: ESC, sellAmount: 1n, wantToken: FEE, wantAmount: 1n, deadlineMs: Date.now() + 1e7, template }), /old escrow|Check the escrow first/);
  }
  // version 3's take names the maker and both sides, so a swapped deal is refused by the contract
  const tx = lib.buildEvmTake(ESC, deal, { payFee: 0n, getFee: 0n, template: lib.TAKES_DEALS });
  assert.strictEqual(tx.data.slice(0, 10), lib.ESCROW_SEL.take);
  assert.ok(tx.data.toLowerCase().includes(FEE.slice(2).toLowerCase()), 'the maker is in the take');
});
