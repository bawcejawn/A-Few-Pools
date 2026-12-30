// Audit round 3 proof test for AB-048 (from the audit of commit b8b3564, where it failed).
// Finding BOT-N3: owner rule "never sell UP". aggKeep() (bot/src/bot.js:1115) uses aggFees.keepTokens as given:
// the README settings table shows the default as `[UP]` (bot/README.md:157), but the code only matches contract
// addresses. An owner who writes "keepTokens": ["UP"] (the symbol, as the README shows it) or [] gets a keep set
// without UP's address, and aggConvert (bot.js:1282) sells every UP fee pile for KOIN.
// SAFE behaviour asserted: UP fee piles are never put into a conversion swap, whatever keepTokens says
// (symbol, empty list, or the address). Failed on b8b3564 for ["UP"] and []; passes since the AB-048 fix.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const notifier = { async send() { return true; }, dailyDue() { return null; } };

function makeBot(keepTokens) {
  const sent = [];
  const chain = {
    sent,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; }, // UP:KOIN = 10:1
    async token0() { return UP; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === UP ? 1000n * E8 : 4900n * E8; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp) { return { kind: 'guard', t, sp }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async accountHistory() { return []; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'area-keepup-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 },
    aggFees: { keepTokens },
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot.cfg.aggFees = { refMinutes: 0, ...(bot.cfg.aggFees || {}) }; // AB-089's reference-price wait is tested in ab089-agg-ref.test.js
  bot._fetchPairs = async () => [{ id: 'PAIRUP', t0: UP, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([UP]);
  // 100 UP of website fees waiting (worth ~10 KOIN, above the 1 KOIN floor)
  bot.agg.owed[UP] = String(100n * E8);
  bot.saveAgg();
  return { bot, chain };
}
const soldUp = sent => sent.some(ops => ops.some(o => o && ((o.kind === 'swap' && Array.isArray(o.path) && o.path[0] === UP) || (o.kind === 'approve' && o.t === UP))));

for (const [label, keep] of [['["UP"] (the symbol, as README shows it)', ['UP']], ['[] (empty list)', []], ['[<UP address>] (control)', [UP]]]) {
  test(`area-keepup: aggFees.keepTokens = ${label}: UP fee piles are never sold`, async () => {
    const { bot, chain } = makeBot(keep);
    await bot.aggConvert();
    assert.strictEqual(soldUp(chain.sent), false, `area-keepup: with keepTokens ${JSON.stringify(keep)} the bot signed a swap selling UP fees for KOIN (owner rule: never sell UP)`);
  });
}

test('area-keepup (control): a non-kept listed fee token is still converted (the mock can sell)', async () => {
  const { bot, chain } = makeBot([UP]);
  const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX';
  delete bot.agg.owed[UP];
  bot.agg.owed[X] = String(100n * E8);
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  chain.token0 = async () => X;
  chain.balance = async t => (t === X ? 1000n * E8 : 4900n * E8);
  await bot.aggConvert();
  assert.strictEqual(chain.sent.length, 1, 'control: one conversion is sent for an ordinary fee token');
});

test('area-keepup: an unknown keepTokens entry is ignored with one log line a day that does not echo the value', () => {
  const { bot } = makeBot(['UP', 'not-a-token-SECRETISH']);
  const logs = [];
  bot.logEvery = (key, every, msg) => logs.push({ key, every, msg });
  const keep = bot.aggKeep();
  assert.ok(keep.has(UP), 'UP is kept');
  assert.strictEqual(keep.size, 7, 'the unknown entry is not added (UP, vETH, vUSDT, vUSDC, DRUGS, KOINDX, MK are always kept, Carl 2026-12-18; B-05)');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].every, 24 * 3600e3, 'logged at most once a day');
  assert.ok(!logs[0].msg.includes('SECRETISH'), 'the log does not repeat the raw config value');
});

// 2026-12-15: DRUGS, KOINDX and MK got built-in names (log readability), so keepTokens now also reads those three
// names as their addresses, like UP, vETH or RLE (before, the names were ignored with a log line)
test('area-keepup: keepTokens reads DRUGS, KOINDX and MK by name', () => {
  const { bot } = makeBot(['drugs', 'KOINDX', 'MK']);
  bot.logEvery = () => assert.fail('no entry should be refused');
  const keep = bot.aggKeep();
  for (const id of ['1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']) assert.ok(keep.has(id), id);
  assert.ok(keep.has(UP));
});
