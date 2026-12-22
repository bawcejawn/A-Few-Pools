// AB-208 (audit 2026-12-20): Windows looks for a program in the current folder first, so a release (or anything that
// drops a file in the bot folder) could swap "npm", "node" or "powershell" for its own file. The updater refuses such
// files, starts its programs by full path, and the .bat files turn the current-folder lookup off.
const test = require('node:test');
const { spawnSync } = require('child_process');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const u = require('../src/update');
const { acquireLock } = require('../src/guard');

const BOT = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab208-'));
const put = (root, rel, text = 'x') => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

test('AB-208: a release with a file Windows would run as npm, node, npx or powershell is refused before anything is installed', () => {
  for (const bad of ['bot/npm.cmd', 'bot/NPM.CMD', 'bot/npm', 'bot/npx.bat', 'bot/node.exe', 'bot/node.bat', 'bot/powershell.exe', 'bot/PowerShell.cmd', 'bot/schtasks.exe', 'bot/reg.com', 'bot/helper.exe', 'bot/x.ps1', 'bot/version.dll', 'bot/.npmrc', 'bot/src/.npmrc', 'bot/.NPMRC']) {
    const src = tmp();
    put(src, 'bot/src/bot.js'); put(src, bad);
    assert.throws(() => u.plan(src, tmp()), /in place of the real program/, bad);
  }
});

test('AB-208: Windows device names are refused in any folder and with any ending', () => {
  for (const bad of ['bot/src/CON', 'bot/src/nul.js', 'bot/aux/x.js', 'bot/src/COM1.txt', 'bot/LPT1', 'bot/src/prn.json', 'bot/src/con .txt']) assert.strictEqual(u.safeRel(bad), false, bad);
  for (const good of ['bot/src/config-file.js', 'bot/src/console.js', 'bot/src/auxiliary.js', 'bot/src/com10.js', 'bot/src/null.js']) assert.strictEqual(u.safeRel(good), true, good);
});

test('AB-208: ordinary files still install, also ones named node-... in a sub folder, and the whole real bot folder', () => {
  const src = tmp();
  for (const r of ['bot/src/bot.js', 'bot/test/node-deadline.test.js', 'bot/start-bot.bat', 'bot/package.json', 'bot/.gitignore', 'bot/register.bat', 'bot/node-notes.md', 'bot/regression/a.js']) put(src, r);
  assert.strictEqual(u.plan(src, tmp()).length, 8);
  const real = u.plan(path.join(BOT, '..'), tmp()).map(([r]) => r);
  for (const f of ['bot/update-bot.bat', 'bot/start-bot.bat', 'bot/src/bot.js', 'bot/package-lock.json']) assert.ok(real.includes(f), f);
});

test('AB-208: --rollback never puts a planted file back', () => {
  const root = tmp(), botDir = path.join(root, 'bot');
  put(root, 'bot/src/bot.js'); put(root, 'bot/npm.cmd');
  u.snapshot(root, botDir, ['bot/src/bot.js', 'bot/npm.cmd'], null);
  fs.rmSync(path.join(botDir, 'npm.cmd')); fs.rmSync(path.join(botDir, 'src', 'bot.js'));
  u.restoreSnapshot(root, botDir);
  assert.ok(fs.existsSync(path.join(botDir, 'src', 'bot.js')));
  assert.ok(!fs.existsSync(path.join(botDir, 'npm.cmd')));
});

test('AB-208: every program the updater starts has a full path on Windows', () => {
  assert.match(u.powershell(), /^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.ok(path.win32.isAbsolute(u.npmCli('C:\\Program Files\\nodejs\\node.exe')));
  const src = fs.readFileSync(path.join(BOT, 'src', 'update.js'), 'utf8');
  for (const [, first] of src.matchAll(/(?:execFileSync|execSync|spawnSync|spawn|exec)\(\s*([^,)]+)/g)) {
    assert.ok(!/^['"`](?!unzip)/.test(first), 'a bare program name: ' + first); // unzip = the non-Windows branch
  }
});

test('AB-208: a PC without npm beside node, or without PowerShell, is told so before anything is changed', () => {
  assert.strictEqual(u.missingTools('linux', () => false), '');
  assert.strictEqual(u.missingTools('win32', () => true), '');
  assert.match(u.missingTools('win32', f => !/npm-cli/.test(f)), /Install Node\.js again/);
  assert.match(u.missingTools('win32', f => !/powershell/i.test(f)), /PowerShell was not found/);
  const src = fs.readFileSync(path.join(BOT, 'src', 'update.js'), 'utf8');
  for (const name of ['async function main(', 'async function rollback(']) {
    const body = src.slice(src.indexOf(name));
    assert.ok(body.indexOf('missingTools()') > 0 && body.indexOf('missingTools()') < body.indexOf('holdLock(botDir)'), name);
  }
});

test('AB-208: every .bat file turns off the current-folder program lookup on its second line, without leaking it to the window', () => {
  for (const f of fs.readdirSync(BOT).filter(f => f.endsWith('.bat'))) {
    const lines = fs.readFileSync(path.join(BOT, f), 'latin1').split(/\r?\n/);
    assert.strictEqual(lines[1], 'setlocal & set "NoDefaultCurrentDirectoryInExePath=1"', f);
    assert.ok(!lines.some(l => /^\s*powershell(\.exe)?\s/i.test(l)), f + ': powershell by its full path');
  }
});

// Windows reads a .bat file line by line by its position while it runs, and the update replaces update-bot.bat while it
// is running: the line after the "node src\update.js" line must stay at the same position in every version.
test('AB-208: in update-bot.bat the line after the update stays at byte 776', () => {
  const b = fs.readFileSync(path.join(BOT, 'update-bot.bat'), 'latin1');
  assert.strictEqual(b.indexOf('\r\npause\r\n') + 2, 776);
  assert.ok(b.indexOf('update.js') < 776);
});

test('AB-208: a lock that belongs to a running program is never overwritten; a dead one is taken over', () => {
  const dir = tmp(), file = path.join(dir, 'bot.lock');
  fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, at: 'x' }));
  assert.throws(() => acquireLock(dir), /already running/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.ppid);
  fs.writeFileSync(file, ''); // another program made it this moment and has not written its number yet
  assert.throws(() => acquireLock(dir), /starting right now/);
  fs.utimesSync(file, new Date(Date.now() - 60e3), new Date(Date.now() - 60e3)); // an empty one left by a crash
  acquireLock(dir).release();
  const dead = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  fs.writeFileSync(file, JSON.stringify({ pid: dead, at: 'x' }));
  const l = acquireLock(dir);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  l.release();
  // a broken lock dated in the future (the PC clock was ahead) is taken over too
  fs.writeFileSync(file, '{"pi'); fs.utimesSync(file, new Date(Date.now() + 864e5), new Date(Date.now() + 864e5));
  acquireLock(dir).release();
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('AB-208: only one program clears a stale lock; one that looked at it earlier can never remove the new owner\'s lock', () => {
  const dir = tmp(), file = path.join(dir, 'bot.lock'), live = JSON.stringify({ pid: process.ppid, at: 'x' });
  const dead = JSON.stringify({ pid: 2 ** 22 + 1, at: 'x' });
  // someone else is clearing right now: step back, touch nothing
  fs.writeFileSync(file, dead); fs.writeFileSync(file + '.clear', 'x');
  assert.throws(() => acquireLock(dir), e => /starting right now/.test(e.message) && !/already running/.test(e.message));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), dead);
  // a .clear file left by a crash: this start removes it, the next one (10 seconds later) works
  fs.utimesSync(file + '.clear', new Date(Date.now() - 60e3), new Date(Date.now() - 60e3));
  assert.throws(() => acquireLock(dir), /starting right now/);
  acquireLock(dir).release();
  // the lock is taken by another program between the first look and the clearing: it stays
  fs.writeFileSync(file, dead);
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...a) => { const r = real(f, ...a); if (String(f).endsWith('.clear')) real(file, live); return r; };
  try { assert.throws(() => acquireLock(dir), /already running/); } finally { fs.writeFileSync = real; }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), live);
  assert.deepStrictEqual(fs.readdirSync(dir), ['bot.lock']);
});

test('AB-208: of eight programs that start at the same moment over a stale lock, never two get it', async () => {
  for (let round = 0; round < 5; round++) {
    const dir = tmp(), go = Date.now() + 700;
    fs.writeFileSync(path.join(dir, 'bot.lock'), JSON.stringify({ pid: 2 ** 22 + 1, at: 'x' }));
    const code = `const {acquireLock}=require(${JSON.stringify(path.join(BOT, 'src', 'guard.js'))});while(Date.now()<${go});try{acquireLock(${JSON.stringify(dir)});console.log('GOT')}catch(e){console.log('NO')}setTimeout(()=>{},1200)`;
    const outs = await Promise.all(Array.from({ length: 8 }, () => new Promise(res => { let o = ''; const c = spawn(process.execPath, ['-e', code]); c.stdout.on('data', d => { o += d; }); c.on('close', () => res(o.trim())); })));
    assert.ok(outs.filter(o => o === 'GOT').length <= 1, outs.join(' '));
  }
});

test('AB-208: start-bot.bat closes its window (exit 3) only for a bot that really runs; leftovers of a crash mean "try again" (exit 1)', () => {
  const root = tmp(), bot = path.join(root, 'bot'), src = path.join(bot, 'src'), data = path.join(bot, 'data');
  fs.mkdirSync(src, { recursive: true }); fs.mkdirSync(data);
  for (const f of ['index.js', 'lock.js', 'config-file.js']) fs.copyFileSync(path.join(__dirname, '..', 'src', f), path.join(src, f));
  fs.writeFileSync(path.join(src, 'guard.js'), "module.exports = { acquireLock: d => require('./lock').takeLock(require('path').join(d, 'bot.lock')) };");
  fs.writeFileSync(path.join(src, 'notify.js'), 'module.exports = { Notifier: class {} };');
  fs.writeFileSync(path.join(src, 'bot.js'), 'module.exports = { Bot: class { run() { process.exit(0); } } };');
  fs.writeFileSync(path.join(bot, 'config.json'), '{"mode":"paper"}');
  const run = () => spawnSync(process.execPath, [path.join(src, 'index.js')], { encoding: 'utf8' }).status;
  const lock = path.join(data, 'bot.lock'), dead = JSON.stringify({ pid: 2 ** 22 + 1, at: 'x' });
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: 'x' }));
  assert.strictEqual(run(), 3);
  fs.writeFileSync(lock, dead); fs.writeFileSync(lock + '.clear', dead);
  fs.utimesSync(lock + '.clear', new Date(Date.now() - 60e3), new Date(Date.now() - 60e3));
  assert.strictEqual(run(), 1);
  assert.strictEqual(run(), 0, 'the next try runs');
});

test('AB-208: a program whose .clear file was taken over meanwhile steps back and leaves the lock alone', () => {
  const dir = tmp(), file = path.join(dir, 'bot.lock'), dead = JSON.stringify({ pid: 2 ** 22 + 1, at: 'x' });
  fs.writeFileSync(file, dead);
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...a) => { const r = real(f, ...a); if (String(f).endsWith('.clear')) real(f, 'someone else'); return r; };
  try { assert.throws(() => acquireLock(dir), /starting right now/); } finally { fs.writeFileSync = real; }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), dead);
  assert.strictEqual(fs.readFileSync(file + '.clear', 'utf8'), 'someone else');
});
