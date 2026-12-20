// AB-143: the owner's create-pool form takes its suggested price from the chain (our KOIN pools' reserves), never from
// the KoinDX API, and the create + first deposit review warns when the starting price is far from the chain price.
// AB-146(3): a deposit (two-token add and one-token "zap") sets both allowances to the pool back to 0 at the end of
// the same transaction, so no allowance to the upgradeable pool is left behind.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const pools = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');
const between = (a, b) => pools.slice(pools.indexOf(a), pools.indexOf(b, pools.indexOf(a) + a.length));

test('AB-143: the create form fills the second amount from the chain price only', () => {
  const cp = pools.match(/const cPrice = [^\n]+/)[0];
  assert.match(cp, /chainRatio\(a, b\)/);
  assert.doesNotMatch(cp, /pxOf|mkt\(/, 'no KoinDX API price');
});

test('AB-143: create with a first deposit compares the starting price with the chain and warns', () => {
  const fn = between('async function doCreate(', '\n  }\n');
  assert.match(fn, /await loadChainKoin\(\);[^\n]*\n[^\n]*ref = chainRatio\(A\.sym, B\.sym\)/, 'fresh chain prices first');
  assert.match(fn, /gap > 10 \?/);
  assert.match(fn, /No price for \$\{A\.sym\} against \$\{B\.sym\} could be read from the chain/);
  assert.match(fn, /warn: priceWarn \+ warn/);
  assert.doesNotMatch(fn, /KoinDX price/);
});

test('AB-146(3): every deposit ends with approve(pool, 0) for both tokens, after add_liquidity', () => {
  assert.match(pools, /const unapprove = sym => op\(token\(sym\), 'approve', \{ owner: W\.address, spender: CONTRACT, value: '0' \}\);/);
  const add = between('async function doAdd(', 'await send(ops');
  assert.ok(add.indexOf("'add_liquidity'") < add.indexOf('await unapprove(s.p.A), await unapprove(s.p.B)'), 'add: after add_liquidity');
  const zap = between('async function doZap(', 'await send(ops');
  assert.ok(zap.indexOf("'add_liquidity'") > 0 && zap.indexOf("'add_liquidity'") < zap.indexOf('await unapprove(z.inSym), await unapprove(z.outSym)'), 'zap: after add_liquidity');
});
