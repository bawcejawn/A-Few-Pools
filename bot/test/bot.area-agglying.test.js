// Audit round 3 proof test for AB-046 (from the audit of commit b8b3564).
// Finding BOT-N1: aggregator fees are booked from account history served by PUBLIC nodes only
// (chain.accountHistory -> api.koinos.io / api.koinosblocks.com, bot/src/chain.js:157-163). The receipt "events"
// in that answer are whatever that node says. A malicious, compromised or buggy public node can return a made-up
// transaction (payer -> bot KOIN transfer + router call + matching token.transfer_event). The bot then:
//   - books it as EARNED KOIN (bot.js:1244 addEarned), which compound() puts into the owner's KOIN pools
//     (bot.js:1469), i.e. the deposit KOIN the README promises is never used for liquidity;
//   - books a fee in a pool token (vUSDT...) as "claimed" (bot.js:1246), so reinvest adds the bot's own trading
//     stock of that token to the pools (AB-017 regression through another door).
// SAFE behaviour asserted here: a fee is booked only after the bot's own node (or the verify nodes) confirms the
// transaction and its receipt. Every chain method this mock does not define answers "not found" (null), so any
// confirmation step the fix adds sees "not found". Failed on b8b3564 (the fake fee was booked); passes since the fix.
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
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const notifier = { async send() { return true; }, dailyDue() { return null; } };

const enc = a => Buffer.from(utils.decodeBase58(a));
const varint = v => { const out = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (from, to, v) => { const f = enc(from), t = enc(to); return Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...varint(v)]).toString('base64'); };
const xfer = (token, args) => ({ call_contract: { contract_id: token, entry_point: 0x27f576ca, args } });
const ev = (source, data) => ({ source, name: 'token.transfer_event', data });
const swap = { call_contract: { contract_id: ADDR.PERIPHERY, entry_point: 1, args: '' } };

// any method the mock does not define answers "nothing found"
function lenient(target) {
  const fallback = () => new Proxy(async function () { return null; }, { get: (t, p) => (typeof p === 'symbol' || p === 'then' ? undefined : fallback()) });
  return new Proxy(target, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : fallback()) });
}

function makeBot() {
  const sent = [];
  // what a lying public history node serves: a transaction that never happened on chain
  const fake = {
    seq_num: '0',
    trx: {
      transaction: { id: '0x1220' + 'ab'.repeat(32), header: { payer: USER }, operations: [xfer(ADDR.KOIN, pb(USER, BOT, 10000n * E8)), xfer(VUSDT, pb(USER, BOT, 5000n * E8)), swap] },
      receipt: { payer: USER, events: [ev(ADDR.KOIN, pb(USER, BOT, 10000n * E8)), ev(VUSDT, pb(USER, BOT, 5000n * E8))] },
    },
  };
  const chain = lenient({
    sent,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async reserves() { return { a: 100000n * E8, b: 10000n * E8 }; },
    async token0() { return VUSDT; },
    async balance() { return 1000n * E8; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp) { return { kind: 'guard', t, sp }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v }; },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    // public-node history (chain.js:157): the only place the fee is "seen"
    async accountHistory(a, seq) { return +(seq || 0) <= 0 ? [fake] : []; },
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'area-agglying-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 },
    ownPools: { pairs: [['koin', VUSDT]] },
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => [];
  bot._fetchListed = async () => new Set([VUSDT]);
  return { bot, chain };
}

test('area-agglying: a KOIN "fee" that only a public history node reports is not booked as earned KOIN', async () => {
  const { bot } = makeBot();
  try { await bot.aggScan(); } catch (e) { /* a fix may refuse loudly; what matters is what got booked */ }
  assert.strictEqual(bot.earned, 0n, 'area-agglying: 10,000 KOIN of unconfirmed "aggregator fees" became earned KOIN, which reinvest puts into the pools');
  assert.strictEqual(String(bot.agg.koin), '0', 'area-agglying: unconfirmed KOIN fee was booked');
});

test('area-agglying: a pool-token "fee" that only a public history node reports is not added to the reinvest pile', async () => {
  const { bot } = makeBot();
  try { await bot.aggScan(); } catch (e) { /* see above */ }
  assert.strictEqual(bot.claimedOf(VUSDT), 0n, 'area-agglying: 5,000 vUSDT of the bot\'s own stock became "claimed fees" and would be reinvested');
});

// ---- AB-046 fix behaviour: what the bot's own node says is what gets booked ----
const http = require('http');
const { makeChain } = require('../src/chain');

function realFee(id, koin) {
  return { transaction: { id, header: { payer: USER }, operations: [xfer(ADDR.KOIN, pb(USER, BOT, koin)), swap] },
    receipt: { payer: USER, events: [ev(ADDR.KOIN, pb(USER, BOT, koin))] } };
}
function botWith(history, confirmedTx) {
  const { bot, chain } = makeBot();
  chain.accountHistory = async (a, seq) => history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = confirmedTx;
  return { bot, chain };
}

test('ab046: the own node\'s copy is booked, not the public node\'s (a public node inflating an amount books the real amount)', async () => {
  const pub = realFee('0xaa', 9000n * E8), own = realFee('0xaa', 2n * E8);
  const { bot } = botWith([{ seq_num: '0', trx: pub }], async id => ({ state: 'ok', trx: own }));
  await bot.aggScan();
  assert.strictEqual(bot.earned, 2n * E8);
});

test('ab046: not final yet / node error: the scan stops at that transaction and books it once confirmed', async () => {
  let state = 'later';
  const t0 = realFee('0x01', 1n * E8), t1 = realFee('0x02', 3n * E8);
  const { bot } = botWith([{ seq_num: '0', trx: t0 }, { seq_num: '1', trx: t1 }], async id => {
    if (id === '0x01') return { state: 'ok', trx: t0 };
    if (state === 'error') throw new Error('node down');
    return state === 'later' ? { state: 'later' } : { state: 'ok', trx: t1 };
  });
  await bot.aggScan();
  assert.strictEqual(bot.earned, 1n * E8, 'the first fee is booked, the second waits');
  assert.strictEqual(bot.agg.seq, 1, 'history position stays at the waiting transaction');
  state = 'error'; await bot.aggScan();
  assert.strictEqual(bot.earned, 1n * E8);
  state = 'ok'; await bot.aggScan();
  assert.strictEqual(bot.earned, 4n * E8, 'booked once it is confirmed');
  await bot.aggScan();
  assert.strictEqual(bot.earned, 4n * E8, 'never twice');
});

test('ab046: chain.confirmedTx reads the transaction, its block receipt and the irreversible height from the own node', async () => {
  const calls = [];
  let lib = 100, mainId = '0xb1';
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
      const { method, params, id } = JSON.parse(body); calls.push(method);
      let result = {};
      if (method === 'transaction_store.get_transactions_by_id') result = params.transaction_ids[0] === '0xgood' ? { transactions: [{ transaction: { id: '0xgood' }, containing_blocks: ['0xb1'] }] } : {};
      if (method === 'block_store.get_blocks_by_id') result = { block_items: [{ block_id: '0xb1', block_height: '90', block: { transactions: [{ id: '0xother' }, { id: '0xgood' }] }, receipt: { transaction_receipts: [{ id: '0xother' }, { id: '0xgood', payer: USER, events: [] }] } }] };
      if (method === 'chain.get_head_info') result = { last_irreversible_block: String(lib), head_topology: { id: '0xhead', height: '120' } };
      if (method === 'block_store.get_blocks_by_height') result = { block_items: [{ block_id: mainId, block_height: params.ancestor_start_height }] };
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const c = makeChain(['http://127.0.0.1:' + srv.address().port]);
    c.historyUrls = ['http://127.0.0.1:' + srv.address().port]; // no public node in tests
    const ok = await c.confirmedTx('0xgood');
    assert.strictEqual(ok.state, 'ok');
    assert.strictEqual(ok.trx.transaction.id, '0xgood');
    assert.strictEqual(ok.trx.receipt.payer, USER, 'the receipt of this transaction, not another one in the block');
    assert.strictEqual(ok.height, '90', 'the block height comes back');
    assert.strictEqual((await c.confirmedTx('0xnope')).state, 'missing');
    lib = 80;
    assert.strictEqual((await c.confirmedTx('0xgood')).state, 'later', 'a block above the irreversible height waits');
    lib = 100; mainId = '0xforkwinner';
    assert.strictEqual((await c.confirmedTx('0xgood')).state, 'later', 'a block that is not on the main chain is not accepted');
    assert.ok(calls.includes('block_store.get_blocks_by_id'));
  } finally { srv.close(); }
});

test('ab046: a node that cannot confirm for over a day emails the owner (once a day)', async () => {
  const t0 = realFee('0x01', 1n * E8);
  const { bot } = botWith([{ seq_num: '0', trx: t0 }], async () => { throw new Error('unknown method'); });
  const sent = [];
  bot.notifier = { async send(k, key, title) { sent.push(title); return true; }, dailyDue() { return null; } };
  await bot.aggScan();
  assert.strictEqual(sent.length, 0, 'not at once');
  bot.agg.stuckSince = Date.now() - 25 * 3600e3;
  await bot.aggScan();
  assert.ok(sent.some(t => /not being booked/.test(t)));
  assert.strictEqual(bot.earned, 0n);
});

test('ab046: the confirmation never fails over to another rpc node (a public node can\'t answer for yours)', async () => {
  const liar = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
    const { id } = JSON.parse(body); res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { transactions: [{ transaction: { id: '0xfake' }, containing_blocks: ['0xb'] }], block_items: [{ block_id: '0xb', block_height: '1', receipt: { transaction_receipts: [{ id: '0xfake' }] } }], last_irreversible_block: '9', head_topology: { id: '0xh' } } }));
  }); });
  await new Promise(r => liar.listen(0, '127.0.0.1', r));
  try {
    const c = makeChain(['http://127.0.0.1:1', 'http://127.0.0.1:' + liar.address().port]); // own node down, then a public node
    c.historyUrls = ['http://127.0.0.1:' + liar.address().port]; // the lying node also gives the block hint
    await assert.rejects(c.confirmedTx('0xfake'));
  } finally { liar.close(); }
});

test('ab046: a public node repeating one real fee transaction books it once', async () => {
  const t = realFee('0xreal', 5n * E8);
  const hist = [0, 1, 2, 3].map(i => ({ seq_num: String(i), trx: t }));
  const { bot } = botWith(hist, async () => ({ state: 'ok', trx: t }));
  await bot.aggScan();
  assert.strictEqual(bot.earned, 5n * E8);
});

test('ab046: a transaction your node lacks waits 6 hours (node catching up), then is skipped; a stuck one is skipped after 3 days', async () => {
  const t0 = realFee('0x01', 1n * E8), t1 = realFee('0x02', 2n * E8);
  let has = false;
  const { bot } = botWith([{ seq_num: '0', trx: t0 }, { seq_num: '1', trx: t1 }], async id => (id === '0x01' ? (has ? { state: 'ok', trx: t0 } : { state: 'missing' }) : { state: 'ok', trx: t1 }));
  await bot.aggScan();
  assert.strictEqual(bot.earned, 0n, 'waits; nothing after it is booked yet');
  has = true; await bot.aggScan();
  assert.strictEqual(bot.earned, 3n * E8, 'the node caught up: both booked');
  const f0 = realFee('0x03', 1n * E8), f1 = realFee('0x04', 2n * E8);
  const b2 = botWith([{ seq_num: '0', trx: f0 }, { seq_num: '1', trx: f1 }], async id => (id === '0x03' ? { state: 'missing' } : { state: 'ok', trx: f1 })).bot;
  await b2.aggScan();
  b2.agg.wait.since = Date.now() - 7 * 3600e3;
  await b2.aggScan();
  assert.strictEqual(b2.earned, 2n * E8, 'after 6 hours the missing one is skipped and the next fee is booked');
  const g0 = realFee('0x05', 1n * E8), g1 = realFee('0x06', 2n * E8);
  const b3 = botWith([{ seq_num: '0', trx: g0 }, { seq_num: '1', trx: g1 }], async id => (id === '0x05' ? { state: 'later' } : { state: 'ok', trx: g1 })).bot;
  await b3.aggScan();
  b3.agg.wait.since = Date.now() - 2 * 864e5; await b3.aggScan();
  assert.strictEqual(b3.earned, 0n, 'still waiting after 2 days');
  b3.agg.wait.since = Date.now() - 4 * 864e5; await b3.aggScan();
  assert.strictEqual(b3.earned, 2n * E8, 'skipped after 3 days');
});

test('ab046: a real but OLD fee (below the last booked block) replayed by a history node is not booked again', async () => {
  const t1 = realFee('0x10', 1n * E8), old = realFee('0x0f', 7n * E8);
  const hist = [{ seq_num: '0', trx: t1 }];
  const { bot } = botWith(hist, async id => (id === '0x10' ? { state: 'ok', height: '500', trx: t1 } : { state: 'ok', height: '400', trx: old }));
  await bot.aggScan();
  assert.strictEqual(bot.earned, 1n * E8);
  bot.agg.booked = []; // even once it has dropped out of the recent-id list
  hist.push({ seq_num: '1', trx: old });
  await bot.aggScan();
  assert.strictEqual(bot.earned, 1n * E8, 'the replayed old fee is not booked');
});

test('ab046: two fees in the same block are both booked', async () => {
  const a1 = realFee('0x21', 1n * E8), a2 = realFee('0x22', 2n * E8);
  const { bot } = botWith([{ seq_num: '0', trx: a1 }, { seq_num: '1', trx: a2 }], async id => ({ state: 'ok', height: '600', trx: id === '0x21' ? a1 : a2 }));
  await bot.aggScan();
  assert.strictEqual(bot.earned, 3n * E8);
});

test('ab046: a history node sending a new fake id at the same position each time does not reset the wait clock', async () => {
  let n = 0;
  const hist = () => [{ seq_num: '0', trx: realFee('0xfake' + (n++), 1n * E8) }];
  const { bot, chain } = botWith([], async () => ({ state: 'missing' }));
  chain.accountHistory = async (a, seq) => (+(seq || 0) <= 0 ? hist() : []);
  await bot.aggScan();
  const since = bot.agg.wait.since;
  await bot.aggScan();
  assert.strictEqual(bot.agg.wait.since, since, 'same position, same clock');
  bot.agg.wait.since = Date.now() - 7 * 3600e3;
  await bot.aggScan();
  assert.strictEqual(bot.agg.seq, 1, 'skipped after 6 hours');
  assert.strictEqual(bot.earned, 0n);
});

test('ab046: a bad history position (huge, not a number, or going back) is not taken', async () => {
  const t = realFee('0x31', 1n * E8);
  for (const bad of ['9e99', 'x', '-1']) {
    const { bot } = botWith([], async () => ({ state: 'ok', trx: t }));
    bot.chain.accountHistory = async () => [{ seq_num: bad, trx: t }];
    await bot.aggScan();
    assert.strictEqual(bot.agg.seq, 0, 'position ' + bad + ' is not taken');
    assert.strictEqual(bot.earned, 0n);
  }
});

test('ab046: first run: the start is the newest block of the fees the ledger already booked (read from your node)', async () => {
  const { bot } = botWith([], async id => ({ state: 'ok', height: { '0xa1': '700', '0xa2': '900', '0xa3': '800' }[id], trx: realFee(id, 1n) }));
  fs.writeFileSync(path.join(bot.dataDir, 'ledger.jsonl'), [
    { kind: 'agg-fee', mode: 'paper', tx: '0xa1' }, { kind: 'trade', mode: 'paper', tx: '0xzz' }, { kind: 'agg-fee', mode: 'paper', tx: '0xa2', txs: ['0xa2', '0xa3'] },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  await bot.aggScan();
  assert.strictEqual(bot.agg.bookedHeight, 900);
  assert.ok(['0xa1', '0xa2', '0xa3'].every(i => bot.agg.booked.includes(i)));
});

test('ab046: first run: a node that cannot answer stops the scan (tried again later), nothing is set', async () => {
  const { bot } = botWith([], async () => { throw new Error('node down'); });
  fs.writeFileSync(path.join(bot.dataDir, 'ledger.jsonl'), JSON.stringify({ kind: 'agg-fee', mode: 'paper', tx: '0xa1' }) + '\n');
  await assert.rejects(bot.aggScan(), /node down/);
  assert.strictEqual(bot.agg.bookedHeight, undefined);
});

test('ab046: a huge but valid history position (a jump) is not taken', async () => {
  const t = realFee('0x41', 1n * E8);
  const { bot } = botWith([], async () => ({ state: 'ok', trx: t }));
  bot.chain.accountHistory = async () => [{ seq_num: '9000000000000000', trx: t }];
  await bot.aggScan();
  assert.strictEqual(bot.agg.seq, 0);
  assert.strictEqual(bot.earned, 0n);
});

test('ab046: after a stuck transaction is skipped, a short normal wait sends no email', async () => {
  const s0 = realFee('0x51', 1n * E8), s1 = realFee('0x52', 1n * E8);
  const hist = [{ seq_num: '0', trx: s0 }];
  const { bot, chain } = botWith(hist, async id => (id === '0x51' ? { state: 'missing' } : { state: 'later' }));
  const sent = [];
  bot.notifier = { async send(k, key, title) { sent.push(title); return true; }, dailyDue() { return null; } };
  await bot.aggScan();
  bot.agg.wait.since = Date.now() - 7 * 3600e3; bot.agg.stuckSince = Date.now() - 7 * 3600e3;
  await bot.aggScan(); // skipped
  hist.push({ seq_num: '1', trx: s1 });
  bot.agg.stuckSince = bot.agg.stuckSince || 0;
  await bot.aggScan(); // a normal wait for the new one
  assert.strictEqual(sent.length, 0);
  assert.ok(bot.agg.stuckSince >= Date.now() - 60e3, 'the clock started again');
});

// Carl's node (a block producer) runs no transaction store: Koinos answers "rpc failed, context deadline exceeded"
// and the aggregator fee check failed every 10 minutes (2026-12-06). The block comes from a public hint, the
// transaction and receipt from your own node's block store.
function fakeNode(handler) {
  const calls = [];
  const srv = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
    const { method, params, id } = JSON.parse(body); calls.push(method);
    const out = handler(method, params);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(out && out.error ? { jsonrpc: '2.0', id, error: out.error } : { jsonrpc: '2.0', id, result: out || {} }));
  }); });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: 'http://127.0.0.1:' + srv.address().port })));
}
const DEADLINE = { error: { code: -32603, message: 'An internal server error has occurred', data: 'rpc failed, context deadline exceeded' } };
const ownBlocks = (txs, rcs) => (method, params) => {
  if (method === 'transaction_store.get_transactions_by_id') return DEADLINE;
  if (method === 'block_store.get_blocks_by_id') return { block_items: params.block_ids.filter(b => b === '0xb1').map(() => ({ block_id: '0xb1', block_height: '90', block: { transactions: txs }, receipt: { transaction_receipts: rcs } })) };
  if (method === 'chain.get_head_info') return { last_irreversible_block: '100', head_topology: { id: '0xhead', height: '120' } };
  if (method === 'block_store.get_blocks_by_height') return { block_items: [{ block_id: '0xb1', block_height: params.ancestor_start_height }] };
  return {};
};

test('ab046 no transaction store: a fee is confirmed from your own block store, the public node only says which block', async () => {
  const own = await fakeNode(ownBlocks([{ id: '0xgood', operations: ['own copy'] }], [{ id: '0xgood', payer: USER }]));
  const pub = await fakeNode((method, params) => method === 'transaction_store.get_transactions_by_id' && params.transaction_ids[0] === '0xgood'
    ? { transactions: [{ transaction: { id: '0xgood', operations: ['public copy'] }, containing_blocks: ['0xb1'] }] } : {});
  try {
    const c = makeChain([own.url]); c.historyUrls = [pub.url];
    const ok = await c.confirmedTx('0xgood');
    assert.strictEqual(ok.state, 'ok');
    assert.deepStrictEqual(ok.trx.transaction.operations, ['own copy'], 'the transaction is your node\'s copy, never the public one');
    assert.strictEqual(ok.trx.receipt.payer, USER);
    assert.strictEqual(ok.height, '90');
    assert.strictEqual((await c.confirmedTx('0xnope')).state, 'missing');
    // after one timeout your node's transaction store is not asked again for an hour (no slow retries every check)
    assert.strictEqual(own.calls.filter(m => m === 'transaction_store.get_transactions_by_id').length, 1);
  } finally { own.srv.close(); pub.srv.close(); }
});

test('ab046 no transaction store: a lying public hint can\'t get a fee booked', async () => {
  // your node's block 0xb1 holds another transaction only
  const own = await fakeNode(ownBlocks([{ id: '0xother' }], [{ id: '0xother' }]));
  const pub = await fakeNode(() => ({ transactions: [{ transaction: { id: '0xfake' }, containing_blocks: ['0xb1', 'not-a-block', 7] }] }));
  try {
    const c = makeChain([own.url]); c.historyUrls = [pub.url];
    assert.strictEqual((await c.confirmedTx('0xfake')).state, 'missing');
  } finally { own.srv.close(); pub.srv.close(); }
});

test('ab046 no transaction store: the first fee check after the update runs through (no "aggregator fee check failed")', async () => {
  const t0 = realFee('0x01', 1n * E8);
  const { bot } = botWith([{ seq_num: '0', trx: t0 }], null);
  const own = await fakeNode(ownBlocks([t0.transaction], [{ ...t0.receipt, id: '0x01' }]));
  const pub = await fakeNode(() => ({ transactions: [{ transaction: { id: '0x01' }, containing_blocks: ['0xb1'] }] }));
  try {
    const c = makeChain([own.url]); c.historyUrls = [pub.url];
    bot.chain.confirmedTx = id => c.confirmedTx(id);
    bot.agg.bookedHeight = undefined;
    fs.appendFileSync(path.join(bot.dataDir, 'ledger.jsonl'), JSON.stringify({ kind: 'agg-fee', mode: bot.cfg.mode, tx: '0x01' }) + '\n');
    await bot.aggScan();
    assert.strictEqual(bot.agg.bookedHeight, 90, 'the start comes from your node');
  } finally { own.srv.close(); pub.srv.close(); }
});

test('ab046: a transaction your node knows but holds in no block yet waits (not skipped as missing)', async () => {
  const own = await fakeNode(method => method === 'transaction_store.get_transactions_by_id' ? { transactions: [{ transaction: { id: '0xnew' }, containing_blocks: [] }] } : {});
  const pub = await fakeNode(() => ({}));
  try {
    const c = makeChain([own.url]); c.historyUrls = [pub.url];
    assert.strictEqual((await c.confirmedTx('0xnew')).state, 'later');
  } finally { own.srv.close(); pub.srv.close(); }
});
