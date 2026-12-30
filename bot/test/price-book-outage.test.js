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
