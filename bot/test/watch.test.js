// The 30-minute status says the bot is alive and why it isn't trading: price checks since the last report, the
// last check's time, and the best VHP gap / KOIN loop seen next to the levels that make it trade.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-watch-'));
const cfg = () => ({
  mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
  vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
  loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.001 }, paper: { startKoin: 1000 },
});
// VHP about 0.25% cheaper than KOIN before the fee: no trade at a 1% trigger
const chain = (fail = false) => ({
  h: 1, res: { a: 300752n * E8, b: 300000n * E8 },
  async head() { if (fail) throw new Error('node down'); return { height: this.h++, time: Date.now() }; },
  async reserves() { return { ...this.res }; }, async token0() { return ADDR.VHP; },
  async balance() { return 0n; }, async mana() { return 1000n * E8; },
});
const make = c => {
  const sent = [];
  const bot = new Bot(cfg(), { chain: c, dataDir: tmp(), notifier: { async send(kind, key, title, body) { sent.push({ kind, body }); return true; }, dailyDue() { return null; } } });
  return { bot, sent };
};
const lastWatch = sent => JSON.parse(sent.filter(x => x.kind === 'heartbeat').pop().body).watch;

test('heartbeat reports scans, best VHP gap vs trigger, and resets each report', async () => {
  const { bot, sent } = make(chain());
  for (let i = 0; i < 3; i++) await bot.tick();
  assert.strictEqual(bot.stats.buys, 0, 'gap is below 1%: no buy');
  await bot.heartbeat();
  const w = lastWatch(sent);
  assert.strictEqual(w.scans, 3);
  assert.strictEqual(w.errors, 0);
  assert.ok(!isNaN(Date.parse(w.lastScanAt)));
  assert.ok(w.vhpBestPct > -0.1 && w.vhpBestPct < 0.1, 'about 0%: ' + w.vhpBestPct);
  assert.strictEqual(w.vhpBuyAtPct, 1);
  assert.strictEqual(w.loopMinKoin, null, 'loops off: no loop minimum shown');
  await bot.heartbeat();
  const w2 = lastWatch(sent);
  assert.strictEqual(w2.scans, 0, 'the next report starts from zero');
  assert.strictEqual(w2.lastScanAt, null);
});

test('a bot that cannot check prices reports 0 scans and its errors', async () => {
  const { bot, sent } = make(chain(true));
  await bot.tick(); await bot.tick();
  await bot.heartbeat();
  const w = lastWatch(sent);
  assert.strictEqual(w.scans, 0);
  assert.strictEqual(w.errors, 2);
});

test('the best gap is the highest seen since the last report', async () => {
  const c = chain();
  const { bot, sent } = make(c);
  c.res = { a: 300300n * E8, b: 300000n * E8 }; await bot.tick();
  c.res = { a: 301800n * E8, b: 300000n * E8 }; await bot.tick(); // ~0.35%
  c.res = { a: 300000n * E8, b: 300000n * E8 }; await bot.tick();
  await bot.heartbeat();
  const w = lastWatch(sent);
  assert.ok(w.vhpBestPct > 0.3 && w.vhpBestPct < 0.4, String(w.vhpBestPct));
});

test('a bot stuck inside one check reports its minutes with 0 checks', async () => {
  const { bot, sent } = make(chain());
  bot.watchWin().since = Date.now() - 30 * 60e3; // the window began 30 min ago (at start or the previous report)
  bot.busy = true; // a check that never finishes
  await bot.tick(); await bot.tick();
  await bot.heartbeat();
  const w = lastWatch(sent);
  assert.strictEqual(w.scans, 0);
  assert.ok(w.minutes >= 30, String(w.minutes));
  // and the next window starts at the report, not at the next finished check
  bot.watch.since = Date.now() - 31 * 60e3;
  await bot.heartbeat();
  assert.ok(lastWatch(sent).minutes >= 31);
});
