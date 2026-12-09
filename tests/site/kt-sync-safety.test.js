'use strict';
// Safety checks copied from Koinos Tools main into our kt/ copy (escrow amounts AB-037, cross-chain receiving addresses).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
globalThis.window = globalThis;
globalThis.self = globalThis;
for (const f of ['vendor/long-5.3.2.js', 'vendor/koilib-10.0.0.min.js']) vm.runInThisContext(read(f));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

test('escrow amounts: a decimal comma is refused, never dropped (1,5 is not 15); thousands with a dot still work', async () => {
  const { parseAmount } = await imp('kt/tools/escrow/src/escrow.js');
  assert.throws(() => parseAmount('1,5', 8), /Use a dot for decimals/);
  assert.throws(() => parseAmount('1,500', 8), /Use a dot for decimals/);
  assert.strictEqual(parseAmount('1.5', 8), 150000000n);
  assert.strictEqual(parseAmount('1,500.5', 8), 150050000000n);
});

test('cross-chain: two EVM chains with the same receiving address on both sides are refused', async () => {
  const { checkOffer } = await imp('kt/tools/cross-chain-swap/src/swap.js');
  const H = '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB';
  const offer = {
    v: 1, give: { chain: 'evm-31337', contract: H, token: 'native', amount: '1' }, want: { chain: 'evm-84532', contract: H, token: 'native', amount: '2' },
    makerReceive: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', takerReceive: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', hashlock: 'ab'.repeat(32), makerLock: '1', makerDeadline: 1,
  };
  assert.strictEqual(checkOffer(offer).want.chain, 'evm-84532');
  assert.throws(() => checkOffer({ ...offer, takerReceive: offer.makerReceive.toLowerCase() }), /receiving addresses are the same/);
});
