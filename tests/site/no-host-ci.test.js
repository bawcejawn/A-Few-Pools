'use strict';
// Audit AB-083 / AB-066 (2026-12-11): GitHub Actions are OFF for this repo (Carl, 2026-12-12) and GitLab is retired, so
// no CI file is kept for a code host to run, and none a pull request could edit to judge itself. The merge gate is
// scripts/pr-check.mjs, run from main (by Claude in the cloud, or on Carl's PC) against each pull request.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..', '..');
const gate = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);

test('no workflow or GitLab CI file exists (a code host would run it on a timer or for a pull request)', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, '.github', 'workflows')), '.github/workflows must not come back (Actions are off)');
  assert.ok(!fs.existsSync(path.join(ROOT, '.gitlab-ci.yml')));
});

test('the gate runs every contract\'s own spec suite (found, not listed)', async () => {
  const g = await gate();
  const specs = g.contractDirs(ROOT);
  for (const c of ['pool', 'baskets', 'votes', 'sharelock', 'offers']) assert.ok(specs.includes(`contracts/${c}`), c);
  const names = g.steps(ROOT, ROOT).map(([n]) => n);
  for (const c of specs) assert.ok(names.includes(`Contract specs (${c})`), c);
});

test('the gate runs the Ethereum golden tests, the site and bot tests, the fingerprints, kt/ and the audit', async () => {
  const names = (await gate()).steps(ROOT, ROOT).map(([n]) => n).join('\n');
  for (const s of ['Vendored libraries', 'Site tests', 'Bot tests', 'Ethereum golden tests (tests/eth)', 'Contract fingerprints', 'kt/ is Koinos Tools', 'Dependency audit'])
    assert.ok(names.includes(s), s);
});

test('with --chain the gate runs the local-chain tests, the in-place upgrade test included', async () => {
  const g = await gate();
  const names = g.steps(ROOT, ROOT, { chain: true }).map(([n]) => n);
  for (const s of ['npm test', 'upgrade.js', 'baskets.js', 'sharelock.js', 'testnet-rehearsal.js', 'guard.js', 'exit.js', 'handover.js', 'mainnet-runbook.js', 'stress.js']) assert.ok(names.includes(`Local chain: ${s}`), s);
  for (const [script] of g.CHAIN_STEPS) if (script !== 'integration') assert.ok(fs.existsSync(path.join(ROOT, 'integration', script)), script);
  const listed = g.CHAIN_STEPS.map(([s]) => s);
  const all = fs.readdirSync(path.join(ROOT, 'integration')).filter((f) => f.endsWith('.js') && !['run.js', 'owner-sends.js'].includes(f));
  assert.deepStrictEqual(all.filter((f) => !listed.includes(f)), [], 'every local-chain test runs (the Bot Guard attack test included)');
  assert.ok(names.includes('Local chain setup (Docker, RabbitMQ 3.13)'));
  assert.deepStrictEqual(g.CHAIN_STEPS.find(([s]) => s === 'stress.js')[2], { STRESS_SEED: '1', STRESS_STEPS: '160' });
});

test('vendor hash check works without sha256sum (Windows)', async () => {
  assert.deepStrictEqual((await gate()).vendorProblems(ROOT), []);
});
