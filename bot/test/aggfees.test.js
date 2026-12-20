// AB-019 / AB-020 regression tests: the aggregator fee is booked only from what the token itself reported, once
// per transaction, and dust never makes the bot sign a conversion or fills the waiting list. Each case attacks the
// fix from another side (inverse, bypass) next to the legitimate fee the website builds.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { utils } = require('koilib');
const { Bot } = require('../src/bot');
const { ADDR, makeChain } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const USER = '1UserUserUserUserUserUserUserUsr';
const OTHER = '1AttackerTwoAttackerTwoAttackerTw';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX'; // a KoinDX-listed token
const FAKE = '1ZtokenZZZZZZZZZZZZZZZZZZZZZZZZZZZ'; // any other contract
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aggfees-'));

const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (from, to, v, extra = []) => { const f = enc(from), t = enc(to); return Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v), ...extra]).toString('base64'); };
const xfer = (token, args) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args } });
const ev = (source, data) => ({ source, name: 'token.transfer_event', data });
const swap = { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } };
const tx = (payer, ops, events, extra = {}) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: ops }, receipt: { payer, events, ...extra } });

function makeBot(history, over = {}) {
  const sent = [];
  const chain = {
    sent, history,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; }, // X:KOIN = 10:1
    async token0() { return X; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === X ? 100000n * E8 : 4900n * E8; },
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
  const dir = tmp();
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 }, ...over,
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot.cfg.aggFees = { refMinutes: 0, ...(bot.cfg.aggFees || {}) }; // AB-089's reference-price wait is tested in ab089-agg-ref.test.js
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  const ledger = () => { try { return fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch (e) { return []; } };
  return { bot, chain, ledger };
}
const h = (...trxs) => trxs.map((trx, i) => ({ seq_num: String(i), trx }));

test('legitimate site fee (transfer operation + the token\'s own matching event) is booked', async () => {
  const { bot } = makeBot(h(tx(USER, [xfer(ADDR.KOIN, pb(USER, BOT, 2n * E8)), swap], [ev(ADDR.KOIN, pb(USER, BOT, 2n * E8))])));
  await bot.aggScan();
  assert.strictEqual(bot.agg.koin, String(2n * E8));
  assert.strictEqual(bot.earned, 2n * E8);
});

test('bypass: a matching transfer_event emitted by another contract (not the token) books nothing', async () => {
  const { bot } = makeBot(h(tx(USER, [xfer(ADDR.KOIN, pb(USER, BOT, 2n * E8)), swap], [ev(FAKE, pb(USER, BOT, 2n * E8))])));
  await bot.aggScan();
  assert.strictEqual(bot.agg.koin, '0');
  assert.strictEqual(bot.earned, 0n);
});

test('bypass: the token\'s event reports a different amount than the operation (fee-on-transfer, partial move): nothing booked', async () => {
  const { bot } = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 100n * E8)), swap], [ev(X, pb(USER, BOT, 1n))])));
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[X], undefined);
});

test('bypass: arguments that do not re-encode byte for byte (repeated field, explicit empty memo, unknown field) are refused', async () => {
  const repeated = pb(USER, BOT, 100n * E8, [0x18, ...varint(1n)]);   // a second value field: the token keeps the last one
  const unknown = pb(USER, BOT, 100n * E8, [0x7d, 1, 2, 3, 4]);        // field 15, fixed32
  const emptyMemo = pb(USER, BOT, 100n * E8, [0x22, 0x00]);            // field 4 written out with nothing in it
  for (const args of [repeated, unknown, emptyMemo]) {
    const { bot } = makeBot(h(tx(USER, [xfer(X, args), swap], [ev(X, args), ev(X, pb(USER, BOT, 100n * E8))])));
    await bot.aggScan();
    assert.strictEqual(bot.agg.owed[X], undefined, 'refused: ' + args);
  }
});

test('inverse: transfer to someone else, from someone other than the payer, by the bot itself, or reverted: never booked', async () => {
  const cases = [
    tx(USER, [xfer(X, pb(USER, OTHER, 100n * E8)), swap], [ev(X, pb(USER, OTHER, 100n * E8))]),
    tx(USER, [xfer(X, pb(OTHER, BOT, 100n * E8)), swap], [ev(X, pb(OTHER, BOT, 100n * E8))]),
    tx(BOT, [xfer(X, pb(BOT, BOT, 100n * E8)), swap], [ev(X, pb(BOT, BOT, 100n * E8))]),
    tx(USER, [xfer(X, pb(USER, BOT, 100n * E8)), swap], [ev(X, pb(USER, BOT, 100n * E8))], { reverted: true }),
    tx(USER, [xfer(X, pb(USER, BOT, 100n * E8))], [ev(X, pb(USER, BOT, 100n * E8))]), // no swap: a gift, not a fee
  ];
  const { bot } = makeBot(h(...cases));
  await bot.aggScan();
  assert.deepStrictEqual(bot.agg.owed, {});
});

test('one fee per token per transaction: a second transfer of the same token is not booked; another token is (the site sends one per fee token)', async () => {
  const ops = [xfer(ADDR.KOIN, pb(USER, BOT, 1n * E8)), xfer(ADDR.KOIN, pb(USER, BOT, 3n * E8)), xfer(X, pb(USER, BOT, 50n * E8)), swap];
  const { bot, ledger } = makeBot(h(tx(USER, ops, [ev(ADDR.KOIN, pb(USER, BOT, 1n * E8)), ev(ADDR.KOIN, pb(USER, BOT, 3n * E8)), ev(X, pb(USER, BOT, 50n * E8))])));
  await bot.aggScan();
  assert.strictEqual(bot.agg.koin, String(1n * E8));
  assert.strictEqual(bot.agg.owed[X], String(50n * E8));
  assert.strictEqual(ledger().filter(r => r.kind === 'agg-fee').length, 2);
});

test('at most 6 fee tokens are booked from one transaction', async () => {
  const toks = Array.from({ length: 8 }, (_, i) => utils.encodeBase58(new Uint8Array(25).fill(150 + i)));
  const { bot } = makeBot(h(tx(USER, [...toks.map(t => xfer(t, pb(USER, BOT, E8))), swap], toks.map(t => ev(t, pb(USER, BOT, E8))))));
  bot._fetchListed = async () => new Set(toks);
  await bot.aggScan();
  assert.strictEqual(Object.keys(bot.agg.owed).length, 6);
});

test('many fees of one token in one page of history make one ledger line, not one per fee', async () => {
  const trxs = Array.from({ length: 50 }, () => tx(USER, [xfer(ADDR.KOIN, pb(USER, BOT, 1n)), swap], [ev(ADDR.KOIN, pb(USER, BOT, 1n))]));
  const { bot, ledger } = makeBot(h(...trxs));
  await bot.aggScan();
  const fees = ledger().filter(r => r.kind === 'agg-fee');
  assert.deepStrictEqual(fees.map(r => [r.amount, r.fees]), [['50', 50]]);
  assert.strictEqual(bot.agg.koin, '50');
});

test('minConvertKoin 20: a fee token worth at least 20 KOIN is converted; under it, it waits and the bot signs nothing', async () => {
  const big = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 300n * E8)), swap], [ev(X, pb(USER, BOT, 300n * E8))])), { aggFees: { minConvertKoin: 20 } }); // ~30 KOIN
  await big.bot.aggCheck();
  assert.strictEqual(big.chain.sent.length, 1, '~30 KOIN worth: converted');
  const small = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 100n * E8)), swap], [ev(X, pb(USER, BOT, 100n * E8))])), { aggFees: { minConvertKoin: 20 } }); // ~10 KOIN
  await small.bot.aggCheck();
  assert.strictEqual(small.chain.sent.length, 0, '~10 KOIN worth: waits');
  assert.strictEqual(small.bot.agg.owed[X], String(100n * E8));
  // the owner can set another minimum
  const lower = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 100n * E8)), swap], [ev(X, pb(USER, BOT, 100n * E8))])), { aggFees: { minConvertKoin: 5 } });
  await lower.bot.aggCheck();
  assert.strictEqual(lower.chain.sent.length, 1, 'minConvertKoin 5: converted');
});

test('dropAfterHours 24 (set by the owner): fees under the minimum for a day stop being tracked (the tokens stay in the wallet, nothing is signed)', async () => {
  const { bot, chain, ledger } = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 100n * E8)), swap], [ev(X, pb(USER, BOT, 100n * E8))])), { aggFees: { minConvertKoin: 20, dropAfterHours: 24 } });
  await bot.aggCheck();
  assert.ok(bot.agg.small[X], 'marked as under the minimum');
  bot.agg.small[X] = Date.now() - 25 * 3600e3; bot.lastAgg = 0;
  await bot.aggCheck();
  assert.strictEqual(bot.agg.owed[X], undefined);
  assert.strictEqual(chain.sent.length, 0);
  assert.strictEqual(ledger().filter(r => r.kind === 'agg-drop').length, 1);
});

test('a full waiting list makes room by dropping an entry already found under the minimum; real-valued entries are never pushed out', async () => {
  const { bot } = makeBot([]);
  const a = bot.agg;
  for (let i = 0; i < 20; i++) { const t = utils.encodeBase58(new Uint8Array(25).fill(60 + i)); a.owed[t] = '1'; if (i < 19) a.small[t] = Date.now() - i; }
  const NEW = utils.encodeBase58(new Uint8Array(25).fill(99));
  assert.strictEqual(bot.aggOwe(NEW, 5n * E8), true);
  assert.strictEqual(Object.keys(a.owed).length, 20);
  assert.ok(a.owed[NEW]);
  const unvalued = utils.encodeBase58(new Uint8Array(25).fill(79));
  assert.ok(a.owed[unvalued], 'the entry not (yet) known to be dust stays');
  // nothing left that is known to be dust: a new token is refused rather than pushing out a real one
  for (const t of Object.keys(a.small)) delete a.small[t];
  assert.strictEqual(bot.aggOwe(utils.encodeBase58(new Uint8Array(25).fill(98)), 5n * E8), false);
});

test('account history is read from irreversible blocks only', async () => {
  const chain = makeChain(['http://127.0.0.1:1']);
  let params;
  chain._hist = { async call(m, p) { params = p; return { values: [] }; } };
  await chain.accountHistory(BOT, 0, 500);
  assert.strictEqual(params.irreversible, true);
});

test('real mainnet website fees (copied from chain history, base64url data) are booked', async () => {
  const hist = require('./fixtures/mainnet-aggfee.json');
  const FEE_TO = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
  const { bot, ledger } = makeBot(hist.map((v, i) => ({ ...v, seq_num: String(i) })));
  bot.address = FEE_TO; bot.cfg.ownPools = { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR' };
  await bot.aggScan();
  const fees = ledger().filter(r => r.kind === 'agg-fee');
  assert.deepStrictEqual(fees.map(r => [r.token, r.fees]), [[ADDR.KOIN, 2]]);
  assert.strictEqual(bot.agg.koin, String(200000n + 100000n));
});

test('a transfer with a non-empty memo (KCS-4) is still a valid fee', async () => {
  const memo = [0x22, 3, 0x61, 0x66, 0x70]; // memo "afp"
  const args = pb(USER, BOT, 2n * E8, memo);
  const { bot } = makeBot(h(tx(USER, [xfer(ADDR.KOIN, args), swap], [ev(ADDR.KOIN, args)])));
  await bot.aggScan();
  assert.strictEqual(bot.agg.koin, String(2n * E8));
});

test('payer must be the account that paid for the transaction (header and receipt agree)', async () => {
  const t = tx(USER, [xfer(ADDR.KOIN, pb(USER, BOT, 2n * E8)), swap], [ev(ADDR.KOIN, pb(USER, BOT, 2n * E8))]);
  t.receipt.payer = OTHER;
  const { bot } = makeBot(h(t));
  await bot.aggScan();
  assert.strictEqual(bot.agg.koin, '0');
});

test('a fee token with no price for over a day is never dropped (unknown is not dust); it waits', async () => {
  const { bot, chain } = makeBot(h(tx(USER, [xfer(X, pb(USER, BOT, 5000n * E8)), swap], [ev(X, pb(USER, BOT, 5000n * E8))])));
  bot._fetchPairs = async () => []; // KoinDX API returns nothing
  await bot.aggCheck();
  assert.strictEqual(bot.agg.small[X], undefined);
  bot.lastAgg = 0;
  const realNow = Date.now; Date.now = () => realNow() + 3 * 864e5;
  try { await bot.aggCheck(); } finally { Date.now = realNow; }
  assert.strictEqual(bot.agg.owed[X], String(5000n * E8), 'still owed after 3 days without a price');
  assert.strictEqual(bot.agg.small[X], undefined, 'never counted as dust');
  assert.strictEqual(chain.sent.length, 0);
  // after a week with no price at all it stops being tracked
  bot.lastAgg = 0; Date.now = () => realNow() + 8 * 864e5;
  try { await bot.aggCheck(); } finally { Date.now = realNow; }
  assert.strictEqual(bot.agg.owed[X], undefined);
});

test('20 unpriceable fee tokens never lock out a later real fee', async () => {
  const toks = Array.from({ length: 20 }, (_, i) => utils.encodeBase58(new Uint8Array(25).fill(120 + i)));
  const REAL = utils.encodeBase58(new Uint8Array(25).fill(99));
  const { bot } = makeBot([]);
  bot._fetchListed = async () => new Set([X, REAL, ...toks]);
  for (const t of toks) bot.aggOwe(t, 1n); // as if booked one by one (one fee per transaction)
  bot.lastAgg = 0; await bot.aggCheck();   // no route for any of them: all unpriced
  assert.strictEqual(Object.keys(bot.agg.unpriced).length, 20);
  bot.chain.history.push({ seq_num: '0', trx: tx(USER, [xfer(REAL, pb(USER, BOT, 5n * E8)), swap], [ev(REAL, pb(USER, BOT, 5n * E8))]) });
  await bot.aggScan();
  assert.strictEqual(bot.agg.owed[REAL], String(5n * E8), 'the real fee is booked');
  assert.strictEqual(Object.keys(bot.agg.owed).length, 20);
});

// AB-079: the conversion minimum never comes from a fallback node alone
const feeHist = () => h(tx(USER, [xfer(X, pb(USER, BOT, 300n * E8)), swap], [ev(X, pb(USER, BOT, 300n * E8))])); // ~30 KOIN
const sentMinOut = c => { const s = c.sent[0].find(o => o.kind === 'swap'); return s && s.minOut; };

test('AB-079: a fallback node answering inflated reserves does not set the minimum: it comes from the primary node', async () => {
  const honest = makeBot(feeHist());
  await honest.bot.aggCheck();
  const lied = makeBot(feeHist());
  const real = lied.chain.reserves;
  lied.chain.reserves = async () => ({ a: 100000n * E8, b: 20000n * E8 }); // what a lying fallback says: X worth twice as much
  lied.chain.primaryPool = async p => ({ ...(await real(p)), token0: X });
  await lied.bot.aggCheck();
  assert.strictEqual(lied.chain.sent.length, 1);
  assert.ok(sentMinOut(honest.chain) > 0n);
  assert.strictEqual(sentMinOut(lied.chain), sentMinOut(honest.chain), 'the minimum is the one the primary node prices');
  // and a fallback that flips token0 (so the reserves read backwards) changes nothing either
  const flipped = makeBot(feeHist());
  flipped.chain.token0 = async () => ADDR.KOIN;
  flipped.chain.primaryPool = async p => ({ ...(await real(p)), token0: X });
  await flipped.bot.aggCheck();
  assert.strictEqual(sentMinOut(flipped.chain), sentMinOut(honest.chain));
});

test('AB-079: primary node down: the token waits, even when a second node agrees (a fallback never sets the minimum)', async () => {
  const down = async () => { throw new Error('fetch failed'); };
  for (const verify of [async () => ({ ok: true, sources: 1 }), async () => ({ ok: true, sources: 2, bad: [] }), async () => ({ ok: false, sources: 2, bad: [{ pair: 'PAIRX' }] })]) {
    const m = makeBot(feeHist());
    m.chain.primaryPool = down; m.chain.verify = verify;
    m.chain.token0 = async () => ADDR.KOIN; // and a fallback flipping the token order changes nothing
    await m.bot.aggCheck();
    assert.strictEqual(m.chain.sent.length, 0, 'waits');
    assert.strictEqual(m.bot.agg.owed[X], String(300n * E8), 'still owed');
  }
  const noPrimary = makeBot(feeHist());
  delete noPrimary.chain.primaryPool;
  await noPrimary.bot.aggCheck();
  assert.strictEqual(noPrimary.chain.sent.length, 0, 'a chain with no primary read: waits (fails closed)');
  // the primary node back: converted with no restart
  noPrimary.chain.primaryPool = async p => ({ ...(await noPrimary.chain.reserves(p)), token0: X });
  noPrimary.bot.lastAgg = 0; await noPrimary.bot.aggCheck();
  assert.strictEqual(noPrimary.chain.sent.length, 1, 'primary answers again: converted');
});

test('AB-079: our own pool fee comes from the primary node too (a fallback saying 90% fee cannot lower the minimum); over 300 bps waits', async () => {
  // fee tokens of our own pools go into the pools, so an own pool shows up in a conversion as a hop: priced directly here
  const OWN = 'own:1PoolPoolPoolPoolPoolPoolPoolPoolP:' + X + ':' + ADDR.KOIN;
  const ownBot = fee => {
    const m = makeBot(feeHist(), { ownPools: { contract: '1PoolPoolPoolPoolPoolPoolPoolPoolP' } });
    m.bot._fetchPairs = async () => [];
    m.bot.ownPairs = async () => [[X, 'koin']];
    m.chain.ownPools = async () => [{ id: OWN, venue: 'own', feeBps: fee, t0: X, t1: 'koin', d0: 8, d1: 8, r0: 100000, r1: 10000, usd: 1e9 }];
    m.chain.primaryPool = async () => ({ a: 100000n * E8, b: 10000n * E8, token0: X, feeBps: 30 });
    return m;
  };
  const amt = 300n * E8;
  const honest = ownBot(30), lied = ownBot(9000);
  const hr = await honest.bot.aggRoute(X, amt), lr = await lied.bot.aggRoute(X, amt);
  assert.ok(lr.plan.amountOut < hr.plan.amountOut / 5n, 'the fallback fee makes the first price low');
  const hp = await honest.bot.aggPrimaryRoute(hr, amt), lp = await lied.bot.aggPrimaryRoute(lr, amt);
  assert.ok(hp.plan.amountOut > 0n);
  assert.strictEqual(lp.plan.amountOut, hp.plan.amountOut, 'the fee the primary node reports is used');
  assert.strictEqual(lp.hops[0].feeBps, 30);
  for (const bad of [301, -1, 2.5, undefined]) {
    lied.chain.primaryPool = async () => ({ a: 100000n * E8, b: 10000n * E8, token0: X, feeBps: bad });
    assert.strictEqual(await lied.bot.aggPrimaryRoute(lr, amt), null, `fee ${bad}: waits`);
  }
});

test('AB-079 chain: primaryPool reads the first node only (never fails over); reserves() still fails over', async () => {
  const http = require('http');
  const dead = http.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const deadPort = dead.address().port; await new Promise(r => dead.close(r));
  const T0 = utils.encodeBase58(utils.decodeBase58(X));
  const T1 = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK'; // AB-134: the pair's second token (get_tokens field 2) is read too
  const answer = ep => ep === 0x6d0c5abf ? Buffer.from([0x10, ...varint(7n), 0x18, ...varint(9n)]) : Buffer.from([0x0a, enc(T0).length, ...enc(T0), 0x12, enc(T1).length, ...enc(T1)]);
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { const j = JSON.parse(b); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { result: answer(j.params.entry_point).toString('base64url') } })); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const good = `http://127.0.0.1:${srv.address().port}`, bad = `http://127.0.0.1:${deadPort}`;
  try {
    const failing = makeChain([bad, good]);
    assert.deepStrictEqual(await failing.reserves('1PairPairPairPairPairPairPairPair'), { a: 7n, b: 9n }, 'reserves fail over to the second node');
    await assert.rejects(failing.primaryPool('1PairPairPairPairPairPairPairPair'), /fetch failed|ECONNREFUSED/i, 'the primary read does not');
    assert.deepStrictEqual(await makeChain([good, bad]).primaryPool('1PairPairPairPairPairPairPairPair'), { a: 7n, b: 9n, token0: T0, token1: T1 });
  } finally { srv.close(); }
});
