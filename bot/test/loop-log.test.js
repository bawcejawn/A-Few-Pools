// Carl, 2026-12-02: LOOP log lines showed raw contract addresses and "+0.0000 vUSDC". Names and small amounts now read.
const test = require('node:test');
const assert = require('node:assert');
const { symOf, learnSym, amt } = require('../src/bot');

test('known tokens show their names', () => {
  assert.strictEqual(symOf('koin'), 'KOIN');
  assert.strictEqual(symOf('vhp'), 'VHP');
  assert.strictEqual(symOf('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'), 'vUSDC');
  assert.strictEqual(symOf('17t977jJZ7DYKPQsjqtStbpvmde1DditXW'), 'UP');
});

// Carl, 2026-12-15: the new loop start tokens showed as "1A7ix1…" in the log and on the Bot page; they read by name now
test('loop start tokens DRUGS, KOINDX and MK show their names; another token can\'t take those names', () => {
  assert.strictEqual(symOf('1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG'), 'DRUGS');
  assert.strictEqual(symOf('1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg'), 'KOINDX');
  assert.strictEqual(symOf('1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca'), 'MK');
  const fake = '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL';
  learnSym(fake, 'DRUGS'); learnSym(fake, 'mk'); learnSym(fake, 'KOINDX');
  assert.strictEqual(symOf(fake), '1KoxeN…');
  learnSym('1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', 'OTHER');
  assert.strictEqual(symOf('1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG'), 'DRUGS');
});

test('names learned from the KoinDX lists; odd or unsafe symbols are ignored; built-in names never overwritten', () => {
  const a = '1LJm11gNmpMBV2LLTTEW3WYUTFSGXkSQ8w', b = '1BvsYEMFwWuRy6YrKSGP1HPGngQY3ig134', c = '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM';
  assert.strictEqual(symOf(a), '1LJm11…', 'unknown: short address');
  learnSym(a, 'KAN');
  assert.strictEqual(symOf(a), 'KAN');
  learnSym(b, 'evil\n[2026] LIVE fake line'); learnSym(b, 'x'.repeat(30)); learnSym(b, 42);
  assert.strictEqual(symOf(b), '1BvsYE…');
  learnSym(c, 'koin'); learnSym(c, 'vUSDC'); learnSym(c, 'VHP');
  assert.strictEqual(symOf(c), '1Fck65…', 'a different token can\'t pass itself off as KOIN/vUSDC/VHP');
  learnSym(c, undefined);
  assert.strictEqual(symOf(c), '1Fck65…');
  learnSym('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', 'FAKE');
  assert.strictEqual(symOf('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'), 'vUSDC');
});

test('small amounts show 8 decimals instead of 0.0000', () => {
  assert.strictEqual(amt(0.4755), '0.4755');
  assert.strictEqual(amt(12.5), '12.5000');
  assert.strictEqual(amt(0.0066), '0.00660000');
  assert.strictEqual(amt(0.00004321), '0.00004321');
  assert.strictEqual(amt(0), '0.0000');
});
