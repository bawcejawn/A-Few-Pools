// Carl (2026-12-04): the VHP row on the token lists (Tokens page and the app) says only what VHP is,
// with no line about a KOIN/VHP seed pool.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'official-tokens.js'), 'utf8');

test('VHP note has no seed pool sentence', () => {
  const line = src.split('\n').find(l => /sym: 'VHP'/.test(l));
  assert.ok(line, 'official-tokens.js lists VHP');
  assert.match(line, /note: 'Made by burning KOIN; used to produce blocks\.'/);
  assert.doesNotMatch(line, /seed pool/i);
});
