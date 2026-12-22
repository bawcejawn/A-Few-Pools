// AB-069: a loop from one stablecoin to the other is sent only while the two are inside the 1:1 band ON CHAIN now
// (each one's KOIN price from its deepest KoinDX KOIN pool, reserves read from the chain at signing time).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
// these tests are about the peg protector's band, so it is ON (the default since AB-069; no switch file needed)
const { Bot } = require('../src/bot');

const E8 = 100000000n;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const pairs = [
  { id: 'PT', t0: VUSDT, t1: 'koin', r0: 1000, r1: 20000, usd: 2000, d0: 8, d1: 8 },
  { id: 'PTsmall', t0: VUSDT, t1: 'koin', r0: 1, r1: 1, usd: 5, d0: 8, d1: 8 },
  { id: 'PC', t0: 'koin', t1: VUSDC, r0: 20000, r1: 1000, usd: 2000, d0: 8, d1: 3 }, // API decimals are never used
];
function mk(res, fail = false) {
  const reads = [];
  const chain = {
    async reserves(id) { reads.push(id); if (fail) throw new Error('node down'); return { ...res[id] }; },
    async token0(id) { return { PT: VUSDT, PTsmall: VUSDT, PC: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }[id]; },
    async token1(id) { return { PT: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', PTsmall: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', PC: VUSDC }[id]; },
    // AB-103/134: what each pair really holds of each token (exactly its reserves)
    async balance(token, owner) { const zero = await chain.token0(owner); return res[owner][(token === 'koin' ? '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' : token) === zero ? 'a' : 'b']; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peg-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, pegBandPct: 10 } },
  { chain, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } } });
  bot.scan = { koindx: pairs };
  bot.verified = async () => true;
  return { bot, reads };
}
const cross = { l: { start: VUSDT, end: VUSDC, edges: [{ p: { id: 'PT' }, to: 'koin' }, { p: { id: 'PC' }, to: VUSDC }] }, hops: [{ pool: 'PT' }, { pool: 'PC' }], reals: [],
  plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } };
// PC is KOIN-first on chain (token0 = KOIN)
const at = koinPerUsdc => ({ PT: { a: 1000n * E8, b: 20000n * E8 }, PC: { a: BigInt(Math.round(koinPerUsdc * 1000)) * E8, b: 1000n * E8 } });

test('inside the band on chain (5% apart): the loop goes; the deepest pool of each coin was read', async () => {
  const { bot, reads } = mk(at(19));
  assert.ok(await bot.loopReady(cross, () => true, bot.cfg.loops));
  assert.deepStrictEqual(reads.sort(), ['PC', 'PT'], 'not the tiny pool');
});

test('30% apart on chain: not sent, whatever the API said', async () => {
  const { bot } = mk(at(14));
  assert.strictEqual(await bot.loopReady(cross, () => true, bot.cfg.loops), null);
});

test('a reserves read that fails, an empty pool, or a coin with no KOIN pool: not sent', async () => {
  assert.strictEqual(await mk(at(20), true).bot.loopReady(cross, () => true, { keepProfitPct: 50, pegBandPct: 10 }), null);
  assert.strictEqual(await mk({ PT: { a: 0n, b: 1n }, PC: at(20).PC }).bot.loopReady(cross, () => true, { keepProfitPct: 50, pegBandPct: 10 }), null);
  const { bot } = mk(at(20));
  bot.scan.koindx = pairs.filter(p => p.id !== 'PC');
  assert.strictEqual(await bot.loopReady(cross, () => true, { keepProfitPct: 50, pegBandPct: 10 }), null);
});

test('a loop that ends where it starts needs no peg read', async () => {
  const { bot, reads } = mk(at(14));
  const same = { ...cross, l: { ...cross.l, end: VUSDT } };
  assert.ok(await bot.loopReady(same, () => true, bot.cfg.loops));
  assert.deepStrictEqual(reads, []);
});

test('a refusal takes the pair out of this scan\'s 1:1 groups (other loops are not stalled by the same best loop)', async () => {
  const { bot } = mk(at(14));
  bot.scan.peg = new Map([[VUSDT, 0], [VUSDC, 0]]);
  assert.strictEqual(await bot.loopReady(cross, () => true, bot.cfg.loops), null);
  assert.strictEqual(bot.scan.peg.size, 0);
  assert.strictEqual(Bot.pegHolds(bot.scan.peg, cross.l), false, 'cross loops are filtered until the next scan');
});

test('a pool whose token0 on chain is neither the coin nor KOIN is not used for a price', async () => {
  const { bot } = mk(at(20));
  bot.chain.token0 = async () => '1Somethingelsexxxxxxxxxxxxxxxxxxx';
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), null);
});

test('AB-103: both sides are checked: a KOIN-first pair that does not really hold the coin (a look-alike) gives no price', async () => {
  const { bot } = mk(at(20));
  const real = bot.chain.balance;
  assert.ok((await bot.pegOnChain(VUSDT, VUSDC)) !== null, 'with its real balances it is a price');
  bot.chain.balance = async (token, owner) => (owner === 'PC' && token === VUSDC ? 0n : real(token, owner));
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), null);
  bot.chain.balance = async (token, owner) => (owner === 'PT' && token === 'koin' ? 1n : real(token, owner));
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), null, 'the KOIN side too');
  bot.chain.balance = async () => { throw new Error('node down'); };
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), null, 'unreadable: no price');
});

// AB-134 (audit 2026-12-18): the pair's SECOND token is read on chain too. A pair listed as vUSDT/KOIN that really is
// vUSDT/JUNK (KOIN only donated to it) is no price.
test('AB-134: a pair whose second token on chain is not KOIN is not used for a price, whatever KOIN it holds', async () => {
  const { bot } = mk(at(19));
  bot.chain.token1 = async id => (id === 'PT' ? '1JunkTokenxxxxxxxxxxxxxxxxxxxxxxx' : VUSDC);
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), null);
});
