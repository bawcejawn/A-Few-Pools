// Trade Koinos order-book watch (js/orderbook-watch.js, Carl 2026-12-05: "worth a better look and monitoring ... we
// want to be sure we are offering our users the actual best prices"). Read only: it says whether any market holds
// orders near the pool price with real money left, on route.html (Best route) and as a GitHub alert in the existing alert run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
require('../../js/orderbook-watch.js');
const W = globalThis.OrderbookWatch;

const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
const ODD = '1LwygBTmBzPWGYM9ZHcohXqtpV6t7BAeSk';

// get_orderbook for market 7 (KOIN/vUSDT) as read from mainnet on 2026-12-05: one ask, 1 KOIN at 1 vUSDT
const LIVE_BOOK_7 = 'EjwIFhAHGAEggMLXLyiAwtcvMIDC1y84gMLXL0IZAMQ4H-3SzVAZi74r4AOXtZZxgQQhqIPTBEiUlbaIhDQ=';
const buf = s => Uint8Array.from(Buffer.from(s, 'base64url'));

// tiny protobuf writer for test data
const vint = n => W.varint(n);
const fv = (f, n) => [...vint(f << 3), ...vint(n)];
const fb = (f, b) => [...vint((f << 3) | 2), ...vint(b.length), ...b];
const unb58 = s => { const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = 0n; for (const c of s) n = n * 58n + BigInt(A.indexOf(c)); const o = []; while (n > 0n) { o.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; o.unshift(0); } return o; };
const market = (id, base, quote, trades = 0) => fb(1, [...fv(1, id), ...fb(2, unb58(base)), ...fb(3, unb58(quote)), ...fv(4, 1), ...fv(7, trades)]);
const order = (side, id, price, left) => [...fv(1, id), ...fv(3, side), ...fv(4, price), ...fv(5, left), ...fv(6, left)];

const REF = {
  [KOIN]: { usd: 0.015, sym: 'KOIN', dec: 8 }, [VUSDT]: { usd: 1, sym: 'vUSDT', dec: 8 },
  [VUSDC]: { usd: 1, sym: 'vUSDC', dec: 8 }, [VHP]: { usd: 0.0145, sym: 'VHP', dec: 8 }, [ODD]: { usd: 1, sym: 'ODD', dec: 6 },
};
const M = [
  { id: 7, base: KOIN, quote: VUSDT, trades: 1 }, { id: 8, base: KOIN, quote: VUSDC },
  { id: 14, base: VHP, quote: KOIN, trades: 5 }, { id: 23, base: ODD, quote: KOIN }, { id: 99, base: '1Unknown', quote: KOIN },
];
const book = (asks = [], bids = []) => ({ asks: asks.map(([p, q], i) => ({ id: String(i), price: BigInt(p), remaining: BigInt(q) })), bids: bids.map(([p, q], i) => ({ id: 'b' + i, price: BigInt(p), remaining: BigInt(q) })) });
const K = 1e8; // raw units per whole token

test('decodes the real mainnet order book and our own encoded markets list', () => {
  const b = W.decodeBook(buf(LIVE_BOOK_7));
  assert.strictEqual(b.bids.length, 0);
  assert.strictEqual(b.asks.length, 1);
  assert.strictEqual(b.asks[0].id, '22');
  assert.strictEqual(b.asks[0].price, 100000000n);
  assert.strictEqual(b.asks[0].remaining, 100000000n);
  const ms = W.decodeMarkets(Uint8Array.from([...market(7, KOIN, VUSDT, 1), ...market(14, VHP, KOIN, 5)]));
  assert.deepStrictEqual(ms.map(m => [m.id, m.base, m.quote, m.trades]), [[7, KOIN, VUSDT, 1], [14, VHP, KOIN, 5]]);
  const both = W.decodeBook(Uint8Array.from([...fb(1, order(0, 3, 1_400_000, 500 * K)), ...fb(2, order(1, 4, 1_600_000, 10 * K))]));
  assert.strictEqual(both.bids[0].price, 1_400_000n);
  assert.strictEqual(both.asks[0].remaining, BigInt(10 * K));
  assert.throws(() => W.fields(Uint8Array.from([0x0a, 0x05, 0x01])), /bad protobuf/, 'a cut-off answer is refused, not half-read');
});

test('the live book on 2026-12-05 is not usable: 1 KOIN offered at 1 vUSDT', () => {
  const a = W.assess([M[0]], { 7: W.decodeBook(buf(LIVE_BOOK_7)) }, REF);
  assert.strictEqual(a.usable, 0);
  assert.strictEqual(a.withOrders, 1);
  assert.ok(a.rows[0].bestAsk.diffPct > 6000);
  assert.ok(!a.rows[0].bestAsk.ok);
});

test('a fair, big enough order is usable; far, tiny, unpriced and odd-decimal ones are not', () => {
  const books = {
    // KOIN/vUSDT: fair 0.015. Ask at 0.0152 (+1.3%) for 5,000 KOIN ($75) = usable. Ask at 0.0151 for 100 KOIN ($1.5) = too small.
    7: book([[1_520_000, 5000 * K], [1_510_000, 100 * K]]),
    // KOIN/vUSDC: bid at 0.0148 (-1.3%) for 4,000 KOIN ($60) = usable; bid at 0.013 (-13%) is too far
    8: book([], [[1_480_000, 4000 * K], [1_300_000, 90000 * K]]),
    // VHP/KOIN: fair 0.9667. Ask at 0.95 for 10,000 VHP is BELOW fair: better for a buyer, so usable
    14: book([[95_000_000, 10000 * K]]),
    23: book([[1, 1e12]]),   // 6-decimal token: price scale unconfirmed, skipped
    99: book([[1, 1e12]]),   // no reference price: skipped
  };
  const a = W.assess(M, books, REF);
  assert.strictEqual(a.markets, 5);
  assert.strictEqual(a.priced, 3);
  assert.strictEqual(a.withOrders, 3);
  assert.strictEqual(a.usable, 3);
  const r = id => a.rows.find(x => x.id === id);
  assert.strictEqual(r(7).bestAsk.price, 0.0151, 'cheapest ask first');
  assert.strictEqual(r(7).bestAsk.ok, false, '$1.50 left is not real size');
  assert.ok(Math.abs(r(7).usableUsd - 75) < 0.01);
  assert.strictEqual(r(8).bestBid.price, 0.0148, 'highest bid first');
  assert.ok(r(8).bestBid.ok);
  assert.ok(r(14).bestAsk.diffPct < 0 && r(14).bestAsk.ok);
  assert.ok(!a.rows.some(x => x.id === 23 || x.id === 99));
});

test('an ask far above or a bid far below the pool price never counts; thresholds can be changed', () => {
  const books = { 7: book([[1_600_000, 1e6 * K]], [[1_400_000, 1e6 * K]]) }; // +6.7% ask, -6.7% bid, $15k each
  assert.strictEqual(W.assess([M[0]], books, REF).usable, 0);
  assert.strictEqual(W.assess([M[0]], books, REF, { fairPct: 7 }).usable, 1);
  assert.strictEqual(W.assess([M[0]], { 7: book([[1_500_000, 1000 * K]]) }, REF, { minUsd: 20 }).usable, 0, '$15 < $20');
});

test('a book that could not be read is counted, not shown as empty-and-fine', () => {
  const a = W.assess([M[0], M[1]], { 7: { bids: [], asks: [], failed: true }, 8: book() }, REF);
  assert.strictEqual(a.failed, 1);
  assert.strictEqual(a.priced, 2);
});

test('reference prices: KOIN median, stablecoins $1, other tokens from their deepest KoinDX KOIN pool', () => {
  const kp = { price: 0.015, ethUsd: 3000, label: 'median of 5 KOIN pools' };
  const pairs = [
    { t0: 'koin', t1: 'vhp', s0: 'KOIN', s1: 'VHP', d0: 8, d1: 8, r0: 100000, r1: 103000, usd: 3000 },
    { t0: 'vhp', t1: 'koin', s0: 'VHP', s1: 'KOIN', d0: 8, d1: 8, r0: 10, r1: 5, usd: 250 }, // shallower: ignored
    { t0: 'koin', t1: '1Tiny', s0: 'KOIN', s1: 'TINY', d0: 8, d1: 8, r0: 100, r1: 100, usd: 3 }, // under MIN_REF_USD
    { t0: 'koin', t1: VUSDT, s0: 'KOIN', s1: 'vUSDT', d0: 8, d1: 8, r0: 1000, r1: 999, usd: 2000 }, // drained pool can't move $1
  ];
  const ref = W.refsFrom(kp, pairs);
  assert.strictEqual(ref[KOIN].usd, 0.015);
  assert.strictEqual(ref[VUSDT].usd, 1);
  assert.strictEqual(ref['1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG'].usd, 3000);
  assert.ok(Math.abs(ref[VHP].usd - 100000 / 103000 * 0.015) < 1e-12);
  assert.strictEqual(ref[VHP].sym, 'VHP');
  assert.strictEqual(ref['1Tiny'], undefined);
  assert.deepStrictEqual(W.refsFrom(null, pairs), {}, 'no KOIN price, no references');
});

test('read only: only the two read entry points, never a send', () => {
  const s = src('js/orderbook-watch.js');
  assert.deepStrictEqual(Object.values(W.EP), [2944069267, 1161772971], 'get_markets and get_orderbook from the contract ABI');
  assert.ok(!/submit_transaction|place_order|cancel_order|signTransaction/.test(s.replace(/^\s*\/\/.*$/gm, '')));
  assert.strictEqual(W.BOOK, '1Bke72aGbpq4brDY3m1UQxRCGBB9GPTJQz');
});

// The This week page moved to Koinos Tools (2026-12-07); the order books are about our swap routes, so they stayed
// here, on the Best route page.
test('route.html shows it; the existing alert run checks it and links there (no new workflow runs)', () => {
  const h = src('route.html'), s = src('js/orderbook-page.js'), a = src('scripts/check-alerts.mjs');
  for (const id of ['obSum', 'obRows', 'orderbooks']) assert.ok(h.includes(`id="${id}"`), id);
  assert.ok(h.indexOf('js/koinprice.js') < h.indexOf('js/orderbook-page.js'));
  assert.ok(h.indexOf('js/orderbook-watch.js') < h.indexOf('js/orderbook-page.js'));
  assert.match(a, /Details: \$\{SITE\}route\.html#orderbooks/);
  assert.match(h, /connect-src [^;]*https:\/\/api\.koinos\.io/);
  assert.match(s, /esc\(r\.pair\)/, 'token symbols from KoinDX go through esc()');
  assert.match(a, /orderbook: checkOrderbook/);
  assert.match(a, /orderbook: 'orderbook-alert'/);
  assert.match(a, /orderbook: \{ fairPct: env\('OB_FAIR_PCT', '2'\), minUsd: env\('OB_MIN_USD', '25'\), minRefUsd: env\('OB_MIN_REF_USD', '1000'\), cooldownH: env\('OB_COOLDOWN_H', '24'\) \}/);
  const wf = src('.github/workflows/vhp-alert.yml');
  assert.match(wf, /cron: '7,17,27,37,47,57 \* \* \* \*'/, 'same schedule as before');
});

test('alert decision: open on usable orders; close only after a complete read (reviewer finding, 2026-12-05)', () => {
  const full = { markets: 31, priced: 6, withOrders: 2, usable: 0, failed: 0 };
  assert.deepStrictEqual(W.alertDecision({ ...full, usable: 1 }), { act: 'open' });
  assert.deepStrictEqual(W.alertDecision({ ...full, usable: 1, failed: 2 }, { pairsOk: false }), { act: 'open' }, 'what was seen was real');
  assert.deepStrictEqual(W.alertDecision(full), { act: 'close' });
  assert.strictEqual(W.alertDecision({ ...full, failed: 1 }).act, 'skip', 'one unread book could hide the usable market');
  assert.strictEqual(W.alertDecision(full, { pairsOk: false }).act, 'skip', 'KoinDX down: VHP and other markets drop out unseen');
  assert.strictEqual(W.alertDecision({ ...full, markets: 0, priced: 0 }).act, 'skip', 'a node that answered {} is not "no orders"');
});

test('KoinDX symbols are cleaned, decimals must be given, and the alert can ask for deeper reference pools', () => {
  const kp = { price: 0.015 };
  const p = (t1, s1, d1, usd) => ({ t0: 'koin', t1, s0: 'KOIN', s1, d0: 8, d1, r0: 1000, r1: 1000, usd });
  const ref = W.refsFrom(kp, [p('1Evil', '@carl[x](y)', 8, 500), p('1NoDec', 'NODEC', undefined, 5000), p('1Mid', 'MID', 8, 500)]);
  assert.strictEqual(ref['1Evil'].sym, 'carlxy', 'no @mentions or links in alert text');
  assert.strictEqual(ref['1NoDec'], undefined, 'no decimals from KoinDX = no price, never a guessed 8');
  assert.ok(ref['1Mid']);
  assert.strictEqual(W.refsFrom(kp, [p('1Mid', 'MID', 8, 500)], { minRefUsd: 1000 })['1Mid'], undefined);
  const a = src('scripts/check-alerts.mjs');
  assert.match(a, /alertDecision\(a, \{ pairsOk \}\)/);
  assert.match(a, /d0: p\.dd0, d1: p\.dd1/, 'the alert passes KoinDX decimals as given');
});
