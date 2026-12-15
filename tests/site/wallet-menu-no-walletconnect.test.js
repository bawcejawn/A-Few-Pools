// Carl 2026-12-09: WalletConnect leaves the Connect wallet menu. Koinos: Kondor and KOIN Vault (and Pocket Signer
// once it ships); other chains: MetaMask. An account already connected through WalletConnect still signs as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

test('the Connect wallet menu offers no WalletConnect item', () => {
  const nav = read('js/site-nav.js');
  assert.ok(!/wConnectWC|WalletConnect/.test(nav));
  for (const k of ['wConnect', 'wConnectKV', 'wConnectPS', 'mm']) assert.ok(nav.includes(`data-k="${k}"`), k);
});
test('?connect=wc from another page does nothing', () => {
  assert.ok(!/wc: 'wConnectWC'/.test(read('js/app.js')));
});
test('an account already connected through WalletConnect can still sign', () => {
  assert.match(read('js/pools.js'), /wcMode \? await wcSigner\(W\.address\)/);
});
