// 2026-12-21: after a PC restart the bot logged "Bot Guard is OFF" although the Guard was on chain: the read at start
// failed (node or network not up yet) and a failed read counted as "off", then the 10-minute recheck needed two answers
// in a row. Now a failed read is "not known yet" (trades as off, fail closed) and is asked again every 30 s; the first
// answer is taken. Once known, a change still needs two answers in a row (AB-093).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
function mk(answers) {
  const calls = [];
  const chain = {
    async guardActive(a, opt) { calls.push(opt); const x = answers.shift(); if (x instanceof Error) throw x; return x; },
    async head() { throw new Error('not in this test'); }, async mana() { return 0n; }, async balance() { return 0n; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardstart-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] } },
  { chain, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT;
  const logs = []; bot.log = m => logs.push(String(m));
  return { bot, calls, logs };
}
// run() with timers and process hooks captured, so nothing keeps running after the test
async function start(bot) {
  const timers = [], origI = global.setInterval, origT = global.setTimeout, origOn = process.on;
  global.setInterval = (f, ms) => { timers.push({ f, ms }); return 0; };
  global.setTimeout = (f, ms) => { timers.push({ f, ms, once: true }); return 0; };
  process.on = () => process;
  bot.tick = async () => {}; if (!bot.lowBalanceCheck.stub) bot.lowBalanceCheck = async () => {};
  try { await bot.run(); } finally { global.setInterval = origI; global.setTimeout = origT; process.on = origOn; }
  return timers;
}

test('a Guard read that fails at start is "not known", not "off"; it is read again within 30 s and the first answer is taken', async () => {
  const { bot, calls, logs } = mk([new Error('connect ECONNREFUSED 127.0.0.1:8080'), true]);
  const timers = await start(bot);
  assert.strictEqual(bot.guardOn, false, 'fail closed while unknown');
  assert.strictEqual(bot.guardKnown, false);
  assert.ok(logs.some(l => /could not be read yet/.test(l)) && !logs.some(l => /Bot Guard is OFF/.test(l)), logs.join('\n'));
  assert.ok(calls.every(o => o && o.strict === true), 'every read is strict: an error is never taken as "off"');
  const re = timers.find(t => !t.once && t.ms <= 30e3 && /guardRecheck/.test(String(t.f)));
  assert.ok(re, 'a 30-second recheck is scheduled');
  re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardOn, true, 'ON after one good read');
  assert.strictEqual(bot.guardKnown, true);
  assert.ok(logs.some(l => /Bot Guard is ON \(read now\)/.test(l)));
});

test('once known, the recheck runs every 10 minutes, and a change still needs two answers in a row', async () => {
  const { bot } = mk([true, false, false]);
  const timers = await start(bot);
  assert.strictEqual(bot.guardOn, true); assert.strictEqual(bot.guardKnown, true);
  const re = timers.find(t => !t.once && /guardRecheck/.test(String(t.f)));
  re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardOn, true, 'skipped: read less than 10 minutes ago');
  bot.guardReadAt = Date.now() - 601e3; re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardOn, true, 'one "off" answer is not enough');
  bot.guardReadAt = Date.now() - 601e3; re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardOn, false, 'two in a row');
});

test('a recheck that fails while unknown keeps it unknown and off', async () => {
  const { bot } = mk([new Error('down'), new Error('still down'), false]);
  const timers = await start(bot);
  const re = timers.find(t => !t.once && /guardRecheck/.test(String(t.f)));
  re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardKnown, false); assert.strictEqual(bot.guardOn, false);
  re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardKnown, true); assert.strictEqual(bot.guardOn, false);
});

test('a balance check that fails at start is logged and does not stop the bot from starting', async () => {
  const { bot, logs } = mk([true]);
  bot.lowBalanceCheck = Object.assign(async () => { throw new Error('node down'); }, { stub: true });
  const timers = await start(bot);
  assert.ok(logs.some(l => /balance check will retry/.test(l)), logs.join('\n'));
  assert.ok(timers.length > 3, 'the timers were still set up');
});

test('while unknown: one read at a time, and a failing read is logged once an hour', async () => {
  let release; const { bot, logs } = mk([new Error('down')]);
  const timers = await start(bot);
  const every = []; bot.logEvery = (k, ms, m) => every.push({ k, ms, m });
  let reads = 0; bot.chain.guardActive = () => { reads++; return new Promise((_, rej) => { release = () => rej(new Error('ETIMEDOUT')); }); };
  const re = timers.find(t => !t.once && /guardRecheck/.test(String(t.f)));
  re.f(); re.f(); re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(reads, 1, 'a hanging read is not stacked');
  release(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.ok(every.some(e => e.k === 'guard-unread' && e.ms === 3600e3 && /ETIMEDOUT/.test(e.m)));
  assert.strictEqual(bot.guardKnown, false); assert.strictEqual(bot.guardOn, false);
  bot.chain.guardActive = async () => true; re.f(); await new Promise(r => setImmediate(r));
  assert.strictEqual(bot.guardOn, true, 'the next read can run once the hung one ended');
  assert.ok(logs.length > 0);
});
