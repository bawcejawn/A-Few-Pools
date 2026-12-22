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
  assert.deepStrictEqual(m.contractsToCheck(ROOT, ROOT).sort(), [...built].sort());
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
  // AB-097: main judges the test setup and the install source BEFORE anything is downloaded, then no install scripts
  assert.match(code, /const npmTest = \(dir, \{ perFile = false \} = \{\}\) => \(\) => \{\n\s+const pre = preRun\(\); if \(pre\) return pre;\n\s+const setup = testSetupProblems\(pr, judge, dir\);\n.*\n\s+const stop = installProblem\(dir\); if \(stop\) return stop;\n\s+const i = run\('npm', \['ci', '--ignore-scripts', '--no-audit'\]/, 'no install scripts');
  assert.match(code, /const npmArgs = cmd === 'npm' \? \[\.\.\.args, '--workspaces=false', `--registry=\$\{REGISTRY\}`\] : args;/, 'every npm call names the public registry');
  assert.match(code, /env: \{ \.\.\.cleanEnv\(\),/, 'commands never get the runner\'s tokens');
  assert.doesNotMatch(code, /join\(pr, 'scripts', '(check-contract-builds|kt-sync|pr-check)/, 'never the pull request\'s checker');
  assert.doesNotMatch(code, /\|\|\s*true|continue-on-error/, 'no way to soften a step');
  assert.ok(!fs.existsSync(path.join(ROOT, '.github', 'workflows')) && !fs.existsSync(path.join(ROOT, '.gitlab-ci.yml')),
    'no code-host CI file a pull request could edit to judge itself');
});

test('AB-066: the script uses main\'s toolchain, compares the ABI too, knows every contract, and reads only real pins', async () => {
  const m = await imp();
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8');
  assert.match(src, /'npm', \['ci', '--ignore-scripts'/);
  assert.match(src, /if \(planned\) plannedToolchain\(name, baseRoot, work\);\n\s+else for \(const f of TOOLCHAIN\) if \(existsSync\(join\(baseDir, f\)\)\) cpSync\(join\(baseDir, f\)/, 'main\'s toolchain, always (AB-203: a planned contract gets its sibling\'s)');
  assert.doesNotMatch(src, /cpSync\(join\(prDir, (?!'assembly'\))/, 'nothing but the source comes from the pull request');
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
  // AB-096 (Carl chose 2026-12-16): the PASS names the PR head AND the main it was merged into, and says so
  const m = g.verdict([{ ok: true }], sha, false, 'b'.repeat(40), ['vendor']);
  assert.strictEqual(m.code, 0);
  assert.match(m.line, /^PR-CHECK: PASS  a{40}  merged into main b{40} \(local chain not run\)  \(allowed by hand: vendor\)  run [0-9a-f]{16}  merge only if the PR head is still this commit and main has not moved$/);
  assert.strictEqual(g.verdict([{ ok: true }], sha, false, 'refs/heads/main').code, 1, 'main must be a full commit id too');
  assert.strictEqual(g.verdict([{ ok: true }], 'refs/pull/1/head', false).code, 1, 'never PASS for a name instead of a commit');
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

test('the success line names every pin place (no variable from the pin loop used after it)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'check-contract-builds.mjs'), 'utf8');
  const after = src.slice(src.indexOf('// 2. rebuild:'));
  assert.doesNotMatch(after, /\bpinFile\b|\bpinName\b/, 'pinFile/pinName exist only inside the pin loop');
  assert.match(after, /matches \$\{pinsOf\(name\)\.map/);
});

test('AB-096: the gate tests the pull request merged into main, and stops when it does not merge cleanly', () => {
  const code = GATE.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /'merge', '-q', '--no-ff', '--no-edit', want\]\);/);
  const at = (s) => code.indexOf(s);
  assert.ok(at("'merge', '-q'") > at("'checkout', '-q', '--detach', sha]") && at("'merge', '-q'") < at('steps(dir, MAIN, { chain, allow, hashes })'), 'merged after the head is checked out, before any step');
  assert.match(code, /does not merge cleanly into main/);
  assert.match(code, /const v = verdict\(results, sha, chain, want, allow\);/);
});

test('AB-097/AB-119: --allow takes only the six by-hand approvals, and nothing else softens a step', () => {
  const code = GATE.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /const kinds = \['deps', 'gate-scripts', 'guard-tests', 'site-tests', 'test-setup', 'vendor'\];/);
  assert.match(code, /if \(!kinds\.includes\(kind\)\) return \{ problem:/);
  assert.match(code, /if \(badAllow\) \{ console\.error\(badAllow\); process\.exit\(2\); \}/);
});

test('AB-097: the runner\'s tokens and keys never reach a command; the proxy and system settings do', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  const env = g.cleanEnv({ PATH: '/bin', Path: 'C:\\x', HOME: '/h', TEMP: '/t', HTTPS_PROXY: 'http://p', NODE_EXTRA_CA_CERTS: '/ca', AFP_STUB_LOG: '/l',
    GH_TOKEN: 'x', GITHUB_TOKEN: 'x', CLOUDFLARE_API_TOKEN: 'x', CF_ACCOUNT_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', ALERT_BEARER: 'x', BOT_KEY: 'x',
    npm_config__authToken: 'x', NODE_OPTIONS: '--require x', WALLET_SEED: 'x', MY_PASSWORD: 'x', SSH_AUTH_SOCK: 'x' });
  assert.deepStrictEqual(Object.keys(env).sort(), ['AFP_STUB_LOG', 'HOME', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'PATH', 'Path', 'TEMP']);
});

test('AB-097: lockfiles may download only from the public npm registry; main\'s all do', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  for (const d of g.AUDIT_DIRS(ROOT)) assert.deepStrictEqual(g.lockfileHosts(ROOT, d), [], d);
  assert.deepStrictEqual(g.npmrcFiles(ROOT), [], 'main carries no .npmrc');
  const os = require('os');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-lock-'));
  try {
    fs.mkdirSync(path.join(t, 'x'));
    fs.writeFileSync(path.join(t, 'x', 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { resolved: 'https://registry.npmjs.org.evil.example/a.tgz', integrity: 'sha512-x' }, 'node_modules/b': { resolved: 'git+ssh://git@github.com/x/b.git', integrity: 'sha512-x' } } }));
    assert.strictEqual(g.lockfileHosts(t, 'x').length, 2, 'a look-alike host and a git URL are both refused');
    fs.writeFileSync(path.join(t, 'x', 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/c': { version: '1.0.0' }, 'node_modules/d': { version: 'file:../../evil', integrity: 'sha512-x' }, 'node_modules/e': { link: true, resolved: '../outside' } } }));
    const more = g.lockfileHosts(t, 'x').join('\n');
    assert.match(more, /c has no integrity hash/); assert.match(more, /d has version file:/); assert.match(more, /e links outside its folder/);
    fs.writeFileSync(path.join(t, 'x', 'NPM-SHRINKWRAP.JSON'), '{}');
    assert.match(g.lockfileHosts(t, 'x').join('\n'), /npm-shrinkwrap/i, 'any letter case');
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('AB-097: main\'s guard tests and test settings must reach the pull request unchanged', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  for (const f of g.GUARD_TESTS) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  assert.deepStrictEqual(g.testSetupProblems(ROOT, ROOT, 'contracts/pool'), []);
  const os = require('os');
  const pr = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-guard-'));
  try {
    fs.cpSync(path.join(ROOT, 'tests', 'site'), path.join(pr, 'tests', 'site'), { recursive: true });
    for (const f of g.guardTests(ROOT)) { fs.mkdirSync(path.dirname(path.join(pr, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), path.join(pr, f)); } // AB-203: every test is one
    fs.writeFileSync(path.join(pr, 'tests', 'site', 'no-host-ci.test.js'), "require('node:test')('ok', () => {});\n");
    const site = g.steps(pr, ROOT).find(([n]) => n === 'Site tests (tests/site)')[1]();
    assert.strictEqual(site.ok, false);
    assert.match(site.note, /main's guard tests differ in the pull request: tests\/site\/no-host-ci\.test\.js\./, 'only the changed guard test is named');
    assert.match(site.note, /--allow guard-tests/);
  } finally { fs.rmSync(pr, { recursive: true, force: true }); }
});

test('AB-097: main judges everything before any pull-request code runs, and the gate stops there on a mismatch', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  const names = g.steps(ROOT, ROOT).map(([n]) => n);
  assert.strictEqual(names[0], g.GATE_INPUTS, 'the first step');
  assert.deepStrictEqual(g.steps(ROOT, ROOT)[0][1](), { ok: true, note: '' }, 'main judged against itself passes');
  const code = GATE.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /if \(name === GATE_INPUTS && !r\.ok\) break;/);
  assert.match(code, /Nothing changed the gate while the pull request's tests ran/);
  const os = require('os');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-in-'));
  try {
    fs.cpSync(path.join(ROOT, 'tests'), path.join(t, 'tests'), { recursive: true, filter: (s) => !s.includes('node_modules') });
    fs.cpSync(path.join(ROOT, 'vendor'), path.join(t, 'vendor'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(t, 'package.json')); // AB-202: the root counts too
    for (const d of ['bot', 'contracts', 'integration', 'workers', 'scripts', '.claude', 'js']) fs.cpSync(path.join(ROOT, d), path.join(t, d), { recursive: true, filter: (s) => !s.includes('node_modules') });
    const first = () => g.steps(t, ROOT)[0][1]();
    assert.strictEqual(first().ok, true, 'control: a copy of main passes');
    fs.writeFileSync(path.join(t, 'bot', 'npm-shrinkwrap.json'), '{}');
    fs.rmSync(path.join(t, 'bot', 'test', fs.readdirSync(path.join(t, 'bot', 'test')).find((f) => f.endsWith('.test.js'))));
    fs.writeFileSync(path.join(t, 'vendor', 'LICENSE-x.js'), 'evil()');
    const r = first();
    assert.strictEqual(r.ok, false);
    assert.match(r.note, /npm-shrinkwrap\.json/);
    assert.match(r.note, /test files main has were removed: bot\/test\//);
    assert.match(r.note, /vendor\/LICENSE-x\.js is not pinned/);
    assert.match(r.note, /No pull-request code was run/);
    assert.strictEqual(g.steps(t, ROOT, { allow: ['site-tests', 'vendor'] })[0][1]().ok, false, 'a shrinkwrap can\'t be allowed');
    // second review: a change to the gate's own scripts (main's guard tests import them) needs Carl's --allow too
    fs.rmSync(path.join(t, 'bot', 'npm-shrinkwrap.json'));
    fs.appendFileSync(path.join(t, 'scripts', 'lesson-sig.mjs'), "\nrequire('node:assert').strictEqual = () => {};\n");
    fs.writeFileSync(path.join(t, 'contracts', 'pool', '.NPMRC'), 'registry=https://evil.example/');
    const gs = g.steps(t, ROOT, { allow: ['site-tests', 'vendor'] })[0][1]();
    assert.match(gs.note, /the gate's own scripts changed: scripts\/lesson-sig\.mjs \(--allow gate-scripts:[0-9a-f]{16}\)/);
    assert.match(gs.note, /\.npmrc: contracts\/pool\/\.NPMRC/, 'any letter case (Windows)');
    fs.mkdirSync(path.join(t, 'vendor', 'node_modules'));
    fs.writeFileSync(path.join(t, 'vendor', 'node_modules', 'x.js'), 'evil()');
    assert.match(g.steps(t, ROOT)[0][1]().note, /vendor\/node_modules\/x\.js is not pinned|committed node_modules/);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('AB-097: old-format lockfiles and proxy passwords', async () => {
  const g = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pr-check.mjs')).href);
  const os = require('os');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-v1-'));
  try {
    fs.mkdirSync(path.join(t, 'x'));
    fs.writeFileSync(path.join(t, 'x', 'package-lock.json'), JSON.stringify({ lockfileVersion: 1, dependencies: { a: { resolved: 'https://evil.example/a.tgz' } } }));
    const bad = g.lockfileHosts(t, 'x').join('\n');
    assert.match(bad, /old format/); assert.match(bad, /a comes from https:\/\/evil\.example/);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
  assert.strictEqual(g.cleanEnv({ HTTPS_PROXY: 'http://user:pw@proxy:8080' }).HTTPS_PROXY, 'http://proxy:8080');
  assert.deepStrictEqual(g.cleanEnv({ GIT_ASKPASS: 'x', SLACK_WEBHOOK_URL: 'x', SENTRY_DSN: 'x' }), {});
  assert.strictEqual(g.cleanEnv({ npm_config_proxy: 'http://u:p@proxy:3128' }).npm_config_proxy, 'http://proxy:3128', 'no user:password in any URL');
  assert.deepStrictEqual(g.cleanEnv({ DATABASE_URL: 'postgres://u:p@db/x' }), {}, 'AB-139: names off the allowlist never pass');
});
