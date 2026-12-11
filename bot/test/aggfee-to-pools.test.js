// Carl's decision (2026-12-03): website swap fees paid in a token one of our pools holds go INTO the pools (with the
// claimed owner fees), on their own schedule; only tokens with no pool of ours are converted to KOIN.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const USER = '1UserUserUserUserUserUserUserUsr';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // listed, and one of our pools holds it (KOIN/X, X/Y)
const Y = '1YtokenYYYYYYYYYYYYYYYYYYYYYYYYYYY'; // listed, in our X/Y pool
const W = '1WtokenWWWWWWWWWWWWWWWWWWWWWWWWWWW'; // listed, no pool of ours
const notifier = { async send() { return true; }, dailyDue() { return null; } };

const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (from, to, v) => { const f = enc(from), t = enc(to); return Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v)]).toString('base64'); };
const xfer = (token, args) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args } });
const ev = (source, data) => ({ source, name: 'token.transfer_event', data });
const swap = { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } };
let n = 0;
const fee = (token, v) => ({ transaction: { id: '0xt' + (++n), header: { payer: USER }, operations: [xfer(token, pb(USER, BOT, v)), swap] }, receipt: { payer: USER, events: [ev(token, pb(USER, BOT, v))] } });
const h = (...trxs) => trxs.map((trx, i) => ({ seq_num: String(i), trx }));

// our pools: KOIN/X (1 X = 0.1 KOIN... reserves 10000 KOIN : 100000 X) and X/Y (1:1)
const POOLS = () => [
  { tokenA: ADDR.KOIN, tokenB: X, feesA: 0n, feesB: 0n, reserveA: 10000n * E8, reserveB: 100000n * E8, totalShares: 1000000n },
  { tokenA: X, tokenB: Y, feesA: 0n, feesB: 0n, reserveA: 50000n * E8, reserveB: 50000n * E8, totalShares: 1000000n },
];
function makeBot(history, fees = {}) {
  const sent = [];
  const chain = {
    sent, history,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 4900n * E8 : 1000000n * E8; },
    async approveOp(t, o, v, sp) { return { approve: [t, v, sp] }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { guard: [t, v] }; },
    async addLiquidityOp(...a) { return { add: a }; },
    async ownFees() { return POOLS(); },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async accountHistory(a, seq) { return history.filter(v => +v.seq_num >= (seq || 0)); },
    // the bot's own node has the same transactions (AB-046)
    async confirmedTx(id) { const v = history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aggpool-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 },
    ownPools: { contract: 'POOLC', discover: false, pairs: [['koin', X], [X, Y]] }, fees,
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot._fetchPairs = async () => [];
  bot._fetchListed = async () => new Set([X, Y, W]);
  return { bot, chain };
}

test('a fee in a token our pools hold waits to go into the pools; KOIN is earned; a token with no pool of ours waits for conversion', async () => {
  const { bot } = makeBot(h(fee(X, 30n * E8), fee(ADDR.KOIN, 2n * E8), fee(W, 5n * E8)));
  await bot.aggScan();
  assert.strictEqual(bot.claimedOf(X), 30n * E8, 'X goes to the reinvest pile');
  assert.strictEqual(bot.agg.owed[X], undefined, 'X is never converted to KOIN');
  assert.strictEqual(bot.earned, 2n * E8);
  assert.strictEqual(bot.agg.owed[W], String(5n * E8), 'W has no pool of ours: converted as before');
});

test('a pool-token fee booked for conversion earlier moves to the reinvest pile', async () => {
  const { bot } = makeBot([]);
  bot.agg.owed[Y] = String(7n * E8); bot.agg.small[Y] = Date.now();
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[Y], undefined);
  assert.strictEqual(bot.claimedOf(Y), 7n * E8);
});

test('the scheduled reinvest adds waiting fees to a pool without any owner-fee claim, once worth 20 KOIN', async () => {
  const { bot, chain } = makeBot([]);
  bot.addClaimed(X, 150n * E8); bot.addClaimed(Y, 150n * E8); // X/Y pair, but Y has no KOIN pool of ours, so its value is unknown
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0, 'Y has no KOIN pool to value it: skipped, nothing signed');

  const b2 = makeBot([]);
  b2.bot.earned = 30n * E8; b2.bot.addClaimed(X, 300n * E8); // KOIN/X: 30 earned KOIN + 300 X = ~60 KOIN of value
  await b2.bot.reinvestCheck();
  assert.strictEqual(b2.chain.sent.length, 1, 'one liquidity add');
  const add = b2.chain.sent[0].find(o => o.add).add;
  assert.strictEqual(add[4], 30n * E8); assert.strictEqual(add[5], 300n * E8);
  assert.strictEqual(b2.bot.claimedOf(X), 0n); assert.strictEqual(b2.bot.earned, 0n);
});

test('the scheduled reinvest never signs an add worth less than reinvestMinKoin, runs at most once per reinvestEveryMin, and not when compound is off', async () => {
  const { bot, chain } = makeBot([]);
  bot.earned = 5n * E8; bot.addClaimed(X, 50n * E8); // ~10 KOIN of value
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0, 'under 20 KOIN: waits');
  bot.earned = 30n * E8; bot.addClaimed(X, 250n * E8);
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0, 'not again within the hour');
  bot.lastReinvest = 0;
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 1);

  const off = makeBot([], { compound: false });
  off.bot.earned = 30n * E8; off.bot.addClaimed(X, 300n * E8);
  await off.bot.reinvestCheck();
  assert.strictEqual(off.chain.sent.length, 0);
});

test('a paused bot never reinvests', async () => {
  const { bot, chain } = makeBot([]);
  bot.isPaused = async () => true;
  bot.earned = 30n * E8; bot.addClaimed(X, 300n * E8);
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0);
});

test('reinvesting waits while mana is down at the VHP reserve', async () => {
  const { bot, chain } = makeBot([]);
  bot.manaHeld = () => true;
  bot.earned = 30n * E8; bot.addClaimed(X, 300n * E8);
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0);
});

test('a restart during the move of old fees never counts them twice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aggpool-restart-'));
  const first = makeBot([]);
  // point the first bot at a shared data folder, then make the history read fail after the move
  first.bot.dataDir = dir; first.bot._agg = undefined; first.bot._claimed = undefined;
  first.bot.agg.owed[Y] = String(7n * E8); first.bot.saveAgg();
  first.chain.accountHistory = async () => { throw new Error('both nodes down'); };
  await assert.rejects(first.bot.aggScan());
  const again = makeBot([]);
  again.bot.dataDir = dir; again.bot._agg = undefined; again.bot._claimed = undefined;
  await again.bot.aggScan();
  assert.strictEqual(again.bot.claimedOf(Y), 7n * E8, 'counted once, not 14');
});

test('the scheduled reinvest never adds more than the wallet holds (trading stock beyond the fees is never used)', async () => {
  const { bot, chain } = makeBot([]);
  chain.balance = async t => (t === 'koin' || t === ADDR.KOIN ? 4900n * E8 : 200n * E8); // holds only 200 X
  bot.earned = 100n * E8; bot.addClaimed(X, 900n * E8);
  await bot.reinvestCheck();
  const add = chain.sent[0].find(o => o.add).add;
  assert.strictEqual(add[5], 200n * E8, 'only the 200 X in the wallet');
  assert.strictEqual(add[4], 20n * E8, 'matched with 20 KOIN at the pool price');
});

test('fee claims switched off (fees.enabled false) also stop the scheduled reinvest', async () => {
  const { bot, chain } = makeBot([], { enabled: false });
  bot.earned = 30n * E8; bot.addClaimed(X, 300n * E8);
  await bot.reinvestCheck();
  assert.strictEqual(chain.sent.length, 0);
});

test('a refused scheduled add waits 6 hours before that pool is tried again', async () => {
  const { bot, chain } = makeBot([]);
  chain.send = async () => { throw new Error('refused'); };
  bot.earned = 30n * E8; bot.addClaimed(X, 300n * E8);
  await assert.rejects(bot.reinvestCheck());
  let tries = 0; chain.send = async (s, ops) => { tries++; return { id: '0x1' }; };
  bot.lastReinvest = 0;
  await bot.reinvestCheck();
  assert.strictEqual(tries, 0, 'parked: no new attempt within 6 hours');
  bot._reinvestParked = {}; bot.lastReinvest = 0;
  await bot.reinvestCheck();
  assert.strictEqual(tries, 1);
});
