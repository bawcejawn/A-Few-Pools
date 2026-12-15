// Audit AB-066 (2026-12-09): CI must refuse a contract build that is not exactly what its source builds, and the pull
// request being checked must not be able to change how it is checked. Covers EVERY contract with a committed build
// (a new contract under contracts/ fails here until it is added to the check). Static reads of scripts/pr-check.mjs (the
// merge gate since GitHub Actions went off) plus the pure parts of scripts/check-contract-builds.mjs.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const GATE = fs.readFileSync(path.join(ROOT, 'scripts', 'pr-check.mjs'), 'utf8'); // the merge gate (no code-host CI)
const imp = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'check-contract-builds.mjs')).href);
const built = fs.readdirSync(path.join(ROOT, 'contracts')).filter((c) => fs.existsSync(path.join(ROOT, 'contracts', c, 'build', 'release', `${c}.wasm`)));

test('AB-066: every contract with a committed build is in the base-toolchain check and pinned on the site', async () => {
  const m = await imp();
  assert.deepStrictEqual([...m.CONTRACTS].sort(), [...built].sort());
  for (const c of built) {
    assert.ok(m.pinsOf(c).length >= 1, `${c}: pinned somewhere`);
    for (const [file, name] of m.pinsOf(c)) {
      const pin = m.pinIn(fs.readFileSync(path.join(ROOT, file), 'utf8'), name);
      assert.strictEqual(pin, m.sha256(path.join(ROOT, 'contracts', c, 'build', 'release', `${c}.wasm`)), `${c}: committed build matches ${file} ${name}`);
    }
  }
  // AB-094: every *_WASM_SHA256 fingerprint in js/ is one the checker compares with the rebuilt contract
  const covered = new Set(Object.values(m.PINS).map(([f, n]) => `${f}#${n}`)), missing = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'js')).filter((x) => x.endsWith('.js'))) {
    for (const x of fs.readFileSync(path.join(ROOT, 'js', f), 'utf8').matchAll(/^[ \t]*(?:export[ \t]+)?const[ \t]+([A-Z0-9_]+_WASM_SHA256)[ \t]*=[ \t]*'[0-9a-f]{64}'/gm)) {
      if (!covered.has(`js/${f}#${x[1]}`)) missing.push(`js/${f} ${x[1]}`);
    }
  }
  assert.deepStrictEqual(missing, []);
  assert.strictEqual(m.pinIn("const X_WASM_SHA256 = 'abc';", 'X_WASM_SHA256'), null, 'only a full 64-hex fingerprint counts');
});

test('AB-066: a contract build that differs from its source fails the merge gate (exit 1), never only a warning', () => {
  // scripts/pr-check.mjs passes or fails the step on check-contract-builds.mjs's exit code; that script exits 1 on any
  // wasm or ABI difference (its pure parts are tested below)
  assert.match(GATE, /const t = run\(process\.execPath, \[join\(main, 'scripts', 'check-contract-builds\.mjs'\), '--pr', pr, '--base', main\], main\);\n\s+return \{ ok: t\.ok,/);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8'), /process\.exit\(problems\.length \? 1 : 0\)/, 'any difference exits 1');
});

test('AB-066: the fingerprints are compared before any of the pull request\'s own code runs', () => {
  const at = (s) => GATE.indexOf(s);
  assert.ok(at("add('Contract fingerprints") > 0);
  for (const later of ["add('Site tests", "add('Bot tests", 'add(`Contract specs', "add('Ethereum golden tests", 'if (chain)'])
    assert.ok(at(later) > at("add('Contract fingerprints"), `${later} runs after the fingerprint check`);
});

test('AB-066: the gate is main\'s copy, run from a clean, up-to-date main, and never the pull request\'s scripts', () => {
  const code = GATE.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /const problem = gateProblem\(head, want, git\(\['status', '--porcelain', '--untracked-files=no'\]\)\.out\.trim\(\)\);\n\s+if \(problem\) \{ console\.error\(problem\); process\.exit\(1\); \}/, 'refuses to run from anything but GitHub main');
  assert.match(code, /\['clone', '-q', '--no-local', '--no-checkout', MAIN, dir\]/, 'the pull request goes into a throwaway clone with its own .git');
  assert.match(code, /'\+refs\/heads\/main:refs\/pr-check\/main'/, 'private refs, not FETCH_HEAD');
  assert.doesNotMatch(code, /FETCH_HEAD|'worktree'/);
  assert.match(code, /const npmTest = \(dir\) => \(\) => \{\n\s+const i = run\('npm', \['ci', '--ignore-scripts', '--no-audit'\]/, 'no install scripts');
  assert.doesNotMatch(code, /join\(pr, 'scripts', '(check-contract-builds|kt-sync|pr-check)/, 'never the pull request\'s checker');
  assert.doesNotMatch(code, /\|\|\s*true|continue-on-error/, 'no way to soften a step');
  assert.ok(!fs.existsSync(path.join(ROOT, '.github', 'workflows')) && !fs.existsSync(path.join(ROOT, '.gitlab-ci.yml')),
    'no code-host CI file a pull request could edit to judge itself');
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

test('the gate\'s verdict: one failed step, or no steps at all, is exit 1; main must be GitHub main, unchanged', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  const sha = 'a'.repeat(40);
  assert.deepStrictEqual(g.verdict([{ ok: true }, { ok: true }], sha, false).code, 0);
  assert.match(g.verdict([{ ok: true }, { ok: true }], sha, false).line, /^PR-CHECK: PASS  a{40} \(local chain not run\)  merge only if the PR head is still this commit$/);
  const bad = g.verdict([{ ok: true }, { ok: false }], sha, true);
  assert.strictEqual(bad.code, 1); assert.match(bad.line, /^PR-CHECK: FAIL \(1\)/);
  assert.strictEqual(g.verdict([], sha, false).code, 1, 'no steps is never a pass');
  assert.strictEqual(g.gateProblem(sha, sha, ''), null);
  assert.match(g.gateProblem('b'.repeat(40), sha, ''), /clean, up-to-date main/);
  assert.match(g.gateProblem(sha, sha, ' M scripts/kt-sync.mjs'), /with changes/);
  assert.match(g.gateProblem(sha, '', ''), /Could not read main/);
});

test('a pull request can\'t skip a contract suite or an audit by deleting it: main\'s folders count too', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  const os = require('os');
  const pr = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-pr-'));
  fs.mkdirSync(path.join(pr, 'contracts'), { recursive: true });
  fs.mkdirSync(path.join(pr, 'tests', 'site'), { recursive: true });
  const st = g.steps(pr, ROOT);
  const pool = st.find(([n]) => n === 'Contract specs (contracts/pool)');
  assert.ok(pool, 'main\'s pool suite is still a step');
  assert.deepStrictEqual(pool[1](), { ok: false, note: 'the pull request removed this contract\'s specs' });
  const audit = st.find(([n]) => n.startsWith('Dependency audit'))[1]();
  assert.strictEqual(audit.ok, false);
  assert.match(audit.note, /bot: the pull request removed its lockfile/);
});

test('the success line of the fingerprint check names the pin files and never throws (pinFile out of scope, 2026-12-15)', async () => {
  const m = await imp();
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8');
  assert.doesNotMatch(src, /log\(`[^`]*\$\{pinFile\}/, 'the OK line must not use the loop variable pinFile');
  for (const c of m.CONTRACTS) {
    const line = m.okLine(c, 'f'.repeat(64));
    for (const [file, name] of m.pinsOf(c)) assert.ok(line.includes(`${file} ${name}`), `${c}: ${line}`);
  }
});
