// Audit round 3 proof test for AB-050 (from the audit of commit b8b3564, where it failed; passes since the fix).
//
// Attack (one frozen token stops ALL owner-fee claims): feeCheck puts one claim_owner_fees operation per pool with
// fees into ONE transaction (bot/src/bot.js:985-987). claim_owner_fees pays both tokens of a pair (Pool.ts:520-521);
// if either token refuses (its admin froze / blacklisted the pool contract or the bot, like contracts/freeze-token),
// that operation reverts and the whole transaction with it. The bot retries every hour with the same batch and never
// splits it (unlike aggConvert and rescue, which fall back to one-by-one), so the fees of EVERY other pool stay
// unclaimed and nothing is compounded for as long as the token stays frozen. Who: the admin of any token in any
// of the owner's pools (pools found on chain via ownPairs() included). Cost: one freeze call.
//
// Asserts the SAFE behaviour (fails while the attack works): within a few fee checks, the healthy KOIN/vUSDT pool's
// owner fees are claimed in a transaction the chain accepted, even though the FRZ/KOIN pool's claim always reverts.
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
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sab-claim-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const fakeSigner = { getAddress: () => BOT };

test('rt-sab-claimbatch: a frozen token in one pool does not stop the owner fees of the other pools being claimed', async () => {
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx';
  const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const FRZ = '1FRZxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'; // a pool token whose admin froze the pool contract
  const chain = mockChain();
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => [
    { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 1n * E8, reserveA: 1000n * E8, reserveB: 1000n * E8, totalShares: 1000n * E8 },
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8, reserveA: 1000n * E8, reserveB: 100n * E8, totalShares: 1000n * E8 },
  ];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  chain.addLiquidityOp = async (...a) => ({ add: a });
  // the chain (node) refuses any transaction that contains the frozen pool's claim: FRZ's transfer reverts
  chain.send = async (signer, ops) => {
    if (ops.some(o => o && o.claim && (o.claim[0] === FRZ || o.claim[1] === FRZ))) {
      chain.refused.push(ops);
      throw new Error('transaction reverted: token transfer failed: account is frozen');
    }
    chain.sent.push(ops);
    return { id: '0xok' + chain.sent.length };
  };
  const dir = tmp();
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] }, fees: { compound: false } }), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.address = BOT;
  const usd = (t, raw) => (t === USDT ? 1 : t === ADDR.KOIN ? 0.02 : 0.5) * Number(raw) / 1e8;

  for (let i = 0; i < 3; i++) {
    bot.lastFeeCheck = 0; // as if an hour has passed
    try { await bot.feeCheck(usd); } catch (e) { /* the refused batch; the bot logs it and tries again next hour */ }
  }
  const claimed = chain.sent.flat().filter(o => o && o.claim).map(o => o.claim.slice(0, 2).sort().join('/'));
  assert.ok(chain.refused.length >= 1, 'setup: the frozen pool\'s claim is refused by the chain');
  assert.ok(claimed.includes([ADDR.KOIN, USDT].sort().join('/')),
    `RT-SAB claimbatch: the KOIN/vUSDT owner fees were never claimed (${chain.refused.length} refused batches, ${chain.sent.length} accepted): one frozen token blocks every pool's fee claim`);
});

test('ab050: a refused batch that did land after all is not booked twice (fees are read again before the split)', async () => {
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx';
  const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const chain = mockChain();
  let landed = false;
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => landed ? [] : [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
    { tokenA: ADDR.VHP, tokenB: ADDR.KOIN, feesA: 5n * E8, feesB: 7n * E8 },
  ];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  // the node times out on the batch, but the batch went into a block
  chain.send = async (signer, ops) => { if (ops.length > 1) { landed = true; throw new Error('request timed out'); } chain.sent.push(ops); return { id: '0xone' }; };
  const dir = tmp();
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] }, fees: { compound: false } }), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.address = BOT;
  const earned0 = bot.earned;
  bot.lastFeeCheck = 0;
  await assert.rejects(bot.feeCheck(() => 10), /timed out/);
  assert.strictEqual(chain.sent.length, 0, 'nothing is claimed again');
  assert.strictEqual(bot.earned, earned0, 'no KOIN fees booked');
  assert.strictEqual(bot.claimedOf(USDT), 0n, 'no USDT fees booked');
  assert.strictEqual(bot.claimedOf(ADDR.VHP), 0n, 'no VHP fees booked');
});

test('ab050: the parked pool is skipped for a day, then tried again', async () => {
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx';
  const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const FRZ = '1FRZxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const chain = mockChain();
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => [
    { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 1n * E8 },
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
  ];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  const tries = [];
  chain.send = async (signer, ops) => {
    tries.push(ops.length);
    if (ops.some(o => o.claim[0] === FRZ)) throw new Error('reverted: frozen');
    chain.sent.push(ops); return { id: '0xok' };
  };
  const alerts = [];
  const note = { async send(kind, key, title) { alerts.push(title); return true; }, dailyDue() { return null; } };
  const dir = tmp();
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] }, fees: { compound: false } }), { chain, dataDir: dir, notifier: note, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.address = BOT;
  bot.lastFeeCheck = 0;
  const r = await bot.feeCheck(() => 10);
  assert.strictEqual(r.pools, 1, 'only the healthy pool is booked as claimed');
  assert.ok(alerts.some(t => /could not be claimed/.test(t)), 'the owner is told about the parked pool');
  tries.length = 0;
  bot.lastFeeCheck = 0;
  await bot.feeCheck(() => 10);
  assert.deepStrictEqual(tries, [1], 'next hour: one claim, the frozen pool is not tried');
  bot.feeParked[FRZ + '/' + ADDR.KOIN] = Date.now() - 1;
  tries.length = 0;
  bot.lastFeeCheck = 0;
  await bot.feeCheck(() => 10).catch(() => {});
  assert.strictEqual(tries[0], 2, 'after a day the frozen pool is tried again in the batch');
});

function twoPools(sendImpl, extra = {}) {
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx';
  const USDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const FRZ = '1FRZxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const chain = mockChain();
  chain.feeSettings = async () => ({ collector: BOT, fee_to: BOT });
  chain.ownFees = async () => [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 20n * E8 },
    { tokenA: FRZ, tokenB: ADDR.KOIN, feesA: 50n * E8, feesB: 1n * E8 },
  ];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.send = sendImpl(chain, FRZ);
  const alerts = [];
  const note = { async send(kind, key, title, body) { alerts.push({ title, body }); return true; }, dailyDue() { return null; } };
  const dir = tmp();
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] }, fees: { compound: false }, ...extra }), { chain, dataDir: dir, notifier: note, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.address = BOT; bot.lastFeeCheck = 0;
  return { bot, chain, alerts, USDT, FRZ };
}

test('ab050: a node problem that refuses every claim parks no pool and sends no parked email', async () => {
  const { bot, alerts } = twoPools(() => async () => { throw new Error('request timed out'); });
  await assert.rejects(bot.feeCheck(() => 10), /timed out/);
  assert.deepStrictEqual(bot.feeParked, {}, 'nothing parked');
  assert.strictEqual(alerts.length, 0);
});

test('ab050: the parked-pool email does not repeat the (token-chosen) error text', async () => {
  const { bot, alerts } = twoPools((chain, FRZ) => async (s, ops) => {
    if (ops.some(o => o.claim[0] === FRZ)) throw new Error('reverted: [click me](https://evil.example) @someone');
    chain.sent.push(ops); return { id: '0xok' + chain.sent.length };
  });
  await bot.feeCheck(() => 10);
  assert.strictEqual(alerts.length, 1);
  assert.ok(!/evil|@someone|click me/.test(alerts[0].body), 'no error text in the email');
});

test('ab050: a pause during the split stops it, parks nothing and books only what was claimed', async () => {
  let paused = false;
  const { bot, chain, USDT } = twoPools(ch => async (s, ops) => {
    if (ops.length > 1) throw new Error('reverted: frozen');
    ch.sent.push(ops); paused = true; return { id: '0xone' };
  }, { fees: { compound: true } });
  const realPaused = bot.isPaused.bind(bot);
  bot.isPaused = async () => paused || realPaused();
  const r = await bot.feeCheck(() => 10);
  assert.strictEqual(r.pools, 1, 'only the first pool is booked');
  assert.strictEqual(chain.sent.length, 1, 'one claim, then the pause stops the split; no add-liquidity sent');
  assert.deepStrictEqual(bot.feeParked, {}, 'nothing parked');
  assert.ok(bot.claimedOf(USDT) > 0n);
});
