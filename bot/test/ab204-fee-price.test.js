// AB-204 (audit 2026-12-20): the price a fee token is compared with before it is sold can't be moved by whoever pushes
// the pool's price down: refused prices are never recorded, it takes hours of readings (again after a long pause), and
// small steps down can't walk it lower than 10% in a day.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Bot } = require('../src/bot');

const T = '1Token', MIN = 60e3, H = 60 * MIN, OUT = 10n ** 10n;
function mk(aggFees = {}) {
  const bot = Object.create(Bot.prototype);
  Object.defineProperty(bot, 'agg', { value: { ref: {} } });
  bot.cfg = { aggFees };
  let now = 1_800_000_000_000;
  const look = (rate, mins = 16) => { now += mins * MIN; return bot.aggRef(T, rate, OUT, now); };
  return { bot, look, list: () => bot.agg.ref[T] };
}

test('AB-204: a price pushed 36% down and held for 20 hours is refused every time and never recorded', () => {
  for (const aggFees of [{}, { refMinutes: 20 }]) {
    const { look, list } = mk(aggFees);
    for (let i = 0; i < 17; i++) look(1);
    assert.ok(look(1).ok);
    for (let i = 0; i < 74; i++) { const r = look(0.64); assert.ok(!r.ok, 'round ' + i); }
    assert.ok(list().every(r => r.rate === 1));
  }
});

test('AB-204: walking the price down in small steps gets the bot to sell at no less than ~14.5% under the day\'s price', () => {
  const { look } = mk();
  for (let i = 0; i < 17; i++) look(1);
  let rate = 1, lowest = 1;
  for (let i = 0; i < 70; i++) { rate *= 0.99; if (look(rate).ok) lowest = Math.min(lowest, rate); }
  assert.ok(lowest >= 0.9 * 0.95 - 1e-9, 'sold at ' + lowest);
});

test('AB-204: after a pause of more than a day the price is learned again for hours before anything is sold', () => {
  const { look } = mk();
  for (let i = 0; i < 17; i++) look(1);
  assert.ok(!look(0.6, 25 * 60).ok, 'the first price after the pause is only a first reading');
  for (let i = 0; i < 14; i++) assert.ok(!look(0.6).ok, 'still learning ' + i);
  assert.ok(look(0.6).ok, '4 hours later');
});

test('AB-204: a token that really lost half its value waits about a day, then its new price is learned and it is sold', () => {
  const { look } = mk();
  for (let i = 0; i < 17; i++) look(1);
  let hours = 0;
  while (!look(0.5).ok) { hours += 16 / 60; assert.ok(hours < 30, 'never sold again'); }
  assert.ok(hours > 20, 'after ' + hours);
});

test('AB-204: a few readings far apart are not enough (8 for the default 4 hours), and an unreadable price is never recorded', () => {
  const { look, list } = mk();
  look(1); look(1, 200);
  assert.match(look(1, 60).why, /learning/);
  for (const bad of [0, NaN, -1, Infinity]) assert.ok(!look(bad).ok);
  assert.strictEqual(list().length, 3);
  for (let i = 0; i < 100; i++) look(1);
  assert.ok(list().length <= 96);
});

test('AB-204: one pushed-up reading (the first, or the oldest of the day) does not hold sales back for a day', () => {
  for (const at of [0, 1, 3]) {
    const { look } = mk();
    let sold = -1;
    for (let i = 0; i < 40 && sold < 0; i++) if (look(i === at ? 3 : 1).ok && i !== at) sold = i;
    assert.ok(sold > 0 && sold <= 24, `pushed reading ${at}: first sale at ${sold}`);
  }
});

test('AB-204: refMinutes over a day and rare checks still sell in the end', () => {
  for (const [aggFees, mins] of [[{ refMinutes: 3000 }, 16], [{ checkEveryMin: 300 }, 300], [{ checkEveryMin: 1500 }, 1500], [{ checkEveryMin: 500, refMinutes: 1200 }, 505], [{ checkEveryMin: 720, refMinutes: 5000 }, 721]]) {
    const { look } = mk(aggFees);
    let n = 0; while (!look(1, mins).ok) assert.ok(++n < 100, JSON.stringify(aggFees));
  }
});

test('AB-204: after a sale the readings stay a day (the price is not learned afresh from a pushed price); old-format readings are dropped once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab204-')), now = Date.now();
  const readings = mins => [{ at: now - mins * MIN, rate: 1 }];
  fs.writeFileSync(path.join(dir, 'agg-fees.json'), JSON.stringify({ refV: 2, ref: { sold: readings(60), old: readings(1500) }, owed: {} }));
  const bot = Object.create(Bot.prototype); bot.dataDir = dir; bot.cfg = { aggFees: {}, loops: {} };
  bot.aggListed = async () => new Set();
  await bot.aggConvert();
  assert.deepStrictEqual(Object.keys(bot.agg.ref), ['sold']);
  fs.writeFileSync(path.join(dir, 'agg-fees.json'), JSON.stringify({ ref: { a: readings(60) }, owed: { a: '5' } }));
  const b2 = Object.create(Bot.prototype); b2.dataDir = dir;
  assert.deepStrictEqual(b2.agg.ref, {});
  assert.strictEqual(b2.agg.owed.a, '5');
  b2.agg.ref.a = readings(1); b2.saveAgg();
  const b3 = Object.create(Bot.prototype); b3.dataDir = dir;
  assert.strictEqual(b3.agg.ref.a.length, 1);
});

test('AB-204: one to three honest readings left from yesterday do not shorten the hours a pushed price must be held', () => {
  for (const left of [1, 2, 3]) {
    const { look } = mk();
    for (let i = 0; i < left; i++) look(1);
    let mins = 5 * 60; look(0.64, mins);
    let held = 0; while (!look(0.64).ok) { held += 16; assert.ok(held < 3000); }
    assert.ok(held >= 220, `${left} left: sold after ${held} minutes`);
  }
});
