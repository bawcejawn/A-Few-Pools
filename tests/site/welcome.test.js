// #24 first-visit steps: hidden until welcome.js decides, the "try" link pre-fills only official tokens,
// and the Kondor link points to its official source page (look-alike store listings exist).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = src('index.html');
const block = html.slice(html.indexOf('<section class="sec welcome"'), html.indexOf('<section class="sec" id="list">'));

test('steps start hidden and load before app.js', () => {
  assert.match(block, /id="welcome" hidden/);
  assert.ok(html.indexOf('js/welcome.js') > 0 && html.indexOf('js/welcome.js') < html.indexOf('js/app.js'));
});

test('the try link pre-fills official tokens only', () => {
  const w = {}; vm.runInNewContext(src('js/official-tokens.js'), { window: w });
  const href = block.match(/id="welTry" href="([^"]+)"/)[1].replace(/&amp;/g, '&');
  const q = new URLSearchParams(href.split('?')[1]);
  assert.ok(w.OFFICIAL_TOKENS.isOfficial('koinos', q.get('from')));
  assert.ok(w.OFFICIAL_TOKENS.isOfficial('koinos', q.get('to')));
  assert.ok(+q.get('amount') > 0 && +q.get('amount') <= 10, 'a small amount');
});

test('Kondor link goes to its official source page, not a store listing', () => {
  const links = [...block.matchAll(/href="(https:[^"]+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(links, ['https://github.com/joticajulian/kondor']);
});

test('hidden for returning visitors and swap links', () => {
  const s = src('js/welcome.js');
  assert.match(s, /get\(\) === '1' \|\| q\.get\('from'\) \|\| q\.get\('to'\)\) return;/);
  assert.match(s, /catch \(e\) \{ return '1'; \}/, 'no storage: stay hidden');
});

test('the starter swap buys KOIN, and the steps have a clear X that keeps them hidden', () => {
  const href = block.match(/id="welTry" href="([^"]+)"/)[1].replace(/&amp;/g, '&');
  const q = new URLSearchParams(href.split('?')[1]);
  assert.strictEqual(q.get('to'), '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', 'swaps INTO KOIN');
  assert.match(block, /id="welTry"[^>]*>Swap 10 vUSDT to KOIN</);
  assert.match(block, /<button type="button" class="welX" id="welX" aria-label="Close these steps" title="Close">&times;<\/button>/);
  assert.match(src('js/welcome.js'), /getElementById\('welX'\)\.addEventListener\('click', \(\) => \{ done\(\); box\.hidden = true; \}\)/);
});
