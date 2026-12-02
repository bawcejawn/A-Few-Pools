// The bot reports which commit it runs (the one update-bot.bat installed), so "is the bot up to date?" no longer
// needs Carl. Only a 40-hex commit id and an ISO time ever leave the bot.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-ver-'));
const cfg = () => ({
  mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5 }, paper: { startKoin: 1000 },
});
const C = 'a'.repeat(8) + '0123456789abcdef0123456789abcdef';

test('installedVersion: the commit update-bot.bat wrote, or null', () => {
  const dir = tmp();
  const bot = new Bot(cfg(), { chain: {}, dataDir: dir, notifier: { async send() { return true }, dailyDue() { return null } } });
  assert.strictEqual(bot.installedVersion(), null, 'no file yet');
  // the exact shape update.js writes
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ commit: C, sha256: 'f'.repeat(64), at: '2026-12-01T22:30:00.000Z' }, null, 2));
  assert.deepStrictEqual(bot.installedVersion(), { commit: C, at: '2026-12-01T22:30:00.000Z' }, 'sha256 and anything else is not published');
  for (const bad of ['main', C.toUpperCase(), C + 'x', '<a href=x>', 42]) {
    fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ commit: bad, at: 'x' }));
    assert.strictEqual(bot.installedVersion(), null, String(bad));
  }
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ commit: C, at: 'not a date' }));
  assert.deepStrictEqual(bot.installedVersion(), { commit: C, at: null });
  fs.writeFileSync(path.join(dir, 'installed.json'), '{broken');
  assert.strictEqual(bot.installedVersion(), null);
});

test('update.js and the bot agree on where installed.json lives', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8');
  assert.match(src, /path\.join\(botDir, 'data', 'installed\.json'\)/);
  // the bot's own default data folder (index.js makes the Bot without a dataDir) is update.js's botDir/data
  // (checked in the source, so the test never creates or reads a real bot/data folder)
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8'), /this\.dataDir = opts\.dataDir \|\| path\.join\(__dirname, '\.\.', 'data'\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8'), /const botDir = path\.join\(__dirname, '\.\.'\)/);
});

test('the heartbeat carries the version', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ commit: C, at: '2026-12-01T22:30:00.000Z' }));
  const sent = [];
  const bot = new Bot(cfg(), { chain: { async head() { throw new Error('offline'); } }, dataDir: dir,
    notifier: { async send(kind, key, title, body) { sent.push({ kind, body }); return true }, dailyDue() { return null } } });
  await bot.heartbeat();
  const hb = sent.find(x => x.kind === 'heartbeat');
  assert.deepStrictEqual(JSON.parse(hb.body).version, { commit: C, at: '2026-12-01T22:30:00.000Z' });
});
