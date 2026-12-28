// Carl's rule (2026-12-04): no real amount of VHP in pools, but the owner may create a small KOIN/VHP seed pool.
// The Owner panel's "Create a pool" therefore allows the real VHP token and, since 2026-12-22 (Carl), the real
// KOINDX token, and refuses any other token that uses either name (anyone can make a token with any name).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');

const VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const m = src.match(/const VHP_ID = '([^']+)';\n\s*const KOINDX_ID = '([^']+)';\n\s*const blocked = (t => [^\n]+);/);
assert.ok(m, 'pools.js defines VHP_ID, KOINDX_ID and blocked()');
const blocked = new Function('VHP_ID', 'KOINDX_ID', `return ${m[3].replace(/;$/, '')}`)(m[1], m[2]);

test('the real VHP token can be pooled', () => {
  assert.strictEqual(m[1], VHP);
  assert.strictEqual(!!blocked({ sym: 'VHP', id: VHP }), false);
});
test('a fake token named VHP is refused', () => {
  assert.strictEqual(!!blocked({ sym: 'VHP', id: '1FakeVhpTokenAddressxxxxxxxxxxxxx' }), true);
  assert.strictEqual(!!blocked({ sym: 'vhp', id: '1FakeVhpTokenAddressxxxxxxxxxxxxx' }), true);
});
test('only the real KOINDX can be pooled; a fake one is refused, also under the page\'s name for a second token; other tokens are fine', () => {
  assert.strictEqual(m[2], '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg');
  assert.strictEqual(!!blocked({ sym: 'KOINDX', id: m[2] }), false);
  for (const sym of ['KOINDX', 'koindx', 'KOINDX·hpdg']) assert.strictEqual(!!blocked({ sym, id: '1Any' }), true, sym);
  assert.strictEqual(!!blocked({ sym: 'VHP·w7Na', id: '1Any' }), true);
  assert.strictEqual(!!blocked({ sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }), false);
});
