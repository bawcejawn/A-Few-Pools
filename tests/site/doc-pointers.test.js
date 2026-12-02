// L-001 (approved by Carl): cite a fact by its NOTES.md section, never by a dated log line.
// Archiving the old NOTES.md log broke two such pointers (CLAUDE.md and kit-watch.yml); this keeps them from coming back.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

// Files that steer Claude or run on GitHub. LESSONS.md and the archive itself may quote old pointers as history.
const files = ['CLAUDE.md', 'NOTES.md', 'STATUS.md', 'TASKS.md', 'README.md',
  ...fs.readdirSync(path.join(ROOT, '.github', 'workflows')).map(f => path.join('.github', 'workflows', f)),
  ...fs.readdirSync(path.join(ROOT, 'scripts')).map(f => path.join('scripts', f)),
  ...(fs.existsSync(path.join(ROOT, '.claude', 'commands')) ? fs.readdirSync(path.join(ROOT, '.claude', 'commands')).map(f => path.join('.claude', 'commands', f)) : []),
].filter(f => fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).isFile());

for (const f of files) {
  test(`${f}: no pointer to a dated NOTES.md or PROGRESS.md entry`, () => {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/);
    const bad = lines.map((l, i) => [l, i + 1]).filter(([l]) => /(NOTES|PROGRESS)\.md[^.\n]{0,12}\b20\d\d-\d\d-\d\d\b/.test(l) || /\b20\d\d-\d\d-\d\d\b[^.\n]{0,20}(NOTES|PROGRESS)\.md/.test(l));
    assert.deepEqual(bad.map(([, n]) => `${f}:${n}`), []);
  });
}

test('the NOTES.md "Facts" section really holds the facts those files point to', () => {
  const notes = fs.readFileSync(path.join(ROOT, 'NOTES.md'), 'utf8');
  const facts = (notes.split(/^## Facts\b.*$/m)[1] || '').split(/^## /m)[0];
  assert.match(facts, /\?v=/, 'the ?v= stamp fact (CLAUDE.md loop step 4)');
  assert.match(facts, /scheduled workflows run late/i, 'the late-schedule fact (kit-watch.yml)');
});
