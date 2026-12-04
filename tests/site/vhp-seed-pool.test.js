// Carl's rule (2026-12-04): no real amount of VHP in pools, but the owner may create a small KOIN/VHP seed pool.
// The Owner panel's "Create a pool" therefore allows the real VHP token, still refuses KOINDX, and refuses any
// other token that calls itself VHP (anyone can make a token with any name).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');

const VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const m = src.match(/const VHP_ID = '([^']+)';\n\s*const blocked = (t => [^\n]+);/);
assert.ok(m, 'pools.js defines VHP_ID and blocked()');
const blocked = new Function('VHP_ID', `return ${m[2].replace(/;$/, '')}`)(m[1]);

test('the real VHP token can be pooled', () => {
  assert.strictEqual(m[1], VHP);
  assert.strictEqual(!!blocked({ sym: 'VHP', id: VHP }), false);
});
test('a fake token named VHP is refused', () => {
  assert.strictEqual(!!blocked({ sym: 'VHP', id: '1FakeVhpTokenAddressxxxxxxxxxxxxx' }), true);
  assert.strictEqual(!!blocked({ sym: 'vhp', id: '1FakeVhpTokenAddressxxxxxxxxxxxxx' }), true);
});
test('KOINDX pools stay refused, other tokens are fine', () => {
  assert.strictEqual(!!blocked({ sym: 'KOINDX', id: '1Any' }), true);
  assert.strictEqual(!!blocked({ sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }), false);
});
