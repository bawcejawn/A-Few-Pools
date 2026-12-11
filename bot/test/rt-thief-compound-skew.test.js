// RED-TEAM (THIEF), A Few Pools 77b1bd6, run 2026-12-09: make the bot reinvest its EARNED KOIN at a price I set.
//
// Attack in plain words (bot/src/bot.js compound 1729-1792, reinvestCheck 1708-1720, feeCheck 1166):
//   The bot pours claimed owner fees + earned KOIN into the owner's pools "at the pool's current ratio": it reads the
//   reserves (chain.ownFees), sizes the KOIN side as k = heldToken * rK / rX (capped only by `earned`), and sets
//   min_shares = 99.5% of what THOSE reserves mint. Nothing compares the spot ratio with anything a single swap can't
//   move (the pool's own TWAP oracle get_oracle, KoinPrice median, the KoinDX price, an earlier reading).
//   1. I am the dominant LP of a thin pool of the owner's contract (e.g. a launched KOIN/X pair, 1% fee).
//   2. Just before the hourly reinvest (or right after the bot's fee claim) I sell a lot of KOIN into it: X looks 100x
//      dearer in KOIN.
//   3. The bot adds `earned` KOIN (all of it, here 400) with only a few X (worth ~4 KOIN): its min_shares passes,
//      because it was computed from the same skewed reserves.
//   4. I swap back. The bot's shares are now worth ~80 KOIN; the ~320 KOIN difference sits in the pool, owned pro
//      rata by the LPs = me. My swap fees mostly come back to me too (LP part of the fee), only the owner cut is lost.
// Asserts the SAFE behaviour: on a spot price far from a reference the bot either does not reinvest, or never commits
// more KOIN than ~1.5x the fair KOIN value of the tokens it pairs it with. A control case (no skew) must still add.
// Fixed by AB-070: compound adds only while the pool's price is near its own time-weighted average (priceNearAverage).
// The mock pool oracle reports the fair price for the last hour; the bot read it once an hour ago.
// No network: the chain is a mock (same shape as bot/test/bot.test.js "reinvesting into a KOIN pool").
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const PRODUCER = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';
const X = '1LaunchedTokenXxxxxxxxxxxxxxxxxxx'; // a launched token in one of the owner's pools
const BOTADDR = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const fakeSigner = { getAddress: () => BOTADDR };
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-thief-compound-'));

// fair market: 2,000 KOIN : 200,000 X  (1 X = 0.01 KOIN); k = 4e8 (whole units)
const FAIR = { tokenA: ADDR.KOIN, tokenB: X, feesA: 0n, feesB: 0n, reserveA: 2000n * E8, reserveB: 200000n * E8, totalShares: 20000n * E8 };
// after the attacker sold 18,000 KOIN into it: 20,000 KOIN : 20,000 X (1 X = 1 KOIN, 100x too dear); same k
const SKEWED = { ...FAIR, reserveA: 20000n * E8, reserveB: 20000n * E8 };
const FAIR_KOIN_PER_X_E8 = 1000000n; // 0.01 KOIN per X, in 1e8 units

function cfg() {
  return {
    mode: 'live', rpc: [], producerAddress: PRODUCER, reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, starts: ['koin'], includeUnlisted: false, allowTokens: [] },
    paper: { startKoin: 1000 }, ownPools: { contract: 'POOLC', discover: false, pairs: [['koin', X]] }, fees: {},
  };
}
function mockChain(spot) {
  const sent = [];
  // Every reference a fixed bot could use says the fair price; only the spot reserves are skewed.
  const oracle = { fairKoinPerX: 0.01, reserveA: FAIR.reserveA, reserveB: FAIR.reserveB };
  return {
    sent,
    async head() { return { height: 1 }; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 10000n * E8 : t === X ? 1000n * E8 : 0n; },
    async mana() { return 10000n * E8; },
    async approveOp(t, o, v, sp) { return { approve: [t, v, sp] }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { guard: [t, v] }; },
    async addLiquidityOp(...a) { return { add: a }; },
    async ownFees() { return [{ ...spot }]; },
    async ownPools() { return [{ ...spot }]; },
    async reserves() { return { a: FAIR.reserveA, b: FAIR.reserveB }; },
    async token0() { return ADDR.KOIN; },
    // the pool's own time-weighted totals: the fair price (X per KOIN = 100) held all hour; the skew is one block old
    async poolOracle() { return { cum: 100n * (1n << 64n) * 7200n, time: 7200 }; },
    async getOracle() { return oracle; },
    async oracle() { return oracle; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async send(signer, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
  };
}
function makeBot(spot) {
  const chain = mockChain(spot);
  const dir = tmp();
  const bot = new Bot(cfg(), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile: path.join(dir, 'STOP') });
  bot.address = BOTADDR; bot.guardOn = true;
  bot.earned = 400n * E8;        // KOIN the bot earned (fees + loop profits), all of it eligible for reinvesting
  bot.addClaimed(X, 1000n * E8); // owner fees claimed in X: 1,000 X, fair worth 10 KOIN
  bot.oracleSnaps = { ['POOLC:' + ADDR.KOIN + '/' + X]: { cum: 100n * (1n << 64n) * 3600n, time: 3600 } }; // read an hour ago
  return { bot, chain };
}
const koinOfAdd = add => (add[2] === ADDR.KOIN ? add[4] : add[5]);
const xOfAdd = add => (add[2] === ADDR.KOIN ? add[5] : add[4]);

test('control: at the fair price the bot reinvests (pairs ~0.01 KOIN per X)', async () => {
  const { bot, chain } = makeBot(FAIR);
  await bot.compound({ contract: 'POOLC' }, [{ ...FAIR }]);
  assert.strictEqual(chain.sent.length, 1, 'one add at the fair price');
  const add = chain.sent[0].find(o => o.add).add;
  const fairKoin = xOfAdd(add) * FAIR_KOIN_PER_X_E8 / E8;
  assert.ok(koinOfAdd(add) <= fairKoin * 3n / 2n, 'KOIN side matches the fair value of the X side');
});

test('a pool price pushed 100x by one swap must not make the bot pour its earned KOIN in at that price', async () => {
  const { bot, chain } = makeBot(SKEWED);
  // compound is called with the reserves the bot just read (feeCheck/reinvestCheck pass ownFees() straight in)
  await bot.compound({ contract: 'POOLC' }, [{ ...SKEWED }]).catch(() => {}); // refusing with an error is also safe
  const adds = chain.sent.flat().filter(o => o && o.add).map(o => o.add);
  for (const add of adds) {
    const fairKoin = xOfAdd(add) * FAIR_KOIN_PER_X_E8 / E8; // what the X it adds is really worth in KOIN
    assert.ok(koinOfAdd(add) <= fairKoin * 3n / 2n + 1n,
      `bot committed ${Number(koinOfAdd(add)) / 1e8} KOIN against X worth only ${Number(fairKoin) / 1e8} KOIN (spot ratio was skewed 100x)`);
  }
  assert.ok(bot.earned >= 390n * E8 || adds.length === 0, 'earned KOIN is not spent at a manipulated price');
});
