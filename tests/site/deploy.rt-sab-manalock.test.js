// Audit Bot red-team (SABOTEUR), A-Few-Pools commit 89c4f2255829bcb9b173b3536152fc255d1a5689 (fix-check).
// Adopted for AB-023 (audit round 2). Run: node --test tests/site/deploy.rt-sab-manalock.test.js
// Static check of contracts/pool/deploy.js (reads the file as text; runs nothing from it).
//
// Attack (freeze KOIN withdrawals with the contract key alone): the pool's KOIN reserves are the contract account's
// own KOIN, and KOIN only leaves an account while that account has the mana for it ("insufficient mana for transfer").
// v2 is uploaded with authorizes_transaction_application = FALSE (deploy.js:170 upgrade, deploy.js:339 reupload), so
// "may this transaction use the pool's mana?" is still answered by the plain signature rule: ANY transaction signed by
// the contract key with payer = the pool spends the pool's mana. Pool.authorize already returns false for that type
// (Pool.ts:504-517), but without the flag the chain never asks it. A holder of the contract key (one of the two upgrade
// keys; README/Pool.ts:13-14 promise it can no longer touch pool funds) needs no owner announcement: it sends
// mana-heavy transactions paid by the pool (e.g. uploading big junk contracts to its OWN addresses, payer = pool) until
// the pool's mana is ~0. Then every remove_liquidity / swap / claim that pays out KOIN reverts in KOIN's transfer for
// up to ~5 days, repeatable for ever: "withdrawals always work" (Pool.ts:27, 590) is broken for every KOIN pool. The
// project's own preflight already notes the effect of normal uploads (deploy.js:250-251).
//
// Asserts the SAFE behaviour (fails if the attack works): every v2 upload sets authorizesTransactionApplication: true
// (the override already refuses, so only another payer, e.g. the owner wallet, can pay for the pool's transactions).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'deploy.js'), 'utf8');

test('rt-sab-manalock: every v2 upload (call override on) also routes mana payment through the override', () => {
  const calls = [...SRC.matchAll(/\.deploy\(\{([^}]*)\}\)/g)].map(m => m[1]).filter(s => /authorizesCallContract:\s*true/.test(s));
  assert.ok(calls.length >= 2, 'expected the upgrade and reupload deploy() calls in contracts/pool/deploy.js');
  const bad = calls.filter(s => !/authorizesTransactionApplication:\s*true/.test(s));
  assert.strictEqual(bad.length, 0,
    `RT-SAB-manalock: ${bad.length} v2 upload(s) leave authorizes_transaction_application off, so the contract key alone can spend the pool's mana and lock its KOIN (withdrawals of KOIN fail until mana regenerates): ${bad.map(s => s.trim().slice(0, 140)).join(' | ')}`);
});
