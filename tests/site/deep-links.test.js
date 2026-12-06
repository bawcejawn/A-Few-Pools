'use strict';
// Links from other sites and the Koinos Tools picture book (docs/book-links.md): liquidity.html?pool=…&action=…,
// and ?in=/?out= on the swap box links. A link may only pick a pool already in the list and never sends anything.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
function load(files) {
  const ctx = { console, URL, URLSearchParams, setTimeout, clearTimeout };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(src(f), ctx, { filename: f });
  return ctx;
}
const D = load(['js/deep-links.js']).AFPDeepLinks;
const E = load(['js/official-tokens.js', 'js/embed.js']).AFPEmbed;
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const OPTS = ['KOIN/vUSDT', 'KOIN/UP', 'BUN/FLOUR'];

test('pool links: symbols or addresses, either order, "/" or "-"', () => {
  assert.deepEqual({ ...D.parse('?pool=BUN/FLOUR&action=add&amount=5') }, { a: 'BUN', b: 'FLOUR', action: 'add', amount: '5' });
  assert.equal(D.match(D.parse('?pool=FLOUR-BUN'), OPTS), 'BUN/FLOUR');
  assert.equal(D.match(D.parse('?pool=bun/flour'), OPTS), 'BUN/FLOUR');
  assert.equal(D.match(D.parse(`?pool=${UP}/${KOIN}`), OPTS, [{ sym: 'KOIN', id: KOIN }, { sym: 'UP', id: UP }]), 'KOIN/UP');
});

test('pool links never pick a pool that is not in the list, and never a strange amount', () => {
  assert.equal(D.match(D.parse('?pool=KOIN/FAKE'), OPTS), null);
  assert.equal(D.match(D.parse(`?pool=${UP}/1BeCbvn7ggmLyZpNXUQzCJAjTH3HYRiLKy`), OPTS, [{ sym: 'UP', id: UP }]), null); // unknown address
  assert.equal(D.parse('?pool=KOIN/KOIN'), null);
  assert.equal(D.parse('?pool=<script>/x'), null);
  assert.equal(D.parse('?pool=A/B/C'), null);
  assert.equal(D.parse('?action=add'), null);
  assert.equal(D.parse('?pool=BUN/FLOUR&amount=-1').amount, '');
  assert.equal(D.parse('?pool=BUN/FLOUR&amount=1e9').amount, '');
  assert.equal(D.parse('?pool=BUN/FLOUR&action=remove&amount=5').amount, '', 'remove takes no amount');
  assert.equal(D.parse('?pool=BUN/FLOUR&action=steal').action, 'add');
});

test('the pool script only fills the form; it sends nothing and never names a contract or wallet', () => {
  const s = src('js/deep-links.js');
  for (const bad of ['send(', 'signer', 'Contract(', 'kondor', 'fetch(', 'localStorage']) assert.ok(!s.includes(bad), bad);
  assert.match(src('index.html'), /<script src="js\/deep-links\.js\?v=\d+"><\/script>/);
});

test('liquidity.html forwards only pool, action, amount and ref to the liquidity box', () => {
  assert.match(src('liquidity.html'), /<script src="js\/to-liquidity\.js"><\/script>/);
  let to = null;
  const ctx = { URLSearchParams, location: { search: '?pool=BUN/FLOUR&action=add&amount=5&ref=book&contract=1Evil&from=x', replace: u => { to = u; } } };
  vm.createContext(ctx); vm.runInContext(src('js/to-liquidity.js'), ctx);
  assert.equal(to, './?pool=BUN/FLOUR&action=add&amount=5&ref=book#liquidity');
});

test('swap links: ?in= and ?out= work like ?from= and ?to=, official tokens only', () => {
  const p = E.parse('?in=UP&out=KOIN&amount=5');
  assert.equal(p.from.sym, 'UP'); assert.equal(p.to.sym, 'KOIN'); assert.equal(p.amount, '5');
  assert.equal(E.parse(`?in=${UP}&out=vUSDT`).from.sym, 'UP');
  assert.equal(E.parse('?in=BUNFAKE&out=UP').from.sym, 'KOIN', 'unofficial token falls back to the default');
  assert.equal(E.parse('?from=vETH&in=UP').from.sym, 'vETH', '?from= wins');
});
