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

test('CI checks kt/ against a fresh Koinos Tools clone at kt/SOURCE', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /fetch -q --depth 1 https:\/\/github\.com\/bawcejawn\/Koinos-Tools\.git "\$sha"/);
  assert.match(ci, /node scripts\/kt-sync\.mjs --check "\$RUNNER_TEMP\/kt"/);
});
