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
// Exit 0 only when every step passes. Zero dependencies; Windows and Linux.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
function run(cmd, args, cwd, env = {}) {
  const [c, a] = cmd === 'npm' && NPM ? [process.execPath, [NPM, ...args]] : [cmd, args];
  const r = spawnSync(c, a, { cwd, encoding: 'utf8', env: { ...process.env, npm_config_fund: 'false', npm_config_update_notifier: 'false', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], shell: cmd === 'npm' && !NPM && process.platform === 'win32', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}` };
}
const tail = (s, n = 15) => String(s).trim().split(/\r?\n/).slice(-n).join('\n');
const git = (args, cwd = MAIN) => run('git', args, cwd);

/** vendor/SHA256SUMS lines "<hash>  <file>" all match (no sha256sum needed on Windows). */
export function vendorProblems(root) {
  const bad = [];
  for (const line of readFileSync(join(root, 'vendor', 'SHA256SUMS'), 'utf8').split(/\r?\n/).filter(Boolean)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) { bad.push(`bad line: ${line}`); continue; }
    const f = join(root, m[2]);
    if (!existsSync(f) || createHash('sha256').update(readFileSync(f)).digest('hex') !== m[1]) bad.push(m[2]);
  }
  return bad;
}

/** The steps, in order. Each returns { ok, note }. `pr` is the pull request checkout, `main` the gate checkout. */
export function steps(pr, main, { chain = false, ktDir = null } = {}) {
  const list = [];
  const specDirs = union(contractDirs(main), contractDirs(pr));
  const auditDirs = union(AUDIT_DIRS(main), AUDIT_DIRS(pr));
  const add = (name, fn) => list.push([name, fn]);
  const npmTest = (dir) => () => {
    const i = run('npm', ['ci', '--ignore-scripts', '--no-audit'], join(pr, dir));
    if (!i.ok) return { ok: false, note: `npm ci failed\n${tail(i.out)}` };
    if (existsSync(join(pr, dir, 'scripts', 'fix-stdin.cjs'))) run(process.execPath, ['scripts/fix-stdin.cjs'], join(pr, dir));
    const t = run('npm', ['test'], join(pr, dir));
    return { ok: t.ok, note: t.ok ? '' : tail(t.out) };
  };
  add('Vendored libraries match vendor/SHA256SUMS', () => { const b = vendorProblems(pr); return { ok: !b.length, note: b.join(', ') }; });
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
    for (const d of auditDirs) {
      if (!existsSync(join(pr, d, 'package-lock.json'))) { bad.push(`${d}: the pull request removed its lockfile`); continue; }
      // what the bot and the contracts ship must be clean; dev-only tools are reported, not blocking
      const prod = run('npm', ['audit', '--omit=dev', '--audit-level=high'], join(pr, d));
      if (!prod.ok) bad.push(`${d}: ${tail(prod.out, 3)}`);
      const all = run('npm', ['audit', '--audit-level=high', '--json'], join(pr, d));
      try { const v = JSON.parse(all.out.slice(all.out.indexOf('{'))).metadata.vulnerabilities; if (v.high + v.critical) notes.push(`${d}: ${v.high + v.critical} high/critical in dev tools`); } catch { /* reported by the prod run */ }
    }
    return { ok: !bad.length, note: [...bad, ...notes].join('\n') };
  });
  add('Site tests (tests/site)', () => {
    const files = readdirSync(join(pr, 'tests', 'site')).filter((f) => f.endsWith('.test.js')).map((f) => join('tests', 'site', f));
    const t = run(process.execPath, ['--test', ...files], pr);
    return { ok: t.ok, note: (/# pass \d+/.exec(t.out) || [''])[0] + ' ' + (/# fail \d+/.exec(t.out) || [''])[0] + (t.ok ? '' : `\n${tail(t.out, 30)}`) };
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
        if (script === 'integration') {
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
export function verdict(results, sha, chain) {
  const failed = results.filter((r) => !r.ok).length;
  return { code: failed || !results.length ? 1 : 0, line: `PR-CHECK: ${failed || !results.length ? `FAIL (${failed || 'no steps'})` : 'PASS'}  ${sha}${chain ? ' (with local chain)' : ' (local chain not run)'}  merge only if the PR head is still this commit` };
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const prNo = get('--pr'); const ref = get('--ref');
  if (!prNo && !ref) { console.error('usage: node scripts/pr-check.mjs --pr <number> [--chain]   (run it from an up-to-date main)'); process.exit(2); }
  if (prNo && !/^\d+$/.test(prNo)) { console.error('--pr takes a pull request number'); process.exit(2); }
  // the gate must be main itself, unchanged, and up to date
  // fetch into private refs (another fetch can't change what is read), then judge main
  const f = git(['fetch', '-q', REPO_URL, '+refs/heads/main:refs/pr-check/main']);
  if (!f.ok) { console.error(`Could not read main from GitHub:\n${tail(f.out)}`); process.exit(1); }
  const head = git(['rev-parse', 'HEAD']).out.trim(); const want = git(['rev-parse', 'refs/pr-check/main']).out.trim();
  const problem = gateProblem(head, want, git(['status', '--porcelain', '--untracked-files=no']).out.trim());
  if (problem) { console.error(problem); process.exit(1); }
  // the pull request goes into a throwaway clone with its own .git: its tests can't plant hooks or config in main's
  const dir = mkdtempSync(join(tmpdir(), 'afp-pr-'));
  const steps1 = [['clone', '-q', '--no-local', '--no-checkout', MAIN, dir],
    ['-C', dir, 'fetch', '-q', REPO_URL, prNo ? `+refs/pull/${prNo}/head:refs/pr-check/head` : `+${ref}:refs/pr-check/head`]];
  for (const a of steps1) { const r = git(a); if (!r.ok) { console.error(tail(r.out)); rmSync(dir, { recursive: true, force: true }); process.exit(1); } }
  const sha = git(['-C', dir, 'rev-parse', 'refs/pr-check/head']).out.trim();
  const co = git(['-C', dir, 'checkout', '-q', '--detach', sha]);
  if (!co.ok) { console.error(tail(co.out)); rmSync(dir, { recursive: true, force: true }); process.exit(1); }
  const chain = argv.includes('--chain');
  console.log(`Checking ${prNo ? `pull request ${prNo}` : ref} at ${sha} with main ${want.slice(0, 7)}'s checkers\n`);
  const results = [];
  try {
    for (const [name, fn] of steps(dir, MAIN, { chain })) {
      let r; try { r = fn(); } catch (e) { r = { ok: false, note: e.message }; }
      results.push(r);
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name}${r.note && r.note.trim() ? `\n      ${r.note.trim().replace(/\n/g, '\n      ')}` : ''}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const v = verdict(results, sha, chain);
  console.log(`\n${v.line}`);
  process.exit(v.code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
