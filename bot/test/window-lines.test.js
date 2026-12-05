// Carl 2026-12-05: "make the time and date a lot easier to read" in the bot's PowerShell window, mark loops so they
// are easy to find, and mark VHP buys differently. The window line now starts with a plain local time and loops /
// VHP buys carry their own tag; data/bot.log keeps the exact UTC line.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { consoleLine, useColor, Bot } = require('../src/bot');
const NOW = new Date(Date.UTC(2026, 11, 5, 5, 29, 41)); // Sat Dec 5, 12:29 AM in New York
const NY = 'America/New_York';

test('plain local time instead of a UTC timestamp', () => {
  const l = consoleLine('scan done', { live: true, tz: NY, now: NOW });
  assert.strictEqual(l, 'Sat, Dec 5, 12:29 AM  LIVE   scan done');
  assert.ok(!l.includes('2026-12-05T'), 'no raw ISO timestamp');
  // an evening trade keeps its own local day (UTC already says the next day)
  assert.match(consoleLine('x', { tz: NY, now: new Date(Date.UTC(2026, 11, 5, 3, 48)) }), /^Fri, Dec 4, 10:48 PM  PAPER  x$/);
});

test('mockup A: a loop is one line with a LOOP tag, the route, the amounts and the gain', () => {
  const loop = consoleLine('LOOP KOIN>vUSDT>KOIN [koindx+afp]: 10.0000 -> 10.0100 (+0.0100 KOIN) {"tx":"0xab"}', { tz: NY, now: NOW });
  assert.strictEqual(loop, 'Sat, Dec 5, 12:29 AM  PAPER  [LOOP] KOIN > vUSDT > KOIN   10.0000 -> 10.0100   +0.0100 KOIN   [koindx+afp] {"tx":"0xab"}');
  // a loop from another token keeps its KOIN value
  assert.strictEqual(consoleLine('LOOP UP>KOIN>UP [koindx]: 250.0000 -> 250.4100 (+0.4100 UP, ≈ 0.006200 KOIN)', { tz: NY, now: NOW }),
    'Sat, Dec 5, 12:29 AM  PAPER  [LOOP] UP > KOIN > UP   250.0000 -> 250.4100   +0.4100 UP, ≈ 0.006200 KOIN   [koindx]');
});

test('mockup A: a VHP buy is one line with a VHP BUY tag and the extra VHP', () => {
  const buy = consoleLine('BUY VHP: 42.8754 KOIN -> 44.0123 VHP (+1.1369 vs burning, edge 2.65%) {"tx":"0x1"}', { tz: NY, now: NOW, live: true });
  assert.strictEqual(buy, 'Sat, Dec 5, 12:29 AM  LIVE   [VHP BUY] 42.8754 KOIN -> 44.0123 VHP   +1.1369 VHP vs burning   edge 2.65% {"tx":"0x1"}');
});

test('a refused loop and other lines get no tag and stay as they were', () => {
  const r = 'LOOP refused, parked 30 min: KOIN>UP>KOIN [koindx] pools a,b: out of mana';
  assert.strictEqual(consoleLine(r, { tz: NY, now: NOW }), 'Sat, Dec 5, 12:29 AM  PAPER  ' + r);
  assert.doesNotMatch(consoleLine('loop waits a block', { tz: NY, now: NOW }), /\[/);
  assert.doesNotMatch(consoleLine('SENT 1.0000 VHP to producer 1abc', { tz: NY, now: NOW }), /\[VHP BUY\]/);
  // a line shaped a little differently is never dropped: it shows in full, just without the tag
  assert.match(consoleLine('LOOP odd line', { tz: NY, now: NOW }), /PAPER  LOOP odd line$/);
});

test('in a real window: green LOOP, purple VHP BUY, gains coloured, quiet lines grey, colour always reset', () => {
  const loop = consoleLine('LOOP a>b [x]: 1 -> 2 (+1 KOIN)', { tz: NY, now: NOW, color: true });
  assert.match(loop, /\x1b\[30;102m LOOP \x1b\[0m a > b   1 -> 2   \x1b\[92m\+1 KOIN\x1b\[0m   \x1b\[90m\[x\]\x1b\[0m$/);
  const buy = consoleLine('BUY VHP: 1 KOIN -> 1.1 VHP (+0.1 vs burning, edge 1%)', { tz: NY, now: NOW, color: true });
  assert.match(buy, /\x1b\[97;45m VHP BUY \x1b\[0m 1 KOIN -> 1\.1 VHP   \x1b\[95m\+0\.1 VHP vs burning\x1b\[0m   \x1b\[90medge 1%\x1b\[0m$/);
  assert.match(consoleLine('watching: block 1', { tz: NY, now: NOW, color: true }), /^\x1b\[90m.*watching: block 1\x1b\[0m$/);
  assert.ok(!consoleLine('error: x', { tz: NY, now: NOW, color: true }).includes('\x1b'));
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
  assert.match(out[0], /^\w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M  PAPER  (\[LOOP\]|\x1b\[30;102m LOOP \x1b\[0m) KOIN > vUSDC > KOIN/);
});

test('no colour codes when the output goes to a file or NO_COLOR is set', () => {
  const tty = process.stdout.isTTY, nc = process.env.NO_COLOR;
  try {
    process.stdout.isTTY = false; delete process.env.NO_COLOR;
    assert.strictEqual(useColor(), false);
    process.stdout.isTTY = true; process.env.NO_COLOR = '1';
    assert.strictEqual(useColor(), false);
    delete process.env.NO_COLOR;
    assert.strictEqual(useColor(), true);
  } finally { process.stdout.isTTY = tty; if (nc === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = nc; }
});
