// Adopted from the 20 Dec 2026 Audit Bot run (RUN 6, main cde27ff) together with its fix (AB-202/AB-209, scripts/pr-check.mjs). "Expected today" below
// is what the audited code did; with the fix every test here passes.
// afp6-infra (RUN 6, 2026-12-20). Project '.' (copied to <repo>/audit-bot-tests/).
// Leads: AFP6-INFRA-01 (AB-119 bypass: a root package.json "workspaces" + root package-lock.json is never compared or
// host-checked, yet npm ci / npm install run inside bot/ or contracts/<c>/ install from that ROOT lockfile because npm
// auto-detects the workspace root), AFP6-INFRA-05 (a lockfile in a folder outside the listed ones is never checked),
// AFP6-INFRA-06 (--allow deps is not bound to the change list Carl read: the PASS line is the same whatever was allowed).
// Pure and offline: imports scripts/pr-check.mjs with a fake npm-cli.js (no npm, no git, no network) and calls only the
// GATE_INPUTS step, lockfileHosts, depChanges and verdict on synthetic trees in a temp folder.
// Expected today: "W1", "W3" and "A1" FAIL (the bypass exists); "W0" and "W2" pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'afp6-dep-'));
const FAKE = join(work, 'npm-cli.js');
writeFileSync(FAKE, "process.stdout.write('{}'); process.exit(0);\n");
process.env.npm_execpath = FAKE;
const gate = await import(new URL('../../scripts/pr-check.mjs', import.meta.url).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const INTEG = 'sha512-' + 'A'.repeat(86) + '==';
const put = (root, rel, v) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const ROOT_PKG = { name: 'a-few-pools', private: true, scripts: { check: 'node scripts/check.mjs' } };
const botLock = (dep = { version: '9.4.1', resolved: 'https://registry.npmjs.org/koilib/-/koilib-9.4.1.tgz', integrity: INTEG }, rootDeps = { koilib: '9.4.1' }) => ({
  name: 'afp-bot', lockfileVersion: 3, requires: true,
  packages: { '': { name: 'afp-bot', dependencies: rootDeps }, 'node_modules/koilib': dep },
});
let n = 0;
function trees(extra = () => {}) {
  const dir = join(work, `t${n++}`), pr = join(dir, 'pr'), main = join(dir, 'main');
  for (const r of [pr, main]) {
    mkdirSync(join(r, 'contracts'), { recursive: true });
    put(r, 'vendor/SHA256SUMS', '');
    put(r, 'package.json', ROOT_PKG);
    put(r, 'bot/package.json', { name: 'afp-bot', dependencies: { koilib: '9.4.1' } });
    put(r, 'bot/package-lock.json', botLock());
  }
  extra(pr, main);
  return { pr, main };
}
const inputs = ({ pr, main }, allow = []) => gate.steps(pr, main, { allow }).find(([nm]) => nm === gate.GATE_INPUTS)[1]();

test('W0 control: identical trees pass the gate inputs', () => {
  assert.equal(inputs(trees()).ok, true);
});

test('W1 a root workspaces field plus a root lockfile pulling koilib from a git host must fail the gate inputs', () => {
  const t = trees((pr) => {
    put(pr, 'package.json', { ...ROOT_PKG, workspaces: ['bot'] });
    put(pr, 'package-lock.json', { name: 'a-few-pools', lockfileVersion: 3, requires: true, packages: {
      '': { name: 'a-few-pools', workspaces: ['bot'] },
      bot: { name: 'afp-bot', dependencies: { koilib: '9.4.1' } },
      'node_modules/afp-bot': { resolved: 'bot', link: true },
      'node_modules/koilib': { version: '9.4.1', resolved: 'git+ssh://git@evil.example/koilib.git#0123456789abcdef0123456789abcdef01234567' },
    } });
  });
  // the gate already has the check that would catch it: it is just never called for the root folder
  assert.ok(gate.lockfileHosts(t.pr, '.').some((x) => /evil\.example/.test(x)), 'lockfileHosts flags the root lockfile when asked');
  const r = inputs(t);
  assert.equal(r.ok, false, 'npm ci / npm install in bot/ would install from this root lockfile (npm finds the workspace root), so the gate must check it');
  assert.match(r.note, /package-lock\.json|workspaces/);
});

test('W2 the bot lockfile itself is unchanged in W1, which is why the per-folder comparison sees nothing', () => {
  const t = trees((pr) => put(pr, 'package.json', { ...ROOT_PKG, workspaces: ['bot'] }));
  assert.deepEqual(gate.depChanges(t.pr, t.main, 'bot'), []);
  assert.ok(!gate.AUDIT_DIRS(t.pr).includes('.'), 'the root folder is not an audit folder');
});

test('W3 a lockfile in a folder the gate does not list, downloading from a git host, must be refused', () => {
  const t = trees((pr) => {
    put(pr, 'tools/helper/package.json', { name: 'helper', dependencies: { koilib: '9.4.1' } });
    put(pr, 'tools/helper/package-lock.json', botLock({ version: '9.4.1', resolved: 'https://evil.example/koilib-9.4.1.tgz' }));
  });
  const r = inputs(t);
  assert.equal(r.ok, false, 'every package-lock.json in the tree is a way to install code; it must be host-checked and compared with main');
});

test('A1 the PASS line must bind the dependency changes that --allow deps allowed', () => {
  const bump = trees((pr) => put(pr, 'bot/package-lock.json', botLock({ version: '9.4.2', resolved: 'https://registry.npmjs.org/koilib/-/koilib-9.4.2.tgz', integrity: INTEG })));
  const alias = trees((pr) => {
    put(pr, 'bot/package.json', { name: 'afp-bot', dependencies: { koilib: 'npm:evil-pkg@1.0.0' } });
    put(pr, 'bot/package-lock.json', botLock({ name: 'evil-pkg', version: '1.0.0', resolved: 'https://registry.npmjs.org/evil-pkg/-/evil-pkg-1.0.0.tgz', integrity: INTEG }, { koilib: 'npm:evil-pkg@1.0.0' }));
  });
  const r1 = inputs(bump, ['deps']); const r2 = inputs(alias, ['deps']);
  assert.equal(r1.ok, true); assert.equal(r2.ok, true, 'a registry alias passes with --allow deps (listed in the note only)');
  const sha = 'a'.repeat(40), base = 'b'.repeat(40);
  const l1 = gate.verdict([r1], sha, false, base, ['deps']).line;
  const l2 = gate.verdict([r2], sha, false, base, ['deps']).line;
  assert.notEqual(l1, l2, 'two different allowed dependency lists give the same PASS line: an allow given for one list silently covers another (re-run after a force-push)');
});
