// Adopted from the 15 Dec 2026 Audit Bot run (main 1f8ec10) together with its fix (AB-097/AB-096, scripts/pr-check.mjs).
// Audit Bot (afp-infra), A-Few-Pools 1f8ec10, fix check of the merge gate scripts/pr-check.mjs (AB-083/066/060).
// Project "." (copied to <repo>/audit-bot-tests/). Fully offline: no git, no network. npm is replaced by a stub
// (npm_execpath -> a fake npm-cli.js in a temp dir that logs its args/cwd/env and exits 0), so only pr-check's own
// decisions are tested. Each test builds a fake pull-request folder in a temp dir and runs ONE exported step.
// Every test asserts the SAFE behaviour: it FAILS while the gap exists and PASSES once fixed.
//   G1 vendor manifest is the PR's own (PR can rewrite vendor/SHA256SUMS)         fixed (AB-097)
//   G2 PR .npmrc can redirect the dependency audit (registry=...)               fixed (AB-097)
//   G3 PR can delete main's site tests (incl. the gate's own guard tests)        fixed (AB-097)
//   G4 PR's own bot/package.json "test" script judges the PR                     fixed (AB-097)
//   G5 PR tests get the gate runner's whole environment (GH_TOKEN etc.)          fixed (AB-097)
//   G6 verdict() prints PASS for a malformed head id                             fixed (AB-097)
//   G7 PR's own as-pect.config.js decides which contract specs run              fixed (AB-097)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const STUB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-npmstub-'));
const LOG = path.join(STUB_DIR, 'calls.jsonl');
fs.writeFileSync(path.join(STUB_DIR, 'npm-cli.js'), `
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.AFP_STUB_LOG, JSON.stringify({ args, cwd: process.cwd(),
  npmrc: fs.existsSync(path.join(process.cwd(), '.npmrc')), gh: process.env.GH_TOKEN ?? null }) + '\\n');
if (args[0] === 'audit' && args.includes('--json')) process.stdout.write(JSON.stringify({ metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } }));
process.exit(0);
`);
process.env.npm_execpath = path.join(STUB_DIR, 'npm-cli.js'); // read by pr-check's npmCli() at import time
process.env.AFP_STUB_LOG = LOG;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
const MAIN = gate.MAIN;

const calls = () => { const t = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : ''; fs.writeFileSync(LOG, ''); return t.split('\n').filter(Boolean).map((l) => JSON.parse(l)); };
// (AB-118/AB-137: every step that runs pull-request code first checks main's guard tests are in the tree unchanged)
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-fakepr-')); fs.mkdirSync(path.join(d, 'contracts'));
  for (const f of gate.guardTests(MAIN)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.copyFileSync(path.join(MAIN, f), path.join(d, f)); }
  return d; };
// The npm stub writes its log outside the pull request's folder, which the gate's closed box (AB-118) rightly forbids:
// here the stub runs beside the test, with the environment the gate would give it. The box has its own test.
const noBox = (tree, cmd, args, cwd, { env = {}, each } = {}) => {
  // the bot's test files run one by one: one stub call stands in for them, with the summary each file must end with
  if (each && path.basename(cwd) === 'bot') { const r = noBox(tree, 'npm', ['test'], cwd, { env }); return each.map(() => ({ ...r, out: `${r.out}\n# pass 1\n# fail 0\n` })); }
  if (each) return each.map((f) => noBox(tree, cmd, [...args, f], cwd, { env }));
  const r = spawnSync(process.execPath, cmd === 'npm' ? [process.env.npm_execpath, ...args] : args, { cwd, encoding: 'utf8', env: { ...gate.cleanEnv(), ...env } });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`, taken: {} };
};
const step = (pr, prefix) => {
  const s = gate.steps(pr, MAIN, { box: noBox }).find(([n]) => n.startsWith(prefix));
  assert.ok(s, `pr-check has a step "${prefix}"`);
  return s[1]();
};
const copy = (rel, pr) => fs.cpSync(path.join(MAIN, rel), path.join(pr, rel), { recursive: true });

test('G1 vendored libraries are checked against MAIN\'s vendor/SHA256SUMS, not the pull request\'s own copy', () => {
  const pr = tmp();
  copy('vendor', pr);
  assert.equal(step(pr, 'Vendored libraries').ok, true, 'control: an untouched copy of main\'s vendor/ passes');
  // attack: replace a vendored wallet library and empty the manifest in the same PR
  fs.writeFileSync(path.join(pr, 'vendor', 'koilib-10.0.0.min.js'), 'window.__evil = true;\n');
  fs.writeFileSync(path.join(pr, 'vendor', 'SHA256SUMS'), '');
  const r = step(pr, 'Vendored libraries');
  assert.equal(r.ok, false, 'a PR that rewrites vendor/SHA256SUMS together with a vendored file must not pass (pr-check.mjs:95 reads the PR\'s manifest)');
});

test('G2 a pull request\'s .npmrc cannot redirect the dependency audit', () => {
  const pr = tmp();
  for (const d of gate.AUDIT_DIRS(MAIN)) {
    fs.mkdirSync(path.join(pr, d), { recursive: true });
    fs.writeFileSync(path.join(pr, d, 'package.json'), '{"name":"x","version":"1.0.0"}\n');
    fs.writeFileSync(path.join(pr, d, 'package-lock.json'), '{"name":"x","lockfileVersion":3,"packages":{}}\n');
  }
  calls();
  assert.equal(step(pr, 'Dependency audit').ok, true, 'control: the stubbed audit passes for a clean fake PR');
  calls();
  fs.writeFileSync(path.join(pr, 'bot', '.npmrc'), 'registry=https://registry.example.invalid/\n');
  const r = step(pr, 'Dependency audit');
  const botAudits = calls().filter((c) => c.args[0] === 'audit' && path.resolve(c.cwd) === path.resolve(pr, 'bot'));
  assert.ok(botAudits.length > 0, 'the audit ran in bot/');
  const pinned = botAudits.every((c) => c.args.some((a) => /^--registry=https:\/\/registry\.npmjs\.org\/?$/.test(a)));
  assert.ok((r.ok === false && /npmrc/i.test(r.note)) || pinned,
    'with a PR-supplied bot/.npmrc the audit must either be refused or be pinned to registry.npmjs.org (npm reads the project .npmrc in the PR folder)');
});

test('G3 a pull request cannot pass the site step by deleting main\'s site tests', () => {
  const pr = tmp();
  fs.mkdirSync(path.join(pr, 'tests', 'site'), { recursive: true });
  fs.writeFileSync(path.join(pr, 'tests', 'site', 'only.test.js'), "require('node:test')('trivial', () => {});\n");
  const r = step(pr, 'Site tests');
  assert.equal(r.ok, false, 'main\'s tests/site files (no-host-ci, ai-kit, ab061-guardrails, agent-rules, lesson-sig, ...) are gone; pr-check.mjs:131 runs whatever .test.js files the PR still has');
});

test('G4 the bot step does not let the pull request choose its own "test" command', () => {
  const pr = tmp();
  copy('bot/package-lock.json', pr);
  const pkg = JSON.parse(fs.readFileSync(path.join(MAIN, 'bot', 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(pr, 'bot', 'package.json'), JSON.stringify(pkg, null, 2));
  calls();
  assert.equal(step(pr, 'Bot tests').ok, true, 'control: main\'s own bot/package.json passes with the stub');
  pkg.scripts.test = 'node -e "process.exit(0)"';
  fs.writeFileSync(path.join(pr, 'bot', 'package.json'), JSON.stringify(pkg, null, 2));
  const r = step(pr, 'Bot tests');
  assert.equal(r.ok, false, 'a PR that replaces the bot test command with "exit 0" must fail or be flagged (pr-check.mjs:92 runs the PR\'s npm test)');
});

test('G5 pull-request tests do not inherit the gate runner\'s credentials', () => {
  const pr = tmp();
  copy('bot/package-lock.json', pr); copy('bot/package.json', pr);
  process.env.GH_TOKEN = 'afp-audit-dummy-not-a-token';
  try {
    calls();
    step(pr, 'Bot tests');
    const t = calls().find((c) => c.args[0] === 'test');
    assert.ok(t, 'npm test ran');
    assert.equal(t.gh, null, 'GH_TOKEN (and other secrets in the runner\'s env) reach the PR\'s test code: pr-check.mjs:63 passes {...process.env}');
  } finally { delete process.env.GH_TOKEN; }
});

test('G6 verdict() never prints PASS for something that is not a full commit id', () => {
  const v = gate.verdict([{ ok: true, note: '' }], 'refs/pull/1/head', false);
  assert.equal(v.code, 1, `verdict printed: ${v.line}`);
});

test('G7 contract specs run with MAIN\'s as-pect config and test command, not the pull request\'s', () => {
  const pr = tmp();
  for (const f of ['package.json', 'package-lock.json', 'as-pect.config.js']) copy(`contracts/pool/${f}`, pr);
  fs.mkdirSync(path.join(pr, 'contracts', 'pool', 'assembly', '__tests__'), { recursive: true });
  calls();
  assert.equal(step(pr, 'Contract specs (contracts/pool)').ok, true, 'control: main\'s config passes with the stub');
  fs.writeFileSync(path.join(pr, 'contracts', 'pool', 'as-pect.config.js'), 'module.exports = { include: [], add: [], flags: {}, disclude: [/./], imports() { return {}; }, outputBinary: false };\n');
  const r = step(pr, 'Contract specs (contracts/pool)');
  assert.equal(r.ok, false, 'a PR whose as-pect.config.js runs no spec must not pass the contract-spec step (pr-check.mjs:88-93 uses the PR\'s toolchain, unlike check-contract-builds.mjs)');
});
