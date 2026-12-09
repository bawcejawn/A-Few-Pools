// Audit lead AFP-O01: on a mainnet the cross-chain page uses only the swap contract listed in js/pools-config.js
// (crossChain.deployments), never an address an offer link names, even one running the same code.
// Run: node --test tests/site/xchain-pin.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const KOIN_HTLC = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const OTHER_KOINOS = '1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe';
const EVM_HTLC = '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB';
const OTHER_EVM = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';

test('AFP-O01: on a mainnet only the listed swap contract, in every letter case for EVM, exact for Koinos', async () => {
  const { CHAINS, assertListedContract, assertCanLock } = await imp('kt/tools/cross-chain-swap/src/chains.js');
  const deployments = { 'koinos-mainnet': KOIN_HTLC, 'evm-8453': EVM_HTLC };
  const base = CHAINS['evm-8453'];
  const koinos = CHAINS['koinos-mainnet'];
  assert.doesNotThrow(() => assertListedContract(base, EVM_HTLC.toLowerCase(), { deployments }));
  assert.doesNotThrow(() => assertListedContract(koinos, KOIN_HTLC, { deployments }));
  assert.throws(() => assertListedContract(base, OTHER_EVM, { deployments }), /only the swap contract/);
  assert.throws(() => assertListedContract(koinos, OTHER_KOINOS, { deployments }), /only the swap contract/);
  // pools-config lists none today: this line changes in the reviewed PR that lists Carl's contracts
  assert.throws(() => assertListedContract(base, EVM_HTLC), /No swap contract is listed/, 'pools-config lists none today');
  for (const c of Object.values(CHAINS).filter((x) => x.network === 'test')) assert.doesNotThrow(() => assertListedContract(c, OTHER_EVM));
  assert.throws(() => assertCanLock(base, { swaps: true, deployments, contract: OTHER_EVM }), /only the swap contract/);
  assert.doesNotThrow(() => assertCanLock(base, { swaps: true, deployments, contract: EVM_HTLC }));
});

test('AFP-O01: the page checks an offer\'s contracts against the listed ones first, and every new lock names its contract', () => {
  const page = read('js/xchain-page.js');
  assert.match(page, /async function checkContract\(chain, address\) \{\s*\/\/[^\n]*\n\s*try \{\s*assertListedContract\(chain, address\);/);
  assert.match(page, /assertCanLock\(chain, \{ contract \}\);\s*if \(!sameAddress\(token, NATIVE\)\)/);
  // and an offer link naming another contract was already refused when read (checkOffer)
  assert.match(read('kt/tools/cross-chain-swap/src/swap.js'), /if \(!listed \|\| !same\(x\.chain, listed, x\.contract\)\) throw/);
});

test('AFP-O01: every new lock and approval on a mainnet goes only to the listed contract (the send functions themselves)', async () => {
  // the pages load the pinned koilib bundle first; koinos.js needs it
  const vm = require('node:vm');
  globalThis.window = globalThis;
  globalThis.self = globalThis;
  for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
  const { CHAINS } = await imp('kt/tools/cross-chain-swap/src/chains.js');
  const EVM_LIB = await imp('kt/tools/cross-chain-swap/src/evm.js');
  const KOINOS_LIB = await imp('kt/tools/cross-chain-swap/src/koinos.js');
  const PIN_DEPLOYMENTS = { 'koinos-mainnet': KOIN_HTLC, 'evm-8453': EVM_HTLC };
  const [PIN_EVM_CHAIN, PIN_KOINOS_CHAIN] = [CHAINS['evm-8453'], CHAINS['koinos-mainnet']];
  const [PIN_OTHER_EVM, PIN_TOKEN, PIN_EVM_HTLC, PIN_OTHER_KOINOS, PIN_KOIN, PIN_KOINOS_HTLC] = [OTHER_EVM, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', EVM_HTLC, OTHER_KOINOS, '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', KOIN_HTLC];
  // behaviour: the gates in the send functions (test-only lockRules turn the switch on with listed contracts)
  const { buildEvmApprove: approveTx, buildEvmLock, sendEvmTx, sendWalletTx } = EVM_LIB;
  const { sendKoinosAction } = KOINOS_LIB;
  const rules = { swaps: true, deployments: PIN_DEPLOYMENTS };
  const touched = [];
  const wallet = { request: async ({ method }) => { touched.push(method); throw new Error('reached the wallet'); } };
  const fetchStub = globalThis.fetch;
  globalThis.fetch = async () => { touched.push('node'); throw new Error('reached the node'); };
  try {
    const send = (fn, tx) => fn({ wallet, url: 'http://x', chain: PIN_EVM_CHAIN, from: PIN_OTHER_EVM, tx, sleep: async () => {}, lockRules: rules });
    const lock = (to) => buildEvmLock(to, { receiver: PIN_OTHER_EVM, token: PIN_TOKEN, amount: 5n, hashlock: '0x' + '11'.repeat(32), deadlineMs: Date.now() + 86400_000 });
    await assert.rejects(send(sendEvmTx, approveTx(PIN_TOKEN, PIN_OTHER_EVM, 5n)), /only the swap contract/, 'approve to another spender');
    await assert.rejects(send(sendWalletTx, lock(PIN_OTHER_EVM)), /only the swap contract/, 'lock into another contract');
    const dirty = approveTx(PIN_TOKEN, PIN_EVM_HTLC, 5n);
    await assert.rejects(send(sendEvmTx, { ...dirty, data: dirty.data.slice(0, 10) + 'ff' + dirty.data.slice(12) }), /only the swap contract/, 'a spender word with dirty upper bytes');
    assert.deepEqual(touched, [], 'refused before the node or the wallet is asked');
    await assert.rejects(send(sendEvmTx, approveTx(PIN_TOKEN, PIN_EVM_HTLC, 5n)), /reached|Could not reach the node/, 'the listed spender goes on');
    await assert.rejects(send(sendWalletTx, lock(PIN_EVM_HTLC)), /reached|Could not reach the node/, 'the listed contract goes on');
    touched.length = 0;
    const provider = { getChainId: async () => { touched.push('koinos node'); throw new Error('reached the node'); } };
    const signer = { getAddress: () => { touched.push('kondor'); return PIN_OTHER_KOINOS; } };
    const klock = (htlc) => sendKoinosAction({ provider, nodeUrl: 'http://x', signer, htlc, action: 'lock', chain: PIN_KOINOS_CHAIN, lockRules: rules, args: { sender: PIN_OTHER_KOINOS, receiver: PIN_OTHER_KOINOS, token: PIN_KOIN, amount: 1n, hashlock: '11'.repeat(32), deadline: Date.now() + 86400_000 } });
    await assert.rejects(klock(PIN_OTHER_KOINOS), /only the swap contract/);
    assert.deepEqual(touched, []);
    await assert.rejects(klock(PIN_KOINOS_HTLC), /reached|Could not reach the node/, 'the listed Koinos contract goes on');
  } finally {
    globalThis.fetch = fetchStub;
  }
});
