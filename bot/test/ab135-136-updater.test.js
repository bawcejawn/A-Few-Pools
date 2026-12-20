// AB-135 (audit 2026-12-18): one path rule (safeRel) for everything the updater installs, removes, saves or puts back:
// no "~" (8.3 short names such as CONFIG~1.JSO that Windows reads as config.json), no trailing dot or space, no ":".
// AB-136: the updater and --rollback HOLD data\bot.lock while they work, so a restarted bot can't run mid-update.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const u = require('../src/update');
const { acquireLock } = require('../src/guard');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab135-'));
const put = (root, rel, text = 'x') => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

test('AB-135: a release with an 8.3 short name (or a trailing dot) is refused before anything is installed', () => {
  for (const bad of ['bot/CONFIG~1.JSO', 'bot/src/x.js.']) {
    const src = tmp();
    put(src, 'bot/src/bot.js'); put(src, bad);
    assert.throws(() => u.plan(src, tmp()), /Windows could read as another file/, bad);
  }
});

test('AB-135: the real bot folder passes the rule (nothing legitimate is refused)', () => {
  const files = u.plan(path.join(__dirname, '..', '..'), tmp());
  assert.ok(files.some(([r]) => r === 'bot/src/bot.js'));
});

test('AB-135: a stale "~" name from an earlier installed.json is never removed, and never saved', () => {
  const root = tmp();
  put(root, 'bot/src/bot.js'); put(root, 'bot/CONFIG~1.JSO', 'the real config');
  const gone = u.staleFiles(root, [['bot/src/bot.js', '']], ['bot/CONFIG~1.JSO', 'bot/old.js']);
  assert.ok(!gone.includes('bot/CONFIG~1.JSO'));
  const botDir = path.join(root, 'bot');
  const snap = u.snapshot(root, botDir, ['bot/CONFIG~1.JSO', 'bot/src/bot.js'], null);
  assert.deepStrictEqual(snap.saved, ['bot/src/bot.js']);
});

test('AB-136: while the updater holds the lock, a bot start is refused; after release it starts', () => {
  const botDir = tmp();
  const release = u.holdLock(botDir);
  assert.strictEqual(u.botRunning(botDir), process.pid);
  // the bot's own lock check sees a live process that is not itself: simulate with a different pid in the file
  const file = path.join(botDir, 'data', 'bot.lock');
  const held = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(held.by, 'update-bot');
  fs.writeFileSync(file, JSON.stringify({ ...held, pid: process.ppid }));
  assert.throws(() => acquireLock(path.join(botDir, 'data')), /already running/);
  fs.writeFileSync(file, JSON.stringify(held));
  release();
  assert.ok(!fs.existsSync(file));
});

test('AB-136: main and rollback take the lock right after the running-bot check', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8');
  const main = src.slice(src.indexOf('async function main('), src.indexOf('async function rollback('));
  const rb = src.slice(src.indexOf('async function rollback('));
  assert.ok(main.indexOf('holdLock(botDir)') > main.indexOf('botRunning(botDir)') && main.indexOf('holdLock(botDir)') < main.indexOf('download('));
  assert.ok(rb.indexOf('holdLock(botDir)') > 0 && rb.indexOf('holdLock(botDir)') < rb.indexOf('restoreSnapshot('));
});
