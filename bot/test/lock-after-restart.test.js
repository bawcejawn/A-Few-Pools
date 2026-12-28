// 2026-12-28: after a restart or power cut, data\bot.lock is left behind with the old PID. Windows can give that PID to
// another program, and the bot then said "Another bot is already running" and closed its window for good, so it did not
// come back by itself. A lock written before the PC last started is now treated as left behind.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { takeLock } = require('../src/lock');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-lock-'));
// a PID that is alive and not ours: our parent (the test runner)
const livePid = process.ppid;

test('a lock from before the PC started is cleared even when its PID now belongs to another program', () => {
  const f = path.join(dir(), 'bot.lock');
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date(Date.now() - 3 * 3600e3).toISOString(), id: 'old' }));
  const release = takeLock(f, {}, { bootTime: () => Date.now() - 3600e3 }); // booted 1 h ago, lock 3 h old
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).pid, process.pid);
  release();
});

test('a lock written since the PC started, by a running program, still stops a second bot', () => {
  const f = path.join(dir(), 'bot.lock');
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date(Date.now() - 600e3).toISOString(), id: 'run' }));
  assert.throws(() => takeLock(f, {}, { bootTime: () => Date.now() - 3600e3 }), e => e.code === 'BOT_RUNNING');
});

test('the real boot time is used by default: a fresh lock of a running program still stops a second bot', () => {
  const f = path.join(dir(), 'bot.lock');
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date().toISOString(), id: 'run' }));
  assert.throws(() => takeLock(f), e => e.code === 'BOT_RUNNING');
});

test('a clock set forward after the bot started (Windows time sync) never makes a running bot\'s lock look old', () => {
  const f = path.join(dir(), 'bot.lock');
  // the bot started 2 minutes after boot; then the clock jumped 20 minutes forward (the boot time moves with it)
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date(Date.now() - 20 * 60e3).toISOString(), id: 'run' }));
  assert.throws(() => takeLock(f, {}, { bootTime: () => Date.now() - 2 * 60e3 }), e => e.code === 'BOT_RUNNING');
});

test('update-bot.bat agrees: a lock from before the restart is not a running bot; a fresh one is', () => {
  const { botRunning } = require('../src/update');
  const d = dir(); fs.mkdirSync(path.join(d, 'data'));
  const f = path.join(d, 'data', 'bot.lock');
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date(Date.now() - (os.uptime() * 1000 + 3 * 3600e3)).toISOString() }));
  assert.strictEqual(botRunning(d), 0, 'from before the PC started');
  fs.writeFileSync(f, JSON.stringify({ pid: livePid, at: new Date().toISOString() }));
  assert.strictEqual(botRunning(d), livePid, 'running now');
});
