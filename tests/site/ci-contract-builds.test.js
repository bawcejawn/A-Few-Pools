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

test('AB-066: the gate runs main\'s copy of its workflow and script (pull_request_target), and nothing can let a failure pass', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'contract-fingerprints.yml'), 'utf8');
  const code = wf.split('\n').map((l) => l.replace(/\s+#.*$/, '')).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(code, /^on:\n  pull_request_target:\n  push:\n    branches: \[main\]/m, 'main\'s copy of this file runs, never the pull request\'s');
  assert.doesNotMatch(code, /^\s+pull_request:/m);
  assert.match(code, /^permissions:\n  contents: read\n/m);
  assert.doesNotMatch(code, /write|secrets\./, 'read-only token, no secrets');
  assert.match(code, /path: base, ref: '\$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.sha \}\}'/);
  assert.match(code, /ref: '\$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}'/);
  assert.match(code, /run: node base\/scripts\/check-contract-builds\.mjs --pr pr --base base\s*$/m, 'main\'s copy of the script');
  assert.doesNotMatch(code, /pr\/scripts|node pr\//, 'never the pull request\'s script');
  assert.doesNotMatch(code, /\bif:|continue-on-error|\|\|\s*true|exit 0/, 'no way to skip or soften it');
  assert.doesNotMatch(code, /npm (ci|install|test|run)/, 'the workflow itself installs and runs nothing from the pull request');
  assert.ok((code.match(/persist-credentials: false/g) || []).length === 2, 'no credentials left in either checkout');
  assert.doesNotMatch(CI, /\n  contract-fingerprints:/, 'not in ci.yml, which a pull request can edit');
});

test('AB-066: the script uses main\'s toolchain, compares the ABI too, knows every contract, and reads only real pins', async () => {
  const m = await imp();
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8');
  assert.match(src, /'npm', \['ci', '--ignore-scripts'/);
  assert.match(src, /const tool = existsSync\(baseDir\) \? baseDir : prDir;/, 'main\'s toolchain whenever the contract exists there');
  assert.match(src, /is not the ABI this source builds/);
  assert.deepStrictEqual(m.unknownBuilds(ROOT), []);
  // a pin in a comment, or two pins, never count
  const real = `  const P_WASM_SHA256 = '${'a'.repeat(64)}';`;
  assert.strictEqual(m.pinIn(real, 'P_WASM_SHA256'), 'a'.repeat(64));
  assert.strictEqual(m.pinIn(`// const P_WASM_SHA256 = '${'b'.repeat(64)}';\n${real}`, 'P_WASM_SHA256'), 'a'.repeat(64));
  assert.strictEqual(m.pinIn(`${real}\nconst P_WASM_SHA256 = '${'b'.repeat(64)}';`, 'P_WASM_SHA256'), null);
  // a contract folder with a build the script does not know is reported
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'afp-unknown-'));
  try {
    fs.mkdirSync(path.join(tmp, 'contracts', 'evil', 'build', 'release'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'contracts', 'pool', 'build'), { recursive: true });
    assert.deepStrictEqual(m.unknownBuilds(tmp), ['evil']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
