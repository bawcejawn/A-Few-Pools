// Audit AB-063: kt/ is Koinos Tools code at the commit in kt/SOURCE plus only A Few Pools' marked changes, all made
// by scripts/kt-sync.mjs. CI also runs `node scripts/kt-sync.mjs --check` against a fresh Koinos Tools clone.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const imp = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'kt-sync.mjs')).href);
const SHA = fs.readFileSync(path.join(ROOT, 'kt', 'SOURCE'), 'utf8').trim();
const MARK = 'A Few Pools change';

function listKt(dir = path.join(ROOT, 'kt'), base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const rel = base ? `${base}/${d.name}` : d.name;
    return d.isDirectory() ? listKt(path.join(dir, d.name), rel) : [rel];
  });
}

test('kt/SOURCE names one full Koinos Tools commit, and every copied file says it came from that commit', async () => {
  assert.match(SHA, /^[0-9a-f]{40}$/);
  const s = await imp();
  for (const f of listKt()) {
    if (s.OWN.includes(f) || s.PLAIN.includes(f)) continue;
    const first = fs.readFileSync(path.join(ROOT, 'kt', f), 'utf8').split('\n')[0];
    assert.ok(first.includes(`at commit ${SHA} (kt/SOURCE) by scripts/kt-sync.mjs`), `kt/${f}: ${first}`);
  }
});

test('every A Few Pools change in the sync is marked, and a Koinos Tools change under one stops the sync', async () => {
  const s = await imp();
  for (const [file, changes] of Object.entries(s.CHANGES)) {
    for (const c of changes) {
      const out = typeof c.put === 'function' ? c.put(['x', '0.08']) : c.put;
      assert.ok(out.includes(MARK), `${file}: ${String(c.find).slice(0, 60)}`);
    }
    const kt = fs.readFileSync(path.join(ROOT, 'kt', file), 'utf8');
    assert.ok(kt.includes(MARK), `kt/${file} carries its marks`);
    // the same file without the text a change looks for: refused, never silently skipped
    assert.throws(() => s.transform(file, 'export const nothing = 1;\n', SHA), /found 0 times/);
  }
});

test('the sync points koilib at kt/koilib-global.js and marks it', async () => {
  const s = await imp();
  const out = s.transform('tools/x/src/y.js', "import { utils } from 'koilib';\nexport const a = 1;\n", SHA);
  assert.match(out, /^\/\/ Copied from Koinos Tools .* at commit [0-9a-f]{40} \(kt\/SOURCE\)/);
  assert.match(out, /import \{ utils \} from '\.\.\/\.\.\/\.\.\/koilib-global\.js'; \/\/ A Few Pools change/);
  assert.throws(() => s.transform('tools/x/src/y.js', "export { utils } from 'koilib';\n", SHA), /can't rewrite/);
});

test('the look-alike token check is in kt/ (the AB-063 safety gap)', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'kt/tools/token-list/src/same-names.js')));
  assert.match(fs.readFileSync(path.join(ROOT, 'kt/tools/token-list/src/token-list.js'), 'utf8'), /sameNameCheck/);
});

test('the merge gate checks kt/ against a fresh Koinos Tools clone at kt/SOURCE, with main\'s kt-sync.mjs', () => {
  const g = fs.readFileSync(path.join(ROOT, 'scripts/pr-check.mjs'), 'utf8');
  assert.match(g, /KT_REPO = 'https:\/\/github\.com\/bawcejawn\/Koinos-Tools\.git'/, 'Koinos Tools is back on GitHub; the GitLab copy is frozen');
  assert.match(g, /\['-C', kt, 'merge-base', '--is-ancestor', sha, 'origin\/main'\]/, 'a fork-only commit is refused');
  assert.match(g, /\[join\(main, 'scripts', 'kt-sync\.mjs'\), '--check', kt, '--repo', pr\]/, 'main\'s copy judges the pull request');
});

test('--check reports a changed file, a missing file and a file nobody listed (no network needed)', async () => {
  const s = await imp();
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-sync-'));
  fs.mkdirSync(path.join(dir, 'tools', 'a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tools', 'a', 'same.js'), 'same\r\n'); // CRLF on a Windows checkout is fine
  fs.writeFileSync(path.join(dir, 'tools', 'a', 'edited.js'), 'edited by hand\n');
  fs.writeFileSync(path.join(dir, 'tools', 'a', 'extra.js'), 'nobody listed me\n');
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'ours\n');
  const want = { 'tools/a/same.js': 'same\n', 'tools/a/edited.js': 'from Koinos Tools\n', 'tools/a/gone.js': 'x\n' };
  const p = s.differences(want, dir, SHA);
  assert.deepStrictEqual(p.map((x) => x.split(': ')[0]).sort(), ['differs from Koinos Tools ' + SHA.slice(0, 7) + ' + the listed changes', 'missing', 'not from Koinos Tools and not listed as our own'].sort());
  assert.ok(p.some((x) => x.endsWith('kt/tools/a/edited.js')) && p.some((x) => x.endsWith('kt/tools/a/gone.js')) && p.some((x) => x.endsWith('kt/tools/a/extra.js')));
  assert.deepStrictEqual(s.differences({ 'tools/a/same.js': 'same\n', 'tools/a/edited.js': 'edited by hand\n', 'tools/a/extra.js': 'nobody listed me\n' }, dir, SHA), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a change whose text Koinos Tools now has twice is refused, and an import above tools/ is refused', async () => {
  const s = await imp();
  const [file, changes] = Object.entries(s.CHANGES).find(([, c]) => typeof c[0].find === 'string');
  const twice = `${changes[0].find}\n${changes[0].find}\n`;
  assert.throws(() => s.transform(file, twice, SHA), /found 2 times/);
  assert.throws(() => s.transform('tools/x/src/y.js', "export {\n  utils,\n} from 'koilib';\n", SHA), /can't rewrite/);
});

test('--check --repo <dir> judges <dir>/kt with this copy of the script; --repo needs a path', () => {
  const os = require('os');
  const { spawnSync, execFileSync } = require('child_process');
  const kt = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-src-'));
  const g = (...a) => execFileSync('git', ['-C', kt, ...a], { encoding: 'utf8' }).trim();
  g('init', '-q'); fs.mkdirSync(path.join(kt, 'tools')); fs.writeFileSync(path.join(kt, 'tools', 'x.js'), 'x\n');
  g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  const sha = g('rev-parse', 'HEAD');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-repo-'));
  fs.mkdirSync(path.join(repo, 'kt')); fs.writeFileSync(path.join(repo, 'kt', 'SOURCE'), sha + '\n');
  const script = path.join(ROOT, 'scripts', 'kt-sync.mjs');
  const r = spawnSync(process.execPath, [script, '--check', kt, '--repo', repo], { encoding: 'utf8' });
  assert.doesNotMatch(r.stderr, /kt\/SOURCE says/, 'it read <dir>/kt/SOURCE, not this repo\'s');
  assert.notStrictEqual(r.status, 0, 'and judged <dir>/kt (which lacks the copied files)');
  const n = spawnSync(process.execPath, [script, '--check', kt, '--repo'], { encoding: 'utf8' });
  assert.match(n.stderr, /--repo needs the path/);
});
