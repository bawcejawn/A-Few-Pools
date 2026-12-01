// KOIN Vault connection: only the official host, the pairing link is checked, the 6-step limit is enforced before
// anything is sent, secrets never go to localStorage, and the QR library is pinned.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const pools = fs.readFileSync(path.join(ROOT, 'js', 'pools.js'), 'utf8');
const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

test('only https://koinvault.app is contacted, and the page policy allows exactly that host', () => {
  assert.match(pools, /const KV = 'https:\/\/koinvault\.app'/);
  assert.match(index, /connect-src 'self' https:\/\/koinvault\.app /);
  assert.ok(!/koinvault\.[a-z]+(?!\.app)/.test(index.replace(/koinvault\.app/g, '')), 'no other KOIN Vault host');
});
test('the pairing link must point at the KOIN Vault origin root', () => {
  assert.match(pools, /link\.origin !== KV \|\| link\.pathname !== '\/'/);
});
test('more than 6 operations are refused before a request is made', () => {
  const i = pools.indexOf('ops.length > KV_MAX_OPS'), j = pools.indexOf("kvApi('request'");
  assert.ok(i > 0 && j > i, 'limit check comes first');
});
test('the session secret lives in sessionStorage only', () => {
  assert.match(pools, /sessionStorage\.setItem\(KV_KEY/);
  assert.ok(!/localStorage\.setItem\([^)]*KV/.test(pools));
});
test('requests send no cookies or referrer', () => {
  assert.match(pools, /credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'/);
});
test('the QR library is pinned', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'vendor', 'SHA256SUMS'), 'utf8'), /vendor\/qrcode-generator-1\.4\.4\.js/);
});
