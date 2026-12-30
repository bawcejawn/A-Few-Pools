// GitHub workflows: every Action pinned to a full commit, no write access by default,
// and the scheduled jobs attach their write token only in the step that pushes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', '..', '.github', 'workflows');
// GitHub Actions are OFF and no workflow file is kept (tests/site/no-host-ci.test.js); these rules stay for any that comes back
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.yml')) : [];

// always runs, so this file reports a test even while no workflow is kept (the merge gate refuses a file that runs none)
test('every workflow file in .github/workflows is one of the files checked below', () => {
  const all = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  assert.deepEqual(all.filter(f => !files.includes(f)), [], 'a workflow file these rules would skip');
});

for (const f of files) {
  const s = fs.readFileSync(path.join(dir, f), 'utf8');
  test(`${f}: every Action is pinned to a commit`, () => {
    for (const m of s.matchAll(/uses:\s*([^\s#]+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, `${f}: ${m[1]} is not pinned`);
  });
  test(`${f}: no write access at the top level`, () => {
    const top = (s.match(/\npermissions:([^\n]*(?:\n  [^\n]*)*)/) || [])[1] || '';
    assert.ok(!/write/.test(top), `${f}: workflow-level permissions grant write`);
  });
  test(`${f}: checkouts don't leave the token on disk`, () => {
    const n = (s.match(/uses: actions\/checkout@/g) || []).length;
    const off = (s.match(/persist-credentials: false/g) || []).length;
    assert.equal(off, n, `${f}: a checkout keeps its token`);
  });
  test(`${f}: data branches are read without the token`, () => {
    assert.ok(!/git clone[^\n]*x-access-token/.test(s), `${f}: clones a data branch with the write token`);
  });
}
