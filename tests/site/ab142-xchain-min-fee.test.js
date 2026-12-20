// AB-142: on mainnet the cross-chain page refuses an EVM lock whose A Few Pools fee is far BELOW what the page sets
// (a lock made outside the page with fee 0 would skip the fee wallet); the upper check is unchanged; test networks and
// unpriced tokens (the page itself sets 0 there) have no minimum.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const js = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'xchain-page.js'), 'utf8');
const src = js.slice(js.indexOf('function evmFeeProblems('), js.indexOf('// Plain words for an EVM lock\'s fee'));

function load(ours, mainnet = true) {
  const ctx = { isMainnet: () => mainnet, evmLockFee: () => ours, amountText: (x) => String(x) };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.f = evmFeeProblems;', ctx);
  return (fee, amount = 1000000n) => ctx.f({ kind: 'evm' }, { fee, amount, token: '0xT' }, { decimals: 6 }, {});
}

test('AB-142: mainnet: a 0 fee (or far below the page\'s) is refused; 90% of it and up to 110% pass', () => {
  const f = load(1500n);
  assert.match(f(0n).join(' '), /less than this page sets/);
  assert.match(f(1349n).join(' '), /less than this page sets/);
  assert.strictEqual(f(1350n).length, 0);
  assert.strictEqual(f(1500n).length, 0);
  assert.strictEqual(f(1651n).length, 0);
  assert.match(f(1652n).join(' '), /more than 0\.15%/);
});

test('AB-142: no minimum where the page itself sets no fee (unpriced token), nor on test networks', () => {
  assert.strictEqual(load(0n)(0n).length, 0);
  assert.strictEqual(load(1500n, false)(0n).length, 0);
  assert.match(load(1500n, false)(2000n).join(' '), /over 0\.15%/);
});

test('AB-142: Koinos locks are not judged here', () => {
  const ctx = { isMainnet: () => true, evmLockFee: () => 1500n, amountText: String };
  vm.createContext(ctx); vm.runInContext(src + '\nthis.f = evmFeeProblems;', ctx);
  assert.strictEqual(ctx.f({ kind: 'koinos' }, { fee: 0n, amount: 1n }, {}, {}).length, 0);
});
