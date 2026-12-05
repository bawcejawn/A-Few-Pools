// Holders page: "paste any token address" reads any Koinos token's holders live from the chain (read-only),
// and marks a token that isn't in A Few Pools as unvetted (with a copycat warning when its name copies a real one).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const L = require('../../js/holders-live.js');
const S = require('../../js/token-safety.js');

const TOKEN = '1BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ';
const A = '1AWBxUwhFsVGJWyJ1c8u2Y4aV3fWj3cX9Z', B = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';

test('addresses: only Koinos base58 addresses are accepted', () => {
  assert.ok(L.isAddress(TOKEN));
  for (const bad of ['', '0x1234', 'KOIN', TOKEN + 'x'.repeat(10), '2BRmrUgtSQVUggoeE9weG4f7nidyydnYfQ', '1BRmrUgtSQVUggoeE9weG4f7nidyydnYf0', null, undefined, 42])
    assert.ok(!L.isAddress(bad), `accepted ${bad}`);
});

test("a token's own symbol is cleaned before it is shown", () => {
  assert.strictEqual(L.cleanSymbol('<img src=x onerror=alert(1)>'), 'img src=x onerro');
  assert.strictEqual(L.cleanSymbol('  UP\u0000 '), 'UP');
  assert.strictEqual(L.cleanSymbol(''), '?');
  assert.ok(L.cleanSymbol('A'.repeat(100)).length <= 16);
});

test('history pages: newest first, cover [lo, hi) exactly once, at most 500 each', () => {
  const p = L.pageStarts(1201, 0);
  assert.deepStrictEqual(p, [{ seq: 1200, limit: 500 }, { seq: 700, limit: 500 }, { seq: 200, limit: 201 }]);
  const covered = p.flatMap(x => Array.from({ length: x.limit }, (_, i) => x.seq - i)).sort((a, b) => a - b);
  assert.deepStrictEqual(covered, Array.from({ length: 1201 }, (_, i) => i));
  assert.deepStrictEqual(L.pageStarts(0, 0), []);
  // a later batch continues where the last one stopped
  const lo = 1201 - L.STEP < 0 ? 0 : 1201 - L.STEP;
  assert.strictEqual(L.pageStarts(1201, lo).at(-1).seq - L.pageStarts(1201, lo).at(-1).limit + 1, lo);
});

test("accounts come only from the token's own events, never the token itself", () => {
  const vals = [
    { trx: { receipt: { events: [{ source: TOKEN, impacted: [A, TOKEN] }, { source: 'otherContract', impacted: [B] }] } } },
    { block: { receipt: { events: [{ source: TOKEN, impacted: [B, 'not-an-address'] }] } } },
    {}, null,
  ];
  assert.deepStrictEqual([...L.touched(vals, TOKEN)].sort(), [A, B].sort());
});

test('live data has the same shape as the published lists, sorted, zero balances left out', () => {
  const d = L.build({ token: TOKEN, symbol: 'ABC', decimals: 8, supply: 1000n, balances: { [A]: '5', [B]: '700', x: '0' }, read: 400, total: 1000 });
  assert.deepStrictEqual(d.holders, [{ a: B, b: '700' }, { a: A, b: '5' }]);
  assert.strictEqual(d.holderCount, 2);
  assert.strictEqual(d.heldTotal, '705');
  assert.strictEqual(d.complete, false);
  assert.strictEqual(d.source, 'live');
  assert.strictEqual(L.build({ token: TOKEN, symbol: 'ABC', decimals: 8, supply: 0, balances: {}, read: 10, total: 10 }).complete, true);
});

test('copycat names of official tokens are caught (same rules as the swap box)', () => {
  const trusted = [{ sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }, { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' }];
  assert.strictEqual(L.copies('K0IN', TOKEN, trusted, S.look).sym, 'KOIN');
  assert.strictEqual(L.copies('v-usdt', TOKEN, trusted, S.look).sym, 'vUSDT');
  assert.strictEqual(L.copies('MEME', TOKEN, trusted, S.look), null);
  assert.strictEqual(L.copies('KOIN', '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', trusted, S.look), null, 'the real token is not its own copy');
});

test('holders page: lookup box, unvetted warning, scripts and read-only chain access', () => {
  const html = src('holders.html'), js = src('js/holders.js');
  assert.match(html, /id="addr"[^>]*placeholder="Or paste any Koinos token address…"/);
  assert.match(html, /id="addrGo"/);
  assert.match(html, /id="unvetted"[^>]*hidden/);
  for (const f of ['token-safety', 'holders-live']) assert.ok(html.indexOf(`js/${f}.js?v=`) > 0 && html.indexOf(`js/${f}.js?v=`) < html.indexOf('js/holders.js?v='), `${f}.js must load before holders.js`);
  // the page's chain access stays limited to the two public Koinos nodes it already used (no new hosts)
  assert.match(html, /connect-src 'self' https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com https:\/\/api\.koindx\.com https:\/\/raw\.githubusercontent\.com;/);
  assert.match(js, /Unvetted token\./);
  // read-only: no signing, no wallet, no transactions
  assert.ok(!/\.sign\(|signTransaction|sendTransaction|Signer|kondor|walletconnect/i.test(js + src('js/holders-live.js')), 'holders scripts must stay read-only');
  // a looked-up symbol is escaped before it reaches innerHTML
  assert.match(js, /\$\{esc\(EXTRA\.symbol\)\} · unvetted/);
});
