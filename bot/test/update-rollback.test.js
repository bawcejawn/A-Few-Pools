// AB-103 (audit 2026-12-15): the updater keeps the previous install and can put it back: at once when copying or
// `npm ci` fails, and on request (update-bot.bat --rollback) when the new version won't start.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { snapshot, restoreSnapshot } = require('../src/update');

const put = (root, r, txt) => { const f = path.join(root, ...r.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
const read = (root, r) => { try { return fs.readFileSync(path.join(root, ...r.split('/')), 'utf8'); } catch (e) { return null; } };

test('AB-103: snapshot keeps what an update replaces or removes; restore puts it back exactly, keys and data untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-rollback-')), bot = path.join(root, 'bot');
  put(root, 'bot/src/bot.js', 'OLD bot'); put(root, 'bot/src/gone.js', 'OLD gone'); put(root, 'js/loopcore.js', 'OLD core');
  put(root, 'bot/bot.key', 'KEY'); put(root, 'bot/config.json', '{"c":1}'); put(root, 'bot/data/earned.json', '{"koin":"5"}');
  const before = { commit: 'a'.repeat(40), files: ['bot/src/bot.js', 'bot/src/gone.js', 'js/loopcore.js'] };
  put(root, 'bot/data/installed.json', JSON.stringify(before));
  const k = snapshot(root, bot, ['bot/src/bot.js', 'bot/src/new.js', 'js/loopcore.js', 'bot/src/gone.js', 'bot/bot.key', 'bot/config.json'], before);
  assert.deepStrictEqual(k.saved.sort(), ['bot/src/bot.js', 'bot/src/gone.js', 'js/loopcore.js']);
  assert.deepStrictEqual(k.absent, ['bot/src/new.js']);
  assert.ok(!fs.existsSync(path.join(bot, 'data', 'previous-install', 'files', 'bot', 'bot.key')), 'keys and config are never copied');
  // the update: new files in, a stale one removed, installed.json rewritten
  put(root, 'bot/src/bot.js', 'NEW bot'); put(root, 'bot/src/new.js', 'NEW'); put(root, 'js/loopcore.js', 'NEW core');
  fs.rmSync(path.join(bot, 'src', 'gone.js')); put(root, 'bot/data/installed.json', JSON.stringify({ commit: 'b'.repeat(40) }));
  put(root, 'bot/data/earned.json', '{"koin":"9"}');
  const m = restoreSnapshot(root, bot);
  assert.strictEqual(m.installed.commit, 'a'.repeat(40));
  assert.strictEqual(read(root, 'bot/src/bot.js'), 'OLD bot');
  assert.strictEqual(read(root, 'bot/src/gone.js'), 'OLD gone');
  assert.strictEqual(read(root, 'js/loopcore.js'), 'OLD core');
  assert.strictEqual(read(root, 'bot/src/new.js'), null, 'a file the old version did not have is removed');
  assert.strictEqual(JSON.parse(read(root, 'bot/data/installed.json')).commit, 'a'.repeat(40));
  assert.strictEqual(read(root, 'bot/bot.key'), 'KEY');
  assert.strictEqual(read(root, 'bot/data/earned.json'), '{"koin":"9"}', 'data is never rolled back');
});

test('AB-103: a tampered manifest can only touch the bot folder and the three outside files, never keys or data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-rollback2-')), bot = path.join(root, 'bot');
  put(root, 'bot/bot.key', 'KEY'); put(root, 'other/x.txt', 'X'); put(root, 'bot/data/earned.json', 'E');
  put(root, 'bot/data/previous-install/manifest.json', JSON.stringify({ saved: [], absent: ['bot/bot.key', '../x', 'other/x.txt', 'bot/data/earned.json', 'bot/src/../../other/x.txt',
    // Windows reads these as the real bot.key / config.json / data (trailing dot or space, a stream, an 8.3 name)
    'bot/bot.key.', 'bot/config.json ', 'bot/data./earned.json', 'bot/bot.key::$DATA', 'bot/CONFIG~1.JSO'] }));
  restoreSnapshot(root, bot);
  assert.strictEqual(read(root, 'bot/bot.key'), 'KEY');
  assert.strictEqual(read(root, 'other/x.txt'), 'X');
  assert.strictEqual(read(root, 'bot/data/earned.json'), 'E');
});

test('AB-103: main() saves before copying, puts back on a failed copy or npm ci, and has --rollback', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8');
  const i = s.indexOf('snapshot(installRoot, botDir,'), j = s.indexOf('fs.copyFileSync(path.join(top[0]');
  assert.ok(i > 0 && i < j, 'the snapshot is taken before anything is copied');
  assert.match(s, /catch \(e\) \{ putBack\(e\); \} finally/);
  assert.match(s, /try \{ execFileSync\(cmd, args, \{ cwd: botDir, stdio: 'inherit' \}\); \} catch \(e\) \{ putBack\(e, true\); \}/);
  assert.match(s, /if \(argv\[0\] === '--rollback' && argv\.length === 1\) return rollback\(\);/);
  const bat = fs.readFileSync(path.join(__dirname, '..', 'update-bot.bat'), 'utf8');
  assert.match(bat, /"%~1"=="--rollback" \(node src\\update\.js --rollback\)/);
});

test('AB-103: a missing saved copy does not stop the rest from coming back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afp-rollback3-')), bot = path.join(root, 'bot');
  put(root, 'bot/src/a.js', 'OLD a'); put(root, 'bot/src/b.js', 'OLD b');
  snapshot(root, bot, ['bot/src/a.js', 'bot/src/b.js'], null);
  put(root, 'bot/src/a.js', 'NEW a'); put(root, 'bot/src/b.js', 'NEW b');
  fs.rmSync(path.join(bot, 'data', 'previous-install', 'files', 'bot', 'src', 'a.js'));
  const log = console.log; console.log = () => {};
  try { restoreSnapshot(root, bot); } finally { console.log = log; }
  assert.strictEqual(read(root, 'bot/src/b.js'), 'OLD b');
});
