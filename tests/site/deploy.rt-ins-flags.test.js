// Audit round 2, AB-025 + AB-023 (adopted red-team INSIDER test, parts a and b; part c is the AB-005 alert's test).
// Static checks of contracts/pool/deploy.js and the repo's watchers (the script itself is never run).
// (1) Fresh-deploy path: `node deploy.js deploy <owner>` uploads the v2 wasm with authorizesCallContract,
//     authorizesTransactionApplication and authorizesUploadContract ALL false and never re-uploads with them on.
//     The v2 authorize() override is then dead code: the contract key alone can sign token transfers out of the pool
//     and replace the code at will, with no announcement. The script still ends "Done ... move pool-contract.key
//     to your USB stick" and README/Terms describe the v2 protections. (With call-contract on, initialize() cannot
//     pass the override, so the safe sequence is upload -> initialize -> re-upload with the flags on, or verify.)
// (2) Every upload path leaves authorizesTransactionApplication false, so the contract key ALONE (no owner
//     announcement) can make the pool account pay mana for any transaction it signs (payer = pool). The pool's KOIN
//     reserves ARE that account's KOIN; spent mana locks it for ~5 days, so KOIN withdrawals, KOIN swaps out and
//     KOIN fee claims fail ("insufficient mana") while the attacker keeps burning. Breaks "withdrawals always work".
// (3) Nothing outside the owner's own panel reads the upgrade announcement: no bot alert, no workflow, no public page.
// Asserts the SAFE behaviour; both failed on the audited commit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const DEPLOY = fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'deploy.js'), 'utf8');
const between = (s, a, b) => { const i = s.indexOf(a); const j = s.indexOf(b, i + 1); return i < 0 ? '' : s.slice(i, j < 0 ? undefined : j); };

test('rt-ins-flags-a: the fresh-deploy path ends with the v2 authorize flags on', () => {
  const main = between(DEPLOY, 'async function main()', 'async function verify(');
  assert.ok(main.includes('c.deploy('), 'setup: found the deploy branch');
  assert.ok(/authorizesCallContract:\s*true/.test(main) && /authorizesUploadContract:\s*true/.test(main),
    'rt-ins-flags: `deploy.js deploy` leaves authorizes_call_contract/upload_contract off, so a fresh v2 deployment has none of the v2 protections (contract key can move pool tokens and re-upload freely)');
});

test('rt-ins-flags-b: no upload path lets the contract key spend the pool account\'s mana on its own', () => {
  const deploys = DEPLOY.match(/\.deploy\(\{[^}]*\}/g) || [];
  assert.ok(deploys.length >= 3, 'setup: found the upload calls');
  const open = deploys.filter(d => !/authorizesTransactionApplication:\s*true/.test(d));
  assert.strictEqual(open.length, 0,
    'rt-ins-flags: authorizes_transaction_application is off in ' + open.length + ' upload(s): the contract key alone can burn the pool\'s mana and freeze KOIN withdrawals for days');
});
