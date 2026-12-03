// #34 "This week on Koinos": weekly volume/trades from the daily KoinDX snapshots; read-only page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const M = require('../../js/market-note.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const D = 864e5, T0 = Date.parse('2026-12-01T12:00:00Z');
const snap = (days, pairs) => ({ at: new Date(T0 + days * D).toISOString(), pairs });

test('picks the snapshot nearest 7 days back and subtracts', () => {
  const hist = [
    snap(0, [{ id: 'A', vol: 100, tx: 10, usd: 50 }, { id: 'B', vol: 5, tx: 1, usd: 9 }]),
    snap(1, [{ id: 'A', vol: 150, tx: 15, usd: 50 }, { id: 'B', vol: 5, tx: 1, usd: 9 }]),
    snap(8, [{ id: 'A', vol: 400, tx: 40, usd: 60 }, { id: 'B', vol: 25, tx: 3, usd: 9 }, { id: 'C', vol: 999, tx: 9, usd: 1 }]),
  ];
  const w = M.weekly(hist, { A: { s0: 'KOIN', s1: 'vUSDT', t0: 'koin', t1: 'x' } }, T0 + 8 * D);
  assert.strictEqual(w.from, hist[1].at, 'day 1 is nearest to 7 days before day 8');
  assert.strictEqual(w.rows[0].name, 'KOIN/vUSDT');
  assert.strictEqual(w.rows[0].vol, 250); assert.strictEqual(w.rows[0].tx, 25);
  assert.strictEqual(w.rows[1].vol, 20);
  assert.ok(!w.rows.some(r => r.id === 'C'), 'a pair missing from the older snapshot is skipped, not counted from zero');
  assert.strictEqual(w.vol, 270); assert.strictEqual(w.tx, 27);
  assert.strictEqual(w.stale, false);
});

test('not enough data, unsorted input, stale data, counters that went backwards', () => {
  assert.strictEqual(M.weekly([snap(0, [])], {}, T0), null);
  assert.strictEqual(M.weekly(null, {}, T0), null);
  const w = M.weekly([snap(5, [{ id: 'A', vol: 10, tx: 1 }]), snap(0, [{ id: 'A', vol: 20, tx: 3 }])], {}, T0 + 10 * D);
  assert.strictEqual(w.rows.length, 0, 'a counter reset never shows as negative volume');
  assert.strictEqual(w.stale, true);
});

test('page: escaped, official-only swap links, loads the helper first, only the data hosts it needs', () => {
  const s = src('js/market-note.js'), h = src('market.html');
  assert.match(s, /esc\(r\.name\)/);
  assert.match(s, /O\.isOfficial\('koinos', a\) \|\| !O\.isOfficial\('koinos', b\)/);
  assert.ok(h.indexOf('js/official-tokens.js') < h.indexOf('js/market-note.js'));
  assert.match(h, /connect-src 'self' https:\/\/raw\.githubusercontent\.com https:\/\/api\.koindx\.com;/);
  assert.ok(!/<script src="https?:/.test(h), 'no outside scripts');
  assert.match(src('js/site-nav.js'), /\['market\.html', 'This week'\]/, 'in the menu');
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/market.html'));
});
