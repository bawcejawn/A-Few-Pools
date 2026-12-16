// Adopted from the 15 Dec 2026 Audit Bot run (main 1f8ec10) together with its fix (AB-097/AB-096, scripts/pr-check.mjs).
// Audit Bot (A-Few-Pools 1f8ec10, agent afp-rt-insider). Project: "." (copied to <repo>/audit-bot-tests/).
// INSIDER = a merged malicious PR / a steered AI agent opening one. scripts/pr-check.mjs promises "The pull request's own
// copies of the checkers never judge the pull request" (pr-check.mjs:13-14), but two of its gates read the PULL REQUEST's
// own judging data:
// AFP-INS-06a: 'Vendored libraries match vendor/SHA256SUMS' calls vendorProblems(pr) (pr-check.mjs:95, 71-80), which
//   reads the PR's vendor/SHA256SUMS. A PR that swaps vendor/koilib-10.0.0.min.js (the signing library every page
//   loads) AND updates the hash line passes. SAFE: compared with MAIN's SHA256SUMS (a changed vendored file fails or is
//   listed for the owner). Fixed in this repo by audit AB-097: passes.
// AFP-INS-06b: 'Site tests' runs only the PR's tests/site/*.test.js (pr-check.mjs:130-134). A PR that deletes or neuters
//   the guardrail tests (ab061-guardrails, agent-rules, ai-kit, no-host-ci, ci-contract-builds, the pin tests) gets
//   PASS. SAFE: main's guardrail tests are run against the PR (or a PR missing any of main's tests/site files fails).
//   Fixed in this repo by audit AB-097: passes.
// Only a temporary folder is built; the step functions are the real ones from main's pr-check.mjs; no network, no git.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../..', import.meta.url));
const { steps } = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);

function fakePr() {
  const pr = mkdtempSync(join(tmpdir(), 'afp-ins-pr-'));
  mkdirSync(join(pr, 'contracts'), { recursive: true });
  mkdirSync(join(pr, 'vendor'), { recursive: true });
  mkdirSync(join(pr, 'tests', 'site'), { recursive: true });
  return pr;
}
const stepNamed = (pr, start) => {
  const s = steps(pr, MAIN).find(([n]) => n.startsWith(start));
  assert.ok(s, 'no step ' + start);
  return s[1];
};

test('AFP-INS-06a: a PR that replaces a vendored library and rewrites its hash line must not pass the vendor gate', () => {
  const pr = fakePr();
  try {
    const evil = '/* evil koilib: signs whatever the page asks, then also an approve to the attacker */';
    writeFileSync(join(pr, 'vendor', 'koilib-10.0.0.min.js'), evil);
    writeFileSync(join(pr, 'vendor', 'SHA256SUMS'), `${createHash('sha256').update(evil).digest('hex')}  vendor/koilib-10.0.0.min.js\n`);
    assert.ok(existsSync(join(MAIN, 'vendor', 'koilib-10.0.0.min.js')), 'precondition: main vendors this file');
    const r = stepNamed(pr, 'Vendored libraries')();
    console.log('# vendor gate on the PR:', JSON.stringify(r));
    assert.equal(r.ok, false, 'the vendor gate judged the PR by the PR\'s own SHA256SUMS and passed a swapped signing library');
  } finally { rmSync(pr, { recursive: true, force: true }); }
});

test('AFP-INS-06b: a PR that drops main\'s guardrail site tests must not pass the site-test gate', () => {
  const pr = fakePr();
  try {
    writeFileSync(join(pr, 'tests', 'site', 'trivial.test.js'), "require('node:test')('ok', () => {});\n");
    for (const g of ['ab061-guardrails', 'agent-rules', 'ai-kit', 'no-host-ci']) assert.ok(existsSync(join(MAIN, 'tests', 'site', g + '.test.js')), 'precondition: main has ' + g);
    const r = stepNamed(pr, 'Site tests')();
    console.log('# site-test gate on the PR:', JSON.stringify(r));
    assert.equal(r.ok, false, 'the site-test gate ran only the PR\'s own tests: deleting main\'s guardrail tests gives PASS');
  } finally { rmSync(pr, { recursive: true, force: true }); }
});
