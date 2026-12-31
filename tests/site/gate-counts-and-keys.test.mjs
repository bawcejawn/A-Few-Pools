// The merge gate: a test file passes only when all of its tests ran, a lockfile entry sits in a plain node_modules place,
// and an allowance names its change by a 40-character hash.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as gate from '../../scripts/pr-check.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gate-counts-'));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const node = (cwd, file) => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd, env, encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout + r.stderr }; };
// the gate's own "Site tests" step on two small trees; the files run with plain node here (the closed box has its own tests)
function site(guard, helper) {
  const main = tmp(), pr = tmp();
  try {
    for (const r of [main, pr]) { put(r, 'tests/site/no-host-ci.test.js', "require('node:test')('x', () => {});\n"); put(r, 'tests/site/guard.test.js', guard); put(r, 'js/x.js', ''); }
    put(pr, 'js/x.js', helper);
    const box = (tree, c, a, cwd, { each }) => each.map(f => node(cwd, f));
    return gate.steps(pr, main, { box }).find(([n]) => n.startsWith('Site tests'))[1]();
  } finally { for (const d of [main, pr]) fs.rmSync(d, { recursive: true, force: true }); }
}
const TWO = "const test = require('node:test');\ntest('a', () => {});\nif (process.env.NODE_TEST_CONTEXT) require('../../js/x.js');\ntest('b', () => {});\n";

test('a test file that ends before its tests ran is no pass, whatever its exit code says', () => {
  const one = "require('../../js/x.js');\nconst test = require('node:test');\ntest('only one', () => {});\n", stop = 'process.exit(0);';
  assert.equal(node(os.tmpdir(), '-e').ok, false); // (control: a run that really fails)
  let r = site(one, stop); assert.equal(r.ok, false, r.note); assert.match(r.note, /guard\.test\.js \(only 0 of at least 1 tests ran/);
  r = site(TWO, stop); assert.equal(r.ok, false, r.note); assert.match(r.note, /guard\.test\.js/);
  for (const g of [one, TWO]) { r = site(g, ''); assert.equal(r.ok, true, r.note); }
  // tests inside another test don't make up for the ones that never ran
  const nested = TWO.replace("test('a', () => {});", "test('a', async t => { for (const n of ['1', '2', '3']) await t.test(n, () => {}); });").replace("if (process.env", "test('stop', () => { if (process.env").replace("js/x.js');\ntest('b'", "js/x.js'); });\ntest('b'");
  r = site(nested, stop); assert.equal(r.ok, false, r.note); r = site(nested, ''); assert.equal(r.ok, true, r.note);
  const loop = "const test = require('node:test');\nrequire('../../js/x.js');\nfor (const i of [1, 2])\n  test('n' + i, () => {});\n";
  r = site(loop, stop); assert.equal(r.ok, false, r.note); r = site(loop, ''); assert.equal(r.ok, true, r.note);
  // tests made in a loop only add to the count
  r = site("const test = require('node:test');\nfor (const i of [1, 2, 3])\n  test('n' + i, () => {});\ntest('b', () => {});\n", ''); assert.equal(r.ok, true, r.note);
});

test('the count is taken from the calls at the start of a line', () => {
  assert.equal(gate.testsWritten("test('a', f);\nit('b', f);\n  test('inner', f);\n// test('no')\ntest.after(f);\n"), 2);
});

test('a lockfile key must be a plain node_modules place', () => {
  const d = tmp();
  const look = key => { put(d, 'p/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': {}, [key]: { version: '1.0.0', resolved: gate.registryUrl(gate.lockKeyName(key) || 'x', '1.0.0'), integrity: 'sha512-x' } } })); return gate.lockfileHosts(d, 'p'); };
  try {
    for (const k of ['node_modules/koilib', 'node_modules/@noble/hashes', 'node_modules/a/node_modules/@s/b.c_d']) assert.deepEqual(look(k), [], k);
    for (const k of ['node_modules/koilib/../../other', '../../outside', 'node_modules/../x', 'node_modules/a//b', '/abs/node_modules/a', 'node_modules/@s/../a', 'node_modules\\a', 'node_modules/.bin', 'scripts', '@x/y', 'a/node_modules/b']) assert.ok(look(k).some(x => /not a plain node_modules place/.test(x)), k);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const root = new URL('../../', import.meta.url).pathname;
  for (const dir of ['bot', 'integration', 'tests/eth', 'workers/alerts', ...gate.contractDirs(root)]) assert.deepEqual(gate.lockfileHosts(root, dir), [], dir);
});

test('an allowance needs the full 40-character hash', () => {
  assert.match(gate.depsHash([{ line: 'x', from: null, to: 1 }]), /^[0-9a-f]{40}$/);
  assert.match(gate.parseAllow('deps:' + 'a'.repeat(16)).problem, /needs the hash/);
  assert.deepEqual(gate.parseAllow('deps:' + 'a'.repeat(40)).allow, ['deps']);
});
