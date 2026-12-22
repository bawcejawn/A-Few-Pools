// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-209, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// Audit Bot RUN 6 red team (rt6-web), A Few Pools main cde27ff. Lead RT6W-03 (fix check of AB-119, the "legitimate
// use" and "cheap bypass" sides). Project: "." (copied to <repo>/audit-bot-tests/). No network, no npm (fake
// npm-cli.js, as tests/site/ab118-gate-hardening.test.mjs), only imports scripts/pr-check.mjs.
// What it proves: scripts/pr-check.mjs depChanges (lines 205-240) compares a folder's lockfile only with main's SAME
// folder. PR 322 (contracts/escrow) and PR 324 (contracts/swaplock) each add a lockfile that is byte-for-byte the
// dependency set of contracts/pool (198 entries, same versions, same hashes), yet every entry is listed as "+" and the
// pull request fails until Carl passes --allow deps. That allowance is global (allowed('deps'), line 367): it also
// approves any dependency change the same pull request makes in bot/, workers/alerts or tests/eth, listed somewhere in
// ~200 lines. Safe behaviour: a new contracts/<c> lockfile identical to a sibling contract's lockfile in main is not a
// dependency change (no --allow deps needed), so a blanket --allow deps is never required for PR 322/324 and a real
// change elsewhere stands out.
// Expected today: FAIL (both tests). After the fix (compare new contracts/* lockfiles with main's siblings, or scope
// --allow deps to one folder): PASS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'rt6web-gate-'));
const FAKE = join(work, 'npm-cli.js');
writeFileSync(FAKE, "process.stdout.write('{}'); process.exit(0);\n");
process.env.npm_execpath = FAKE;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const INTEG = (c) => 'sha512-' + c.repeat(86) + '==';
const PKG = (name) => JSON.stringify({ name, devDependencies: { assemblyscript: '0.27.29' }, dependencies: { koilib: '^9.4.1' } }, null, 2);
const LOCK = (name) => JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: {
  '': { name, devDependencies: { assemblyscript: '0.27.29' }, dependencies: { koilib: '^9.4.1' } },
  'node_modules/assemblyscript': { version: '0.27.29', resolved: 'https://registry.npmjs.org/assemblyscript/-/assemblyscript-0.27.29.tgz', integrity: INTEG('A'), dev: true },
  'node_modules/koilib': { version: '9.4.1', resolved: 'https://registry.npmjs.org/koilib/-/koilib-9.4.1.tgz', integrity: INTEG('B') },
} }, null, 2);

function trees() {
  const dir = mkdtempSync(join(work, 't-')), pr = join(dir, 'pr'), main = join(dir, 'main');
  for (const r of [pr, main]) {
    for (const d of ['contracts/pool', 'vendor']) mkdirSync(join(r, d), { recursive: true });
    writeFileSync(join(r, 'vendor', 'SHA256SUMS'), '');
    writeFileSync(join(r, 'contracts/pool/package.json'), PKG('a-few-pools-contract'));
    writeFileSync(join(r, 'contracts/pool/package-lock.json'), LOCK('a-few-pools-contract'));
  }
  // the pull request adds contracts/escrow with exactly contracts/pool's dependencies (as PR 322 does)
  mkdirSync(join(pr, 'contracts/escrow'), { recursive: true });
  writeFileSync(join(pr, 'contracts/escrow/package.json'), PKG('a-few-pools-escrow'));
  writeFileSync(join(pr, 'contracts/escrow/package-lock.json'), LOCK('a-few-pools-escrow'));
  return { pr, main };
}

test('a new contract lockfile identical to a sibling contract lockfile in main is not listed as new dependencies', () => {
  const { pr, main } = trees();
  const added = gate.depChanges(pr, main, 'contracts/escrow').filter((l) => /: \+ /.test(l));
  assert.deepEqual(added, [], `RT6W-03: every entry of the new lockfile is listed as a new dependency (${added.length} lines), so Carl must pass a pull-request-wide --allow deps`);
});

test('the gate inputs pass for such a pull request without --allow deps', () => {
  const t = trees();
  const r = gate.steps(t.pr, t.main, { allow: [] }).find(([nm]) => nm === gate.GATE_INPUTS)[1]();
  assert.equal(r.ok, true, `RT6W-03: PR 322/324-style lockfiles need the blanket --allow deps: ${String(r.note).slice(0, 300)}`);
});
