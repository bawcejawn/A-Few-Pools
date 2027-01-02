// Display bugs found in the 2027-01-02 field test of the live site.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const F = require('../../js/token-finder.js');
require('../../js/koin-value.js');
const KV = globalThis.KoinValue || require('../../js/koin-value.js');
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';

const ours = { prices_usd: { KOIN: 0.01, vUSDC: 1 }, pools: [
  { token_a: { symbol: 'KOIN', id: KOIN, amount: '35000' }, token_b: { symbol: 'vUSDC', id: VUSDC, amount: '350' }, fee_percent: 3, usd: 700, priced: 'both' },
  { token_a: { symbol: 'VHP', id: VHP, amount: '100' }, token_b: { symbol: 'KOIN', id: KOIN, amount: '100' }, fee_percent: 1, usd: 1, priced: 'one side' },
] };

test('a pool with a dollar price on one side only does not halve its token\'s price', () => {
  const t = F.build({ ours, kv: KV }).get(VHP);
  assert.ok(Math.abs(t.price - 0.01) < 1e-9, `VHP trades 1:1 with KOIN at $0.01, got $${t.price}`);
});

test('Launch page: something that is no address says so, and a failed check never stays on "Checking"', () => {
  const L = require('../../js/launch-rules.js');
  assert.match(L.checkPair(KOIN, 'garbage', [KOIN]).reason, /not a Koinos token address/);
  assert.match(L.checkPair(KOIN, KOIN, [KOIN]).reason, /different token/);
  assert.match(src('js/launch.js'), /try \{ r = await readAll\(base, token\); \} catch \(e\) \{[\s\S]{0,160}Could not read this token[\s\S]{0,160}throw e;/);
});

test('the totals wait until every pool is known', () => {
  const s = src('js/pools.js');
  assert.match(s, /if \(!FOUND\) for \(const id of \['sPools', 'sTvl'\]\) \$\(id\)\.textContent = '…'/);
  assert.match(s, /console\.warn\('discover', e\)\)\.then\(\(\) => \{ if \(!FOUND\) \{ FOUND = true; \w+\(\); \} \}\)/, 'a failed search shows what was read');
  assert.match(s, /first\.catch\(\(\) => \{\}\)\.then\(discover\)/, 'the search does not wait for the statistics file');
});
