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
  assert.strictEqual(v, '1.14'); // 1.14 (2026-12-22, AB-216): the Koinos contracts take the fees and set their caps; upgrade delay 48 h in v4, 24 h from v5. 1.13 (2026-12-19): section 15 says Pocket Signer is a separate tool with its own terms. 1.12 (2026-12-16, AB-108/074): one escrow fee rule, 0.15% of each side in any token, only stablecoins capped at 30 tokens a side. 1.11 (2026-12-16, AB-108): the first Base escrow is no longer shown (its fee wallet is not the operator's); every EVM fee goes to the 7A address. 1.10 (2026-12-10, AB-054): Baskets (6B), liquidity locks (6C), the first Koinos escrow (6D), every outside service in 15. 1.9 (2026-12-08): cross-chain, the other chain's 0.15% goes to that chain's fee wallet in the claim. 1.8 (2026-12-06): Escrow / Cross-chain swap fee (0.15% each side, $30 cap), listing fee, network fees are yours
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

test('AB-054: the Terms cover Baskets and the owner\'s powers, liquidity locks, the first Koinos escrow, and every outside service', () => {
  const sec = id => ((terms.split(new RegExp('id="' + id + '"'))[1] || '').split(/<h2\b/)[0] || '').replace(/<[^>]+>/g, ' ');
  const b = sec('s6b'), l = sec('s6c'), e = sec('s6d');
  assert.match(b, /175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch/);
  assert.match(b, /request fee is never refunded/); assert.match(b, /sponsor/i); assert.match(b, /not a recommendation/);
  assert.match(b, /replace the contract's code/); assert.match(b, /wallet payments go to/);
  assert.match(l, /no owner and no admin/); assert.match(l, /14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U/); assert.match(l, /only as strong as the pool contract/);
  assert.match(e, /1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ/); assert.match(e, /stopped making new deals/); assert.match(e, /cannot move, rescue or refund/);
  // section 15 names every outside service a page lets the browser contact (connect-src of every page)
  const s15 = sec('s15').toLowerCase();
  const nameOf = host => (/githubusercontent\.com$|github\.com$/.test(host) ? 'github' : host.split('.').slice(-2)[0]);
  const missing = [];
  for (const f of fs.readdirSync(root).filter(x => x.endsWith('.html'))) {
    const csp = (fs.readFileSync(path.join(root, f), 'utf8').match(/connect-src([^;"]*)/) || [])[1] || '';
    for (const m of csp.matchAll(/(?:https|wss):\/\/([a-z0-9.-]+)/gi)) {
      const n = nameOf(m[1].toLowerCase()), alias = { 'avax-test': 'avalanche', avax: 'avalanche', 'polygon-rpc': 'polygon' }[n] || n;
      if (!s15.includes(alias) && !missing.includes(`${n} (${f})`)) missing.push(`${n} (${f})`);
    }
  }
  assert.deepStrictEqual(missing, []);
});
