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
  assert.strictEqual(sha, '4c4e8066ddc1760eae672aa0695cecd8fb676e6d8e9e1d85700f6187e1fa592d', 'Koinos Tools PR 158');
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  assert.deepStrictEqual(lib.ESCROW_RUNTIME, { [sha]: 'afp-escrow-fee/1' });
  const build = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json'));
  assert.strictEqual(build.template, 'afp-escrow-fee/1');
  assert.strictEqual(crypto.createHash('sha256').update(Buffer.from(build.runtime.slice(2), 'hex')).digest('hex'), sha);
  assert.ok(build.bytecode.includes(build.runtime.slice(2)), 'the creation code deploys exactly that runtime');
  assert.match(read('kt/tools/escrow/src/evm-escrow.js'), /Copied from Koinos Tools/);
});

test('fee: 0.15% of each priced side, at most $30 together; unpriced side free; test networks free', async () => {
  const { escrowEvmFees } = await imp('js/p2p-fee.js');
  const usdc = (n) => ({ amount: BigInt(n) * 10n ** 6n, sym: 'USDC', decimals: 6 });
  const eth = (n) => ({ amount: BigInt(n) * 10n ** 18n, sym: 'ETH', decimals: 18 });
  const small = escrowEvmFees({ network: 'mainnet', want: usdc(3000), sell: eth(1) }, { ethUsd: 3000 });
  assert.deepStrictEqual([small.payFee, small.getFee], [4_500_000n, 1_500_000_000_000_000n], '$4.50 + $4.50');
  const big = escrowEvmFees({ network: 'mainnet', want: usdc(30000), sell: eth(10) }, { ethUsd: 3000 });
  assert.deepStrictEqual([big.payFee, big.getFee, big.usdMicro], [15_000_000n, 5_000_000_000_000_000n, 30_000_000n], 'capped at $30, both shrunk alike');
  const noPrice = escrowEvmFees({ network: 'mainnet', want: usdc(100), sell: eth(1) }, {});
  assert.deepStrictEqual([noPrice.payFee, noPrice.getFee], [150_000n, 0n], 'no ETH price read: ETH side not charged');
  const odd = escrowEvmFees({ network: 'mainnet', want: { amount: 10n ** 18n, sym: 'PEPE', decimals: 18 }, sell: usdc(10) }, { ethUsd: 3000 });
  assert.strictEqual(odd.payFee, 0n);
  const t = escrowEvmFees({ network: 'test', want: usdc(3000), sell: eth(1) }, { ethUsd: 3000 });
  assert.deepStrictEqual([t.payFee, t.getFee], [0n, 0n], 'the Terms: nothing charged on test networks');
  // never above what the contract allows (0.15% of each side)
  const lib = await imp('kt/tools/escrow/src/evm-escrow.js');
  assert.ok(small.payFee <= lib.maxEscrowFee(usdc(3000).amount) && small.getFee <= lib.maxEscrowFee(eth(1).amount));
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
  assert.match(cfg, /escrowEvm: \{ 'evm-8453': '0x[0-9a-fA-F]{40}' \}/, 'an EVM escrow is live only once Carl put it on a chain and a PR lists it (Base, 2026-12-08)');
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
  assert.match(js, /checkEvmEscrow\(state\.chain\.rpc, state\.contract, \{ feeTo: want \}\)/, 'code and fee wallet checked');
  assert.match(js, /wrapped\.kinds = \[\.\.\.\(Array\.isArray\(base\?\.kinds\) \? base\.kinds : \[\]\), 'mm', 'mm-off'\]/, 'keeps the Koinos kinds');
  assert.match(read('terms.html'), /On the Escrow swap on Base and Ethereum, the escrow contract pays the fee to the operator's fee wallet on that chain/);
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
  assert.match(js, /ESCROW_RUNTIME\[runtimeSha\] !== 'afp-escrow-fee\/1'/, 'deploy checks the build before any gas');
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

test('the EVM fee wallet is Carl\'s one MetaMask address on every EVM mainnet, and switches nothing on by itself', () => {
  globalThis.window = globalThis;
  delete globalThis.POOLS_CONFIG;
  vm.runInThisContext(read('js/pools-config.js'));
  const c = globalThis.POOLS_CONFIG;
  const W = '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF';
  assert.deepStrictEqual(Object.keys(c.crossChain.feeTo).sort(), ['evm-1', 'evm-10', 'evm-137', 'evm-42161', 'evm-43114', 'evm-56', 'evm-8453']);
  for (const v of Object.values(c.crossChain.feeTo)) assert.strictEqual(v, W);
  assert.strictEqual(c.crossChain.mainnet, false);
  assert.deepStrictEqual(c.crossChain.deployments, {});
  assert.deepStrictEqual(Object.keys(c.escrowEvm), ['evm-8453'], 'only Base, the chain Carl put the escrow on');
});

test('site config: the escrow is live on Base only, at the address Carl put it, paying the EVM fee wallet', () => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js', 'pools-config.js'), 'utf8'), ctx);
  const c = ctx.window.POOLS_CONFIG;
  // checked 2026-12-08 on basescan: creation tx 0xf6aacdc6…f059 succeeded, runtime code starts and ends as
  // build/EscrowFee.json (afp-escrow-fee/1), constructor argument = the fee wallet below
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.escrowEvm)), { 'evm-8453': '0xeE974e00E1bc9cF38bB6315c801076a9183e08a7' });
  assert.strictEqual(c.crossChain.feeTo['evm-8453'], '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF');
});

test('the page refuses an escrow whose code or fee wallet is not ours (checkEvmEscrow with a stand-in node)', async () => {
  const { checkEvmEscrow } = await imp('kt/tools/escrow/src/evm-escrow.js');
  const runtime = JSON.parse(read('kt/tools/escrow/evm/EscrowFee.json')).runtime;
  const W = '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF';
  const node = (code, feeTo) => async (url, opts) => {
    const b = JSON.parse(opts.body);
    const result = b.method === 'eth_getCode' ? code : `0x${feeTo.slice(2).toLowerCase().padStart(64, '0')}`;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: b.id, result }) };
  };
  const E = '0xeE974e00E1bc9cF38bB6315c801076a9183e08a7';
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W }, { fetchFn: node(runtime, W) })).ok, true);
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W }, { fetchFn: node('0x', W) })).ok, false, 'no code');
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W }, { fetchFn: node(`${runtime}00`, W) })).ok, false, 'other code');
  assert.strictEqual((await checkEvmEscrow('http://x', E, { feeTo: W }, { fetchFn: node(runtime, '0x1111111111111111111111111111111111111111') })).ok, false, 'another fee wallet');
});
