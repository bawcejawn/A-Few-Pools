// 2026-12-30: with KoinDX's pool list down (502 for hours), the price book read was tried again, with its retries,
// for every other-token loop priced in a pass (about 7 s each), so Carl's bot sat silent for 10+ minutes after its
// start. A failed read now waits a minute before it is tried again, the last good book is used meanwhile, and every
// read of KoinDX's servers has a deadline.
const test = require('node:test');
const assert = require('node:assert');
const { priceBook, resetPriceCache, fetchListed, resetListedCache } = require('../src/bot');

test('a failed price read is not tried again for a minute: the next calls fail at once', async () => {
  resetPriceCache();
  let calls = 0;
  const down = async () => { calls++; throw new Error('502 https://api.koindx.com/v2/pairs?pageSize=100&page=1'); };
  await assert.rejects(() => priceBook(null, down), /502/);
  const t = Date.now();
  for (let i = 0; i < 50; i++) await assert.rejects(() => priceBook(null, down), /502/);
  assert.strictEqual(calls, 1, 'KoinDX asked once, not once per loop');
  assert.ok(Date.now() - t < 1000);
  resetPriceCache();
});

test('KoinDX down after a good read: the last good book is used', async () => {
  resetPriceCache();
  const pairs = [{ id: 'P', t0: 'koin', t1: '1Atokenaaaaaaaaaaaaaaaaaaaaaaaaaa', r0: 1000, r1: 2000, usd: 100, k0: 8, k1: 8 }];
  const good = await priceBook(null, async () => pairs);
  assert.ok(good.size > 0);
  // the 10-minute cache ran out and KoinDX is down now
  const { Bot } = require('../src/bot'); void Bot;
  const realNow = Date.now; Date.now = () => realNow() + 11 * 60e3;
  try {
    let calls = 0;
    const down = async () => { calls++; throw new Error('502 https://api.koindx.com/v2/pairs'); };
    assert.strictEqual(await priceBook(null, down), good);
    assert.strictEqual(await priceBook(null, down), good);
    assert.strictEqual(calls, 1);
  } finally { Date.now = realNow; resetPriceCache(); }
});

test('every read of KoinDX\'s servers has a deadline', async () => {
  const orig = global.fetch; const seen = [];
  global.fetch = async (url, opts) => { seen.push(opts && opts.signal); return { ok: true, json: async () => ({ tokens: [{ address: '1Atokenaaaaaaaaaaaaaaaaaaaaaaaaaa' }] }) }; };
  try { resetListedCache(); await fetchListed(); } finally { global.fetch = orig; resetListedCache(); }
  assert.ok(seen.length >= 1 && seen.every(s => s && typeof s.aborted === 'boolean'), 'an AbortSignal on every request');
});

test('KoinDX never read since the start: prices come from the pools on chain (KOIN/stablecoin and KOIN pools)', async () => {
  resetPriceCache();
  const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', A = '1Atokenaaaaaaaaaaaaaaaaaaaaaaaaaa';
  // KOIN at $0.002 (10,000 vUSDT for 5,000,000 KOIN), A at 2 KOIN
  const chainPools = [
    { id: 'S', t0: 'koin', t1: VUSDT, r0: 5000000, r1: 10000, usd: 0, k0: 8, k1: 8 },
    { id: 'P', t0: 'koin', t1: A, r0: 200000, r1: 100000, usd: 0, k0: 8, k1: 8 },
  ];
  let calls = 0;
  const down = async () => { calls++; throw new Error('502 https://api.koindx.com/v2/pairs'); };
  const book = await priceBook(null, down, chainPools);
  const { ADDR } = require('../src/chain');
  assert.ok(Math.abs(book.get(ADDR.KOIN) - 0.002) < 1e-9, 'KOIN from its stablecoin pool');
  assert.ok(Math.abs(book.get(A) / book.get(ADDR.KOIN) - 2) < 1e-9, 'A from its KOIN pool');
  await priceBook(null, down, chainPools); await priceBook(null, down, chainPools);
  assert.strictEqual(calls, 1);
  // no stablecoin pool on chain: no KOIN dollar price, so no book (callers fail closed)
  resetPriceCache();
  await assert.rejects(() => priceBook(null, down, [chainPools[1]]), /502/);
  resetPriceCache();
});

test('with a last good book, KoinDX is read behind it: the caller never waits', async () => {
  resetPriceCache();
  const pairs = [{ id: 'P', t0: 'koin', t1: '1Atokenaaaaaaaaaaaaaaaaaaaaaaaaaa', r0: 1000, r1: 2000, usd: 100, k0: 8, k1: 8 }];
  const good = await priceBook(null, async () => pairs);
  const realNow = Date.now; Date.now = () => realNow() + 11 * 60e3;
  try {
    let calls = 0;
    const hang = () => { calls++; return new Promise(() => {}); }; // a server that never answers
    const t = realNow();
    assert.strictEqual(await priceBook(null, hang), good);
    assert.strictEqual(await priceBook(null, hang), good);
    assert.ok(realNow() - t < 500, 'answered at once');
    assert.strictEqual(calls, 1, 'one read at a time');
  } finally { Date.now = realNow; resetPriceCache(); }
});
