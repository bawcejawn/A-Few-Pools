// Helpers copied from bot/test/bot.test.js (cfg, mockChain shape).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const PRODUCER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';
function cfg(over = {}) {
  return {
    mode: 'paper', rpc: [], producerAddress: PRODUCER, reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 }, ...over,
  };
}
function mockChain(wallet = { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 }) {
  const sent = [], refused = [];
  return {
    sent, refused, wallet,
    async head() { return { height: Date.now() }; },
    async reserves() { return { a: 1n, b: 1n }; },
    async token0() { return ADDR.VHP; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === 'koin' ? this.wallet.koin : 0n; },
    async mana() { return this.wallet.mana; },
    async allowance() { return 0n; },
    async approveOp(t, o, v) { return { kind: 'approve', t, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab050-hold-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const fakeSigner = { getAddress: () => BOT };

// AB-050 (v5): when one pool's claim is refused because one token can't move, the bot claims the other token alone
// with hold_token; the held token's fees stay owed and only what was paid is booked.
const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const FRZ = '1FRZxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
function setup(version) {
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx';
  const chain = mockChain();
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
    { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 7n * E8 },
  ];
  chain.claimOp = async (c, a, b, to, hold) => ({ claim: [a, b, to], hold: hold || null });
  chain.poolVersion = async () => version;
  // a claim that pays FRZ is refused (frozen); a claim holding FRZ goes through
  chain.send = async (s, ops) => {
    if (ops.some(o => o.claim[0] === FRZ && o.hold !== FRZ)) throw new Error('reverted: frozen');
    chain.sent.push(ops); return { id: '0xok' + chain.sent.length };
  };
  const alerts = [];
  const note = { async send(kind, key, title, body) { alerts.push({ key, title, body }); return true; }, dailyDue() { return null; } };
  const dir = tmp();
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] }, fees: { compound: false } }), { chain, dataDir: dir, notifier: note, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.guardOffPoolOk = async () => true;
  bot.address = BOT; bot.lastFeeCheck = 0;
  return { bot, chain, alerts };
}

test('ab050 v5: the frozen token is held back and the other token of that pool is claimed', async () => {
  const { bot, chain, alerts } = setup(5);
  const earned0 = bot.earned;
  const r = await bot.feeCheck(() => 10);
  assert.strictEqual(r.pools, 2, 'both pools paid something');
  const held = chain.sent.flat().find(o => o.hold);
  assert.ok(held, 'a claim with hold_token was sent');
  assert.deepStrictEqual(held, { claim: [FRZ, ADDR.KOIN, BOT], hold: FRZ });
  assert.strictEqual(bot.claimedOf(FRZ), 0n, 'the held token is not booked');
  assert.strictEqual(bot.claimedOf(USDT), 20n * E8);
  assert.strictEqual(bot.earned - earned0, (300n + 7n) * E8, 'KOIN fees of both pools booked, nothing of the held token');
  assert.ok(bot.feeParked[FRZ + '/' + ADDR.KOIN] > Date.now(), 'the pool is parked for a day');
  assert.ok(alerts.some(a => /one token held back/.test(a.title)));
});

test('ab050 v4 or unreadable version: hold_token is never sent; the pool is parked as before', async () => {
  for (const v of [4, 0]) {
    const { bot, chain, alerts } = setup(v);
    const r = await bot.feeCheck(() => 10);
    assert.strictEqual(r.pools, 1);
    assert.ok(!chain.sent.flat().some(o => o.hold), 'no hold_token to older code (it would be ignored)');
    assert.ok(alerts.some(a => /could not be claimed/.test(a.title)));
  }
});

test('ab050 v5: when the other token has no fees, nothing is claimed holding it back', async () => {
  const { bot, chain } = setup(5);
  chain.ownFees = async () => [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
    { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 0n },
  ];
  const r = await bot.feeCheck(() => 10);
  assert.strictEqual(r.pools, 1);
  assert.ok(!chain.sent.flat().some(o => o.hold));
});

test('ab050 v5: tokenB frozen: holding A is refused, holding B goes through', async () => {
  const { bot, chain } = setup(5);
  chain.ownFees = async () => [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
    { tokenA: ADDR.KOIN, tokenB: FRZ, feesA: 7n * E8, feesB: 50n * E8 },
  ];
  chain.send = async (s, ops) => {
    if (ops.some(o => o.claim[1] === FRZ && o.hold !== FRZ)) throw new Error('reverted: frozen');
    chain.sent.push(ops); return { id: '0xok' + chain.sent.length };
  };
  const r = await bot.feeCheck(() => 10);
  assert.strictEqual(r.pools, 2);
  assert.deepStrictEqual(chain.sent.flat().find(o => o.hold), { claim: [ADDR.KOIN, FRZ, BOT], hold: FRZ });
  assert.strictEqual(bot.claimedOf(FRZ), 0n);
});

test('ab050 v5: a pause, or the mana kept for VHP, stops the held claim and nothing more is sent', async () => {
  const { bot, chain } = setup(5);
  let n = 0;
  chain.send = async (s, ops) => {
    n++;
    if (ops.some(o => o.hold)) throw new Error('paused: STOP file');
    if (ops.some(o => o.claim[0] === FRZ)) throw new Error('reverted: frozen');
    chain.sent.push(ops); return { id: '0xok' + chain.sent.length };
  };
  await bot.feeCheck(() => 10).catch(() => {});
  assert.ok(!chain.sent.flat().some(o => o.hold));
  const b = setup(5);
  b.bot.vhpManaReserve = () => 1n; b.bot.manaHeld = () => true;
  const sentBefore = [];
  b.chain.send = async (s, ops) => { sentBefore.push(ops); if (ops.length > 1 || ops.some(o => o.claim[0] === FRZ)) throw new Error('reverted: frozen'); b.chain.sent.push(ops); return { id: '0xok' }; };
  b.bot.claimHolding = b.bot.claimHolding.bind(b.bot);
  const res = await b.bot.claimHolding('C', { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 7n * E8 });
  assert.strictEqual(res, 'paused', 'mana kept for VHP: no held claim is signed');
  assert.ok(!sentBefore.some(ops => ops.some(o => o.hold)));
});

// AB-132 (audit 2026-12-18): when the frozen pool is the ONLY pool owing fees, the refused claim still goes through
// the split, so the other token is claimed with hold_token and the pool is parked (it used to be re-thrown every hour).
test('AB-132: a single refused pool is held back and parked like a split of one', async () => {
  const { bot, chain, alerts } = setup(5);
  chain.ownFees = async () => [{ tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 7n * E8 }];
  const r = await bot.feeCheck(() => 10);
  assert.ok(r && r.pools === 1, 'the KOIN side was claimed');
  assert.deepStrictEqual(chain.sent.flat().find(o => o.hold), { claim: [FRZ, ADDR.KOIN, BOT], hold: FRZ });
  assert.ok(bot.feeParked[FRZ + '/' + ADDR.KOIN] > Date.now(), 'the pool is parked for a day');
  assert.ok(alerts.some(a => /one token held back/.test(a.title)));
});
