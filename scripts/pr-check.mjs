// The merge gate (audit AB-066, AB-083, AB-060). GitHub Actions are OFF for this repo (Carl's choice after the 12-10
// suspension), so nothing runs on the code host. Instead, before Carl merges a pull request, this script runs on his PC
// (and Claude runs it in the cloud and pastes the result into the PR):
//
//   cd <a checkout of main>            this copy of the script, and the checkers it calls, come from MAIN
//   git pull
//   node scripts/pr-check.mjs --pr 291            check pull request 291 (its head is fetched from GitHub)
//   node scripts/pr-check.mjs --pr 291 --chain    also the local Koinos chain tests (needs Docker; Linux)
//
// It puts the pull request's head in a temporary folder and runs there, first the gates that run none of the pull
// request's code: vendored library hashes, the contract fingerprints (main's check-contract-builds.mjs: any wasm or ABI
// difference fails), the kt/ check (main's kt-sync.mjs) and a dependency audit of every lockfile; then the pull
// request's tests: site, bot, every contract's own spec suite, the Ethereum golden tests (and with --chain the local
// chain). The pull request's own copies of the checkers never judge the pull request. Its TESTS do run its code with
// the permissions of whoever runs it, as CI did on GitHub's machines. So the DEFAULT is Claude running it in the cloud
// (a throwaway machine) and pasting the result into the pull request; on Carl's PC only after reading the pull request.
// main's kt-sync.mjs (its file list and marked changes) judges kt/: a pull request that must change that list fails
// here until the list change is merged first, on its own.
// Audit AB-097/AB-096 (2026-12-16): everything that judges the pull request comes from main: vendor/SHA256SUMS, each
// test folder's "scripts" and test settings (TEST_SETUP), main's site tests and guard tests (GUARD_TESTS). A pull
// request that changes one of them fails until Carl has read that change and the gate is re-run with
// --allow <vendor|test-setup|site-tests|guard-tests|gate-scripts> (named in the verdict). Only Carl decides an --allow, for one
// pull request, in his own words; an agent never adds one by itself. No .npmrc or npm-shrinkwrap.json, packages only
// from registry.npmjs.org, and commands get the runner's environment without its tokens and keys (cleanEnv). The pull
// request's tests still run its code with the runner's file access: run the gate on a throwaway machine (the cloud).
// The pull request is tested MERGED into main, and the PASS names both commits: merge only while GitHub still shows
// that head and main has not moved.
// Exit 0 only when every step passes. Zero dependencies; Windows and Linux.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MAIN = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_URL = 'https://github.com/bawcejawn/A-Few-Pools.git';
export const KT_REPO = 'https://github.com/bawcejawn/Koinos-Tools.git'; // back on GitHub (GitLab copy stopped at d0052fb, 12-12)
// the lockfiles the dependency audit covers (contracts/* are found, not listed: AB-060 once skipped one)
export const AUDIT_DIRS = (root) => ['bot', ...contractDirs(root, false), 'tests/eth', 'integration', 'workers/alerts']
  .filter((d) => existsSync(join(root, d, 'package-lock.json')));
// the local-chain tests (integration/), in the order the old CI ran them; each leaves the chain up for the next
// [script, folder to install first, extra env]. Every integration/*.js except run.js (the npm test entry) and
// owner-sends.js (a helper) is here; tests/site/no-host-ci.test.js fails when a new one is not.
export const CHAIN_STEPS = Object.freeze([
  ['integration', null], ['page.js'], ['upgrade.js'], ['baskets.js', 'contracts/baskets'], ['votes.js', 'contracts/votes'],
  ['sharelock.js', 'contracts/sharelock'], ['offers.js', 'contracts/offers'], ['testnet-rehearsal.js', 'contracts/pool'],
  ['mainnet-runbook.js'], ['exit.js'], ['handover.js'], ['stress.js', null, { STRESS_SEED: '1', STRESS_STEPS: '160' }],
  ['guard.js', 'bot'],
]);

/** Folders found in main and in the pull request together: a pull request can't skip a suite by deleting it. */
export const union = (a, b) => [...new Set([...a, ...b])].sort();
/** contracts/<c> folders with a lockfile; with specs=true only those that have an as-pect spec folder. */
export function contractDirs(root, specs = true) {
  const base = join(root, 'contracts');
  return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    .filter((c) => existsSync(join(base, c, 'package-lock.json')))
    .filter((c) => !specs || existsSync(join(base, c, 'assembly', '__tests__')))
    .map((c) => `contracts/${c}`);
}

// npm without a shell (no .cmd quoting problems on Windows, no DEP0190)
function npmCli() {
  const cands = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return cands.find((p) => p && /npm-cli\.js$/.test(p) && existsSync(p)) || null;
}
const NPM = npmCli();
// Audit AB-097: every npm call asks the public registry, whatever an .npmrc says (a pull request's .npmrc is refused
// anyway, see npmrcFiles), and the pull request's code never sees the runner's tokens or keys (cleanEnv).
export const REGISTRY = 'https://registry.npmjs.org/';
const SECRET_ENV = /TOKEN|SECRET|PASSW|PASSPHRASE|PRIVATE|CREDENTIAL|AUTH|API_?KEY|ACCESS_?KEY|_KEY$|^KEY|COOKIE|SESSION|BEARER|WIF|SEED|MNEMONIC|ASKPASS|WEBHOOK|DSN|^(GH|GITHUB|GITLAB|AWS|AZURE|GOOGLE|GCP|CLOUDSDK|CLOUDFLARE|CF|WRANGLER|SSH|GPG|NODE_OPTIONS)(_|$)/i;
/**
 * The environment every command here gets: the runner's, minus anything that looks like a token, key or login, and
 * proxy addresses without a user:password part. This removes the obvious secrets only: files in the runner's home
 * folder stay readable to the pull request's tests, so the real protection is running the gate on a throwaway
 * machine (the cloud), never on a PC that holds keys (Step 0, 2026-12-16).
 */
export function cleanEnv(src = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(src)) {
    if (SECRET_ENV.test(k)) continue;
    env[k] = String(v).replace(/([a-z][\w+.-]*:\/\/)[^@/\s]*@/gi, '$1'); // no user:password in any URL
  }
  return env;
}
function run(cmd, args, cwd, env = {}) {
  const npmArgs = cmd === 'npm' ? [...args, `--registry=${REGISTRY}`] : args;
  const [c, a] = cmd === 'npm' && NPM ? [process.execPath, [NPM, ...npmArgs]] : [cmd, npmArgs];
  const r = spawnSync(c, a, { cwd, encoding: 'utf8', env: { ...cleanEnv(), npm_config_fund: 'false', npm_config_update_notifier: 'false', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], shell: cmd === 'npm' && !NPM && process.platform === 'win32', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}` };
}
const tail = (s, n = 15) => String(s).trim().split(/\r?\n/).slice(-n).join('\n');
const git = (args, cwd = MAIN) => run('git', args, cwd);

const readOr = (f, d = null) => (existsSync(f) ? readFileSync(f) : d);
const same = (a, b, rel) => { const x = readOr(join(a, rel)); const y = readOr(join(b, rel)); return x === null ? y === null : y !== null && x.equals(y); };
/** Every file under dir (relative, forward slashes), skipping node_modules and .git. */
function walk(root, dir = '', modules = false) {
  const base = join(root, dir); if (!existsSync(base)) return [];
  const out = [];
  for (const e of readdirSync(base, { withFileTypes: true })) {
    if (e.name === '.git' || (!modules && e.name === 'node_modules')) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(root, rel, modules)); else out.push(rel);
  }
  return out;
}

/**
 * vendor/SHA256SUMS lines "<hash>  <file>" all match (no sha256sum needed on Windows). Audit AB-097: the list comes
 * from MAIN, so a pull request can't swap a library and its hash line together; with a pull request (root != main) its
 * own SHA256SUMS must equal main's and every file under its vendor/ must be pinned there.
 */
export function vendorProblems(root, main = root) {
  const bad = [];
  const listed = new Set();
  for (const line of readFileSync(join(main, 'vendor', 'SHA256SUMS'), 'utf8').split(/\r?\n/).filter(Boolean)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) { bad.push(`bad line: ${line}`); continue; }
    listed.add(m[2]);
    const f = join(root, m[2]);
    if (!existsSync(f) || createHash('sha256').update(readFileSync(f)).digest('hex') !== m[1]) bad.push(m[2]);
  }
  if (root !== main) {
    if (!same(root, main, 'vendor/SHA256SUMS')) bad.push('vendor/SHA256SUMS is not main\'s');
    // licence texts are never loaded by a page; everything else must be pinned
    for (const f of walk(root, 'vendor', true)) if (f !== 'vendor/SHA256SUMS' && !/^vendor\/LICENSE-[\w-]+(\.(txt|md))?$/.test(f) && !listed.has(f)) bad.push(`${f} is not pinned in main's vendor/SHA256SUMS`);
  }
  return bad;
}

/** .npmrc files anywhere in the tree (npm reads a project's own .npmrc: registry, scripts, shell). */
export const npmrcFiles = (root) => walk(root).filter((f) => /(^|\/)\.npmrc$/i.test(f)); // Windows: .NPMRC counts too
/** Committed node_modules folders (npm would use them as they are). */
export const committedModules = (root) => walk(root, '', true).filter((f) => /(^|\/)node_modules(\/|$)/i.test(f));

/** Lockfile entries that download from anywhere but the public npm registry (and lockfiles npm would read instead). */
export function lockfileHosts(root, dir) {
  const bad = [];
  if (readdirSync(join(root, dir)).some((f) => f.toLowerCase() === 'npm-shrinkwrap.json')) bad.push(`${dir}/npm-shrinkwrap.json (npm would install from it instead of package-lock.json)`);
  let lock;
  try { lock = JSON.parse(readFileSync(join(root, dir, 'package-lock.json'), 'utf8')); } catch { return [...bad, `${dir}/package-lock.json is not valid JSON`]; }
  if (!(lock.lockfileVersion >= 2)) bad.push(`${dir}/package-lock.json is an old format (lockfileVersion ${lock.lockfileVersion})`);
  const look = (name, p) => {
    if (!p || typeof p !== 'object') return;
    if (p.link) { // a folder inside this one only
      if (typeof p.resolved !== 'string' || /^([a-z]:|[\\/])/i.test(p.resolved) || p.resolved.split(/[\\/]/).includes('..')) bad.push(`${dir}: ${name} links outside its folder`);
      return;
    }
    if (typeof p.resolved === 'string' && !p.resolved.startsWith(REGISTRY)) bad.push(`${dir}: ${name || '(root)'} comes from ${p.resolved.slice(0, 60)}`);
    if (/^(git|file:|https?:|link:|github:)/i.test(String(p.version || ''))) bad.push(`${dir}: ${name} has version ${String(p.version).slice(0, 60)}`);
    if (name && !p.inBundle && !p.integrity) bad.push(`${dir}: ${name} has no integrity hash`);
    for (const [n, q] of Object.entries(p.dependencies || {})) if (q && typeof q === 'object') look(n, q); // old nested format
  };
  for (const [name, p] of Object.entries(lock.packages || {})) look(name, p);
  for (const [name, p] of Object.entries(lock.dependencies || {})) look(name, p);
  return bad;
}

// What judges a test folder: its test command and test settings come from MAIN (a pull request that changes them
// fails until Carl approves that change by hand with --allow test-setup).
export const TEST_SETUP = ['as-pect.config.js', 'asconfig.json', 'asconfig.test.json', 'scripts/fix-stdin.cjs'];
export function testSetupProblems(pr, main, dir) {
  const bad = [];
  const scripts = (root) => { try { return JSON.stringify(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts || {}); } catch { return null; } };
  if (existsSync(join(main, dir, 'package.json')) && scripts(pr) !== scripts(main)) bad.push(`${dir}/package.json "scripts"`);
  // a file the pull request drops only breaks its own run; one it brings or changes judges it
  for (const f of TEST_SETUP) if (existsSync(join(pr, dir, f)) && existsSync(join(main, dir)) && !same(pr, main, `${dir}/${f}`)) bad.push(`${dir}/${f}`);
  return bad;
}
// Main's guard tests (the rules about the gate, the agent kit and the pins) must reach the pull request unchanged.
export const GATE_INPUTS = 'Gate inputs are main\'s (test setup, guard tests, vendor, install sources)';
export const GUARD_TESTS = ['no-host-ci', 'ci-contract-builds', 'ab061-guardrails', 'agent-rules', 'lesson-sig', 'ai-kit']
  .map((t) => `tests/site/${t}.test.js`);
/** Test files main has that the pull request dropped (a suite can't be emptied by deleting its files). */
export function droppedTests(pr, main, dir, re) {
  if (!existsSync(join(main, dir))) return [];
  return walk(main, dir).filter((f) => re.test(f) && !existsSync(join(pr, f)));
}
const TEST_DIRS = [['tests/site', /\.test\.m?js$/], ['bot/test', /\.test\.m?js$/], ['bot/audit-bot-tests', /\.test\.m?js$/]];
// The gate's own scripts and the agent hook: main's guard tests import them, so a pull request that changes one could
// switch the guard tests off from inside (second review, 2026-12-16). Such a change needs Carl's --allow gate-scripts.
export const GATE_SCRIPTS = ['scripts/pr-check.mjs', 'scripts/check-contract-builds.mjs', 'scripts/kt-sync.mjs', 'scripts/lesson-sig.mjs', 'scripts/check.mjs'];
export const gateScripts = (root) => [...GATE_SCRIPTS, ...walk(root, '.claude/hooks')];
/**
 * A private copy of everything main judges with (taken before any pull-request code runs), so the pull request's
 * tests can't rewrite main's side of a later comparison.
 */
export function snapshot(main, dirs) {
  const to = mkdtempSync(join(tmpdir(), 'afp-judge-'));
  process.once('exit', () => rmSync(to, { recursive: true, force: true }));
  const files = new Set(['vendor/SHA256SUMS', ...GUARD_TESTS, ...gateScripts(main)]);
  for (const d of dirs) for (const f of ['package.json', ...TEST_SETUP]) files.add(`${d}/${f}`);
  for (const d of [...TEST_DIRS.map(([x]) => x), ...dirs.map((c) => `${c}/assembly/__tests__`)]) for (const f of walk(main, d)) files.add(f);
  for (const f of files) if (existsSync(join(main, f))) { mkdirSync(dirname(join(to, f)), { recursive: true }); copyFileSync(join(main, f), join(to, f)); }
  return to;
}
const refused = (what, list, key) => ({ ok: false, note: `${what}: ${list.join(', ')}. Carl approves such a change by hand (--allow ${key}) after reading it.` });

/** The steps, in order. Each returns { ok, note }. `pr` is the pull request checkout, `main` the gate checkout. */
export function steps(pr, main, { chain = false, ktDir = null, allow = [] } = {}) {
  const list = [];
  const allowed = (k) => allow.includes(k);
  const specDirs = union(contractDirs(main), contractDirs(pr));
  const auditDirs = union(AUDIT_DIRS(main), AUDIT_DIRS(pr));
  const add = (name, fn) => list.push([name, fn]);
  const judge = snapshot(main, union(union(['bot', 'tests/eth', 'integration'], specDirs), auditDirs));
  list.judge = judge;
  // before anything is downloaded or run: no .npmrc, packages only from the public registry
  const installProblem = (dir) => {
    const rc = npmrcFiles(pr);
    if (rc.length) return refused('the pull request adds an .npmrc (it would steer npm)', rc, 'nothing: remove it');
    const hosts = existsSync(join(pr, dir, 'package-lock.json')) ? lockfileHosts(pr, dir) : [];
    return hosts.length ? refused('the lockfile downloads from outside the npm registry', hosts, 'nothing: fix the lockfile') : null;
  };
  const npmTest = (dir) => () => {
    const setup = testSetupProblems(pr, judge, dir);
    if (setup.length && !allowed('test-setup')) return refused('the pull request changes how its tests are run', setup, 'test-setup');
    const stop = installProblem(dir); if (stop) return stop;
    const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], join(pr, dir));
    if (!i.ok) return { ok: false, note: `npm ci failed\n${tail(i.out)}` };
    // runs outside npm: only once the check above found it byte-for-byte main's
    if (existsSync(join(judge, dir, 'scripts', 'fix-stdin.cjs')) && same(pr, judge, `${dir}/scripts/fix-stdin.cjs`)) run(process.execPath, ['scripts/fix-stdin.cjs'], join(pr, dir));
    const t = run('npm', ['test'], join(pr, dir));
    return { ok: t.ok, note: t.ok ? '' : tail(t.out) };
  };
  // AB-097: every pull-request-against-main comparison, BEFORE the first step that runs any pull-request code (the
  // per-step checks below repeat them, but by then the pull request's own tests may already have run). main() stops
  // here when this fails.
  const npmDirs = union(['bot', 'tests/eth', ...specDirs], chain ? ['integration'] : []);
  add(GATE_INPUTS, () => {
    const bad = [];
    for (const d of npmDirs) {
      const setup = testSetupProblems(pr, judge, d);
      if (setup.length && !allowed('test-setup')) bad.push(`test setup changed: ${setup.join(', ')} (--allow test-setup)`);
    }
    const rc = npmrcFiles(pr); if (rc.length) bad.push(`.npmrc: ${rc.join(', ')}`);
    for (const d of union(auditDirs, npmDirs)) if (existsSync(join(pr, d, 'package-lock.json'))) bad.push(...lockfileHosts(pr, d));
    for (const c of specDirs) if (!existsSync(join(pr, c, 'assembly', '__tests__'))) bad.push(`${c}: the pull request removed this contract's specs`);
    const gone = [...TEST_DIRS.flatMap(([d, re]) => droppedTests(pr, judge, d, re)), ...specDirs.flatMap((c) => droppedTests(pr, judge, `${c}/assembly/__tests__`, /\.spec\.ts$/))];
    if (gone.length && !allowed('site-tests')) bad.push(`test files main has were removed: ${gone.join(', ')} (--allow site-tests)`);
    const changed = GUARD_TESTS.filter((f) => existsSync(join(judge, f)) && !same(pr, judge, f));
    if (changed.length && !allowed('guard-tests')) bad.push(`guard tests changed: ${changed.join(', ')} (--allow guard-tests)`);
    const gs = [...new Set([...gateScripts(judge), ...gateScripts(pr)])].filter((f) => !same(pr, judge, f));
    if (gs.length && !allowed('gate-scripts')) bad.push(`the gate's own scripts changed: ${gs.join(', ')} (--allow gate-scripts)`);
    if (pr !== main) { const nm = committedModules(pr); if (nm.length) bad.push(`committed node_modules: ${nm.slice(0, 5).join(', ')}`); }
    const v = vendorProblems(pr, judge);
    if (v.length && !allowed('vendor')) bad.push(`vendor/ differs from main: ${v.join(', ')} (--allow vendor)`);
    return { ok: !bad.length, note: bad.length ? `${bad.join('\n')}\nNo pull-request code was run. Carl approves a judging change by hand after reading it; an .npmrc, a lockfile host or a removed contract suite can't be approved.` : '' };
  });
  add('Vendored libraries match main\'s vendor/SHA256SUMS', () => {
    const b = vendorProblems(pr, judge);
    if (b.length && allowed('vendor')) return { ok: true, note: `allowed by hand: ${b.join(', ')}` };
    return b.length ? refused('vendor/ differs from main', b, 'vendor') : { ok: true, note: '' };
  });
  // first the gates that run no pull-request code (only its AssemblyScript is compiled), so nothing the pull
  // request's tests do can change the files they compare
  add('Contract fingerprints (main\'s check-contract-builds.mjs)', () => {
    const t = run(process.execPath, [join(main, 'scripts', 'check-contract-builds.mjs'), '--pr', pr, '--base', main], main);
    return { ok: t.ok, note: t.ok ? '' : tail(t.out) };
  });
  add('kt/ is Koinos Tools at kt/SOURCE + marked changes (main\'s kt-sync.mjs)', () => {
    const sha = readFileSync(join(pr, 'kt', 'SOURCE'), 'utf8').trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) return { ok: false, note: 'kt/SOURCE must hold a full commit id' };
    const kt = ktDir || mkdtempSync(join(tmpdir(), 'afp-kt-'));
    try {
    if (!ktDir) {
      for (const a of [['init', '-q', kt], ['-C', kt, 'remote', 'add', 'origin', KT_REPO], ['-C', kt, 'fetch', '-q', '--filter=blob:none', 'origin', 'main']]) {
        const r = git(a); if (!r.ok) return { ok: false, note: tail(r.out) };
      }
      if (!git(['-C', kt, 'merge-base', '--is-ancestor', sha, 'origin/main']).ok) return { ok: false, note: `kt/SOURCE ${sha} is not on Koinos Tools main` };
      const co = git(['-C', kt, 'checkout', '-q', sha]); if (!co.ok) return { ok: false, note: tail(co.out) };
    }
    const t = run(process.execPath, [join(main, 'scripts', 'kt-sync.mjs'), '--check', kt, '--repo', pr], main);
    return { ok: t.ok, note: tail(t.out, 6) };
    } finally { if (!ktDir) rmSync(kt, { recursive: true, force: true }); }
  });
  add('Dependency audit, every lockfile (npm audit, high and critical)', () => {
    const bad = []; const notes = [];
    const rc = npmrcFiles(pr);
    if (rc.length) bad.push(`the pull request adds an .npmrc (it would steer npm; every npm call here names the registry anyway): ${rc.join(', ')}`);
    for (const d of auditDirs) {
      if (!existsSync(join(pr, d, 'package-lock.json'))) { bad.push(`${d}: the pull request removed its lockfile`); continue; }
      const hosts = lockfileHosts(pr, d);
      if (hosts.length) { bad.push(...hosts); continue; }
      // what the bot and the contracts ship must be clean; dev-only tools are reported, not blocking
      const prod = run('npm', ['audit', '--omit=dev', '--audit-level=high'], join(pr, d));
      if (!prod.ok) bad.push(`${d}: ${tail(prod.out, 3)}`);
      const all = run('npm', ['audit', '--audit-level=high', '--json'], join(pr, d));
      try { const v = JSON.parse(all.out.slice(all.out.indexOf('{'))).metadata.vulnerabilities; if (v.high + v.critical) notes.push(`${d}: ${v.high + v.critical} high/critical in dev tools`); } catch { /* reported by the prod run */ }
    }
    return { ok: !bad.length, note: [...bad, ...notes].join('\n') };
  });
  add('Site tests (tests/site)', () => {
    const mainTests = readdirSync(join(judge, 'tests', 'site')).filter((f) => /\.test\.m?js$/.test(f)).map((f) => `tests/site/${f}`);
    const gone = mainTests.filter((f) => !existsSync(join(pr, f)));
    if (gone.length && !allowed('site-tests')) return refused('the pull request removes main\'s site tests', gone, 'site-tests');
    const changed = GUARD_TESTS.filter((f) => existsSync(join(judge, f)) && !same(pr, judge, f));
    if (changed.length && !allowed('guard-tests')) return refused('the pull request changes main\'s guard tests', changed, 'guard-tests');
    // main's guard tests first, on their own, before any other test file of the pull request can touch them
    const guards = GUARD_TESTS.filter((f) => existsSync(join(pr, f)));
    const g = run(process.execPath, ['--test', ...guards], pr);
    if (!g.ok) return { ok: false, note: `guard tests failed\n${tail(g.out, 30)}` };
    const files = readdirSync(join(pr, 'tests', 'site')).filter((f) => /\.test\.m?js$/.test(f)).map((f) => `tests/site/${f}`).filter((f) => !guards.includes(f));
    const t = run(process.execPath, ['--test', ...files], pr);
    return { ok: t.ok, note: (/# pass \d+/.exec(t.out) || [''])[0] + ' ' + (/# fail \d+/.exec(t.out) || [''])[0] + ` (+ ${guards.length} guard test files first)` + (t.ok ? '' : `\n${tail(t.out, 30)}`) };
  });
  add('Bot tests (bot/)', npmTest('bot'));
  for (const c of specDirs) add(`Contract specs (${c})`, () => existsSync(join(pr, c, 'assembly', '__tests__')) ? npmTest(c)() : { ok: false, note: 'the pull request removed this contract\'s specs' });
  add('Ethereum golden tests (tests/eth)', npmTest('tests/eth'));
  if (chain) {
    add('Local chain setup (Docker, RabbitMQ 3.13)', () => {
      // never on Carl's PC: retagging rabbitmq:alpine there could touch his own Koinos node containers
      if (process.platform !== 'linux' || !process.env.AFP_CHAIN_OK) return { ok: false, note: 'only in a throwaway Linux machine (the cloud): set AFP_CHAIN_OK=1 there' };
      const c = run('docker', ['compose', 'version'], pr); if (!c.ok) return { ok: false, note: tail(c.out) };
      const r = run('docker', ['pull', '-q', 'rabbitmq:3.13-alpine'], pr); if (!r.ok) return { ok: false, note: tail(r.out) };
      const g = run('docker', ['tag', 'rabbitmq:3.13-alpine', 'rabbitmq:alpine'], pr); return { ok: g.ok, note: g.ok ? '' : tail(g.out) };
    });
    for (const [script, needs, env = {}] of CHAIN_STEPS) {
      add(`Local chain: ${script === 'integration' ? 'npm test' : script}`, () => {
        const stop = installProblem(script === 'integration' ? 'integration' : needs || 'integration'); if (stop) return stop;
        if (script === 'integration') {
          const setup = testSetupProblems(pr, judge, 'integration');
          if (setup.length && !allowed('test-setup')) return refused('the pull request changes how its tests are run', setup, 'test-setup');
          const i = run('npm', ['ci', '--no-audit'], join(pr, 'integration'));
          if (!i.ok) return { ok: false, note: tail(i.out) };
          const t = run('npm', ['test'], join(pr, 'integration'), { KEEP_NODE: '1', JSONRPC_TAG: 'v1.0.0' });
          return { ok: t.ok, note: t.ok ? '' : tail(t.out) };
        }
        if (needs) { const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], join(pr, needs)); if (!i.ok) return { ok: false, note: tail(i.out) }; }
        const t = run(process.execPath, [script], join(pr, 'integration'), { KEEP_NODE: '1', JSONRPC_TAG: 'v1.0.0', ...env });
        return { ok: t.ok, note: t.ok ? '' : tail(t.out) };
      });
    }
  }
  return list;
}

/** Why main can't be the gate here, or null: it must be GitHub main, unchanged. */
export function gateProblem(head, want, dirty) {
  if (!/^[0-9a-f]{40}$/.test(want)) return 'Could not read main from GitHub.';
  if (head !== want || dirty) return `Run this from a clean, up-to-date main (here: ${String(head).slice(0, 7)}${dirty ? ' with changes' : ''}; GitHub main: ${want.slice(0, 7)}). Run: git checkout main; git pull`;
  return null;
}
/** The last line and the exit code for a list of step results. */
// Audit AB-096 (Carl chose 2026-12-16): the gate tests the pull request MERGED into main, and the PASS names both
// commits. Carl merges only while GitHub still shows that PR head and main has not moved; anything else = re-run.
export function verdict(results, sha, chain, base = null, allow = []) {
  const id = (x) => /^[0-9a-f]{40}$/.test(String(x));
  const failed = results.filter((r) => !r.ok).length;
  const bad = failed || !results.length || !id(sha) || (base !== null && !id(base));
  const why = failed ? failed : !results.length ? 'no steps' : 'not a full commit id';
  const on = base !== null ? `  merged into main ${base}` : '';
  const by = allow.length ? `  (allowed by hand: ${allow.join(', ')})` : '';
  return { code: bad ? 1 : 0, line: `PR-CHECK: ${bad ? `FAIL (${why})` : 'PASS'}  ${sha}${on}${chain ? ' (with local chain)' : ' (local chain not run)'}${by}  merge only if the PR head is still this commit${base !== null ? ' and main has not moved' : ''}` };
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const prNo = get('--pr'); const ref = get('--ref');
  if (!prNo && !ref) { console.error('usage: node scripts/pr-check.mjs --pr <number> [--chain] [--allow vendor,test-setup,site-tests,guard-tests,gate-scripts]   (run it from an up-to-date main)'); process.exit(2); }
  if (prNo && !/^\d+$/.test(prNo)) { console.error('--pr takes a pull request number'); process.exit(2); }
  // AB-097: a change to what judges the pull request passes only when Carl has read it and says so here
  const allow = (get('--allow') || '').split(',').filter(Boolean).sort();
  const kinds = ['gate-scripts', 'guard-tests', 'site-tests', 'test-setup', 'vendor'];
  if (allow.some((k) => !kinds.includes(k))) { console.error(`--allow takes: ${kinds.join(', ')}`); process.exit(2); }
  // the gate must be main itself, unchanged, and up to date
  // fetch into private refs (another fetch can't change what is read), then judge main
  const f = git(['fetch', '-q', REPO_URL, '+refs/heads/main:refs/pr-check/main']);
  if (!f.ok) { console.error(`Could not read main from GitHub:\n${tail(f.out)}`); process.exit(1); }
  const head = git(['rev-parse', 'HEAD']).out.trim(); const want = git(['rev-parse', 'refs/pr-check/main']).out.trim();
  const problem = gateProblem(head, want, git(['status', '--porcelain', '--untracked-files=no']).out.trim());
  if (problem) { console.error(problem); process.exit(1); }
  // the gate checkout's state, ignored files and git's own config and hooks included (a planted hook or fsmonitor
  // would run on the next git command)
  const gateState = () => {
    const h = createHash('sha256').update(git(['rev-parse', 'HEAD']).out).update(git(['status', '--porcelain', '--ignored']).out);
    const gd = git(['rev-parse', '--absolute-git-dir']).out.trim();
    for (const f of ['config', ...walk(gd, 'hooks')]) if (existsSync(join(gd, f))) h.update(f).update(readFileSync(join(gd, f)));
    return h.digest('hex');
  };
  const before = gateState();
  // the pull request goes into a throwaway clone with its own .git: its tests can't plant hooks or config in main's
  const dir = mkdtempSync(join(tmpdir(), 'afp-pr-'));
  const steps1 = [['clone', '-q', '--no-local', '--no-checkout', MAIN, dir],
    ['-C', dir, 'fetch', '-q', REPO_URL, prNo ? `+refs/pull/${prNo}/head:refs/pr-check/head` : `+${ref}:refs/pr-check/head`]];
  for (const a of steps1) { const r = git(a); if (!r.ok) { console.error(tail(r.out)); rmSync(dir, { recursive: true, force: true }); process.exit(1); } }
  const sha = git(['-C', dir, 'rev-parse', 'refs/pr-check/head']).out.trim();
  const co = git(['-C', dir, 'checkout', '-q', '--detach', sha]);
  if (!co.ok) { console.error(tail(co.out)); rmSync(dir, { recursive: true, force: true }); process.exit(1); }
  // AB-096: test what the merge will produce (the pull request merged into main), not the pull request alone
  const mg = git(['-C', dir, '-c', 'user.name=pr-check', '-c', 'user.email=pr-check@localhost', '-c', 'commit.gpgsign=false', 'merge', '-q', '--no-ff', '--no-edit', want]);
  if (!mg.ok) {
    console.error(`The pull request does not merge cleanly into main ${want.slice(0, 7)}: update its branch first.\n${tail(mg.out)}`);
    console.log(`\n${verdict([{ ok: false }], sha, false, want).line}`);
    rmSync(dir, { recursive: true, force: true }); process.exit(1);
  }
  const chain = argv.includes('--chain');
  console.log(`Checking ${prNo ? `pull request ${prNo}` : ref} at ${sha}, merged into main ${want}, with main's checkers${allow.length ? ` (allowed by hand: ${allow.join(', ')})` : ''}\n`);
  const results = [];
  let judge = null;
  try {
    const list = steps(dir, MAIN, { chain, allow });
    judge = list.judge;
    for (const [name, fn] of list) {
      let r; try { r = fn(); } catch (e) { r = { ok: false, note: e.message }; }
      results.push(r);
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name}${r.note && r.note.trim() ? `\n      ${r.note.trim().replace(/\n/g, '\n      ')}` : ''}`);
      if (name === GATE_INPUTS && !r.ok) break; // nothing of the pull request runs
    }
    // the pull request's tests ran its code: the gate's own checkout and main's guard tests must be untouched after
    const after = gateState() !== before ? 'its commit, files, git config or hooks changed' : null;
    const guards = [...GUARD_TESTS, ...gateScripts(judge)].filter((f) => existsSync(join(judge, f)) && !same(MAIN, judge, f));
    const r = { ok: !after && !guards.length, note: after ? `the gate's checkout changed while the tests ran: ${after}` : guards.length ? `main's guard tests or gate scripts changed while the tests ran: ${guards.join(', ')}` : '' };
    results.push(r);
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  Nothing changed the gate while the pull request's tests ran${r.note ? `\n      ${r.note}` : ''}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (judge) rmSync(judge, { recursive: true, force: true });
  }
  const v = verdict(results, sha, chain, want, allow);
  console.log(`\n${v.line}`);
  process.exit(v.code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
