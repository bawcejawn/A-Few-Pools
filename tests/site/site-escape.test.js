// AB-039 (site part): wallet/node values never go into HTML raw; a crafted ?efrom= can't break the Ethereum tab;
// the routing test hook is not exposed on the live site.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('account pickers escape the wallet-supplied address', () => {
  for (const f of ['js/wallet.js', 'js/pools.js']) {
    assert.ok(!/<option value="\$\{a\.address\}">/.test(src(f)), f + ' puts a raw address into HTML');
    assert.ok(/<option value="\$\{esc\(a\.address\)\}">/.test(src(f)), f + ' escapes the address');
  }
});

test('the VHP trades table shows only letters and digits of the node-supplied transaction id', () => {
  assert.match(src('js/vhp.js'), /id\.slice\(6,14\)\.replace\(\/\[\^0-9a-zA-Z\]\/g,''\)/);
});

test('Ethereum prefill only accepts real token keys (?efrom=constructor is ignored)', () => {
  const s = src('js/eth-swap.js');
  assert.ok(/Object\.hasOwn\(T, ef \|\| ''\) && Object\.hasOwn\(T, et \|\| ''\)/.test(s));
  assert.ok(!/if \(T\[ef\] && T\[et\]/.test(s));
});

test('window.AFPSwapTest exists only when a test asks for it', () => {
  const run = flag => {
    const ctx = { console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
      document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
    if (flag) ctx.AFP_TEST = true;
    ctx.window = ctx; ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
    vm.createContext(ctx);
    vm.runInContext(src('js/swap.js'), ctx, { filename: 'swap.js' });
    return ctx.AFPSwapTest;
  };
  assert.strictEqual(run(false), undefined, 'live site: no test hook');
  assert.ok(run(true), 'tests still get it');
});
