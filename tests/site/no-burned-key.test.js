// Audit AB-080 (2026-12-09): a testnet operator key was written into the old notes (docs/notes-archive-2026-11.md).
// It is removed from the current files (git history keeps it, so it is burned: never used anywhere). This keeps any
// "operator key" value out of the notes and docs from now on; it never prints what it finds, only the file and line.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
function mdFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory() && !['node_modules', '.git'].includes(e.name)) out.push(...mdFiles(rel));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(rel);
  }
  return out;
}

test('AB-080: no notes or docs file names a value after "operator key"', () => {
  const files = [...mdFiles('docs'), ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.md'))];
  assert.ok(files.includes(path.join('docs', 'notes-archive-2026-11.md')));
  const hits = [];
  for (const f of files) {
    fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/).forEach((line, i) => {
      // a base58 address or key (25+ characters) or a long hex/base64 value right after "operator key"
      if (/operator key\W{0,4}[1-9A-HJ-NP-Za-km-z0-9+/=_-]{25,}/i.test(line)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(hits, [], 'remove the value (never print it); say it is burned');
  assert.match(fs.readFileSync(path.join(ROOT, 'docs', 'notes-archive-2026-11.md'), 'utf8'), /Testnet operator key: removed 2026-12-09 \(audit AB-080\)/);
});
