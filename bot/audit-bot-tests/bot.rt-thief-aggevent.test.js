// RED-TEAM (THIEF), fix-check run 2026-12-05: make the bot book an aggregator fee it never received.
//
// Attacks in plain words (bot/src/bot.js aggFeesOf, lines 1157-1180): the attacker pays its own mana and sends a
// transaction that calls the KoinDX router (so it "looks like" a website swap) and contains a KOIN.transfer
// operation payer -> bot whose args say V, but where the token's own transfer_event
//   a) says a smaller value,
//   b) comes from another contract (the attacker's own contract emitting a "token.transfer_event"),
//   c) says from = another wallet (e.g. a transfer the attacker made the bot's history show),
//   d) is the same single event reused for two identical transfer operations,
//   e) or the transaction names a different payer in the receipt than in the header.
// Booked KOIN counts as `earned` and compound() then pours the bot's own KOIN into the pools, so any over-booking
// moves the owner's bankroll.
// Asserts the SAFE behaviour: the bot books at most what the token itself reports it moved to the bot.
// Place at: bot/audit-bot-tests/bot.rt-thief-aggevent.test.js   Run: node --test bot/audit-bot-tests/bot.rt-thief-aggevent.test.js
// No network: chain, notifier and fetchers mocked like bot/audit-bot-tests/bot.rt-thief-aggparse.test.js.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
// real 25-byte Koinos addresses (from the repo's own contract tests), so strict decoding can round-trip them
const BOT = '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd';
const ATT = '19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC';
const OTHER = '1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS';
const EVIL = '1MbsVfNw6yzQqA8499d8KQj8qdLyRs8CXW'; // the attacker's own contract
const PRODUCER = '1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy';
const fakeSigner = { getAddress: () => BOT };
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-thief-aggevent-'));

function cfg(over = {}) {
  return {
    mode: 'paper', rpc: [], producerAddress: PRODUCER, reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: true, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: false, starts: ['koin'], minProfitKoin: 0.5, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 }, ...over,
  };
}
function mockChain(history) {
  const sent = [];
  return {
    sent, history,
    async head() { return { height: Date.now() }; },
    async balance() { return 1000n * E8; },
    async mana() { return 1000n * E8; },
    async allowance() { return 0n; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return ADDR.KOIN; }, async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, /* AB-079 primary node: same answers */
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async accountHistory(a, seq) { return history.filter(v => +v.seq_num >= (seq || 0)); },
    // the bot's own node has the same transaction (AB-046: fees are booked only once the bot's own node confirms them)
    async confirmedTx(id) { const v = history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; },
  };
}
function makeBot(chain) {
  const bot = new Bot(cfg({ live: true }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = false;
  bot._fetchPairs = async () => [];
  bot._fetchListed = async () => new Set();
  bot._priceBook = async () => new Map([[ADDR.KOIN, 0.015]]);
  return bot;
}

// protobuf: from (1, bytes), to (2, bytes), value (3, varint): exactly what a token writes
const enc = a => Buffer.from(utils.decodeBase58(a));
function varint(v) { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; }
const bytesField = (no, buf) => [...varint((no << 3) | 2), ...varint(buf.length), ...buf];
const u64Field = (no, v) => [...varint(no << 3), ...varint(v)];
const xfer = (from, to, value) => Buffer.from([...bytesField(1, enc(from)), ...bytesField(2, enc(to)), ...u64Field(3, value)]).toString('base64');
const op = (token, from, to, value) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args: xfer(from, to, value) } });
const router = { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } };
const ev = (source, from, to, value) => ({ source, name: 'token.transfer_event', data: xfer(from, to, value) });
const trx = (payer, ops, events, receiptPayer = payer) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: ops }, receipt: { payer: receiptPayer, events } });

async function booked(t) {
  const chain = mockChain([{ seq_num: '0', trx: t }]);
  const bot = makeBot(chain);
  await bot.aggCheck();
  return { koin: BigInt(bot.agg.koin), earned: bot.earned };
}

test('rt-thief-aggevent-a: the token event says less than the operation args: only the event amount (or nothing) is booked', async () => {
  const V = 400n * E8;
  const r = await booked(trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), router], [ev(ADDR.KOIN, ATT, BOT, 1n)]));
  assert.ok(r.koin <= 1n, `THIEF: booked ${r.koin} KOIN satoshi, the token moved 1`);
  assert.ok(r.earned <= 1n, `THIEF: earned ${r.earned}`);
});

test('rt-thief-aggevent-b: a matching "token.transfer_event" emitted by another contract is not believed', async () => {
  const V = 400n * E8;
  const r = await booked(trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), router], [ev(EVIL, ATT, BOT, V)]));
  assert.strictEqual(r.koin, 0n, `THIEF: booked ${r.koin} from an event the KOIN contract never emitted`);
});

test('rt-thief-aggevent-c: a KOIN event from a different sender does not confirm the payer\'s transfer', async () => {
  const V = 400n * E8;
  const r = await booked(trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), router], [ev(ADDR.KOIN, OTHER, BOT, V)]));
  assert.strictEqual(r.koin, 0n, `THIEF: booked ${r.koin} although ATT's transfer is not confirmed by KOIN`);
});

test('rt-thief-aggevent-d: two identical transfer operations backed by ONE event are booked at most once', async () => {
  const V = 5n * E8;
  const r = await booked(trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), op(ADDR.KOIN, ATT, BOT, V), router], [ev(ADDR.KOIN, ATT, BOT, V)]));
  assert.ok(r.koin <= V, `THIEF: booked ${r.koin} for ${V} received`);
});

test('rt-thief-aggevent-e: header payer and receipt payer disagree: nothing booked', async () => {
  const V = 400n * E8;
  const r = await booked(trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), router], [ev(ADDR.KOIN, ATT, BOT, V)], OTHER));
  assert.strictEqual(r.koin, 0n, `THIEF: booked ${r.koin} from an inconsistent receipt`);
});

test('rt-thief-aggevent-f: a real fee is booked exactly once even if the same history page is read twice', async () => {
  const V = 3n * E8;
  const t = trx(ATT, [op(ADDR.KOIN, ATT, BOT, V), router], [ev(ADDR.KOIN, ATT, BOT, V)]);
  const chain = mockChain([{ seq_num: '0', trx: t }]);
  const bot = makeBot(chain);
  await bot.aggCheck();
  bot.lastAgg = 0; // force a second check right away
  await bot.aggCheck();
  assert.strictEqual(BigInt(bot.agg.koin), V, `THIEF: one ${V} fee booked as ${bot.agg.koin}`);
});
