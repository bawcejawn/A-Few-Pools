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
