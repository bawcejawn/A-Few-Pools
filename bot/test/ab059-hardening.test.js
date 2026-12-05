// AB-059 (audit round 3), bot part: backup restore writes only the files a backup holds; the autostart installer
// never puts the folder path inside PowerShell's quoted text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { restorable } = require('../src/backup');

test('AB-059: restore takes only bot.key and config.json, never another name or a path', () => {
  assert.ok(restorable('bot.key'));
  assert.ok(restorable('config.json'));
  for (const f of ['../start-bot.bat', 'src/bot.js', '..\\x', 'data/ledger.jsonl', '__proto__', 'Bot.key ']) assert.ok(!restorable(f), f);
});

test('AB-059: install-autostart.bat passes the folder to PowerShell through an environment variable', () => {
  const bat = fs.readFileSync(path.join(__dirname, '..', 'install-autostart.bat'), 'utf8');
  for (const line of bat.split(/\r?\n/).filter(l => /powershell/i.test(l))) assert.ok(!/%~dp0/.test(line), line);
  assert.match(bat, /set "AFP_BOT_DIR=%~dp0"/);
});
