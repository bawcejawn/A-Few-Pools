// Audit AB-066 (2026-12-09): CI must refuse a contract build that is not exactly what its source builds, and the pull
// request being checked must not be able to change how it is checked. Covers EVERY contract with a committed build
// (a new contract under contracts/ fails here until it is added to the check). Static reads of ci.yml plus the pure
// parts of scripts/check-contract-builds.mjs; the rebuild itself runs in the contract-fingerprints CI job.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const imp = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'check-contract-builds.mjs')).href);
const built = fs.readdirSync(path.join(ROOT, 'contracts')).filter((c) => fs.existsSync(path.join(ROOT, 'contracts', c, 'build', 'release', `${c}.wasm`)));
const block = (name) => {
  const i = CI.indexOf(`working-directory: contracts/${name}`);
  assert.ok(i > 0, `ci.yml has a contracts/${name} block`);
  // the pool block is the job's own steps (up to the Baskets step); the others are one step each
  const j = name === 'pool' ? CI.indexOf('\n      - name: Baskets', i) : CI.indexOf('\n      - name:', i + 1);
  const k = CI.indexOf('\n  local-chain:', i);
  return CI.slice(i, Math.min(j < 0 ? Infinity : j, k < 0 ? Infinity : k));
};

test('AB-066: every contract with a committed build is in the base-toolchain check and pinned on the site', async () => {
  const m = await imp();
  assert.deepStrictEqual([...m.CONTRACTS].sort(), [...built].sort());
  for (const c of built) {
    const [file, name] = m.PINS[c];
    const pin = m.pinIn(fs.readFileSync(path.join(ROOT, file), 'utf8'), name);
    assert.strictEqual(pin, m.sha256(path.join(ROOT, 'contracts', c, 'build', 'release', `${c}.wasm`)), `${c}: committed build matches ${file} ${name}`);
  }
  assert.strictEqual(m.pinIn("const X_WASM_SHA256 = 'abc';", 'X_WASM_SHA256'), null, 'only a full 64-hex fingerprint counts');
});

test('AB-066: a contract build that differs from its source fails CI (exit 1), never only a warning', () => {
  for (const c of built) {
    const line = CI.split('\n').find((l) => l.includes(`git diff --exit-code -- build/release/${c}.wasm`));
    assert.ok(line, `no wasm comparison for ${c}`);
    assert.doesNotMatch(line, /exit 0\)/, `${c}: only a warning`);
    assert.match(line, /exit 1\)/, `${c}: must exit 1`);
  }
});

test('AB-066: each contract is compared before the pull request\'s own test script, built without install scripts or package.json commands', () => {
  for (const c of built) {
    const b = block(c);
    const diff = b.indexOf(`build/release/${c}.wasm`);
    const npmTest = b.search(/\bnpm test\b/);
    assert.ok(diff > 0 && npmTest > diff, `${c}: wasm compared before npm test`);
    assert.match(b, /npm ci --ignore-scripts/, `${c}: no install scripts`);
    assert.doesNotMatch(b, /npm run build/, `${c}: build commands written in ci.yml`);
  }
});

test('AB-066: the contract-fingerprints job rebuilds with the base branch\'s toolchain and its own check script from the base branch', () => {
  const i = CI.indexOf('\n  contract-fingerprints:');
  const j = CI.indexOf('\n  pool-contract:', i);
  assert.ok(i > 0 && j > i, 'the job exists');
  const job = CI.slice(i, j);
  assert.match(job, /path: base, ref: '\$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.sha \}\}'/);
  assert.match(job, /node base\/scripts\/check-contract-builds\.mjs --pr pr --base base/);
  assert.doesNotMatch(job, /npm (ci|install|test|run)/, 'nothing from the pull request is installed or run by the job itself');
  assert.doesNotMatch(job, /persist-credentials: true/);
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8');
  assert.match(src, /'npm', \['ci', '--ignore-scripts'/);
  assert.match(src, /const tool = existsSync\(baseDir\) \? baseDir : prDir;/, 'the base branch\'s toolchain is used whenever the contract exists there');
});
