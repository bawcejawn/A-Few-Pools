// AB-070: the bot adds liquidity only while the pool's price is within 3% of the pool's own time-weighted average
// since the previous reading (5 minutes to 1 day back). No usable earlier reading: keep this one, add nothing.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const Q = 1n << 64n;
function mk(oracle) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reinv-ref-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 } },
  { chain: { poolOracle: oracle }, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } } });
  return bot;
}
const pool = (ra, rb) => ({ tokenA: 'A', tokenB: 'B', reserveA: ra, reserveB: rb });
// cumulative at time t for a constant price (b per a)
const at = (price, t) => ({ cum: BigInt(price) * Q * BigInt(t), time: t });

test('first reading: nothing added, the reading is kept; an hour later at the same price: added', async () => {
  let t = 1000;
  const bot = mk(async () => at(50, t));
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), false);
  t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), true);
});

test('a price pushed far from the average (one swap) is refused; within 3% is fine', async () => {
  let t = 1000;
  const bot = mk(async () => at(50, t));
  await bot.priceNearAverage('C', pool(100n, 5000n)); t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 500000n)), false, '100x');
  t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5200n)), false, '4% off');
  t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5100n)), true, '2% off');
});

test('too short (under 5 minutes) keeps the older reading; over a day is refused and replaced; unreadable is refused', async () => {
  let t = 1000;
  const bot = mk(async () => at(50, t));
  await bot.priceNearAverage('C', pool(100n, 5000n));
  t += 60;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), false);
  assert.strictEqual(bot.oracleSnaps['C:A/B'].time, 1000, 'older reading kept');
  t += 2 * 86400;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), false);
  t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), true);
  const broken = mk(async () => { throw new Error('node down'); });
  assert.strictEqual(await broken.priceNearAverage('C', pool(100n, 5000n)), false);
});

test('a one-block spike inside the window moves the average too little to let a skewed add through', async () => {
  let t = 1000;
  const bot = mk(async () => ({ cum: 50n * Q * BigInt(t) + (t > 4000 ? 5000n * Q * 3n : 0n), time: t })); // 3 s at 100x
  await bot.priceNearAverage('C', pool(100n, 5000n)); t += 3600;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 500000n)), false);
});

test('the oracle answer is decoded as price_a_hi * 2^64 + price_a_lo (strings), time_s; no answer throws', () => {
  const { decodeOracle } = require('../src/chain');
  assert.deepStrictEqual(decodeOracle({ price_a_hi: '3', price_a_lo: '5', price_b_hi: '9', price_b_lo: '9', time_s: '1700' }), { cum: 3n * (1n << 64n) + 5n, time: 1700 });
  assert.deepStrictEqual(decodeOracle({}), { cum: 0n, time: 0 });
  assert.throws(() => decodeOracle(null));
});

test('a long fees.reinvestEveryMin (2 days) still adds: the window follows it', async () => {
  let t = 1000;
  const bot = mk(async () => at(50, t));
  bot.cfg.fees = { reinvestEveryMin: 2880 };
  await bot.priceNearAverage('C', pool(100n, 5000n)); t += 2 * 86400;
  assert.strictEqual(await bot.priceNearAverage('C', pool(100n, 5000n)), true);
});
