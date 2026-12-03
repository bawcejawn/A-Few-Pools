// AB-005: the bot emails the owner on every pool upgrade announcement, cancellation, delay switch, code or
// permission change, exactly once each, and says so on its first check.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const HASH = 'cbe97467aa', FLAGS = 'call_contract=true transaction_application=false upload_contract=true';
function makeBot(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upw-'))) {
  const mails = [];
  const chain = {
    state: { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: HASH, flags: FLAGS },
    history: [], end: 100,
    async upgradeState() { return { ...this.state }; },
    async upgradeEvents(c, seq) { if (seq == null) return { events: [], next: this.end }; const ev = this.history.filter(e => e.seq >= seq); return { events: ev, next: Math.max(seq, ...ev.map(e => e.seq + 1)) }; },
  };
  const notifier = { async send(kind, key, title, body, every) { mails.push({ kind, key, title, body, every }); return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] } },
    { chain, dataDir: dir, notifier });
  return { bot, chain, mails, dir };
}

test('first check: one "watch is ON" email with the current code hash; then quiet while nothing changes', async () => {
  const { bot, mails } = makeBot();
  await bot.upgradeWatch();
  assert.deepStrictEqual(mails.map(m => m.title), ['Pool upgrade watch is ON']);
  assert.match(mails[0].body, /cbe97467aa/);
  await bot.upgradeWatch(); await bot.upgradeWatch();
  assert.strictEqual(mails.length, 1);
});

test('an announcement in the contract history triggers exactly one alert (even if it was cancelled before the next check)', async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch();
  chain.history.push({ name: 'pool.upgrade_event', tx: '0xann', seq: 100, args: { announced_at: '1764720000000', allowed_from: '1764720000000', allowed_until: '1764806400000', cancelled: false } });
  chain.history.push({ name: 'pool.upgrade_event', tx: '0xcan', seq: 101, args: { cancelled: true } });
  await bot.upgradeWatch();
  await bot.upgradeWatch();
  const titles = mails.slice(1).map(m => m.title);
  assert.deepStrictEqual(titles, ['ALERT: pool upgrade ANNOUNCED (on chain)', 'Pool upgrade announcement cancelled (on chain)']);
  assert.strictEqual(mails[1].kind, 'alert');
  assert.strictEqual(mails[1].every, 0, 'never rate-limited away');
});

test('an announcement seen in the state and in history at once is one email; a code change and a flag change each alert once', async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch();
  chain.state = { ...chain.state, announcedAt: '1764720000000', allowedFrom: '1764720000000', allowedUntil: '1764806400000' };
  chain.history.push({ name: 'pool.upgrade_event', tx: '0xann', seq: 100, args: { announced_at: '1764720000000', cancelled: false } });
  await bot.upgradeWatch();
  assert.deepStrictEqual(mails.slice(1).map(m => m.title), ['ALERT: pool upgrade ANNOUNCED']);
  assert.match(mails[1].body, /cancel it now/);
  chain.state = { ...chain.state, hash: 'ffff' };
  await bot.upgradeWatch(); await bot.upgradeWatch();
  chain.state = { ...chain.state, flags: 'call_contract=true transaction_application=true upload_contract=true' };
  await bot.upgradeWatch();
  assert.deepStrictEqual(mails.slice(2).map(m => m.title), ['ALERT: pool contract CODE CHANGED', 'ALERT: pool contract permissions changed']);
});

test('the delay switch is reported; a restart does not repeat old alerts; another contract starts a new watch', async () => {
  const first = makeBot();
  await first.bot.upgradeWatch();
  first.chain.history.push({ name: 'pool.upgrade_delay_event', tx: '0xdelay', seq: 100, args: { value: true } });
  await first.bot.upgradeWatch();
  assert.strictEqual(first.mails[1].title, 'Pool upgrade delay switched ON');
  const again = makeBot(first.dir);
  again.chain.history = first.chain.history;
  await again.bot.upgradeWatch();
  assert.strictEqual(again.mails.length, 0, 'restart: nothing repeated');
  again.bot.cfg.ownPools.contract = '1OtherPoolxxxxxxxxxxxxxxxxxxxxxxxx';
  await again.bot.upgradeWatch();
  assert.deepStrictEqual(again.mails.map(m => m.title), ['Pool upgrade watch is ON']);
});

test('upgradeWatch can be switched off, and does nothing without a pool contract', async () => {
  const { bot, mails } = makeBot();
  bot.cfg.upgradeWatch = { enabled: false };
  await bot.upgradeWatch();
  bot.cfg.upgradeWatch = {}; bot.cfg.ownPools = {};
  await bot.upgradeWatch();
  assert.strictEqual(mails.length, 0);
});

test('a code upload to the pool contract (seen in its history) alerts once', async () => {
  const { bot, chain, mails } = makeBot();
  await bot.upgradeWatch();
  chain.history.push({ name: 'upload_contract', tx: '0xup', seq: 100, args: {} });
  await bot.upgradeWatch(); await bot.upgradeWatch();
  assert.deepStrictEqual(mails.slice(1).map(m => m.title), ['ALERT: new code UPLOADED to the pool contract']);
});
