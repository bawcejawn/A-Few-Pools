// Every page that loads the same script or stylesheet must ask for the same ?v= stamp. A page with an older stamp
// can keep serving visitors an old cached copy of that file (this happened to terms.html, the KOIN price script
// and the token list before the 2026-12 audit). How to bump: NOTES.md "Facts", the ?v= line.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PAGES = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
const REF = /(?:src|href)="((?:js|css)\/[A-Za-z0-9_-]+\.(?:js|css))\?v=([^"]*)"/g;

function stamps() {
  const seen = {}; // file -> { stamp: [pages] }
  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    for (const [, file, v] of html.matchAll(REF)) ((seen[file] ||= {})[v] ||= []).push(page);
  }
  return seen;
}

test('each script and stylesheet has one ?v= stamp on every page', () => {
  const mixed = Object.entries(stamps()).filter(([, by]) => Object.keys(by).length > 1)
    .map(([file, by]) => `${file}: ` + Object.entries(by).map(([v, pages]) => `${v} on ${pages.join(', ')}`).join(' | '));
  assert.deepEqual(mixed, [], 'bump the older pages to the newest stamp');
});

test('?v= stamps are UTC timestamps (YYYYMMDDHHMM)', () => {
  const bad = [];
  for (const [file, by] of Object.entries(stamps())) for (const v of Object.keys(by)) if (!/^20\d{10}$/.test(v)) bad.push(`${file}?v=${v}`);
  assert.deepEqual(bad, []);
});

test('the check sees the pages', () => {
  assert.ok(PAGES.includes('index.html') && PAGES.includes('terms.html'));
  assert.ok(Object.keys(stamps()).length > 10);
});
