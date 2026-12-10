// AB-079: the updater removes files the new release no longer has, and never installs a version older than
// FLOOR_COMMIT, even with no data/installed.json or with --downgrade.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { plan, staleFiles, checkVersion, FLOOR_COMMIT } = require('../src/update');

const C = 'c'.repeat(40), OLD = 'a'.repeat(40);
const answers = map => async url => { for (const [k, v] of Object.entries(map)) if (url.includes(k)) return Buffer.from(JSON.stringify(v)); throw new Error('unexpected ' + url); };

test('AB-079: with no installed.json an older version is refused (it used to be installed as a "first" update)', async () => {
  await assert.rejects(checkVersion(null, C, false, answers({ [`${FLOOR_COMMIT}...${C}`]: { status: 'behind' } })), /REFUSED: .* older than .*oldest version/);
  await assert.rejects(checkVersion(null, C, false, answers({ [`${FLOOR_COMMIT}...${C}`]: { status: 'diverged' } })), /REFUSED/);
  await assert.rejects(checkVersion(null, C, false, async () => { throw new Error('offline'); }), /could not ask GitHub/);
  const say = await checkVersion(null, C, false, answers({ [`${FLOOR_COMMIT}...${C}`]: { status: 'ahead' } }));
  assert.match(say.join('\n'), /No record of the installed version/);
});

test('AB-079: --downgrade can go back, but never below the floor', async () => {
  await assert.rejects(checkVersion(OLD, C, true, answers({ [`${FLOOR_COMMIT}...${C}`]: { status: 'behind' } })), /--downgrade can't go below it/);
  const say = await checkVersion(OLD, C, true, answers({ [`${FLOOR_COMMIT}...${C}`]: { status: 'ahead' } }));
  assert.match(say.join('\n'), /--downgrade given/);
});

test('AB-079: with installed.json both checks run: older than installed is refused, newer passes', async () => {
  await assert.rejects(checkVersion(OLD, C, false, answers({ [`${OLD}...${C}`]: { status: 'behind' }, [`${FLOOR_COMMIT}...${C}`]: { status: 'ahead' } })), /older than the installed/);
  const say = await checkVersion(OLD, C, false, answers({ [`${OLD}...${C}`]: { status: 'ahead' }, [`${FLOOR_COMMIT}...${C}`]: { status: 'ahead' } }));
  assert.match(say.join('\n'), /newer than the installed/);
  assert.deepStrictEqual(await checkVersion(null, FLOOR_COMMIT, false, async () => { throw new Error('no call needed'); }), [
    'No record of the installed version (data/installed.json missing or unreadable), so checking it is not older than the oldest version this updater allows.']);
});

test('AB-079: files gone from the release are removed; keys, config, data, backups, node_modules and other folders are kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upd79-'));
  const src = path.join(root, 'src'), inst = path.join(root, 'inst');
  const put = (base, r) => { const p = path.join(base, ...r.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); };
  for (const r of ['bot/src/bot.js', 'bot/src/chain.js', 'bot/start-bot.bat', 'js/abi.js']) put(src, r);
  for (const r of ['bot/src/bot.js', 'bot/src/chain.js', 'bot/src/old-module.js', 'bot/src/sub/gone.js', 'bot/old-tool.bat', 'bot/start-bot.bat', 'bot/my-notes.txt',
    'bot/bot.key', 'bot/config.json', 'bot/data/bot.log', 'bot/src/data/x.json', 'bot/backups/b.zip', 'bot/node_modules/x/i.js', 'bot/src/extra.key', 'js/abi.js', 'js/other.js']) put(inst, r);
  const files = plan(src, inst);
  const prev = ['bot/old-tool.bat', 'bot/start-bot.bat', 'bot/config.json', 'bot/data/bot.log', '../outside.txt', 'C:/x', 'js/other.js', 'bot\\src\\x.js'];
  assert.deepStrictEqual(staleFiles(inst, files, prev), ['bot/old-tool.bat', 'bot/src/old-module.js', 'bot/src/sub/gone.js']);
  // a file renamed only in letter case (Windows keeps the old spelling on disk) is not removed
  fs.renameSync(path.join(inst, 'bot', 'src', 'chain.js'), path.join(inst, 'bot', 'src', 'Chain.js'));
  assert.ok(!staleFiles(inst, files, []).includes('bot/src/Chain.js'));
  assert.deepStrictEqual(staleFiles(inst, files, 'not a list'), ['bot/src/old-module.js', 'bot/src/sub/gone.js']);
  // a key kept in src under another name (keyFile setting) is not code, so it stays; Windows look-alike names stay too
  for (const r of ['bot/src/wallet.txt', 'bot/config.json.', 'bot/x.js ', 'bot/a:b.js', 'bot/data./x.js']) put(inst, r.replace(/[. ]$/, '').replace(':', '_'));
  const got = staleFiles(inst, files, ['bot/config.json.', 'bot/x.js ', 'bot/a:b.js', 'bot/data./x.js', 'bot/src/wallet.txt']);
  assert.deepStrictEqual(got, ['bot/src/old-module.js', 'bot/src/sub/gone.js']);
});

test('AB-079: main() records the installed file list and removes stale files after copying', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8');
  assert.match(s, /files: installedFiles/);
  assert.ok(s.indexOf('staleFiles(installRoot, files, prevFiles)') > s.indexOf('fs.copyFileSync('), 'removal runs after the new files are in place');
  assert.match(s, /await checkVersion\(installed, commit, flag === '--downgrade'\)/);
});
