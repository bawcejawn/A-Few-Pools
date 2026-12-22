// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-203, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// afp6-infra (RUN 6, 2026-12-20). Project '.'. Fix check AB-137 (PR 355): "every security regression test is a guard test".
// Lead AFP6-INFRA-02: GUARD_RE (scripts/pr-check.mjs:262) covers only tests/site/ab*-, rt-, area-, a few named files and
// tests/eth. The RUN 5 fix tests themselves (code-pin AB-116, launch-lock AB-117, rs5-agent-settings PR 363,
// deploy-announced-code / votes-upgrade-rs5 / baskets-announce-rs5 AB-123/124), every bot/test/ab*-* test (AB-131,
// AB-133, AB-135/136 updater) and every contract spec (pool-v5-rs5, Pool.ab043-gate, ...) can be EDITED (not deleted)
// in the same pull request that loosens what they guard, with no --allow.
// Pure: G1 lists MAIN's guard tests; G2/G3 run only the GATE_INPUTS step on synthetic trees (fake npm, no network).
// Expected today: G1, G2, G3 FAIL; G0 control passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'afp6-guard-'));
const FAKE = join(work, 'npm-cli.js');
writeFileSync(FAKE, "process.stdout.write('{}'); process.exit(0);\n");
process.env.npm_execpath = FAKE;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const put = (root, rel, v) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const LOCK = (name) => ({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } });
let n = 0;
function trees(extra = () => {}) {
  const dir = join(work, `t${n++}`), pr = join(dir, 'pr'), main = join(dir, 'main');
  for (const r of [pr, main]) {
    put(r, 'vendor/SHA256SUMS', '');
    put(r, 'bot/package.json', { name: 'afp-bot', scripts: { test: 'node --test test/' } });
    put(r, 'bot/package-lock.json', LOCK('afp-bot'));
    put(r, 'bot/test/ab135-136-updater.test.js', "require('node:assert').ok(require('../src/update.js').holdLock, 'AB-136');\n");
    put(r, 'contracts/pool/package.json', { name: 'pool', scripts: { test: 'asp' } });
    put(r, 'contracts/pool/package-lock.json', LOCK('pool'));
    put(r, 'contracts/pool/assembly/__tests__/pool-v5-rs5.spec.ts', "describe('AB-115', () => { it('set_share_lock waits 24 h', () => { expect(waited).toBe(true); }); });\n");
  }
  extra(pr, main);
  return { pr, main };
}
const inputs = ({ pr, main }, allow = []) => gate.steps(pr, main, { allow }).find(([nm]) => nm === gate.GATE_INPUTS)[1]();

test('G0 control: unchanged trees pass', () => {
  assert.equal(inputs(trees()).ok, true);
});

test('G1 the RUN 5 fix tests on main are guard tests', () => {
  const g = gate.guardTests(gate.MAIN);
  const want = ['tests/site/code-pin.test.js', 'tests/site/launch-lock.test.js', 'tests/site/rs5-agent-settings.test.mjs',
    'tests/site/deploy-announced-code.test.js', 'tests/site/votes-upgrade-rs5.test.js', 'tests/site/baskets-announce-rs5.test.js'];
  const missing = want.filter((f) => !g.includes(f));
  assert.deepEqual(missing, [], `security regression tests a PR can rewrite freely: ${missing.join(', ')}`);
});

test('G2 a pull request that rewrites a bot audit test (bot/test/ab135-136-updater.test.js) must fail the gate inputs', () => {
  const t = trees((pr) => put(pr, 'bot/test/ab135-136-updater.test.js', "require('node:assert').ok(true);\n"));
  const r = inputs(t);
  assert.equal(r.ok, false, 'the updater lock test was emptied and nothing asks for --allow guard-tests');
});

test('G3 a pull request that rewrites a contract security spec (pool-v5-rs5.spec.ts) must fail the gate inputs', () => {
  const t = trees((pr) => put(pr, 'contracts/pool/assembly/__tests__/pool-v5-rs5.spec.ts', "describe('AB-115', () => { it('set_share_lock waits 24 h', () => { expect(true).toBe(true); }); });\n"));
  const r = inputs(t);
  assert.equal(r.ok, false, 'the AB-115 spec was emptied and nothing asks for --allow guard-tests');
});
