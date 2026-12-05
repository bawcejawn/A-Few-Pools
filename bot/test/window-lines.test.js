// Carl 2026-12-05: "make the time and date a lot easier to read" in the bot's PowerShell window, mark loops so they
// are easy to find, and mark VHP buys differently. The window line now starts with a plain local time and loops /
// VHP buys carry their own tag; data/bot.log keeps the exact UTC line.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { consoleLine, Bot } = require('../src/bot');
const NOW = new Date(Date.UTC(2026, 11, 5, 5, 29, 41)); // Sat Dec 5, 12:29 AM in New York
const NY = 'America/New_York';

test('plain local time instead of a UTC timestamp', () => {
  const l = consoleLine('scan done', { live: true, tz: NY, now: NOW });
  assert.strictEqual(l, 'Sat, Dec 5, 12:29 AM  LIVE   scan done');
  assert.ok(!l.includes('2026-12-05T'), 'no raw ISO timestamp');
  // an evening trade keeps its own local day (UTC already says the next day)
  assert.match(consoleLine('x', { tz: NY, now: new Date(Date.UTC(2026, 11, 5, 3, 48)) }), /^Fri, Dec 4, 10:48 PM  PAPER  x$/);
});

test('loops get a LOOP tag, VHP buys a VHP BUY tag, a refused loop and other lines get none', () => {
  const loop = consoleLine('LOOP KOIN>vUSDT>KOIN [koindx+afp]: 10.0000 -> 10.0100 (+0.0100 KOIN) {"tx":"0xab"}', { tz: NY, now: NOW });
  assert.strictEqual(loop, 'Sat, Dec 5, 12:29 AM  PAPER  [LOOP] KOIN>vUSDT>KOIN [koindx+afp]: 10.0000 -> 10.0100 (+0.0100 KOIN) {"tx":"0xab"}');
  const buy = consoleLine('BUY VHP: 12.0000 KOIN -> 12.3100 VHP (+0.3100 vs burning, edge 2.58%)', { tz: NY, now: NOW });
  assert.match(buy, /PAPER  \[VHP BUY\] 12\.0000 KOIN -> 12\.3100 VHP/);
  assert.doesNotMatch(consoleLine('LOOP refused, parked 30 min: x', { tz: NY, now: NOW }), /\[LOOP\]/);
  assert.doesNotMatch(consoleLine('loop waits a block', { tz: NY, now: NOW }), /\[/);
  assert.doesNotMatch(consoleLine('SENT 1.0000 VHP to producer 1abc', { tz: NY, now: NOW }), /\[VHP BUY\]/);
});

test('in a real window the tags are coloured, each its own colour, and the colour is reset after the tag', () => {
  const loop = consoleLine('LOOP a>b', { tz: NY, now: NOW, color: true });
  const buy = consoleLine('BUY VHP: 1 KOIN -> 1 VHP', { tz: NY, now: NOW, color: true });
  assert.match(loop, /\x1b\[30;102m LOOP \x1b\[0m a>b$/);
  assert.match(buy, /\x1b\[97;45m VHP BUY \x1b\[0m 1 KOIN/);
  // a plain line never carries colour codes
  assert.ok(!consoleLine('scan done', { tz: NY, now: NOW, color: true }).includes('\x1b'));
});

test('a wrong time zone in config.json falls back to the PC clock instead of crashing', () => {
  assert.match(consoleLine('x', { tz: 'Not/AZone', now: NOW }), /^\w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M  PAPER  x$/);
});

test('bot.log keeps the exact UTC line (no colours), the window gets the readable one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-win-'));
  const bot = Object.create(Bot.prototype);
  bot.live = false; bot.cfg = { timeZone: NY }; bot.dataDir = dir;
  const out = [], orig = console.log;
  console.log = m => out.push(m);
  try { bot.log('LOOP KOIN>vUSDC>KOIN [koindx]: 1 -> 1.01 (+0.01 KOIN)', { tx: '0x1' }); } finally { console.log = orig; }
  const file = fs.readFileSync(path.join(dir, 'bot.log'), 'utf8');
  assert.match(file, /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] PAPER LOOP KOIN>vUSDC>KOIN \[koindx\]: 1 -> 1\.01 \(\+0\.01 KOIN\) \{"tx":"0x1"\}\n$/);
  assert.ok(!file.includes('\x1b'));
  assert.strictEqual(out.length, 1);
  assert.match(out[0], /^\w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M  PAPER  (\[LOOP\]|\x1b\[30;102m LOOP \x1b\[0m) KOIN>vUSDC>KOIN/);
});
