// Audit AB-066 (2026-12-09): is every committed contract build exactly what its source builds, with a toolchain the
// pull request can't change?  Used by scripts/pr-check.mjs, the merge gate (run from main: the gate
// and THIS FILE come from main, never the pull request's copy):
//   node base/scripts/check-contract-builds.mjs --pr <PR checkout> --base <base checkout>
// For each contract it copies the base branch's contract folder (package.json, package-lock.json, asconfig*.json,
// koinos.config.js, scripts/) to a temp folder, puts the PULL REQUEST's assembly/ source in it, installs with
// --ignore-scripts and builds with the base branch's commands. The result must be byte-identical to the PR's committed
// build/release/<name>.wasm (and build/<name>-abi.json, which the bot and site load), and the wasm must match the
// fingerprint the site pins (PINS below). A contract build this file does not know fails too.
// Nothing from the pull request runs here; its AssemblyScript source is compiled in the gate's closed box (AB-118), so a
// source file made to trick a build tool reaches nothing. Exit 1 on any difference. Zero dependencies; Linux, as root.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBoxed } from './gate-sandbox.mjs';

export const CONTRACTS = Object.freeze(['pool', 'baskets', 'votes', 'sharelock', 'offers']);
// Audit AB-203 (RUN 6): contracts still in their own pull request. Nothing is asked of a pull request without the
// folder; as soon as the folder is there (or on main) the contract needs a committed build, its pin and a clean rebuild
// like the others. They are new, so main has no toolchain of theirs: they are built with main's contracts/offers one,
// with only the names below changed, never with the pull request's own scripts. When one is on main, move it to CONTRACTS.
export const PLANNED = Object.freeze({ escrow: { from: 'offers', cls: 'Escrow' }, swaplock: { from: 'offers', cls: 'SwapLock' } });
// where the site pins each build's fingerprint (the same value is what the owner's wallet uploads). A build pinned in
// more than one place has one entry per place: "<contract>" and "<contract>:<where>" (AB-094: the owner panel's copy)
export const PINS = Object.freeze({
  pool: ['js/pools.js', 'POOL_WASM_SHA256'],
  baskets: ['js/pools.js', 'BASKETS_WASM_SHA256'],
  votes: ['js/pools.js', 'VOTES_WASM_SHA256'],
  sharelock: ['js/pools.js', 'SHARELOCK_WASM_SHA256'],
  offers: ['js/p2p-board.js', 'OFFERS_WASM_SHA256'],
  'offers:owner': ['js/pools.js', 'OFFERS_WASM_SHA256'],
  escrow: ['js/escrow-page.js', 'ESCROW_WASM_SHA256'],
  'escrow:owner': ['js/pools.js', 'ESCROW_WASM_SHA256'],
  swaplock: ['contracts/swaplock/deploy.js', 'SWAPLOCK_WASM_SHA256'],
  'swaplock:owner': ['js/prepared-upload.js', 'SWAPLOCK_WASM_SHA256'],
});
/** Every [file, name] place that pins `contract`'s build. */
export const pinsOf = (contract) => Object.keys(PINS).filter((k) => k === contract || k.startsWith(contract + ':')).map((k) => PINS[k]);
// the build inputs that come from the base branch, never the pull request
export const TOOLCHAIN = Object.freeze(['package.json', 'package-lock.json', 'asconfig.json', 'asconfig.test.json', 'koinos.config.js', 'as-pect.config.js', 'scripts']);

const bufSha = (b) => createHash('sha256').update(b).digest('hex');
export const sha256 = (file) => bufSha(readFileSync(file));

/** The fingerprint `name` (e.g. POOL_WASM_SHA256) pinned in a source file: exactly one `const NAME = '<64 hex>'`
 *  (comments and look-alike lines don't count), or null. */
export function pinIn(text, name) {
  const all = [...String(text).matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?const[ \\t]+${name}[ \\t]*=[ \\t]*'([0-9a-f]{64})';`, 'gm'))];
  return all.length === 1 ? all[0][1] : null;
}

// test-only contracts: never uploaded, no committed build (integration/fixtures holds theirs)
const TEST_ONLY = ['evil-token', 'freeze-token'];
/** Contracts in a checkout that this file does not check, built or not (a new one must be added here first, on main). */
export function unknownBuilds(root) {
  const dir = join(root, 'contracts');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((c) => !CONTRACTS.includes(c) && !PLANNED[c] && (existsSync(join(dir, c, 'build'))
    || !TEST_ONLY.includes(c) && ['koinos.config.js', 'assembly'].some((f) => existsSync(join(dir, c, f)))));
}
/** The contracts to check: the fixed list, plus each planned one that is in the pull request or already on main. */
export const contractsToCheck = (prRoot, baseRoot) => [...CONTRACTS, ...Object.keys(PLANNED).filter((c) => [prRoot, baseRoot].some((r) => existsSync(join(r, 'contracts', c))))];
/** main's toolchain files for a planned contract: its sibling's, with only the contract's names replaced. */
export function plannedToolchain(name, baseRoot, to) {
  const { from, cls } = PLANNED[name]; const src = join(baseRoot, 'contracts', from);
  const Cls = from[0].toUpperCase() + from.slice(1);
  for (const f of TOOLCHAIN) if (existsSync(join(src, f))) cpSync(join(src, f), join(to, f), { recursive: true });
  for (const f of ['asconfig.json', 'koinos.config.js']) {
    writeFileSync(join(to, f), readFileSync(join(to, f), 'utf8').split(`/${Cls}.ts`).join(`/${cls}.ts`).split(`"${Cls}"`).join(`"${cls}"`).split(`/${from}.`).join(`/${name}.`));
  }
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

/** Lets main's @protobuf-ts/protoc install its compiler in work/node_modules; the folder holding it, or null. */
function protocDir(work) {
  const pkg = join(work, 'node_modules', '@protobuf-ts', 'protoc');
  for (let i = 0; i < 3; i++) {
    // no PATH: with another protoc on it the tool would use that one and fetch nothing
    spawnSync(process.execPath, [join(pkg, 'protoc.js'), '--version'], { cwd: work, stdio: 'ignore', timeout: 120e3, env: { ...process.env, PATH: '' } });
    const dir = join(pkg, 'installed');
    for (const v of existsSync(dir) ? readdirSync(dir) : []) if (existsSync(join(dir, v, 'bin', 'protoc'))) return join(dir, v, 'bin');
  }
  return null;
}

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
  const planned = !existsSync(baseDir) && PLANNED[name];
  if (!existsSync(baseDir) && !planned) return problems.concat(`${name}: no such contract on the base branch, and no toolchain of main's to build it with`);
  if (planned) log(`${name}: new contract, rebuilt with main's contracts/${planned.from} toolchain`);
  for (const f of TOOLCHAIN) {
    if (existsSync(baseDir) && !same(join(baseDir, f), join(prDir, f))) log(`::warning::${name}: ${f} differs from the base branch; the base branch's copy is used for this check`);
  }
  // 2. rebuild: base toolchain (for a planned contract, its sibling's) + the PR's assembly/ source
  const work = mkdtempSync(join(tmpdir(), `afp-${name}-`));
  try {
    if (planned) plannedToolchain(name, baseRoot, work);
    else for (const f of TOOLCHAIN) if (existsSync(join(baseDir, f))) cpSync(join(baseDir, f), join(work, f), { recursive: true });
    const install = run('npm', ['ci', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund'], work);
    if (install.status !== 0) return problems.concat(`${name}: npm ci failed: ${(install.stderr || '').slice(-400)}`);
    if (existsSync(join(work, 'scripts', 'fix-stdin.cjs'))) run(process.execPath, [join(work, 'scripts', 'fix-stdin.cjs')], work);
    // the box has no internet, so main's own protoc tool fetches its compiler now, before the pull request's source is there
    const protoc = protocDir(work);
    if (!protoc) return problems.concat(`${name}: could not fetch the protobuf compiler (needs github.com); nothing was built, run it again`);
    cpSync(join(prDir, 'assembly'), join(work, 'assembly'), { recursive: true });
    let built = null; const abi = `build/${name}-abi.json`, out = `build/release/${name}.wasm`;
    for (let i = 0; i < 3 && !built; i++) {
      const b = runBoxed('npm', ['run', 'build'], { tree: work, own: true, env: { PATH: `${protoc}:${process.env.PATH}` }, take: [out, abi] });
      if (b.ok && b.taken[out]) built = b.taken;
      else log(`${name}: build try ${i + 1} failed: ${b.out.slice(-300)}`);
    }
    if (!built) return problems.concat(`${name}: the source does not build with the base branch's toolchain`);
    const rebuilt = bufSha(built[out]);
    if (rebuilt !== got) problems.push(`${name}: the source builds ${rebuilt} with the base branch's toolchain, but the committed build/release/${name}.wasm is ${got}`);
    // the ABI the bot and the site load must be the one this source makes
    if (existsSync(join(prDir, abi)) && (!built[abi] || bufSha(built[abi]) !== sha256(join(prDir, abi)))) {
      problems.push(`${name}: the committed ${abi} is not the ABI this source builds`);
    }
    if (!problems.length) log(`${name}: OK ${got} (rebuilt from source with the base toolchain, matches ${pinsOf(name).map(([f, n]) => `${f} ${n}`).join(' and ')}; ABI matches)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const a = args(process.argv.slice(2));
  if (!a.pr || !a.base) { console.error('usage: node check-contract-builds.mjs --pr <dir> --base <dir> [--only <name>]'); process.exit(2); }
  const all = contractsToCheck(resolve(a.pr), resolve(a.base));
  const names = a.only ? [a.only] : all;
  if (!all.includes(names[0])) { console.error(`unknown contract ${a.only}`); process.exit(2); }
  const problems = unknownBuilds(resolve(a.pr)).map((c) => `${c}: contracts/${c} has a build this check does not know; add it to PLANNED (or CONTRACTS) and PINS on main first`);
  for (const n of names) problems.push(...checkContract(n, resolve(a.pr), resolve(a.base)));
  for (const p of problems) console.log(`::error::${p}`);
  console.log(problems.length ? `CONTRACT BUILDS: FAIL (${problems.length})` : `CONTRACT BUILDS: PASS (${names.length})`);
  process.exit(problems.length ? 1 : 0);
}
