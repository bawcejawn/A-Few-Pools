// Peg protector switch: ON by default since AB-069 (the 10% band, checked on chain before signing). OFF only while
// data/PEG-PROTECTOR-OFF exists: vUSDT/vUSDC always count 1:1. Switched by peg-protector-on/off.bat, no restart.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { KEEP } = require('../src/update');

const E8 = 100000000n;
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
// vUSDC worth 40% more KOIN than vUSDT in every pool: far outside the 10% band
const pairs = [
  { id: 'PT', t0: VUSDT, t1: 'koin', r0: 1000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PC', t0: 'koin', t1: VUSDC, r0: 28000, r1: 1000, usd: 2800, feeBps: 25, d0: 8, d1: 8 },
];
const res = { PT: { a: 1000n * E8, b: 20000n * E8 }, PC: { a: 28000n * E8, b: 1000n * E8 } };
function mk() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pegsw-'));
  const reads = [];
  const chain = {
    async head() { return { height: 1 }; },
    async reserves(id) { reads.push(id); return { ...res[id] }; },
    async token0(id) { return { PT: VUSDT, PC: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK' }[id]; },
  };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, pegBandPct: 10 } },
  { chain, dataDir: dir, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } } });
  bot.logs = []; bot.log = m => bot.logs.push(String(m));
  bot.scan = { koindx: pairs };
  bot.verified = async () => true;
  return { bot, dir, reads, off: () => fs.writeFileSync(path.join(dir, 'PEG-PROTECTOR-OFF'), 'off'), on: () => fs.unlinkSync(path.join(dir, 'PEG-PROTECTOR-OFF')) };
}
const cross = { l: { start: VUSDT, end: VUSDC, edges: [{ p: { id: 'PT' }, to: 'koin' }, { p: { id: 'PC' }, to: VUSDC }] }, hops: [{ pool: 'PT' }, { pool: 'PC' }], reals: [],
  plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } };
const holds = peg => Bot.pegHolds(peg, { start: VUSDT, end: VUSDC });

test('AB-069: ON by default: 40% apart breaks the group and the cross loop is not sent', async () => {
  const { bot } = mk();
  assert.strictEqual(bot.pegProtectorOn(), true);
  assert.ok(!holds(bot.pegEquiv(pairs, [])));
  assert.strictEqual(await bot.loopReady(cross, () => true, bot.cfg.loops), null);
  assert.strictEqual(bot.logs.filter(l => /peg protector: ON/.test(l)).length, 1, bot.logs.join('\n'));
  // an old PEG-PROTECTOR-ON file (the switch before AB-069) changes nothing
  const b2 = mk(); fs.writeFileSync(path.join(b2.dir, 'PEG-PROTECTOR-ON'), 'on'); assert.strictEqual(b2.bot.pegProtectorOn(), true);
});

test('OFF (peg-protector-off.bat): 40% apart still counts 1:1, a cross loop is sent without the band check, and the log says OFF once', async () => {
  const { bot, reads, off } = mk();
  off();
  assert.strictEqual(bot.pegProtectorOn(), false);
  assert.ok(holds(bot.pegEquiv(pairs, [])));
  assert.ok(holds(bot.pegEquiv([], [])), 'even with no price at all');
  assert.ok(await bot.loopReady(cross, () => true, bot.cfg.loops), 'the loop goes');
  assert.deepStrictEqual(reads, [], 'no on-chain band read');
  assert.strictEqual(bot.logs.filter(l => /peg protector: OFF/.test(l)).length, 1, bot.logs.join('\n'));
  assert.ok(!bot.logs.some(l => /peg check|loop skipped/.test(l)), 'no peg warnings while OFF');
});

test('switching ON and OFF works on the running bot (no restart), and each change is logged', async () => {
  const { bot, on, off } = mk();
  off();
  bot.pegEquiv(pairs, []);
  on();
  assert.ok(!holds(bot.pegEquiv(pairs, [])), 'ON: 40% is outside the 10% band');
  assert.strictEqual(await bot.loopReady(cross, () => true, bot.cfg.loops), null, 'ON: the on-chain band check stops the loop at once');
  assert.ok(bot.logs.some(l => /peg protector: ON/.test(l)));
  off();
  assert.ok(holds(bot.pegEquiv(pairs, [])), 'OFF again');
  assert.strictEqual(bot.logs.filter(l => /peg protector:/.test(l)).length, 3, 'OFF, ON, OFF: one line per change');
});

test('the switch lives in data/, which updates never touch; the .bat files make and remove it', () => {
  assert.ok(KEEP.test('bot/data/PEG-PROTECTOR-OFF'));
  const onBat = fs.readFileSync(path.join(__dirname, '..', 'peg-protector-on.bat'), 'utf8');
  const offBat = fs.readFileSync(path.join(__dirname, '..', 'peg-protector-off.bat'), 'utf8');
  assert.match(offBat, /> data\\PEG-PROTECTOR-OFF/);
  assert.match(onBat, /del data\\PEG-PROTECTOR-OFF/);
  assert.doesNotMatch(onBat, /> data\\PEG/, 'ON makes no file');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pegsw-')); // the Bot makes its data folder: never a path at the disk's root
  assert.strictEqual(new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', remotePause: false, vhp: { enabled: false }, paper: { startKoin: 1 }, loops: {} }, { dataDir, chain: {}, notifier: { state: {}, async send() { return true; }, dailyDue() { return null; } } }).pegProtectorOffFile, path.join(dataDir, 'PEG-PROTECTOR-OFF'));
});

test('OFF and KoinDX unreachable at a scan: the 1:1 groups stay (ON: they are dropped, as before)', async () => {
  for (const isOn of [false, true]) {
    const { bot, off } = mk();
    if (!isOn) off();
    bot.scan.peg = bot.loopEquiv();
    bot._fetchPairs = async () => { throw new Error('offline'); };
    bot.cfg.loops.scanEverySec = 60; bot.lastLoopScan = 0;
    await bot.loopFind(0).catch(() => {});
    assert.strictEqual(holds(bot.scan.peg), !isOn, isOn ? 'ON: fail closed' : 'OFF: still 1:1');
  }
});
