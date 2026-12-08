// AB-037 (+ the fee and exit changes shipped with the v3 contract): Terms 1.6 match what the code does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const terms = fs.readFileSync(path.join(root, 'terms.html'), 'utf8');
const gate = fs.readFileSync(path.join(root, 'js', 'terms-gate.js'), 'utf8');

test('the Terms page and the agree dialog carry the same version', () => {
  const v = (gate.match(/const VERSION = '([\d.]+)'/) || [])[1];
  assert.strictEqual(v, '1.9'); // 1.9 (2026-12-08): cross-chain, the other chain's 0.15% goes to that chain's fee wallet in the claim. 1.8 (2026-12-06): Escrow / Cross-chain swap fee (0.15% each side, $30 cap), listing fee, network fees are yours
  assert.match(terms, new RegExp('Version ' + v.replace('.', '\\.') + ' ·'));
});
test('the agree dialog no longer says the contract key can move pool tokens (v1 text)', () => {
  assert.doesNotMatch(gate, /can replace its code and move the tokens it holds/);
  assert.match(gate, /contract key can not move pool tokens directly/);
});
test('section 6 does not promise minutes between announcement and upload, and describes the emergency exit', () => {
  assert.doesNotMatch(terms, /within minutes/);
  assert.match(terms, /very next block/);
  assert.match(terms, /Emergency exit/);
  assert.match(terms, /claim that recorded amount later, to any address/);
});
test('7A: fees in pool tokens go into the pools, Ethereum fees are sent in the token paid with', () => {
  assert.match(terms, /fees received in KOIN, vETH, vUSDT or vUSDC to A Few Pools\s+pools/);
  assert.doesNotMatch(terms, /converts fees received in tokens other than KOIN into KOIN/);
  assert.match(terms, /in the token you pay with \(ETH, USDT, USDC or vKOIN\)/);
  assert.doesNotMatch(terms, /paid as ETH to the operator's address/);
});
test('the new text makes no return promise', () => {
  assert.doesNotMatch(terms + gate, /\b(earn|earns|earning|yield|APY|guaranteed)\b/i);
});
test('Terms 1.6 names the v3 owner handover among the operator powers', () => {
  const t = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'terms.html'), 'utf8');
  assert.match(t, /hand the owner role to another wallet, which must accept it/);
});

test('7A (1.7): the fee is in the token paid with only for the six tokens, otherwise out of what you receive; UP fees are kept', () => {
  assert.match(terms, /when the token you pay with is KOIN, VHP, UP, vETH, vUSDT or vUSDC, the aggregator fee is 0\.1% of the amount you pay/);
  assert.match(terms, /0\.1% of what the swap gives you, taken right after it in the token you receive/);
  assert.match(terms, /a swap between two other tokens has no aggregator fee/);
  assert.match(terms, /keeps fees received in UP or VHP/);
});
