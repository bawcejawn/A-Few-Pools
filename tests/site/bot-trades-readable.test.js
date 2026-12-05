// Carl 2026-12-05: "make the time and date a lot easier to read", mark Loops so they are easy to find, and mark VHP
// buys differently. The Bot page lists trades under plain local days ("Today · Sat, Dec 5") with a short time
// ("12:29 AM") and a coloured tag per trade. These tests pin the day/time wording and the tags.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('../../js/bottrades.js');
const { BotTrades } = globalThis;
const NY = 'America/New_York';
const NOW = Date.UTC(2026, 11, 5, 5, 40); // Sat Dec 5, 12:40 AM in New York

test('a trade just after midnight local time is listed under Today, not the UTC day', () => {
  const w = BotTrades.when(Date.UTC(2026, 11, 5, 5, 29) / 1000, { now: NOW, timeZone: NY });
  assert.deepStrictEqual(w, { key: '2026-12-05', rel: 'Today', day: 'Sat, Dec 5', time: '12:29 AM' });
});

test('an evening trade stays on its own local day (UTC already says the next day)', () => {
  // Dec 5 03:48 UTC = Fri Dec 4, 10:48 PM in New York
  const w = BotTrades.when(Date.UTC(2026, 11, 5, 3, 48) / 1000, { now: NOW, timeZone: NY });
  assert.deepStrictEqual(w, { key: '2026-12-04', rel: 'Yesterday', day: 'Fri, Dec 4', time: '10:48 PM' });
});

test('older days show the weekday and date only; another year adds the year', () => {
  const w = BotTrades.when(Date.UTC(2026, 11, 2, 18, 5) / 1000, { now: NOW, timeZone: NY });
  assert.strictEqual(w.rel, '');
  assert.strictEqual(w.day, 'Wed, Dec 2');
  assert.strictEqual(w.time, '1:05 PM');
  const old = BotTrades.when(Date.UTC(2025, 11, 30, 18, 0) / 1000, { now: NOW, timeZone: NY });
  assert.match(old.day, /2025/);
});

test('Yesterday is right across a month start and in another time zone', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0); // Dec 1 in Tokyo too
  const w = BotTrades.when(Date.UTC(2026, 10, 30, 12, 0) / 1000, { now, timeZone: 'Asia/Tokyo' });
  assert.strictEqual(w.rel, 'Yesterday');
  assert.strictEqual(w.key, '2026-11-30');
});

test('Spanish readers get Spanish day and month names', () => {
  const w = BotTrades.when(Date.UTC(2026, 11, 5, 5, 29) / 1000, { now: NOW, timeZone: NY, lang: 'es' });
  assert.match(w.day, /sáb/i);
  assert.match(w.day, /dic/i);
});

test('each kind of trade gets its own tag: Loop, VHP buy, everything else', () => {
  assert.deepStrictEqual(BotTrades.tag('Loop'), { cls: 'loop', text: 'Loop' });
  assert.deepStrictEqual(BotTrades.tag('VHP buy'), { cls: 'vhp', text: 'VHP buy' });
  assert.deepStrictEqual(BotTrades.tag('Trade'), { cls: 'other', text: 'Other trade' });
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  assert.strictEqual(BotTrades.tag(BotTrades.kind({ [KOIN]: 5n })).cls, 'loop');
  assert.strictEqual(BotTrades.tag(BotTrades.kind({ [KOIN]: -5n, [VHP]: 6n })).cls, 'vhp');
});

test('the Bot page shows the list on phones too and uses readable sizes', () => {
  const html = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8');
  // the trades list is no longer inside .resWrap, which phones hide (the old table never showed on a phone)
  assert.match(html, /<div class="tList" id="trades"/);
  assert.ok(!/resWrap"><table class="resT" id="trades"/.test(html));
  for (const m of html.matchAll(/\.t(?:Day|Row|Tag|Time|Amt)[^{]*\{[^}]*font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(+m[1] >= 13, m[0]);
  const js = fs.readFileSync(path.join(ROOT, 'js/dashboard.js'), 'utf8');
  assert.match(js, /T\.when\(x\.t/);
  assert.match(js, /T\.tag\(T\.kind\(x\.net\)\)/);
  // never bot levels or gaps on this public page
  assert.ok(!/minEdge|stopEdge|minProfit|best gap/i.test(js + html));
});

test('Spanish lines exist for the new words', () => {
  const es = fs.readFileSync(path.join(ROOT, 'js/i18n-es.js'), 'utf8');
  for (const k of ["'Today'", "'Yesterday'", "'VHP buy'", "'Other trade'", "'Recent trades'"]) assert.ok(es.includes(k), k);
});
