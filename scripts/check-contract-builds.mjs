// Audit AB-066 (2026-12-09): is every committed contract build exactly what its source builds, with a toolchain the
// pull request can't change?  Used by scripts/pr-check.mjs, the merge gate (run from main: the gate
// and THIS FILE come from main, never the pull request's copy):
//   node base/scripts/check-contract-builds.mjs --pr <PR checkout> --base <base checkout>
// For each contract it copies the base branch's contract folder (package.json, package-lock.json, asconfig*.json,
// koinos.config.js, scripts/) to a temp folder, puts the PULL REQUEST's assembly/ source in it, installs with
// --ignore-scripts and builds with the base branch's commands. The result must be byte-identical to the PR's committed
// build/release/<name>.wasm (and build/<name>-abi.json, which the bot and site load), and the wasm must match the
// fingerprint the site pins (js/pools.js, js/p2p-board.js). A contract build this file does not know fails too.
// Nothing from the pull request runs here except the AssemblyScript source being compiled.
// Exit 1 on any difference. Zero dependencies; Linux (CI) and Windows.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTRACTS = Object.freeze(['pool', 'baskets', 'votes', 'sharelock', 'offers']);
// where the site pins each build's fingerprint (the same value is what the owner's wallet uploads). A build pinned in
// more than one place has one entry per place: "<contract>" and "<contract>:<where>" (AB-094: the owner panel's copy)
export const PINS = Object.freeze({
  pool: ['js/pools.js', 'POOL_WASM_SHA256'],
  baskets: ['js/pools.js', 'BASKETS_WASM_SHA256'],
  votes: ['js/pools.js', 'VOTES_WASM_SHA256'],
  sharelock: ['js/pools.js', 'SHARELOCK_WASM_SHA256'],
  offers: ['js/p2p-board.js', 'OFFERS_WASM_SHA256'],
  'offers:owner': ['js/pools.js', 'OFFERS_WASM_SHA256'],
});
/** Every [file, name] place that pins `contract`'s build. */
export const pinsOf = (contract) => Object.keys(PINS).filter((k) => k === contract || k.startsWith(contract + ':')).map((k) => PINS[k]);
// the build inputs that come from the base branch, never the pull request
export const TOOLCHAIN = Object.freeze(['package.json', 'package-lock.json', 'asconfig.json', 'asconfig.test.json', 'koinos.config.js', 'as-pect.config.js', 'scripts']);

export const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** The fingerprint `name` (e.g. POOL_WASM_SHA256) pinned in a source file: exactly one `const NAME = '<64 hex>'`
 *  (comments and look-alike lines don't count), or null. */
export function pinIn(text, name) {
  const all = [...String(text).matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?const[ \\t]+${name}[ \\t]*=[ \\t]*'([0-9a-f]{64})';`, 'gm'))];
  return all.length === 1 ? all[0][1] : null;
}

/** Contract builds in a checkout that this file does not check (a new contract must be added here first, on main). */
export function unknownBuilds(root) {
  const dir = join(root, 'contracts');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((c) => !CONTRACTS.includes(c) && existsSync(join(dir, c, 'build')));
}

function args(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  return { pr: get('--pr'), base: get('--base'), only: get('--only') };
}

const run = (cmd, a, cwd) => spawnSync(cmd, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && cmd === 'npm' });

function same(a, b) {
  if (existsSync(a) !== existsSync(b)) return false;
  if (!existsSync(a)) return true;
  const ra = run('git', ['diff', '--no-index', '--quiet', '--', a, b]);
  return ra.status === 0;
}

/** The success line for one contract: names every file that pins it (2026-12-15: this used a loop variable out of scope). */
export const okLine = (name, got) => `${name}: OK ${got} (rebuilt from source with the base toolchain, matches ${pinsOf(name).map(([f, n]) => `${f} ${n}`).join(', ')}; ABI matches)`;

/** Rebuilds one contract with the base toolchain and the PR's source. Returns a list of problems (empty = good). */
export function checkContract(name, prRoot, baseRoot, log = console.log) {
  const problems = [];
  const prDir = join(prRoot, 'contracts', name);
  const baseDir = join(baseRoot, 'contracts', name);
  const committed = join(prDir, 'build', 'release', `${name}.wasm`);
  if (!existsSync(committed)) return [`${name}: the pull request has no build/release/${name}.wasm`];
  const got = sha256(committed);
  // 1. the committed build matches the site's pin (a changed pin shows in the diff of a RED file)
  for (const [pinFile, pinName] of pinsOf(name)) {
    const pin = pinIn(readFileSync(join(prRoot, pinFile), 'utf8'), pinName);
    if (pin !== got) problems.push(`${name}: build/release/${name}.wasm is ${got}, but ${pinFile} pins ${pinName} = ${pin}`);
  }
  if (!existsSync(baseDir)) {
    log(`::warning::${name}: no such contract on the base branch, so it is rebuilt with the pull request's own toolchain (new contract)`);
  }
  for (const f of TOOLCHAIN) {
    if (existsSync(baseDir) && !same(join(baseDir, f), join(prDir, f))) log(`::warning::${name}: ${f} differs from the base branch; the base branch's copy is used for this check`);
  }
  // 2. rebuild: base toolchain (or, for a new contract, the PR's) + the PR's assembly/ source
  const work = mkdtempSync(join(tmpdir(), `afp-${name}-`));
  try {
    const tool = existsSync(baseDir) ? baseDir : prDir;
    for (const f of TOOLCHAIN) if (existsSync(join(tool, f))) cpSync(join(tool, f), join(work, f), { recursive: true });
    cpSync(join(prDir, 'assembly'), join(work, 'assembly'), { recursive: true });
    const install = run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], work);
    if (install.status !== 0) return problems.concat(`${name}: npm ci failed: ${(install.stderr || '').slice(-400)}`);
    if (existsSync(join(work, 'scripts', 'fix-stdin.cjs'))) run(process.execPath, [join(work, 'scripts', 'fix-stdin.cjs')], work);
    let built = null;
    for (let i = 0; i < 3 && !built; i++) {
      const b = run('npm', ['run', 'build'], work);
      if (b.status === 0) built = true;
      else log(`${name}: build try ${i + 1} failed: ${(b.stderr || b.stdout || '').slice(-300)}`);
    }
    if (!built) return problems.concat(`${name}: the source does not build with the base branch's toolchain`);
    const rebuilt = sha256(join(work, 'build', 'release', `${name}.wasm`));
    if (rebuilt !== got) problems.push(`${name}: the source builds ${rebuilt} with the base branch's toolchain, but the committed build/release/${name}.wasm is ${got}`);
    // the ABI the bot and the site load must be the one this source makes
    const abi = join('build', `${name}-abi.json`);
    if (existsSync(join(prDir, abi)) && (!existsSync(join(work, abi)) || sha256(join(work, abi)) !== sha256(join(prDir, abi)))) {
      problems.push(`${name}: the committed ${abi} is not the ABI this source builds`);
    }
    if (!problems.length) log(okLine(name, got));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const a = args(process.argv.slice(2));
  if (!a.pr || !a.base) { console.error('usage: node check-contract-builds.mjs --pr <dir> --base <dir> [--only <name>]'); process.exit(2); }
  const names = a.only ? [a.only] : CONTRACTS;
  if (!CONTRACTS.includes(names[0])) { console.error(`unknown contract ${a.only}`); process.exit(2); }
  const problems = unknownBuilds(resolve(a.pr)).map((c) => `${c}: contracts/${c} has a build this check does not know; add it to CONTRACTS and PINS on main first`);
  for (const n of names) problems.push(...checkContract(n, resolve(a.pr), resolve(a.base)));
  for (const p of problems) console.log(`::error::${p}`);
  console.log(problems.length ? `CONTRACT BUILDS: FAIL (${problems.length})` : `CONTRACT BUILDS: PASS (${names.length})`);
  process.exit(problems.length ? 1 : 0);
}
