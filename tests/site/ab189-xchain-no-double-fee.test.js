// AB-189: the sealed A Few Pools swap lock (afp-htlc/1) keeps its own fee inside claim, so the cross-chain page must
// never add a fee claim of its own on top (the receiver would pay twice). Since the kt/ re-sync to Koinos Tools
// 6c0315f the page adds no claim fee for any Koinos lock, and the lock is known to kt/ by its code fingerprint
// (TEMPLATE_CODE, first entry), which must be this contract's build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const AFP = '5da982e105ecb79e4e36c27ce55a2bcab8e9de171e76bcdb77415095e8b212e3';

test('AB-189: the Koinos claim on the cross-chain page carries no page fee', () => {
  const js = read('js/xchain-page.js');
  const fn = js.slice(js.indexOf('async function claim('), js.indexOf('// The maker\'s offer for a first claim'));
  assert.doesNotMatch(fn, /extraOperations|claimFees|feeOperation/);
  assert.doesNotMatch(js, /claimFeeMode/);
});

test('AB-189: kt/ knows afp-htlc/1 by this build\'s fingerprint (first TEMPLATE_CODE entry)', () => {
  const k = read('kt/tools/cross-chain-swap/src/koinos.js');
  const i = k.indexOf('export const TEMPLATE_CODE = Object.freeze({');
  assert.ok(i > 0);
  const firstKey = k.slice(i).match(/'([0-9a-f]{64})': '([^']+)'/);
  assert.deepStrictEqual([firstKey[1], firstKey[2]], [AFP, 'afp-htlc/1']);
  const wasm = path.join(ROOT, 'contracts', 'swaplock', 'build', 'release', 'swaplock.wasm');
  if (fs.existsSync(wasm)) assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(wasm)).digest('hex'), AFP);
});
