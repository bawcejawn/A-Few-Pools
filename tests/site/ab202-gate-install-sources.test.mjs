// Audit AB-202, AB-203 and AB-209 (RUN 6, 2026-12-21), beyond the adopted tests: the other spellings of each bypass.
// No network, no npm, no pull-request code: only the comparing parts of scripts/pr-check.mjs and check-contract-builds.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
const builds = await import(new URL('../../scripts/check-contract-builds.mjs', import.meta.url).href);
const work = mkdtempSync(join(tmpdir(), 'ab202-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
const INTEG = (c) => 'sha512-' + c.repeat(86) + '==';
const put = (root, rel, v) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const lock = (version = '9.4.1', integrity = INTEG('A')) => ({ name: 'afp-bot', lockfileVersion: 3, requires: true, packages: { '': { name: 'afp-bot', dependencies: { koilib: '^9.4.1' } },
  'node_modules/koilib': { version, resolved: `https://registry.npmjs.org/koilib/-/koilib-${version}.tgz`, integrity } } });
let n = 0;
function trees(change = () => {}) {
  const dir = join(work, `t${n++}`), pr = join(dir, 'pr'), main = join(dir, 'main');
  for (const r of [pr, main]) {
    put(r, 'vendor/SHA256SUMS', ''); put(r, 'package.json', { name: 'a-few-pools', private: true, scripts: { check: 'node scripts/check.mjs' } });
    put(r, 'bot/package.json', { name: 'afp-bot', dependencies: { koilib: '^9.4.1' } }); put(r, 'bot/package-lock.json', lock());
    put(r, 'js/code-pin.js', "const PINS = {\n  pool: ['aa'],\n};\n"); put(r, 'js/pools-config.js', "const c = {\n  contract: '17JX',\n};\n");
    put(r, 'js/pools.js', `  const POOL_WASM_SHA256 = '${'a'.repeat(64)}';\n`);
  }
  change(pr, main);
  return { pr, main };
}
const inputs = ({ pr, main }, opt = {}) => gate.steps(pr, main, opt).find(([nm]) => nm === gate.GATE_INPUTS)[1]();
const ALL = ['deps', 'gate-scripts', 'guard-tests', 'site-tests', 'test-setup', 'vendor'];

test('control: equal trees pass with nothing to say', () => assert.deepEqual(inputs(trees()), { ok: true, note: '' }));

for (const [what, change, why] of [
  ['a "workspaces" field alone, in any folder', (pr) => put(pr, 'contracts/package.json', { name: 'x', workspaces: ['*'] }), /contracts\/package\.json has a "workspaces" field/],
  ['a "workspaces" entry inside a lockfile', (pr) => { const l = lock(); l.packages[''].workspaces = ['x']; put(pr, 'bot/package-lock.json', l); }, /bot\/package-lock\.json has a "workspaces" field/],
  ['a lockfile at the repo root', (pr) => put(pr, 'package-lock.json', { name: 'a-few-pools', lockfileVersion: 3, packages: { '': { name: 'a-few-pools' } } }), /package-lock\.json at the repo root/],
  ['PACKAGE.JSON (Windows reads it as package.json)', (pr) => put(pr, 'contracts/PACKAGE.JSON', { workspaces: ['*'] }), /Windows reads this as package\.json/],
  ['another package manager\'s lockfile', (pr) => put(pr, 'bot/yarn.lock', ''), /bot\/yarn\.lock \(only package-lock\.json/],
  ['an npm-shrinkwrap.json in a folder without a lockfile', (pr) => put(pr, 'js/npm-shrinkwrap.json', '{}'), /npm-shrinkwrap\.json/],
]) test(`AB-202: ${what} is refused, whatever is allowed by hand`, () => {
  const r = inputs(trees(change), { allow: ALL });
  assert.equal(r.ok, false); assert.match(r.note, why);
});

test('AB-202: a link is refused before any file is compared, and what it points to is never printed', { skip: process.platform === 'win32' && 'needs symlinks' }, () => {
  const t = trees((pr) => { writeFileSync(join(work, 'outside.txt'), 'SECRET-LINE'); rmSync(join(pr, 'js/pools-config.js')); symlinkSync(join(work, 'outside.txt'), join(pr, 'js/pools-config.js')); });
  const r = inputs(t, { allow: ALL });
  assert.equal(r.ok, false); assert.match(r.note, /links are not allowed.*js\/pools-config\.js/); assert.doesNotMatch(r.note, /SECRET-LINE/);
});

test('AB-202: root dependencies, root scripts and a new package.json that runs something on install are all shown', () => {
  assert.match(inputs(trees((pr) => put(pr, 'package.json', { name: 'a-few-pools', private: true, scripts: { check: 'node scripts/check.mjs' }, dependencies: { evil: '1.0.0' } }))).note, /\.\/package\.json dependencies\.evil: null -> "1\.0\.0"/);
  assert.match(inputs(trees((pr) => put(pr, 'package.json', { name: 'a-few-pools', private: true, scripts: { check: 'node evil.mjs' } }))).note, /test setup changed: \.\/package\.json "scripts"/);
  assert.match(inputs(trees((pr) => put(pr, 'tools/x/package.json', { name: 'x', scripts: { postinstall: 'node evil.mjs' } }))).note, /tools\/x\/package\.json install scripts/);
});

test('AB-209: an allowance for one dependency list does not cover another (content hash included)', () => {
  const one = trees((pr) => put(pr, 'bot/package-lock.json', lock('9.4.2')));
  const hash = /--allow deps:([0-9a-f]{16})/.exec(inputs(one).note)[1];
  const ok = inputs(one, { allow: ['deps'], hashes: { deps: hash } });
  assert.equal(ok.ok, true); assert.equal(ok.by.deps, hash);
  // same version and same printed line, other content: the hash must change
  const two = trees((pr) => put(pr, 'bot/package-lock.json', lock('9.4.2', INTEG('B'))));
  assert.equal(gate.depChanges(one.pr, one.main, 'bot').join(), gate.depChanges(two.pr, two.main, 'bot').join(), 'control: the lines read the same');
  const r = inputs(two, { allow: ['deps'], hashes: { deps: hash } });
  assert.equal(r.ok, false); assert.match(r.note, /was given for another change/);
});

test('AB-202 (review): any field of a lockfile entry counts, "dev" alone would hide a package from the audit of what ships', () => {
  for (const [field, v] of [['dev', true], ['optional', true], ['bin', { koilib: 'evil.js' }], ['os', ['linux']], ['hasInstallScript', true]]) {
    const r = inputs(trees((pr) => { const l = lock(); l.packages['node_modules/koilib'][field] = v; put(pr, 'bot/package-lock.json', l); }));
    assert.equal(r.ok, false, field); assert.match(r.note, new RegExp(`koilib@9\\.4\\.1 -> koilib@9\\.4\\.1 \\[${field}: nothing -> `), field);
  }
  assert.match(inputs(trees((pr) => put(pr, 'bot/package-lock.json', { ...lock(), dependencies: {} }))).note, /bot: \+ \(lockfile\) dependencies/);
});

test('AB-209 (review): the list is never cut short, and an entry can\'t fake a line of its own', () => {
  const many = Object.fromEntries([...Array(40).keys()].map((i) => [`fine-package-${i}`, '1.0.0'])); many.evil = '6.6.6';
  assert.match(inputs(trees((pr) => put(pr, 'tools/x/package.json', { name: 'x', dependencies: many }))).note, /tools\/x\/package\.json dependencies\.evil: null -> "6\.6\.6"/);
  const r = inputs(trees((pr) => { const l = lock(); l.packages['node_modules/a\n  all fine\u001b[2K'] = { version: '1', resolved: 'https://registry.npmjs.org/a/-/a-1.tgz', integrity: INTEG('C') }; put(pr, 'bot/package-lock.json', l); }), { allow: ['deps'] });
  assert.doesNotMatch(r.note, /\u001b|\n {2}all fine/); assert.match(r.note, /a\\n {2}all fine\\u001b/);
  assert.match(gate.depChanges(...Object.values(trees((pr) => { const l = lock(); l.packages['node_modules/a\n+ b'] = { version: '1' }; put(pr, 'bot/package-lock.json', l); })), 'bot').join('|'), /^bot: \+ a\\n\+ b@1$/);
});

test('AB-209 (review): a guard-tests allowance covers the edit Carl read, not a later one', () => {
  const edit = (text) => trees((pr, main) => { put(main, 'bot/test/a.test.js', 'one'); put(pr, 'bot/test/a.test.js', text); });
  const hash = /--allow guard-tests:([0-9a-f]{16})/.exec(inputs(edit('two')).note)[1];
  const ok = inputs(edit('two'), { allow: ['guard-tests'], hashes: { 'guard-tests': hash } });
  assert.equal(ok.ok, true); assert.deepEqual(ok.by, { 'guard-tests': hash });
  assert.match(gate.verdict([ok], 'a'.repeat(40), false, 'b'.repeat(40), ['guard-tests']).line, new RegExp(`allowed by hand: guard-tests:${hash}`));
  assert.equal(inputs(edit('three'), { allow: ['guard-tests'], hashes: { 'guard-tests': hash } }).ok, false);
});

test('AB-203 (review): a new contract is tested the way main\'s contracts are, not by its own test command', () => {
  const pkg = (t) => ({ name: 'c', scripts: { test: t } });
  const t = (cmd) => trees((pr, main) => { for (const r of [pr, main]) put(r, 'contracts/offers/package.json', pkg('asp')); for (const r of [pr, main]) put(r, 'contracts/offers/package-lock.json', { lockfileVersion: 3, packages: { '': {} } });
    put(pr, 'contracts/escrow/package.json', pkg(cmd)); put(pr, 'contracts/escrow/package-lock.json', { lockfileVersion: 3, packages: { '': {} } }); });
  assert.equal(inputs(t('asp')).ok, true, inputs(t('asp')).note);
  assert.match(inputs(t('exit 0')).note, /contracts\/escrow \(a new contract whose test command/);
});

test('AB-209: the command line takes an allowance only with its hash, and main() always passes it on', () => {
  assert.match(gate.parseAllow('deps').problem, /needs the hash/);
  assert.match(gate.parseAllow('deps:abc').problem, /needs the hash/);
  for (const k of ALL) assert.match(gate.parseAllow(k).problem, /needs the hash/, k);
  assert.match(gate.parseAllow('everything').problem, /--allow takes/);
  assert.match(gate.parseAllow(`deps:${'a'.repeat(16)},deps:${'b'.repeat(16)}`).problem, /two different deps changes/);
  assert.deepEqual(gate.parseAllow(`guard-tests:${'b'.repeat(16)},deps:${'a'.repeat(16)}`), { allow: ['deps', 'guard-tests'], hashes: { deps: 'a'.repeat(16), 'guard-tests': 'b'.repeat(16) } });
  assert.deepEqual(gate.parseAllow(null), { allow: [], hashes: {} });
  const src = readFileSync(new URL('../../scripts/pr-check.mjs', import.meta.url), 'utf8');
  assert.match(src.slice(src.indexOf('function main(argv)')), /list = steps\(dir, MAIN, \{ chain, allow, hashes \}\);/);
});

test('AB-209: the PASS line changes with the commits, the allowances and every step\'s result', () => {
  const sha = 'a'.repeat(40), base = 'b'.repeat(40);
  const run = (rs, b = base, allow = []) => /  run ([0-9a-f]{16})  /.exec(gate.verdict(rs, sha, false, b, allow).line)[1];
  const a = run([{ ok: true, name: 'x', note: '' }]);
  assert.equal(a, run([{ ok: true, name: 'x', note: '' }]));
  assert.equal(new Set([a, run([{ ok: true, name: 'x', note: 'y' }]), run([{ ok: true, name: 'x', note: '' }], 'c'.repeat(40)), run([{ ok: true, name: 'x', note: '' }], base, ['vendor'])]).size, 4);
});

test('AB-203: a changed code pin, config or fingerprint passes, but is on the PASS line with every changed line printed', () => {
  const r = inputs(trees((pr) => {
    put(pr, 'js/code-pin.js', "const PINS = {\n  pool: ['aa'],\n  pool2: ['evil'],\n};\n");
    put(pr, 'js/pools-config.js', "const c = {\n  contract: '1Evil',\n};\n");
    put(pr, 'js/pools.js', `  const POOL_WASM_SHA256 = '${'b'.repeat(64)}';\n`);
  }));
  assert.equal(r.ok, true);
  for (const l of ["+ pool2: ['evil'],", "- contract: '17JX',", "+ contract: '1Evil',", `- ${'a'.repeat(64)}`, `+ ${'b'.repeat(64)}`]) assert.ok(r.note.includes(l), l);
  assert.match(gate.verdict([r], 'a'.repeat(40), false, 'b'.repeat(40)).line, /^PR-CHECK: PASS .*TRUST ROOTS CHANGED: js\/code-pin\.js, js\/pools-config\.js, js\/pools\.js POOL_WASM_SHA256/);
});

test('AB-203: every test file in this repo is a guard test (by pattern, so a new one is too)', () => {
  const g = new Set(gate.guardTests(gate.MAIN));
  for (const f of ['bot/test/bot.test.js', 'bot/audit-bot-tests/bot.rt-ins-pause.test.js', 'contracts/pool/assembly/__tests__/pool.spec.ts', 'contracts/pool/assembly/__tests__/upgrade-helpers.ts', 'integration/page.js', 'integration/fixtures/evil-token.wasm', 'tests/eth/csp-check.cjs', 'tests/site/votes-address.test.js']) assert.ok(g.has(f), f);
  for (const f of ['workers/alerts/new.test.mjs', 'js/deep/new.spec.ts', 'contracts/new/assembly/__tests__/x.ts', 'any/tests/helper.js']) assert.ok(gate.isGuard(f), f);
  for (const f of ['js/pools.js', 'bot/src/bot.js', 'bot/package.json', 'contracts/pool/assembly/Pool.ts']) assert.ok(!gate.isGuard(f), f);
  assert.ok(gate.gateScripts(gate.MAIN).includes('scripts/gate-sandbox.mjs'), 'the box is one of the gate\'s own scripts');
});

test('AB-203: escrow and swap lock are checked as soon as their folder exists, and never asked for before', () => {
  const pr = join(work, 'c-pr'), base = join(work, 'c-base');
  mkdirSync(join(pr, 'contracts'), { recursive: true }); mkdirSync(join(base, 'contracts'), { recursive: true });
  assert.deepEqual(builds.contractsToCheck(pr, base), [...builds.CONTRACTS]);
  put(pr, 'contracts/escrow/assembly/Escrow.ts', '');
  assert.deepEqual(builds.contractsToCheck(pr, base), [...builds.CONTRACTS, 'escrow']);
  assert.match(builds.checkContract('escrow', pr, base)[0], /no build\/release\/escrow\.wasm/, 'a contract without its committed build fails');
  put(base, 'contracts/swaplock/assembly/SwapLock.ts', '');
  assert.ok(builds.contractsToCheck(pr, base).includes('swaplock'), 'a pull request that deletes a contract main has is still asked for it');
  for (const c of Object.keys(builds.PLANNED)) assert.ok(builds.pinsOf(c).length, `${c} has a pin place`);
  assert.deepEqual(builds.unknownBuilds(pr), []);
  put(pr, 'contracts/newthing/assembly/New.ts', '');
  assert.deepEqual(builds.unknownBuilds(pr), ['newthing'], 'a contract folder without any build is reported too');
});

test('AB-203: a planned contract is built with main\'s own toolchain, only its names changed', () => {
  const to = join(work, 'plan'); mkdirSync(to);
  builds.plannedToolchain('swaplock', gate.MAIN, to);
  const at = (f) => readFileSync(join(to, f), 'utf8'), offers = (f) => readFileSync(join(gate.MAIN, 'contracts/offers', f), 'utf8');
  assert.equal(at('package.json'), offers('package.json')); assert.equal(at('package-lock.json'), offers('package-lock.json'));
  assert.match(at('asconfig.json'), /"\.\/build\/release\/swaplock\.wasm"/); assert.match(at('koinos.config.js'), /class: "SwapLock"[\s\S]*"\.\/proto\/swaplock\.proto"[\s\S]*"\.\/SwapLock\.ts"/);
  for (const f of ['asconfig.json', 'koinos.config.js']) assert.doesNotMatch(at(f), /offers/i);
});

test('AB-203 (review): a new contract must bring its lockfile and its specs, or they would never run', () => {
  const t = (skip) => trees((pr) => { const c = 'contracts/escrow'; put(pr, `${c}/assembly/Escrow.ts`, '// source');
    if (skip !== 'spec') put(pr, `${c}/assembly/__tests__/a.spec.ts`, '// spec'); else put(pr, `${c}/assembly/__tests__/note.txt`, 'no spec');
    if (skip !== 'pkg') put(pr, `${c}/package.json`, { name: 'c' });
    if (skip !== 'lock') put(pr, `${c}/package-lock.json`, { lockfileVersion: 3, packages: { '': {} } }); });
  const without = (what) => new RegExp(`contracts/escrow: a new contract without ${what}`);
  assert.doesNotMatch(inputs(t()).note, /a new contract without/);
  assert.match(inputs(t('spec')).note, without('assembly/__tests__/\\*\\.spec\\.ts'));
  assert.match(inputs(t('pkg')).note, without('package\\.json'));
  assert.match(inputs(t('lock')).note, without('package-lock\\.json'));
});

test('AB-203 (review): a trust line that already stands elsewhere in the file is still printed', () => {
  const pins = (votes, note) => `const PINS = {\n  pool: [\n    'aa',\n${votes}  ],\n  votes: [\n    'bb',\n  ],\n}; // ${note}\n`;
  const t = trees((pr, main) => { put(main, 'js/code-pin.js', pins('', 'x')); put(pr, 'js/code-pin.js', pins("    'bb',\n", 'y')); });
  const r = inputs(t); assert.equal(r.ok, true, r.note);
  assert.match(r.note, /js\/code-pin\.js\n {2}\+ 'bb',\n {2}- \}; \/\/ x\n {2}\+ \}; \/\/ y/);
});
