// AB-204 (audit 2026-12-20): the price a fee token is compared with before it is sold can't be moved by whoever pushes
// the pool's price down: refused prices are never recorded, it takes hours of readings (again after a long pause), and
// small steps down can't walk it lower than 10% in a day.
const test = require('node:test');
const assert = require('node:assert');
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
