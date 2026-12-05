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

// ---- dust can't make a real small fee pile vanish ----
const os = require('os');
const { Bot } = require('../src/bot');
function aggBot(balances = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab059-'));
  const chain = { async balance(t) { return balances[t] || 0n; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false, vhp: { enabled: false }, loops: { enabled: false, allowTokens: [] }, paper: { startKoin: 1000 } },
    { chain, dataDir: dir, notifier: { async send() { return true; }, dailyDue() { return null; } }, signer: { getAddress: () => '1Bot' }, stopFile: path.join(dir, 'STOP') });
  bot.address = '1Bot';
  return bot;
}
const tok = i => '1Tok' + String(i).padStart(30, 'x');

test('AB-059: a real small pile pushed out by dust is remembered, and its next fee books only the new amount', () => {
  const bot = aggBot(), a = bot.agg;
  const REAL = tok('real');
  bot.aggOwe(REAL, 500n); a.small[REAL] = 1; // the real pile, worth under the minimum, seen first
  for (let i = 0; i < 19; i++) { bot.aggOwe(tok(i), 1n); a.small[tok(i)] = 10 + i; }
  bot.aggOwe(tok('new'), 1n); // the list is full: the oldest small pile (the real one) makes room
  assert.ok(!a.owed[REAL]);
  assert.strictEqual(a.evicted[REAL], '500');
  delete a.owed[tok(0)];
  bot.aggOwe(REAL, 7n);
  assert.strictEqual(a.owed[REAL], '7', 'no unchecked amount is added with a new fee');
});

test('AB-059: kept, pool and loop tokens are never brought back; kept and claimed amounts are not counted twice', async () => {
  const K = tok('kept'), P = tok('pool'), L = tok('loop'), X = tok('x');
  const bot = aggBot({ [X]: 1000n }), a = bot.agg;
  bot.cfg.loops.allowTokens = [L];
  a.evicted = { [K]: '5', [P]: '5', [L]: '5', [X]: '900' };
  a.kept[X] = '200'; bot.setClaimed(X, 300n);
  await bot.aggEvictedBack(new Set([K]), new Set([P]));
  assert.deepStrictEqual(Object.keys(a.owed), [X]);
  assert.strictEqual(a.owed[X], '500', '1000 held - 200 kept - 300 claimed');
  assert.deepStrictEqual(a.evicted, {});
  const rows = fs.readFileSync(path.join(bot.dataDir, 'ledger.jsonl'), 'utf8');
  assert.match(rows, /"kind":"agg-evicted-back"/);
  assert.doesNotMatch(rows, /agg-rebook/, 'its own ledger kind: never mistaken for the one-time rebook');
});

test('AB-059: a pushed-out pile comes back when the list has room, never more than the wallet holds', async () => {
  const REAL = tok('real');
  const bot = aggBot({ [REAL]: 300n }), a = bot.agg;
  a.evicted = { [REAL]: '500' };
  await bot.aggEvictedBack();
  assert.strictEqual(a.owed[REAL], '300');
  assert.deepStrictEqual(a.evicted, {});
});
