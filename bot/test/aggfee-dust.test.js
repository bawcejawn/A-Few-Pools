// Carl 2026-12-04: fee piles in other tokens are sold once worth 1 KOIN (not 20), small piles keep waiting instead of
// being forgotten after a day, piles forgotten under the old rule are booked again once, and UP fees are never sold
// (kept, and put into the pools once one of them holds UP).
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
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // a KoinDX-listed token (junk from a dust sweep)
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const notifier = { async send() { return true; }, dailyDue() { return null; } };

const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (from, to, v) => { const f = enc(from), t = enc(to); return Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v)]).toString('base64'); };
const xfer = (token, args) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args } });
const ev = (source, data) => ({ source, name: 'token.transfer_event', data });
const swap = { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } };
const tx = (token, v) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer: USER }, operations: [xfer(token, pb(USER, BOT, v)), swap] }, receipt: { payer: USER, events: [ev(token, pb(USER, BOT, v))] } });
const h = (...trxs) => trxs.map((trx, i) => ({ seq_num: String(i), trx }));

function makeBot(history, over = {}, ledgerLines = []) {
  const sent = [];
  const chain = {
    sent, history,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; }, // X:KOIN = 10:1 (and UP the same, if it were priced)
    async token0(p) { return p === 'PAIRUP' ? UP : X; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === ADDR.KOIN ? 4900n * E8 : 100000n * E8; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { kind: 'guard', t, sp, to, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async accountHistory(a, seq) { return history.filter(v => +v.seq_num >= (seq || 0)); },
    // the bot's own node has the same transactions (AB-046)
    async confirmedTx(id) { const v = history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aggdust-'));
  if (ledgerLines.length) fs.writeFileSync(path.join(dir, 'ledger.jsonl'), ledgerLines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 }, ...over,
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot.cfg.aggFees = { refMinutes: 0, ...(bot.cfg.aggFees || {}) }; // AB-089's reference-price wait is tested in ab089-agg-ref.test.js
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }, { id: 'PAIRUP', t0: UP, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X, UP]);
  const ledger = () => { try { return fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch (e) { return []; } };
  return { bot, chain, ledger };
}
const swapsOf = ops => ops.filter(o => o.kind === 'swap');

test('default: a junk pile worth about 1 KOIN is sold; under 1 KOIN it waits', async () => {
  const one = makeBot(h(tx(X, 11n * E8))); // ~1.1 KOIN
  await one.bot.aggCheck();
  assert.strictEqual(one.chain.sent.length, 1, 'worth over 1 KOIN: sold');
  const tiny = makeBot(h(tx(X, 5n * E8))); // ~0.5 KOIN
  await tiny.bot.aggCheck();
  assert.strictEqual(tiny.chain.sent.length, 0, 'under 1 KOIN: waits');
  assert.strictEqual(tiny.bot.agg.owed[X], String(5n * E8));
});

test('default: a small pile is not forgotten after a day; once more fees arrive it is sold', async () => {
  const { bot, chain, ledger } = makeBot(h(tx(X, 5n * E8)));
  await bot.aggCheck();
  const realNow = Date.now; Date.now = () => realNow() + 3 * 864e5;
  try { bot.lastAgg = 0; await bot.aggCheck(); } finally { Date.now = realNow; }
  assert.strictEqual(bot.agg.owed[X], String(5n * E8), 'still waiting after 3 days');
  assert.strictEqual(ledger().filter(r => r.kind === 'agg-drop').length, 0);
  chain.history.push({ seq_num: '1', trx: tx(X, 6n * E8) });
  bot.lastAgg = 0; await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 1, '0.5 + 0.6 KOIN worth: sold');
  assert.strictEqual(swapsOf(chain.sent[0])[0].amountIn, 11n * E8, 'only the fee amounts are sold');
});

test('UP fees are kept, never sold, whatever they are worth', async () => {
  const { bot, chain, ledger } = makeBot(h(tx(UP, 5000n * E8))); // ~500 KOIN worth
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0, 'nothing signed');
  assert.strictEqual(bot.agg.owed[UP], undefined);
  assert.strictEqual(bot.agg.kept[UP], String(5000n * E8));
  assert.strictEqual(ledger().find(r => r.kind === 'agg-fee').to, 'kept');
});

test('UP fees booked for sale before this change move to kept and are never sold', async () => {
  const { bot, chain } = makeBot([]);
  bot.agg.owed[UP] = String(3000n * E8); bot.agg.owed[X] = String(20n * E8);
  await bot.aggCheck();
  assert.strictEqual(bot.agg.owed[UP], undefined);
  assert.strictEqual(bot.agg.kept[UP], String(3000n * E8));
  assert.strictEqual(chain.sent.length, 1);
  assert.ok(swapsOf(chain.sent[0]).every(s => s.path[0] !== UP), 'the sale has no UP in it');
});

test('kept UP fees go to the reinvest pile once one of your pools holds UP', async () => {
  const { bot } = makeBot([]);
  bot.agg.kept[UP] = String(70n * E8);
  bot.ownPoolTokens = async () => new Set([UP]);
  await bot.aggScan();
  assert.strictEqual(bot.agg.kept[UP], undefined);
  assert.strictEqual(bot.claimedOf(UP), 70n * E8);
});

test('the owner can keep other tokens with aggFees.keepTokens', async () => {
  const { bot, chain } = makeBot(h(tx(X, 300n * E8)), { aggFees: { keepTokens: [X] } });
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0);
  assert.strictEqual(bot.agg.kept[X], String(300n * E8));
});

const Y = '1YtokenYYYYYYYYYYYYYYYYYYYYYYYYYYY';
test('piles forgotten under the old one-day rule are booked again once (only that rule, never UP, capped at the wallet)', async () => {
  const old = [
    { kind: 'agg-drop', token: X, amount: String(40n * E8), why: 'worth under 20 KOIN for a day' },
    { kind: 'agg-drop', token: X, amount: String(50n * E8), why: 'worth under 20 KOIN for a day' },
    { kind: 'agg-drop', token: X, amount: String(70n * E8), why: 'made room for a new fee token' }, // not the old dust rule
    { kind: 'agg-drop', token: UP, amount: String(9n * E8), why: 'worth under 20 KOIN for a day' },
    { kind: 'agg-drop', token: '1ZtokenZZZZZZZZZZZZZZZZZZZZZZZZZZZ', amount: '7' }, // dropped as untrusted: no reason
    { kind: 'agg-drop', token: X, amount: 'junk', why: 'worth under 20 KOIN for a day' },
    { kind: 'agg-drop', token: { x: 1 }, amount: '5', why: 'worth under 20 KOIN for a day' },
  ];
  const { bot, chain, ledger } = makeBot([], {}, old);
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 1, '90 X (~9 KOIN) sold');
  assert.strictEqual(swapsOf(chain.sent[0])[0].amountIn, 90n * E8);
  assert.deepStrictEqual(ledger().filter(r => r.kind === 'agg-rebook').map(r => [r.token, r.amount]), [[X, String(90n * E8)]]);
  assert.strictEqual(bot.agg.rebooked, true);
  // a restart does not book them again; nor does losing agg-fees.json (the ledger remembers)
  bot._agg = null; bot.lastAgg = 0; await bot.aggCheck();
  fs.unlinkSync(bot.aggFile()); bot._agg = null; bot.lastAgg = 0; await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 1);
  assert.strictEqual(ledger().filter(r => r.kind === 'agg-rebook').length, 1);
});

test('rebook never books more than the wallet holds, and skips pool tokens', async () => {
  const old = [{ kind: 'agg-drop', token: X, amount: String(900000n * E8), why: 'worth under 20 KOIN for a day' },
    { kind: 'agg-drop', token: Y, amount: String(50n * E8), why: 'worth under 20 KOIN for a day' }];
  const { bot } = makeBot([], {}, old);
  bot.ownPoolTokens = async () => new Set([Y]);
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[X], String(100000n * E8), 'capped at the wallet balance');
  assert.strictEqual(bot.agg.owed[Y], undefined, 'a pool token is not rebooked');
});

test('rebook with a full list: the pile that did not fit is tried again later, never lost and never doubled', async () => {
  const old = [{ kind: 'agg-drop', token: X, amount: String(40n * E8), why: 'worth under 20 KOIN for a day' }];
  const { bot, ledger } = makeBot([], {}, old);
  for (let i = 0; i < 20; i++) bot.agg.owed[utils.encodeBase58(new Uint8Array(25).fill(60 + i))] = '1'; // full, none known small
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[X], undefined);
  assert.notStrictEqual(bot.agg.rebooked, true, 'not marked done');
  delete bot.agg.owed[Object.keys(bot.agg.owed)[0]]; // room again
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[X], String(40n * E8));
  assert.strictEqual(bot.agg.rebooked, true);
  await bot.aggScan(); bot.agg.rebooked = false; await bot.aggScan();
  assert.strictEqual(bot.agg.owed[X], String(40n * E8), 'booked once');
  assert.strictEqual(ledger().filter(r => r.kind === 'agg-rebook').length, 1);
});

test('the sale step itself never sells a kept token, even if one is still listed as owed', async () => {
  const { bot, chain } = makeBot([]);
  bot.agg.owed[UP] = String(3000n * E8);
  await bot.aggConvert();
  assert.strictEqual(chain.sent.length, 0);
});

test('a dust sweep that pays UP before its swaps and KOIN after them: both fees are booked', async () => {
  const both = { transaction: { id: '0xboth', header: { payer: USER }, operations: [xfer(UP, pb(USER, BOT, 7n * E8)), swap, xfer(ADDR.KOIN, pb(USER, BOT, 2n * E8))] },
    receipt: { payer: USER, events: [ev(UP, pb(USER, BOT, 7n * E8)), ev(ADDR.KOIN, pb(USER, BOT, 2n * E8))] } };
  const { bot } = makeBot(h(both));
  await bot.aggScan();
  assert.strictEqual(bot.agg.kept[UP], String(7n * E8));
  assert.strictEqual(bot.agg.koin, String(2n * E8));
});

test('rebook never pushes out a waiting pile, and does not count fees already waiting twice', async () => {
  const old = [{ kind: 'agg-drop', token: X, amount: String(900000n * E8), why: 'worth under 20 KOIN for a day' }];
  const full = makeBot([], {}, old);
  for (let i = 0; i < 20; i++) { const t = utils.encodeBase58(new Uint8Array(25).fill(60 + i)); full.bot.agg.owed[t] = '1'; full.bot.agg.small[t] = Date.now(); }
  await full.bot.aggScan();
  assert.strictEqual(full.bot.agg.owed[X], undefined); assert.strictEqual(Object.keys(full.bot.agg.owed).length, 20, 'nothing pushed out');
  assert.strictEqual(full.ledger().filter(r => r.kind === 'agg-drop').length, 1);
  const part = makeBot([], {}, old);
  part.bot.agg.owed[X] = String(30000n * E8);
  await part.bot.aggScan();
  assert.strictEqual(part.bot.agg.owed[X], String(100000n * E8), 'wallet 100000: 30000 already waiting + 70000 rebooked');
});
