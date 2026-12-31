// The merge gate (audit AB-066, AB-083, AB-060). GitHub Actions are OFF for this repo (Carl's choice after the 12-10
// suspension), so nothing runs on the code host. Instead, before Carl merges a pull request, Claude runs this script
// in the cloud (a throwaway machine with no keys) and pastes the result into the PR. It never runs on Carl's PC
// (AB-118, 2026-12-18: the pull request's tests run its code, and his PC holds bot.key and pause.key):
//
//   cd <a checkout of main>            this copy of the script, and the checkers it calls, come from MAIN
//   git pull
//   AFP_GATE_THROWAWAY=1 node scripts/pr-check.mjs --pr 291           check pull request 291 (head fetched from GitHub)
//   AFP_GATE_THROWAWAY=1 node scripts/pr-check.mjs --pr 291 --chain   also the local Koinos chain tests (Docker; Linux)
//
// It puts the pull request's head in a temporary folder and runs there, first the gates that run none of the pull
// request's code: vendored library hashes, the contract fingerprints (main's check-contract-builds.mjs: any wasm or ABI
// difference fails), the kt/ check (main's kt-sync.mjs) and a dependency audit of every lockfile; then the pull
// request's tests: site, bot, every contract's own spec suite, the Ethereum golden tests (and with --chain the local
// chain). The pull request's own copies of the checkers never judge the pull request. Its TESTS do run its code with
// no rights at all: each command that runs it gets a closed box (scripts/gate-sandbox.mjs, AB-118) with another user, no
// network, no view of the gate, and a copy of the folder that is thrown away after. The gate still runs ONLY in the
// cloud (throwawayProblem refuses everything but Linux, a missing AFP_GATE_THROWAWAY=1, and any machine with key files).
// main's kt-sync.mjs (its file list and marked changes) judges kt/: a pull request that must change that list fails
// here until the list change is merged first, on its own.
// Audit AB-097/AB-096 (2026-12-16): everything that judges the pull request comes from main: vendor/SHA256SUMS, each
// test folder's "scripts" and test settings (TEST_SETUP), main's site tests and guard tests (GUARD_TESTS). A pull
// request that changes one of them fails until Carl has read that change and the gate is re-run with
// --allow <deps|vendor|test-setup|site-tests|guard-tests|gate-scripts>:HASH (named in the verdict; HASH is printed next
// to the change Carl read, so an allowance never covers a later one, AB-209). Only Carl decides an --allow, for one
// pull request, in his own words; an agent never adds one by itself. No .npmrc or npm-shrinkwrap.json, packages only
// from registry.npmjs.org, and commands get the runner's environment without its tokens and keys (cleanEnv).
// Audit AB-202/AB-203 (RUN 6, 2026-12-21): nothing here lists folders any more. Every package.json and lockfile in the
// tree is compared with main's, the repo root's included, and every test file main has is a guard test.
// The pull request is tested MERGED into main, and the PASS names both commits: merge only while GitHub still shows
// that head and main has not moved.
// Exit 0 only when every step passes. Zero dependencies; Linux, as root (the cloud container).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeProblem, runBoxed, runBoxedEach, startRelay } from './gate-sandbox.mjs';

export const MAIN = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_URL = 'https://github.com/bawcejawn/A-Few-Pools.git';
export const KT_REPO = 'https://github.com/bawcejawn/Koinos-Tools.git'; // back on GitHub (GitLab copy stopped at d0052fb, 12-12)
/** Every folder that holds a package.json (or, with name, that file), the repo root ('.') included. */
export const packageDirs = (root, name = 'package.json') => walk(root).filter((f) => f === name || f.endsWith(`/${name}`))
  .map((f) => (f === name ? '.' : f.slice(0, -name.length - 1))).sort();
// the lockfiles the gate compares and audits: every one in the tree, found and never listed (AB-060, AB-202)
export const AUDIT_DIRS = (root) => packageDirs(root, 'package-lock.json');
// the local-chain tests (integration/), in the order the old CI ran them; each leaves the chain up for the next
// [script, folder to install first, extra env]. Every integration/*.js except run.js (the npm test entry) and
// owner-sends.js (a helper) is here; tests/site/no-host-ci.test.js fails when a new one is not.
export const CHAIN_STEPS = Object.freeze([
  ['integration', null], ['page.js'], ['upgrade.js'], ['baskets.js', 'contracts/baskets'], ['votes.js', 'contracts/votes'],
  ['sharelock.js', 'contracts/sharelock'], ['offers.js', 'contracts/offers'], ['testnet-rehearsal.js', 'contracts/pool'],
  ['mainnet-runbook.js'], ['exit.js'], ['handover.js'], ['stress.js', null, { STRESS_SEED: '1', STRESS_STEPS: '160' }],
  ['guard.js', 'bot'],
]);

const CHAIN_PORTS = [8080, 5672]; // the local node's RPC and its message queue
const DEPLOY_JSON = 'integration/deploy.json';

/** Folders found in main and in the pull request together: a pull request can't skip a suite by deleting it. */
export const union = (a, b) => [...new Set([...a, ...b])].sort();
/** contracts/<c> folders with a lockfile; with specs=true only those that have an as-pect spec folder. */
export function contractDirs(root, specs = true) {
  const base = join(root, 'contracts'); if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    .filter((c) => existsSync(join(base, c, 'package-lock.json')))
    .filter((c) => !specs || existsSync(join(base, c, 'assembly', '__tests__')))
    .map((c) => `contracts/${c}`);
}

/** New contract folders whose specs the gate would not run: without a lockfile or a spec file there is no spec step. */
export function untestedContracts(pr, main) {
  const base = join(pr, 'contracts'); if (!existsSync(base)) return [];
  return readdirSync(base).filter((c) => !existsSync(join(main, 'contracts', c)) && ['assembly', 'build'].some((d) => existsSync(join(base, c, d))))
    .flatMap((c) => [['package.json', existsSync(join(base, c, 'package.json'))], ['package-lock.json', existsSync(join(base, c, 'package-lock.json'))],
      ['assembly/__tests__/*.spec.ts', walk(join(base, c), 'assembly/__tests__').some((f) => /^assembly\/__tests__\/[^/]+\.spec\.ts$/.test(f))]]
      .filter(([, there]) => !there).map(([what]) => `contracts/${c}: a new contract without ${what}, so its specs would not run`));
}
/** The files of a "node --test folder/*.test.js ..." test script, or null when the script is anything else. */
function scriptFiles(dir) {
  let s = ''; try { s = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts.test; } catch { return null; }
  if (!/^node --test( [\w-]+\/\*\.test\.js)+$/.test(s)) return null;
  return s.split(' ').slice(2).map((g) => g.split('/')[0]).flatMap((d) => (existsSync(join(dir, d)) ? readdirSync(join(dir, d)) : []).filter((f) => f.endsWith('.test.js')).sort().map((f) => `${d}/${f}`));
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
const SECRET_ENV = /TOKEN|SECRET|PASSW|PASSPHRASE|PRIVATE|CREDENTIAL|AUTH|API_?KEY|ACCESS_?KEY|_KEY$|^KEY|COOKIE|SESSION|BEARER|WIF|SEED|MNEMONIC|ASKPASS|WEBHOOK|DSN|PRIV|^(GH|GITHUB|GITLAB|AWS|AZURE|GOOGLE|GCP|CLOUDSDK|CLOUDFLARE|CF|WRANGLER|SSH|GPG|NODE_OPTIONS)(_|$)/i;
// Audit AB-139 (2026-12-18): an ALLOWLIST of the variables a command needs (paths, temp folders, the system, the
// proxy and its CA file, npm's own settings); every other name is dropped, so a secret
// under a name the denylist misses (BOT_PRIVKEY, SMTP_PASS, ...) never reaches pull-request code.
const ENV_ALLOW = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'TMPDIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'APPDATA', 'LOCALAPPDATA',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'NO_COLOR', 'SHELL', 'USER', 'LOGNAME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'GIT_SSL_CAINFO',
  'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR',
  'AFP_STUB_LOG', 'AFP_RTW_LOG']); // the last two: the gate's own tests (AB-209: no other AFP_* name passes, one could hold a key)
const envAllowed = (k) => ENV_ALLOW.has(k.toUpperCase()) || /^LC_[A-Z]+$/.test(k) || /^npm_config_[a-z_]+$/i.test(k);
/**
 * The environment every command here gets: only the allowlisted variables of the runner's (AB-139), still minus
 * anything that looks like a token, key or login, and proxy addresses without a user:password part.
 */
export function cleanEnv(src = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(src)) {
    if (!envAllowed(k) || SECRET_ENV.test(k)) continue;
    env[k] = String(v).replace(/([a-z][\w+.-]*:\/\/)[^@/\s]*@/gi, '$1'); // no user:password in any URL
  }
  return env;
}
function run(cmd, args, cwd, env = {}) {
  const [c, a] = command(cmd, args);
  const r = spawnSync(c, a, { cwd, encoding: 'utf8', env: { ...cleanEnv(), npm_config_fund: 'false', npm_config_update_notifier: 'false', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], shell: cmd === 'npm' && !NPM && process.platform === 'win32', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}` };
}
function command(cmd, args) {
  // AB-202: --workspaces=false, so npm stays in the folder it runs in even if a parent package.json names workspaces
  const npmArgs = cmd === 'npm' ? [...args, '--workspaces=false', `--registry=${REGISTRY}`] : args;
  return cmd === 'npm' && NPM ? [process.execPath, [NPM, ...npmArgs]] : [cmd, npmArgs];
}
/** A command that runs pull-request code: always in the closed box (AB-118), never beside the gate. */
function boxed(tree, cmd, args, cwd, { env = {}, ...opt } = {}) {
  const [c, a] = command(cmd, args);
  return (opt.each ? runBoxedEach : runBoxed)(c, a, { tree, cwd, env: { ...cleanEnv(), npm_config_fund: 'false', npm_config_update_notifier: 'false', ...env }, bind: cmd === 'npm' && NPM && /^\/(tmp|root|home)\//.test(NPM) ? [NPM] : [], ...opt });
}
/** How many tests a file must report at least: its test(...) calls at the start of a line (loops only add more). */
export const testsWritten = (src) => (src.match(/^(?:test|it)\(/gm) || []).length;
/**
 * Runs each Node test file in a closed box of its own, so the pull request's code can reach no result but that of the
 * files that load it. Each file must end with a full summary (a run that just stops early is no pass).
 */
function testFiles(box, tree, files, cwd) {
  if (!files.length) return { ok: false, note: 'there is no test file to run' };
  const bad = []; let pass = 0, fail = 0;
  const wanted = files.map((f) => testsWritten(readFileSync(join(cwd, f), 'utf8'))); // read before anything runs
  const has = files.map((f) => /^\s*(?:test|it)\(/m.test(readFileSync(join(cwd, f), 'utf8')));
  box(tree, process.execPath, ['--test', '--test-reporter=tap'], cwd, { each: files }).forEach((r, i) => {
    const [p, f] = ['pass', 'fail'].map((k) => ([...r.out.matchAll(new RegExp(`^# ${k} (\\d+)$`, 'gm'))].pop() || [])[1]);
    pass += Number(p || 0); fail += Number(f || 0);
    // a file whose tests did not all run is no pass, whatever its exit code says: node counts a file that ends before
    // its first test as one passed test, named after the file
    // (and a file that ends before any test was even registered reports 0 tests: AB-223)
    const none = r.out.split('\n').includes('# tests 0') || has[i] && r.out.split('\n').some((l) => l.startsWith('# Subtest: ') && l.trim().endsWith(files[i]));
    const num = (k) => ([...r.out.matchAll(new RegExp(`^# ${k} (\\d+)$`, 'gm'))].pop() || [])[1];
    // (only tests at the top of the file are counted: a test inside another one starts further in)
    const ran = none ? 0 : (r.out.match(/^(not )?ok \d+/gm) || []).length, short = num('tests') !== undefined && (none || ran < wanted[i] || Number(num('cancelled') || 0) > 0);
    if (!r.ok || f !== '0' || short) bad.push(`${files[i]}${f === undefined ? ' (stopped without a result)' : short ? ` (only ${ran} of at least ${wanted[i] || 1} tests ran to their end; a line that starts with "test(" counts as a test, so indent sample code)` : ''}\n${tail(r.out, 30)}`);
  });
  return { ok: !bad.length, note: `# pass ${pass} # fail ${fail}${bad.length ? `\n${bad.length} test file(s) failed:\n${bad.slice(0, 5).join('\n')}` : ''}` };
}
const tail = (s, n = 15) => {
  const l = String(s).trim().split(/\r?\n/); const bad = l.findIndex((x) => /^\s*(not ok \d|✖ )/.test(x));
  return [...(bad >= 0 && bad < l.length - n ? [...l.slice(bad, bad + 14), '...'] : []), ...l.slice(-n)].join('\n'); // the first failed test, then the end
};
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
/**
 * Audit AB-120 (2026-12-18): .gitattributes lines that could make GitHub's zip (what update-bot.bat installs) differ
 * from the tree the gate tested: only line-ending and diff attributes are allowed (no export-subst, export-ignore,
 * filter, ident, working-tree-encoding).
 */
const ATTR_OK = /^(-?text|!text|text=auto|eol=(lf|crlf)|binary|-?diff|linguist-[\w-]+(=[\w-]+)?)$/;
export function attributeProblems(root) {
  const bad = [];
  for (const f of walk(root).filter((x) => /(^|\/)\.gitattributes$/i.test(x))) {
    for (const line of readFileSync(join(root, f), 'utf8').split(/\r?\n/)) {
      const t = line.trim(); if (!t || t.startsWith('#')) continue;
      if (/^\[attr\]/.test(t)) { bad.push(`${f}: macro definitions are not allowed (${t.slice(0, 60)})`); continue; }
      for (const a of t.split(/\s+/).slice(1)) if (!ATTR_OK.test(a)) bad.push(`${f}: attribute ${a.slice(0, 40)} is not allowed`);
    }
  }
  return bad;
}
/**
 * Audit AB-202 (RUN 6): files that make npm (or another package manager) install something other than the lockfile the
 * gate compares. A "workspaces" field in any parent package.json turns an install in bot/ into one from the
 * PARENT's lockfile, so neither it nor a lockfile at the repo root is ever accepted; nor is another tool's lockfile, a
 * second spelling npm reads on Windows (PACKAGE.JSON), or a link (the gate would follow it out of the folder).
 */
const OTHER_PM = /^(npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(\.yml)?|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.?pnpmfile\.c?js|bun\.lockb?|bunfig\.toml|lerna\.json)$/i;
export function installSourceProblems(root) {
  const bad = [];
  for (const f of walk(root)) {
    const name = f.slice(f.lastIndexOf('/') + 1);
    if (OTHER_PM.test(name)) { bad.push(`${f} (only package-lock.json files are used here)`); continue; }
    if (/^package(-lock)?\.json$/i.test(name) && name !== name.toLowerCase()) { bad.push(`${f}: Windows reads this as ${name.toLowerCase()}`); continue; }
    if (f === 'package-lock.json') bad.push('package-lock.json at the repo root: npm in bot/ or a contract folder could install from it');
    if (name !== 'package.json' && name !== 'package-lock.json') continue;
    let j; try { j = JSON.parse(readFileSync(join(root, f), 'utf8')); } catch { bad.push(`${f} is not valid JSON`); continue; }
    if (!j || typeof j !== 'object') { bad.push(`${f} is not a JSON object`); continue; }
    if (name === 'package.json' ? 'workspaces' in j : j.packages && j.packages[''] && 'workspaces' in j.packages['']) bad.push(`${f} has a "workspaces" field: npm would install from this folder's lockfile instead of the checked one`);
  }
  for (const f of linksIn(root)) bad.push(`${f} is a link (not allowed: it can point outside the pull request)`);
  return bad;
}
/** Links (and anything else that is neither a file nor a folder) in the tree. */
function linksIn(root, dir = '') {
  const out = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.name === '.git' && !dir || e.name === 'node_modules' && e.isDirectory()) continue; // node_modules: committedModules
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...linksIn(root, rel)); else if (!e.isFile()) out.push(rel);
  }
  return out;
}
/** Committed node_modules folders (npm would use them as they are). */
export const committedModules = (root) => walk(root, '', true).filter((f) => /(^|\/)node_modules(\/|$)/i.test(f));

/** Lockfile entries that download from anywhere but the public npm registry (and lockfiles npm would read instead). */
export function lockfileHosts(root, dir) {
  const bad = [];
  if (readdirSync(join(root, dir)).some((f) => f.toLowerCase() === 'npm-shrinkwrap.json')) bad.push(`${dir}/npm-shrinkwrap.json (npm would install from it instead of package-lock.json)`);
  let lock;
  try { lock = JSON.parse(readFileSync(join(root, dir, 'package-lock.json'), 'utf8')); } catch { return [...bad, `${dir}/package-lock.json is not valid JSON`]; }
  if (!(lock.lockfileVersion >= 2)) bad.push(`${dir}/package-lock.json is an old format (lockfileVersion ${lock.lockfileVersion})`);
  const look = (name, p, old = true) => {
    // a key says where npm puts the package: only node_modules/<name>, nested or not (the old
    // "dependencies" list has bare names)
    if (name && !(old ? LOCK_KEY_OLD : LOCK_KEY).test(name)) bad.push(`${dir}: ${name} is not a plain node_modules place`);
    if (!p || typeof p !== 'object') return;
    if (p.link) { // a folder inside this one only
      if (typeof p.resolved !== 'string' || /^([a-z]:|[\\/])/i.test(p.resolved) || p.resolved.split(/[\\/]/).includes('..')) bad.push(`${dir}: ${name} links outside its folder`);
      return;
    }
    if (typeof p.resolved === 'string' && !p.resolved.startsWith(REGISTRY)) bad.push(`${dir}: ${name || '(root)'} comes from ${p.resolved.slice(0, 60)}`);
    if (/^(git|file:|https?:|link:|github:|npm:)/i.test(String(p.version || ''))) bad.push(`${dir}: ${name} has version ${String(p.version).slice(0, 60)}`);
    if (name && !p.inBundle && !p.integrity) bad.push(`${dir}: ${name} has no integrity hash`);
    // Audit AB-119: the download must be the package the entry names (no other registry package under a trusted name)
    // (an npm: alias names the real package in "name"; aliases are compared with main's by depChanges)
    const pkg = (typeof p.name === 'string' && name && name !== '' ? p.name : '') || lockKeyName(name);
    if (pkg && typeof p.resolved === 'string' && p.resolved.startsWith(REGISTRY) && p.resolved !== registryUrl(pkg, p.version)) bad.push(`${dir}: ${name} downloads ${p.resolved.slice(REGISTRY.length, REGISTRY.length + 80)}, not ${pkg}@${p.version}`);
    for (const [n, q] of Object.entries(p.dependencies || {})) if (q && typeof q === 'object') look(n, q); // old nested format
  };
  for (const [name, p] of Object.entries(lock.packages || {})) look(name, p, false);
  for (const [name, p] of Object.entries(lock.dependencies || {})) look(name, p);
  return bad.map((x) => show(x).replace(/\\"/g, '"')); // one line each
}

const LOCK_NAME = '(@[a-z0-9~_-][a-z0-9._~-]*/)?[a-z0-9~_-][a-z0-9._~-]*';
const LOCK_KEY = new RegExp(`^node_modules/${LOCK_NAME}(/node_modules/${LOCK_NAME})*$`, 'i'), LOCK_KEY_OLD = new RegExp(`^${LOCK_NAME}$`, 'i');
/** The package a lockfile key installs: node_modules/a/node_modules/@s/b -> @s/b; a bare old-format key is the name. */
export const lockKeyName = (key) => { const k = String(key || ''); const i = k.lastIndexOf('node_modules/'); return i < 0 ? (k && !k.includes('/') || /^@[^/]+\/[^/]+$/.test(k) ? k : '') : k.slice(i + 13); };
/** Where the public registry serves <name>@<version>. */
export const registryUrl = (name, version) => `${REGISTRY}${name}/-/${name.split('/').pop()}-${version}.tgz`;
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'];
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const show = (v) => (typeof v === 'string' ? JSON.stringify(v).slice(1, -1) : v === undefined ? 'nothing' : canon(v)); // one line, control characters escaped
const PKG_FIELDS = [...DEP_FIELDS, 'bundleDependencies', 'bundledDependencies', 'peerDependenciesMeta', 'packageManager', 'devEngines'];

/**
 * Audit AB-119 (2026-12-18): every dependency of a folder compared with main's: the package.json dependency fields and
 * every lockfile entry (version, download, hash). A pull request that changes any of them fails until Carl has read
 * the list and re-runs the gate with --allow deps:<hash>; the step lists each change by name and version.
 * Audit AB-209: a new contract folder with exactly the dependencies of a contract main already has is not a change.
 */
export const depChanges = (pr, main, dir) => depDiff(pr, main, dir).map((d) => d.line);
// the length of the hash in --allow <kind>:<hash> (160 bits, like a git commit id)
const ALLOW_HEX = 40, ALLOW_HASH = /^[0-9a-f]{40}$/;
/** The hash --allow deps:<hash> names: every changed entry in full (old and new version, download and content hash). */
export const depsHash = (diff) => createHash('sha256').update(canon(diff.map((d) => [d.line, d.from, d.to]))).digest('hex').slice(0, ALLOW_HEX);
function siblingContract(pr, main, dir) {
  if (!/^contracts\/[^/]+$/.test(dir) || existsSync(join(main, dir))) return null;
  const read = (root, d, f) => { try { return JSON.parse(readFileSync(join(root, d, f), 'utf8')); } catch { return null; } };
  const lockOf = (root, d) => { const l = read(root, d, 'package-lock.json'); if (!l || !l.packages || !l.packages['']) return null; delete l.name; delete l.packages[''].name; return JSON.stringify(l); };
  const depsOf = (root, d) => { const p = read(root, d, 'package.json'); return p && JSON.stringify(PKG_FIELDS.map((f) => p[f] ?? null)); };
  const [lock, deps] = [lockOf(pr, dir), depsOf(pr, dir)];
  return lock && deps && contractDirs(main, false).find((c) => lockOf(main, c) === lock && depsOf(main, c) === deps) || null;
}
/** The changes behind depChanges: [{ line, from, to }] (from/to: the whole old and new entry). */
export function depDiff(pr, main, dir) {
  if (siblingContract(pr, main, dir)) return [];
  const read = (root, f) => { try { return JSON.parse(readFileSync(join(root, dir, f), 'utf8')); } catch { return null; } };
  const out = []; const say = (line, from, to) => out.push({ line, from: from ?? null, to: to ?? null });
  const [pa, ma] = [read(pr, 'package.json'), read(main, 'package.json')];
  for (const f of PKG_FIELDS) {
    const [x, y] = [(pa || {})[f] ?? null, (ma || {})[f] ?? null];
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    // one line for each name, never cut short: Carl approves what he reads (a side without the field counts as empty)
    const map = (v) => v === null || (typeof v === 'object' && !Array.isArray(v));
    if (map(x) && map(y)) {
      const [xs, ys] = [x || {}, y || {}];
      for (const k of [...new Set([...Object.keys(xs), ...Object.keys(ys)])]) if (canon(xs[k]) !== canon(ys[k])) say(`${dir}/package.json ${f}.${show(k)}: ${JSON.stringify(ys[k] ?? null)} -> ${JSON.stringify(xs[k] ?? null)}`, ys[k], xs[k]);
      if (!Object.keys(xs).length && !Object.keys(ys).length) say(`${dir}/package.json ${f}: ${canon(y)} -> ${canon(x)}`, y, x);
    } else say(`${dir}/package.json ${f}: ${canon(y)} -> ${canon(x)}`, y, x);
  }
  const entries = (lock) => {
    const m = new Map();
    for (const [k, p] of Object.entries((lock && lock.packages) || {})) {
      // the whole entry: "dev" or "optional" alone hides a package from the audit of what ships, "bin" or "os" changes
      // what is installed (only the folder's own name is left out)
      const e = p && typeof p === 'object' ? { ...p } : { not: 'an object' };
      if (k === '') delete e.name;
      m.set(k, e);
    }
    for (const [k, v] of Object.entries(lock || {})) if (!['name', 'packages'].includes(k)) m.set(`(lockfile) ${k}`, { value: v });
    return m;
  };
  const [pl, ml] = [read(pr, 'package-lock.json'), read(main, 'package-lock.json')];
  if (!pl && !ml) return out;
  const [p, m] = [entries(pl), entries(ml)];
  // what Carl reads: the installed name, the real package when it is an alias, the version and the download
  const label = (k, v) => {
    if (k === '') return '(root dependencies)';
    if (k.startsWith('(lockfile) ')) return show(k);
    const ver = show(v.version ?? ''), url = show(v.resolved ?? ''), real = show(v.name ?? '');
    const name = show(lockKeyName(k) || k);
    return `${name}${real && real !== name ? ` (really ${real})` : ''}@${ver}${url && url !== registryUrl(real || name, ver) ? ` from ${url}` : ''}`;
  };
  const fields = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => canon(a[f]) !== canon(b[f]) && !['version', 'resolved', 'integrity', 'name'].includes(f))
    .map((f) => `${show(f)}: ${show(a[f])} -> ${show(b[f])}`);
  for (const [k, v] of p) {
    if (!m.has(k)) say(`${dir}: + ${label(k, v)}`, null, v);
    else if (canon(m.get(k)) !== canon(v)) {
      const o = m.get(k), more = fields(o, v), named = k !== '' && !k.startsWith('(lockfile) ');
      const hash = o.integrity !== v.integrity || o.resolved !== v.resolved;
      say(`${dir}: ${label(k, o)} -> ${named ? label(k, v) : 'changed'}${named && hash && label(k, v) === label(k, o) ? ' (download or hash changed)' : ''}${more.length ? ` [${more.join('; ')}]` : ''}`, o, v);
    }
  }
  for (const [k, v] of m) if (!p.has(k)) say(`${dir}: - ${label(k, v)}`, v, null);
  return out;
}

// What judges a test folder: its test command and test settings come from MAIN (a pull request that changes them
// fails until Carl approves that change by hand with --allow test-setup).
export const TEST_SETUP = ['as-pect.config.js', 'asconfig.json', 'asconfig.test.json', 'scripts/fix-stdin.cjs'];
export function testSetupProblems(pr, main, dir) {
  const bad = [];
  const scripts = (root) => { try { return JSON.stringify(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts || {}); } catch { return null; } };
  if (existsSync(join(main, dir, 'package.json')) && scripts(pr) !== scripts(main)) bad.push(`${dir}/package.json "scripts"`);
  // a new contract is tested the way one of main's contracts is (or Carl reads how), not by its own "test": "exit 0"
  if (/^contracts\/[^/]+$/.test(dir) && !existsSync(join(main, dir)) && existsSync(join(pr, dir, 'package.json'))) {
    const files = TEST_SETUP.filter((f) => f !== 'asconfig.json'); // its output name differs; the build check covers it
    const scriptsAt = (root, d) => { try { return JSON.stringify(JSON.parse(readFileSync(join(root, d, 'package.json'), 'utf8')).scripts || {}); } catch { return null; } };
    const like = contractDirs(main, false).some((c) => scriptsAt(main, c) === scripts(pr) && files.every((f) => { const [a, b] = [readOr(join(pr, dir, f)), readOr(join(main, c, f))]; return a === null ? b === null : b !== null && a.equals(b); }));
    if (!like) bad.push(`${dir} (a new contract whose test command or test settings are not those of any contract on main)`);
  }
  // a new package.json may not run anything by itself when someone installs next to it
  if (/"(pre|post)?install"|"(pre|post)?prepare"|"prepublish"/.test(scripts(pr) || '') && !existsSync(join(main, dir, 'package.json'))) bad.push(`${dir}/package.json install scripts`);
  // a file the pull request drops only breaks its own run; one it brings or changes judges it
  for (const f of TEST_SETUP) if (existsSync(join(pr, dir, f)) && existsSync(join(main, dir)) && !same(pr, main, `${dir}/${f}`)) bad.push(`${dir}/${f}`);
  return bad;
}
// Main's guard tests (the rules about the gate, the agent kit and the pins) must reach the pull request unchanged.
export const GATE_INPUTS = 'Gate inputs are main\'s (test setup, guard tests, vendor, install sources, dependencies)';
export const GUARD_TESTS = ['no-host-ci', 'ci-contract-builds', 'ab061-guardrails', 'agent-rules', 'lesson-sig', 'ai-kit']
  .map((t) => `tests/site/${t}.test.js`);
// Audit AB-137, then AB-203 (RUN 6, 2026-12-21): EVERY test file main has is a guard test, found by where it is and how
// it is named, anywhere in the repo: site, bot, adopted red-team, contract spec, Ethereum and local-chain tests, with
// their helpers and fixtures. A list of names kept missing the newest ones, so a pull request could empty the test that
// guards what it weakens. New test files need nothing; changing one main has needs --allow guard-tests.
export const GUARD_RE = /(^|\/)(tests?|__tests__|audit-bot-tests|spec)\/.+|(^|\/)[^/]+\.(test|spec)\.[cm]?[jt]sx?$|^integration\/.+|^contracts\/(evil|freeze)-token\/.+/;
const NOT_GUARD = /(^|\/)(package(-lock)?\.json|\.gitignore)$|^kt\//; // compared on their own: dependencies, and kt/ with Koinos Tools
export const isGuard = (f) => GUARD_RE.test(f) && !NOT_GUARD.test(f);
export const guardTests = (root) => [...new Set([...GUARD_TESTS, ...walk(root).filter(isGuard)])].sort();
// The gate's own scripts and the agent hook: main's guard tests import them, so a pull request that changes one could
// switch the guard tests off from inside (second review, 2026-12-16). Such a change needs Carl's --allow gate-scripts.
export const GATE_SCRIPTS = ['scripts/pr-check.mjs', 'scripts/gate-sandbox.mjs', 'scripts/check-contract-builds.mjs', 'scripts/kt-sync.mjs', 'scripts/lesson-sig.mjs', 'scripts/check.mjs'];
export const gateScripts = (root) => [...GATE_SCRIPTS, ...walk(root, '.claude/hooks')];
/**
 * Audit AB-203: what the site trusts (which contract code, which addresses and fee wallets), compared with main:
 * js/code-pin.js, js/pools-config.js, the official token list, the builds that may not be uploaded, the code the bot accepts,
 * the contracts the alerts watch (AB-225), and every *_WASM_SHA256 fingerprint in js/ and contracts/. A change is no failure,
 * but the PASS line names it and the step prints every line of it, so Carl can't miss one. [{ name, lines }]
 */
export const TRUST_FILES = ['js/code-pin.js', 'js/pools-config.js', 'js/official-tokens.js', 'js/prepared-upload.js', 'bot/src/code-check.js', 'workers/alerts/chain-watch.mjs'];
const trustSources = (root) => walk(root).filter((f) => TRUST_FILES.includes(f) || /^(js|contracts\/[^/]+)\/[^/]+\.[cm]?js$/.test(f));
export function trustChanges(pr, main) {
  const out = []; const text = (root, f) => String(readOr(join(root, f)) || '').split(/\r?\n/);
  for (const f of TRUST_FILES) if (!same(pr, main, f)) {
    // by position: a line that already stands elsewhere in the file (a known hash moved to another list) shows too
    const at = (root) => (existsSync(join(root, f)) ? join(root, f) : '/dev/null');
    const d = git(['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '-U0', '--', at(main), at(pr)]).out.split('\n');
    const lines = d.slice(d.findIndex((l) => l.startsWith('@@'))).filter((l) => /^[-+]/.test(l)).map((l) => `${l[0]} ${l.slice(1).trim()}`);
    out.push({ name: f, lines: lines.length ? lines : ['(changed, but the lines could not be shown: read the file)'] });
  }
  const pins = (root) => { const m = new Map(); for (const f of trustSources(root)) for (const l of text(root, f)) { const n = /([A-Z0-9_]+_WASM_SHA256)\s*[=:]/.exec(l); if (n && !/^\s*(\/\/|\*)/.test(l)) m.set(`${f} ${n[1]}`, [...(m.get(`${f} ${n[1]}`) || []), (/[0-9a-f]{64}/i.exec(l) || [l.trim().slice(0, 120)])[0]]); } return m; };
  const [p, m] = [pins(pr), pins(main)];
  for (const k of union([...p.keys()], [...m.keys()])) { const [a, b] = [(m.get(k) || ['none']).join(' + '), (p.get(k) || ['none']).join(' + ')]; if (a !== b) out.push({ name: k, lines: [`- ${a}`, `+ ${b}`] }); }
  return out;
}
/**
 * A private copy of everything main judges with (taken before any pull-request code runs), so the pull request's
 * tests can't rewrite main's side of a later comparison.
 */
export function snapshot(main, dirs) {
  const to = mkdtempSync(join(tmpdir(), 'afp-judge-'));
  process.once('exit', () => rmSync(to, { recursive: true, force: true }));
  const files = new Set(['vendor/SHA256SUMS', ...guardTests(main), ...gateScripts(main), ...trustSources(main)]);
  for (const d of dirs) for (const f of ['package.json', 'package-lock.json', ...TEST_SETUP]) files.add(`${d}/${f}`);
  const hashes = new Map();
  for (const f of files) if (existsSync(join(main, f))) { mkdirSync(dirname(join(to, f)), { recursive: true }); copyFileSync(join(main, f), join(to, f)); hashes.set(f, fileSha(join(main, f))); }
  // AB-118 (review): the list and hashes are kept in this process, so a
  // judge file they delete or change (and put back) is still caught
  SNAPSHOTS.set(to, { hashes, guards: guardTests(main) });
  return to;
}
const SNAPSHOTS = new Map();
const fileSha = (f) => (existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : null);
/** Files of a judging snapshot that are missing or no longer what main had when it was taken. */
export function judgeTampered(judge) {
  const m = SNAPSHOTS.get(judge); if (!m) return ['(no record of this snapshot)'];
  return [...m.hashes].filter(([f, h]) => fileSha(join(judge, f)) !== h).map(([f]) => f);
}
/** Main's guard tests (as recorded when the snapshot was taken) that the pull request's tree no longer matches. */
export function guardsChanged(pr, judge) {
  const m = SNAPSHOTS.get(judge); if (!m) return ['(no record of this snapshot)'];
  return m.guards.filter((f) => m.hashes.has(f) && fileSha(join(pr, f)) !== m.hashes.get(f));
}
const refused = (what, list, key) => ({ ok: false, note: `${what}: ${list.join(', ')}. Carl approves such a change by hand (--allow ${key}) after reading it.` });

/** The steps, in order. Each returns { ok, note }. `pr` is the pull request checkout, `main` the gate checkout. */
export function steps(pr, main, { chain = false, ktDir = null, allow = [], hashes = {}, box = boxed } = {}) {
  // box: how a command that runs pull-request code is run; only this script's own tests pass another one
  const list = []; list.cleanup = [];
  const allowed = (k) => allow.includes(k);
  const specDirs = union(contractDirs(main), contractDirs(pr));
  const auditDirs = union(AUDIT_DIRS(main), AUDIT_DIRS(pr));
  const add = (name, fn) => list.push([name, fn]);
  const pkgDirs = union(union(auditDirs, ['bot', 'tests/eth', 'integration', ...specDirs]), union(packageDirs(main), packageDirs(pr)));
  const judge = snapshot(main, pkgDirs);
  list.judge = judge;
  // AB-209: an allowance approves one exact change, by its hash. main() refuses one without; only this script's own
  // tests leave it out. All hashes are of the files as they are now, before anything ran.
  const grant = (k, hash) => allowed(k) && (!hashes[k] || hashes[k] === hash);
  const named = (k, hash) => `${allowed(k) && hashes[k] ? `--allow ${k}:${hashes[k]} was given for another change; now ` : ''}--allow ${k}:${hash}`;
  const filesHash = (files) => createHash('sha256').update(JSON.stringify([...new Set(files)].sort().map((f) => [f, fileSha(join(judge, f)), fileSha(join(pr, f))]))).digest('hex').slice(0, ALLOW_HEX);
  const judged = () => filesHash([...SNAPSHOTS.get(judge).guards, ...pkgDirs.flatMap((d) => ['package.json', 'package-lock.json', ...TEST_SETUP].map((f) => `${d}/${f}`)), ...gateScripts(judge)]);
  const atStart = linksIn(pr).length ? null : judged();
  // before anything is downloaded or run: no .npmrc, packages only from the public registry
  const installProblem = (dir) => {
    const rc = npmrcFiles(pr);
    if (rc.length) return refused('the pull request adds an .npmrc (it would steer npm)', rc, 'nothing: remove it');
    const hosts = existsSync(join(pr, dir, 'package-lock.json')) ? lockfileHosts(pr, dir) : [];
    if (hosts.length) return refused('the lockfile downloads from outside the npm registry', hosts, 'nothing: fix the lockfile');
    const src = installSourceProblems(pr);
    return src.length ? refused('npm could install from an unchecked place', src, 'nothing: remove it') : null;
  };
  // AB-118/AB-137 (review): before EVERY step that runs pull-request code, main's guard tests must still be in the pull
  // request unchanged and the judging snapshot untouched (an earlier step's tests could have rewritten either)
  const preRun = () => {
    const t = judgeTampered(judge);
    if (t.length) return { ok: false, note: `the judging snapshot changed while the pull request's tests ran: ${t.slice(0, 5).join(', ')}` };
    const g = guardsChanged(pr, judge);
    if (g.length && !allowed('guard-tests')) return refused('main\'s guard tests differ in the pull request', g, 'guard-tests');
    // allowed or not, they must be the files that were read when the gate started
    if (atStart !== null && judged() !== atStart) return { ok: false, note: 'tests, test settings or gate scripts in the pull request changed while its tests ran' };
    return null;
  };
  // AB-203: and again after every step, with the test settings (the closed box should make a change impossible; if one
  // is there anyway the step's result means nothing)
  const postRun = (dir, r) => {
    const again = preRun(); if (again) return { ok: false, note: `after this step ran: ${again.note}` };
    const setup = dir ? testSetupProblems(pr, judge, dir) : [];
    return setup.length && !allowed('test-setup') ? refused('the test settings changed while this step ran', setup, 'test-setup') : r;
  };
  const npmTest = (dir, { perFile = false } = {}) => () => {
    const pre = preRun(); if (pre) return pre;
    const setup = testSetupProblems(pr, judge, dir);
    if (setup.length && !allowed('test-setup')) return refused('the pull request changes how its tests are run', setup, 'test-setup');
    const stop = installProblem(dir); if (stop) return stop;
    const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], join(pr, dir));
    if (!i.ok) return { ok: false, note: `npm ci failed\n${tail(i.out)}` };
    // runs outside npm: only once the check above found it byte-for-byte main's
    if (existsSync(join(judge, dir, 'scripts', 'fix-stdin.cjs')) && same(pr, judge, `${dir}/scripts/fix-stdin.cjs`)) run(process.execPath, ['scripts/fix-stdin.cjs'], join(pr, dir));
    const mid = postRun(dir, null); if (mid) return mid;
    const files = perFile ? scriptFiles(join(pr, dir)) : null;
    if (files) return postRun(dir, testFiles(box, pr, files, join(pr, dir)));
    const t = box(pr, 'npm', ['test'], join(pr, dir));
    return postRun(dir, { ok: t.ok, note: t.ok ? '' : tail(t.out) });
  };
  // AB-097: every pull-request-against-main comparison, BEFORE the first step that runs any pull-request code (the
  // per-step checks below repeat them, but by then the pull request's own tests may already have run). main() stops
  // here when this fails.
  add(GATE_INPUTS, () => {
    // first and alone: every comparison below reads files, and a link could make it read (and print) one outside
    const links = linksIn(pr);
    if (links.length) return { ok: false, note: `links are not allowed in a pull request (they can point outside it): ${links.slice(0, 10).join(', ')}\nNo pull-request code was run.` };
    const bad = [];
    const by = {}; // the hash of each allowance that was used, for the PASS line
    const need = (k, hash, text) => { if (grant(k, hash)) by[k] = hash; else bad.push(text(named(k, hash))); };
    const setup = pkgDirs.flatMap((d) => testSetupProblems(pr, judge, d).map((x) => [d, x]));
    if (setup.length) need('test-setup', filesHash(setup.flatMap(([d]) => ['package.json', ...TEST_SETUP].map((f) => `${d}/${f}`))), (a) => `test setup changed: ${setup.map(([, x]) => x).join(', ')} (${a})`);
    const rc = npmrcFiles(pr); if (rc.length) bad.push(`.npmrc: ${rc.join(', ')}`);
    bad.push(...installSourceProblems(pr)); // AB-202: can't be allowed by hand
    for (const d of pkgDirs) if (existsSync(join(pr, d, 'package-lock.json'))) bad.push(...lockfileHosts(pr, d));
    for (const c of specDirs) if (!existsSync(join(pr, c, 'assembly', '__tests__'))) bad.push(`${c}: the pull request removed this contract's specs`);
    bad.push(...untestedContracts(pr, main)); // can't be allowed by hand
    const gone = SNAPSHOTS.get(judge).guards.filter((f) => SNAPSHOTS.get(judge).hashes.has(f) && !existsSync(join(pr, f)));
    if (gone.length) need('site-tests', filesHash(gone), (a) => `test files main has were removed: ${gone.join(', ')} (${a})`);
    const changed = guardsChanged(pr, judge).filter((f) => !gone.includes(f));
    if (changed.length) need('guard-tests', filesHash(changed), (a) => `guard tests changed: ${changed.join(', ')} (${a})`);
    const gs = [...new Set([...gateScripts(judge), ...gateScripts(pr)])].filter((f) => !same(pr, judge, f));
    if (gs.length) need('gate-scripts', filesHash(gs), (a) => `the gate's own scripts changed: ${gs.join(', ')} (${a})`);
    if (pr !== main) { const nm = committedModules(pr); if (nm.length) bad.push(`committed node_modules: ${nm.slice(0, 5).join(', ')}`); }
    bad.push(...attributeProblems(pr)); // AB-120: can't be allowed by hand
    const v = vendorProblems(pr, judge);
    if (v.length) need('vendor', filesHash(union(walk(pr, 'vendor', true), v)), (a) => `vendor/ differs from main: ${v.join(', ')} (${a})`);
    // AB-119: any dependency change (package.json fields or a lockfile entry) is listed and needs --allow deps
    const diff = pkgDirs.flatMap((d) => depDiff(pr, judge, d)); const deps = diff.map((d) => d.line); const hash = depsHash(diff);
    if (deps.length) need('deps', hash, (a) => `dependencies differ from main's (${a} after reading each one):\n  ${deps.join('\n  ')}`);
    const trust = trustChanges(pr, judge);
    const ok = !bad.length;
    const note = !ok ? `${bad.join('\n')}\nNo pull-request code was run. Carl approves a judging change by hand after reading it; an .npmrc, a lockfile host or a removed contract suite can't be approved.`
      : [deps.length && `dependency changes allowed by hand (deps:${hash}):\n  ${deps.join('\n  ')}`,
        ...trust.map((t) => `TRUST ROOT CHANGED, read each line: ${t.name}\n  ${t.lines.join('\n  ')}`)].filter(Boolean).join('\n');
    return { ok, note, ...(ok && Object.keys(by).length ? { by } : {}), ...(trust.length ? { trust: trust.map((t) => t.name) } : {}) };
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
    const pre = preRun(); if (pre) return pre;
    const files = readdirSync(join(pr, 'tests', 'site')).filter((f) => /\.test\.m?js$/.test(f)).map((f) => `tests/site/${f}`);
    return postRun(null, testFiles(box, pr, files, pr));
  });
  add('Bot tests (bot/)', npmTest('bot', { perFile: true }));
  for (const c of specDirs) add(`Contract specs (${c})`, () => existsSync(join(pr, c, 'assembly', '__tests__')) ? npmTest(c)() : { ok: false, note: 'the pull request removed this contract\'s specs' });
  add('Ethereum golden tests (tests/eth)', npmTest('tests/eth'));
  if (chain) {
    // The gate starts the chain itself, with main's tools. The pull request's tests get no Docker (whoever can talk to
    // Docker is root on this machine): only the chain's two ports, relayed into their closed box.
    let relay = null; const carried = {}; // integration/deploy.json: the test accounts and ids run.js leaves for the rest
    add('Local chain setup (Docker, RabbitMQ 3.13)', () => {
      // never on Carl's PC: retagging rabbitmq:alpine there could touch his own Koinos node containers
      if (process.platform !== 'linux' || !process.env.AFP_CHAIN_OK) return { ok: false, note: 'only in a throwaway Linux machine (the cloud): set AFP_CHAIN_OK=1 there' };
      const c = run('docker', ['compose', 'version'], judge); if (!c.ok) return { ok: false, note: tail(c.out) };
      const r = run('docker', ['pull', '-q', 'rabbitmq:3.13-alpine'], judge); if (!r.ok) return { ok: false, note: tail(r.out) };
      const g = run('docker', ['tag', 'rabbitmq:3.13-alpine', 'rabbitmq:alpine'], judge); if (!g.ok) return { ok: false, note: tail(g.out) };
      const t = judgeTampered(judge); if (t.length) return { ok: false, note: `the judging snapshot changed: ${t.slice(0, 5).join(', ')}` };
      const own = mkdtempSync(join(tmpdir(), 'afp-chain-'));
      list.cleanup.push(() => { rmSync(own, { recursive: true, force: true }); });
      for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(judge, 'integration', f), join(own, f));
      const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], own); if (!i.ok) return { ok: false, note: tail(i.out) };
      const node = (code) => run(process.execPath, ['-e', `const { LocalKoinos } = require('@roamin/local-koinos'); ${code}`], own, { JSONRPC_TAG: 'v1.0.0' });
      list.cleanup.unshift(() => { if (relay) relay.stop(); node('new LocalKoinos().stopNode()'); });
      const up = node("setTimeout(() => { console.error('the local chain did not come up in 6 minutes'); process.exit(2); }, 360e3); new LocalKoinos().startNode().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });");
      if (!up.ok) return { ok: false, note: tail(up.out) };
      relay = startRelay(CHAIN_PORTS);
      return { ok: true, note: '' };
    });
    for (const [script, needs, env = {}] of CHAIN_STEPS) {
      add(`Local chain: ${script === 'integration' ? 'npm test' : script}`, () => {
        const pre = preRun(); if (pre) return pre;
        if (!relay) return { ok: false, note: 'the local chain is not running (see its setup step)' };
        const dir = script === 'integration' ? 'integration' : needs;
        const stop = installProblem(dir || 'integration'); if (stop) return stop;
        const setup = testSetupProblems(pr, judge, 'integration');
        if (setup.length && !allowed('test-setup')) return refused('the pull request changes how its tests are run', setup, 'test-setup');
        if (dir) { const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], join(pr, dir)); if (!i.ok) return { ok: false, note: tail(i.out) }; } // AB-139: no install scripts anywhere
        const mid = postRun('integration', null); if (mid) return mid;
        const [cmd, args] = script === 'integration' ? ['npm', ['test']] : [process.execPath, [script]];
        const t = box(pr, cmd, args, join(pr, 'integration'), { env: { KEEP_NODE: '1', JSONRPC_TAG: 'v1.0.0', ...env }, put: { ...carried }, take: script === 'integration' ? [DEPLOY_JSON] : [],
          ports: CHAIN_PORTS, sockDir: relay.sockDir, stubs: ['docker', 'docker-compose'] });
        if (script === 'integration' && t.ok) {
          try { JSON.parse(t.taken[DEPLOY_JSON]); carried[DEPLOY_JSON] = String(t.taken[DEPLOY_JSON]); } catch { return { ok: false, note: `run.js left no ${DEPLOY_JSON}` }; }
        }
        return postRun('integration', { ok: t.ok, note: t.ok ? '' : tail(t.out) });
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
  // AB-209: each allowance is tied to the exact change, and the line to this run: its commits, its allowances and
  // every step's own result. (A hash, not a signature: it shows two runs differ, it does not prove who ran the gate.)
  const used = Object.assign({}, ...results.map((r) => r.by || {})); const trust = results.flatMap((r) => r.trust || []);
  const by = allow.length ? `  (allowed by hand: ${allow.map((k) => (used[k] ? `${k}:${used[k]}` : k)).join(', ')})` : '';
  const roots = trust.length ? `  TRUST ROOTS CHANGED: ${trust.join(', ')}` : '';
  const run = base !== null ? `  run ${createHash('sha256').update(JSON.stringify([sha, base, !!chain, allow, results.map((r) => [r.name || '', !!r.ok, r.note || '', r.by || {}])])).digest('hex').slice(0, 16)}` : '';
  return { code: bad ? 1 : 0, line: `PR-CHECK: ${bad ? `FAIL (${why})` : 'PASS'}  ${sha}${on}${chain ? ' (with local chain)' : ' (local chain not run)'}${by}${roots}${run}  merge only if the PR head is still this commit${base !== null ? ' and main has not moved' : ''}` };
}

// Audit AB-118 (2026-12-18) and AB-209 (2026-12-21): the gate runs ONLY on a throwaway Linux machine that holds no keys:
// the cloud container, which sets AFP_GATE_THROWAWAY=1. It refuses on every other system (Carl's PCs hold bot.key and
// pause.key) and wherever a key, login or bot settings file is found: anywhere in the home folder, dot folders included.
export const HOME_CONFIGS = ['.gitconfig', '.npmrc', '.config/git/config', '.config/npm/npmrc', '.bashrc', '.profile', '.bash_profile',
  '.claude/settings.json', '.claude/settings.local.json'];
const KEY_FILE = /(^|\/)(bot\/config\.json|[^/]*\.(key|pem|p12|pfx)|\.dev\.vars(\.[\w-]+)?|\.env(\.[\w-]+)?|id_(rsa|dsa|ecdsa|ed25519)(_sk)?|\.git-credentials|\.netrc|gh\/hosts\.yml|\.aws\/credentials|\.claude\/\.credentials\.json|gcloud\/(credentials\.db|access_tokens\.db|application_default_credentials\.json|legacy_credentials\/.+)|\.?wrangler\/(.+\/)?[^/]+\.toml)$/i;
const NOT_KEY = /(^|\/)\.env\.(example|sample|template)$|^\.claude\/sessions\/[^/]+\.key$/i; // the second: this Claude session's own, not Carl's
/** A .pem that holds only public certificates (every Linux box has some). */
const onlyCertificates = (f) => { try { const t = readFileSync(f, 'latin1'); return /-----BEGIN (TRUSTED )?CERTIFICATE-----/.test(t) && !/PRIVATE KEY/.test(t); } catch { return false; } };
// AB-225: these are normal settings files that MAY hold a login: only the ones that do count
const LOGIN_FILE = [[/(^|\/)\.npmrc$/i, /(_authToken|_auth|_password)\s*=\s*[^\s$]/i], [/(^|\/)\.docker\/config\.json$/i, /"(auth|identitytoken|registrytoken)"\s*:\s*"[^"]/i]];
const holdsLogin = (root, rel) => LOGIN_FILE.some(([name, login]) => { if (!name.test(rel)) return false; try { return login.test(readFileSync(join(root, rel), 'utf8')); } catch { return true; } });
/** Key-like files anywhere under root, dot folders included (only node_modules is skipped: public packages). */
export function keyFiles(root) {
  const out = [];
  const look = (dir) => {
    let ents; try { ents = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === 'node_modules') continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) look(rel);
      else if (KEY_FILE.test(rel) && !NOT_KEY.test(rel) && !(/\.pem$/i.test(rel) && onlyCertificates(join(root, rel)))) out.push(rel);
      else if (holdsLogin(root, rel)) out.push(rel);
    }
  };
  look('');
  return out;
}
/** Why this machine may not run pull-request code, or null. */
const onWsl = () => { try { return /microsoft/i.test(readFileSync('/proc/version', 'utf8')) || existsSync('/mnt/c/Windows'); } catch { return existsSync('/mnt/c/Windows'); } };
export function throwawayProblem({ platform = process.platform, env = process.env, roots = [MAIN, homedir()], wsl = onWsl } = {}) {
  if (platform === 'linux' && wsl()) return 'The merge gate never runs in WSL or a Linux box on a Windows PC: it can reach the PC\'s files (bot.key, pause.key). Claude runs it in the cloud.';
  if (platform !== 'linux') return `The merge gate never runs on ${platform === 'win32' ? 'Windows' : platform}: a desktop can hold bot.key and pause.key, and a pull request's tests run its code. Claude runs it in the cloud and posts the result in the pull request.`;
  if (env.AFP_GATE_THROWAWAY !== '1') return 'The merge gate runs only on a throwaway machine with no keys (the cloud container): set AFP_GATE_THROWAWAY=1 there, never on a PC that holds keys.';
  const found = roots.flatMap((r) => keyFiles(r).map((f) => join(r, f)));
  if (found.length) return `Key or settings files are on this machine, so pull-request code must not run here: ${found.slice(0, 5).join(', ')}`;
  return null;
}
/**
 * --allow deps:<hash>,guard-tests:<hash> -> { allow: ['deps', 'guard-tests'], hashes: { deps: '<hash>', ... } }, or
 * { problem }. AB-209: a kind without its hash is refused: it would also cover a change made after Carl read it.
 */
export function parseAllow(text) {
  const kinds = ['deps', 'gate-scripts', 'guard-tests', 'site-tests', 'test-setup', 'vendor'];
  const hashes = {};
  for (const item of String(text || '').split(',').filter(Boolean)) {
    const [kind, hash, more] = item.split(':');
    if (!kinds.includes(kind)) return { problem: `--allow takes: ${kinds.map((k) => `${k}:<hash>`).join(', ')}` };
    if (more !== undefined || !ALLOW_HASH.test(hash || '')) return { problem: `--allow ${kind} needs the hash of the change Carl read: run the gate without it first, it prints --allow ${kind}:<hash>` };
    if (hashes[kind] && hashes[kind] !== hash) return { problem: `--allow names two different ${kind} changes` };
    hashes[kind] = hash;
  }
  return { allow: Object.keys(hashes).sort(), hashes };
}
// a step's note can hold text the pull request's tests printed: no control characters (they could redraw the PASS line)
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[^\n\t\x20-\x7e\u00a0-\u2027\u2030-\uffff]/g, '');

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const stop = throwawayProblem();
  if (stop) { console.error(stop); process.exit(2); }
  const prNo = get('--pr'); const ref = get('--ref');
  if (!prNo && !ref) { console.error('usage: node scripts/pr-check.mjs --pr <number> [--chain] [--allow deps:<hash>,guard-tests:<hash>,...]   (run it from an up-to-date main)'); process.exit(2); }
  if (prNo && !/^\d+$/.test(prNo)) { console.error('--pr takes a pull request number'); process.exit(2); }
  // AB-097: a change to what judges the pull request passes only when Carl has read it and says so here
  const { problem: badAllow, allow, hashes } = parseAllow(get('--allow'));
  if (badAllow) { console.error(badAllow); process.exit(2); }
  // AB-118: prove the closed box on this machine before anything of the pull request is fetched
  const leak = probeProblem();
  if (leak) { console.error(`Pull-request code can't be run safely here: ${leak}`); process.exit(2); }
  // the gate must be main itself, unchanged, and up to date
  // fetch into private refs (another fetch can't change what is read), then judge main
  const fetchMain = () => git(['fetch', '-q', REPO_URL, '+refs/heads/main:refs/pr-check/main']);
  const f = fetchMain();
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
    // AB-118: the runner's own git and npm settings too (a planted core.fsmonitor or node-options runs in later runs)
    for (const f of HOME_CONFIGS) { const x = join(homedir(), f); h.update(f).update(existsSync(x) ? readFileSync(x) : '-'); }
    return h.digest('hex');
  };
  const before = gateState();
  // the pull request goes into a throwaway clone with its own .git: its tests can't plant hooks or config in main's
  const dir = mkdtempSync(join(tmpdir(), 'afp-pr-'));
  const fetchHead = (to) => ['fetch', '-q', REPO_URL, `+${prNo ? `refs/pull/${prNo}/head` : ref}:refs/pr-check/${to}`];
  const steps1 = [['clone', '-q', '--no-local', '--no-checkout', MAIN, dir], ['-C', dir, ...fetchHead('head')]];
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
  let judge = null; let list = null;
  const show = (name, r) => { r.name = name; results.push(r); console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name}${r.note && r.note.trim() ? `\n      ${plain(r.note).trim().replace(/\n/g, '\n      ')}` : ''}`); };
  try {
    list = steps(dir, MAIN, { chain, allow, hashes });
    judge = list.judge;
    for (const [name, fn] of list) {
      let r; try { r = fn(); } catch (e) { r = { ok: false, note: e.message }; }
      show(name, r);
      if (name === GATE_INPUTS && !r.ok) break; // nothing of the pull request runs
    }
    // the pull request's tests ran its code: the gate's own checkout and main's guard tests must be untouched after
    const after = gateState() !== before ? 'its commit, files, git config or hooks changed' : null;
    // AB-118: every file of the judging snapshot, not only the guard tests (its package.json and test settings too),
    // against the list and hashes recorded when it was taken (a deleted file counts), and main's own copies
    const guards = [...new Set([...judgeTampered(judge), ...walk(judge).filter((f) => !same(MAIN, judge, f))])];
    const r = { ok: !after && !guards.length, note: after ? `the gate's checkout changed while the tests ran: ${after}` : guards.length ? `main's guard tests or gate scripts changed while the tests ran: ${guards.join(', ')}` : '' };
    show("Nothing changed the gate while the pull request's tests ran", r);
    // AB-209: the line below names two commits; say PASS only while GitHub still has both
    const now = fetchMain().ok && git(fetchHead('now')).ok ? [git(['rev-parse', 'refs/pr-check/main']).out.trim(), git(['rev-parse', 'refs/pr-check/now']).out.trim()] : null;
    show('GitHub still has this pull request head and this main', !now ? { ok: false, note: 'could not read them again' }
      : { ok: now[0] === want && now[1] === sha, note: now[0] !== want ? `main moved to ${now[0]}: run the gate again` : now[1] !== sha ? `the pull request moved to ${now[1]}: run the gate again` : '' });
  } finally {
    for (const f of (list && list.cleanup) || []) { try { f(); } catch { /* the machine is thrown away */ } }
    rmSync(dir, { recursive: true, force: true });
    if (judge) rmSync(judge, { recursive: true, force: true });
  }
  const v = verdict(results, sha, chain, want, allow);
  console.log(`\n${v.line}`);
  process.exit(v.code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
