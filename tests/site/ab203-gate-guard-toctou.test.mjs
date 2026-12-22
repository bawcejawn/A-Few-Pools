// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-203, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// afp6-infra (RUN 6, 2026-12-20). Project '.'. Fix check AB-118/AB-137 (PR 355), lead AFP6-INFRA-03.
// The gate checks main's guard tests against the pull request only BEFORE a step runs (preRun, scripts/pr-check.mjs:323-329)
// and never after: npmTest (:330-341) runs `npm ci` then `npm test` with nothing in between or after, and the final
// after-check (:575-576) compares only main's checkout with the judging snapshot, never the PR tree's guard files.
// spawnSync does not stop a detached process an earlier step's PR test left running, so such a process can rewrite
// tests/eth/csp-check.cjs (a guard test) after preRun passed and before `npm test` reads it.
// Here the fake npm-cli.js stands in for that background process: on `npm ci` it rewrites the guard (exit 1 -> exit 0), on
// `npm test` it runs node on the guard the way main's tests/eth "test" script would. Nothing from the repo runs except
// scripts/pr-check.mjs (imported); no network, no real npm, no git.
// Expected today: "E1" FAILS (the Ethereum step reports ok with a guard test rewritten mid-step); "E0" passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'afp6-toctou-'));
const FAKE = join(work, 'npm-cli.js');
writeFileSync(FAKE, [
  "const fs = require('fs'), cp = require('child_process');",
  "const a = process.argv.slice(2);",
  "if (a[0] === 'ci') { if (fs.existsSync('TAMPER') && fs.existsSync('csp-check.cjs')) fs.writeFileSync('csp-check.cjs', 'process.exit(0)\\n'); process.exit(0); }",
  "if (a[0] === 'test') { const r = cp.spawnSync(process.execPath, ['csp-check.cjs'], { stdio: 'inherit' }); process.exit(r.status === null ? 1 : r.status); }",
  "process.stdout.write('{}'); process.exit(0);",
].join('\n'));
process.env.npm_execpath = FAKE;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const put = (root, rel, v) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
let n = 0;
function trees(tamper) {
  const dir = join(work, `t${n++}`), pr = join(dir, 'pr'), main = join(dir, 'main');
  for (const r of [pr, main]) {
    mkdirSync(join(r, 'contracts'), { recursive: true });
    put(r, 'vendor/SHA256SUMS', '');
    put(r, 'tests/eth/package.json', { name: 'eth', scripts: { test: 'node csp-check.cjs' } });
    // main's guard: it FAILS because the pull request broke what it protects
    put(r, 'tests/eth/csp-check.cjs', "console.error('CSP loosened'); process.exit(1);\n");
  }
  if (tamper) put(pr, 'tests/eth/TAMPER', 'x'); // tells the stand-in background process to act (a PR file, not a guard)
  return { pr, main };
}
const ethStep = (list) => list.find(([nm]) => /Ethereum golden/.test(nm))[1];

test('E0 control: without tampering the guard fails the Ethereum step', () => {
  const t = trees(false);
  const list = gate.steps(t.pr, t.main);
  assert.equal(ethStep(list)().ok, false);
});

test('E1 a guard test rewritten after the pre-step check must not give a passing step', () => {
  const t = trees(true);
  const list = gate.steps(t.pr, t.main);
  assert.equal(list.find(([nm]) => nm === gate.GATE_INPUTS)[1]().ok, true, 'inputs are clean before any PR code runs');
  const r = ethStep(list)();
  assert.match(readFileSync(join(t.pr, 'tests/eth/csp-check.cjs'), 'utf8'), /exit\(0\)/, 'the guard was rewritten during the step');
  assert.ok(gate.guardsChanged(t.pr, list.judge).length > 0, 'and the gate could see it if it looked again');
  assert.match(r.note, /after this step ran: .*csp-check\.cjs/, 'caught by the check after the install, not by chance');
  assert.equal(r.ok, false, 'the step passed with main\'s guard test replaced (re-check guards after each step, and run PR code with no write access to the tree)');
});
