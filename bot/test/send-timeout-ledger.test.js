// W9a (TASKS.md, found 2026-12-05): if a loop's send timed out but the transaction did land, the bot never wrote the
// loop to the ledger (and a retry got "invalid account nonce"). Now a send that times out is looked up by its id:
// in a block = booked once; reverted = refused as usual; not found yet = watched for 10 minutes and booked if it lands.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR, makeChain, DEADLINE } = require('../src/chain');
const koilib = require('koilib');
const { Signer } = koilib;

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-w9a-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const T = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
const TIMEOUT = 'node timeout: no answer to chain.submit_transaction in 60 s (not sent again: it may still go through; check the transaction before retrying)';

// one paying KOIN loop (KOIN -> X in pool A, X -> KOIN in pool B)
function setup() {
  const pools = ['A', 'B'].map(side => ({ id: side + '_' + T, token0: { id: 'koin', decimals: 8 }, token1: { id: T, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' }));
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: T }, { address: 'koin' }] } : { result: pools }) });
  const sent = [];
  const chain = {
    sent, fate: () => ({ state: 'missing' }), lookups: 0,
    async head() { return { height: Date.now() } },
    async reserves(id) { return id.startsWith('A_') ? { a: 10000n * E8, b: 10500n * E8 } : { a: 10500n * E8, b: 10000n * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' ? 1000n * E8 : 0n },
    async mana() { return 1000n * E8 },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async send(signer, ops) { sent.push(ops); throw Object.assign(new Error(TIMEOUT), { txId: '0xslow', maybeSent: true, nodeTimeout: true }); },
    async confirmedTx(id, opts) { chain.lookups++; assert.deepStrictEqual(opts, { final: false }, 'a landed send counts at once, not after finality'); assert.strictEqual(id, '0xslow'); return chain.fate(); },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.settleWaitMs = 1;
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  bot.records = [];
  const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain, done: () => { global.fetch = origFetch; } };
}
const landed = (reverted = false) => ({ state: 'ok', height: '100', trx: { transaction: { id: '0xslow' }, receipt: { id: '0xslow', rc_used: '600000000', ...(reverted ? { reverted: true } : {}) } } });
const loopRows = b => b.records.filter(r => r.kind === 'loop');

test('a send that timed out but landed is booked once, with its transaction id and mana', async () => {
  const { bot, chain, done } = setup();
  chain.fate = () => landed();
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.sent.length, 1, 'sent once, never sent again');
    const rows = loopRows(bot);
    assert.strictEqual(rows.length, 1, 'the loop is in the ledger');
    assert.strictEqual(rows[0].tx, '0xslow');
    assert.strictEqual(rows[0].late, true);
    assert.strictEqual(rows[0].manaUsed, 6);
    assert.strictEqual(bot.stats.loops, 1);
    assert.ok(bot.records.some(r => r.kind === 'send-late-ok' && r.tx === '0xslow'));
    await bot.settlePending();
    assert.strictEqual(loopRows(bot).length, 1, 'never booked twice');
  } finally { done(); }
});

test('a send that timed out and lands a few blocks later is still booked, once', async () => {
  const { bot, chain, done } = setup();
  try {
    await assert.rejects(bot.loopCheck(), /node timeout/, 'not found yet: the error goes up as before (the tick logs it)');
    assert.strictEqual(loopRows(bot).length, 0);
    assert.ok(bot.records.some(r => r.kind === 'send-unknown' && r.tx === '0xslow'));
    assert.ok(chain.lookups >= 2, 'looked up for a few blocks before giving up for now');
    await bot.settlePending(); // still not in a block
    assert.strictEqual(loopRows(bot).length, 0);
    chain.fate = () => landed();
    await bot.settlePending();
    const rows = loopRows(bot);
    assert.strictEqual(rows.length, 1, 'booked when it showed up');
    assert.strictEqual(rows[0].tx, '0xslow');
    assert.strictEqual(rows[0].late, true);
    assert.strictEqual(bot.stats.loops, 1);
    await bot.settlePending();
    assert.strictEqual(loopRows(bot).length, 1, 'never booked twice');
  } finally { done(); }
});

test('a timed-out send that reverted is a refusal: nothing booked, the loop is parked as usual', async () => {
  const { bot, chain, done } = setup();
  chain.fate = () => landed(true);
  try {
    await bot.loopCheck();
    assert.strictEqual(loopRows(bot).length, 0);
    assert.ok(bot.records.some(r => r.kind === 'loop-refused'));
    assert.ok(bot.records.some(r => r.kind === 'send-late-reverted'));
    assert.strictEqual(bot.stats.loops, 0);
  } finally { done(); }
});

test('a timed-out send that never lands is dropped after 10 minutes, with nothing booked', async () => {
  const { bot, done } = setup();
  try {
    await assert.rejects(bot.loopCheck(), /node timeout/);
    bot.unsettled.get('0xslow').at = Date.now() - 601e3;
    await bot.settlePending();
    assert.strictEqual(bot.unsettled.size, 0);
    assert.ok(bot.records.some(r => r.kind === 'send-lost' && r.tx === '0xslow'));
    assert.strictEqual(loopRows(bot).length, 0);
  } finally { done(); }
});

test('a node that cannot say where the transaction is never books it and never throws from the check', async () => {
  const { bot, chain, done } = setup();
  chain.fate = () => { throw new Error('fetch failed'); };
  try {
    await assert.rejects(bot.loopCheck(), /node timeout/);
    await bot.settlePending();
    assert.strictEqual(loopRows(bot).length, 0);
    assert.strictEqual(bot.unsettled.size, 1, 'still watched');
  } finally { done(); }
});

test('other errors are unchanged: a plain chain refusal is not looked up', async () => {
  const { bot, chain, done } = setup();
  chain.send = async () => { throw new Error('transaction reverted (min-return not met); nothing traded'); };
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.lookups, 0);
    assert.ok(bot.records.some(r => r.kind === 'loop-refused'));
  } finally { done(); }
});

// a fake node network under the real koilib Provider (so resilient() and timed() run as on the PC)
async function withNodes(answer, fn) {
  const P = koilib.Provider.prototype, orig = P.call;
  // like koilib: a failed fetch moves this provider on to its next node
  P.call = async function (m, p) {
    try { return await answer(this.rpcNodes[this.currentNodeId], m, p); }
    catch (e) { if (/fetch failed/.test(e.message)) this.currentNodeId = (this.currentNodeId + 1) % this.rpcNodes.length; throw e; }
  };
  const keep = setInterval(() => {}, 1000);
  try { return await fn(); } finally { P.call = orig; clearInterval(keep); }
}
const basics = (m) => m === 'chain.get_account_rc' ? { rc: '100000000000' } : m === 'chain.get_account_nonce' ? { nonce: 'KAE=' } : m === 'chain.get_chain_id' ? { chain_id: 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==' } : undefined;
const s = Signer.fromSeed('w9a test seed, not a real key');
const ops = [{ call_contract: { contract_id: ADDR.KOIN, entry_point: 1, args: '' } }];

test('a node that never answers a send: the error carries the transaction id (through the real deadline wrapper)', async () => {
  const old = { ...DEADLINE }; DEADLINE.submitMs = 40;
  try {
    await withNodes((node, m) => basics(m) ?? (m === 'chain.submit_transaction' ? new Promise(() => {}) : Promise.reject(new Error('unexpected ' + m))), async () => {
      const e = await makeChain(['http://a', 'http://b']).send(s, ops).then(() => null, x => x);
      assert.ok(e && e.maybeSent === true && /^0x1220[0-9a-f]{64}$/.test(e.txId), String(e && e.message));
      assert.match(e.message, /not sent again/);
    });
  } finally { Object.assign(DEADLINE, old); }
});

test('send fails on one node\'s hiccup, the next node says "nonce": maybe sent (the first node may have taken it)', async () => {
  await withNodes((node, m) => {
    const b = basics(m); if (b) return b;
    if (m === 'chain.submit_transaction') throw new Error(node === 'http://a' ? 'fetch failed' : 'invalid account nonce');
    throw new Error('unexpected ' + m);
  }, async () => {
    const e = await makeChain(['http://a', 'http://b']).send(s, ops).then(() => null, x => x);
    assert.ok(e && e.maybeSent === true && e.txId, 'looked up, so a landed loop is still booked');
    assert.match(e.message, /nonce/, 'the loop still waits a block as before');
  });
});

test('a plain chain refusal on the first try is not a maybe-sent', async () => {
  await withNodes((node, m) => { const b = basics(m); if (b) return b; if (m === 'chain.submit_transaction') throw new Error('invalid account nonce'); throw new Error('unexpected ' + m); }, async () => {
    const e = await makeChain(['http://a', 'http://b']).send(s, ops).then(() => null, x => x);
    assert.ok(e && !e.maybeSent && !e.txId);
  });
});

test('confirmedTx: final:false counts a main-chain block at once; the default still waits for finality; a lost fork never counts', async () => {
  let mainId = '0xb1';
  const answer = (node, m, p) => {
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: [{ transaction: { id: '0xslow' }, containing_blocks: ['0xb1'] }] };
    if (m === 'block_store.get_blocks_by_id') return { block_items: [{ block_id: '0xb1', block_height: '100', block: { transactions: [{ id: '0xslow' }] }, receipt: { transaction_receipts: [{ id: '0xslow', rc_used: '1' }] } }] };
    if (m === 'chain.get_head_info') return { last_irreversible_block: '90', head_topology: { id: '0xhead' } };
    if (m === 'block_store.get_blocks_by_height') return { block_items: [{ block_id: mainId }] };
    throw new Error('unexpected ' + m);
  };
  await withNodes(answer, async () => {
    const ch = makeChain(['http://a']);
    assert.strictEqual((await ch.confirmedTx('0xslow', { final: false })).state, 'ok');
    assert.strictEqual((await ch.confirmedTx('0xslow')).state, 'later', 'fee booking still waits for a final block');
    mainId = '0xother';
    assert.notStrictEqual((await ch.confirmedTx('0xslow', { final: false })).state, 'ok', 'a block that lost a fork is never counted');
  });
});

test('each new block, and while paused, the bot looks again for sends that timed out', async () => {
  const { bot, chain, done } = setup();
  try {
    bot.loopCheck = async () => {}; // only the late booking is under test here
    bot.unsettled = new Map([['0xslow', { at: Date.now() }]]);
    chain.fate = () => landed();
    await bot.tick();
    assert.ok(bot.records.some(r => r.kind === 'late-landed' && r.tx === '0xslow'), 'found by the block check');
    bot.unsettled = new Map([['0xslow', { at: Date.now() }]]);
    bot.isPaused = async () => true;
    await bot.tick();
    assert.strictEqual(bot.unsettled.size, 0, 'also found while paused');
  } finally { done(); }
});

test('a hung lookup never holds the bot longer than its time budget', async () => {
  const { bot, chain, done } = setup();
  chain.confirmedTx = () => new Promise(() => {});
  const keep = setInterval(() => {}, 1000);
  try {
    const t0 = Date.now();
    assert.strictEqual(await bot.settleSent('0xslow', 4, 50), null);
    assert.ok(Date.now() - t0 < 1000);
  } finally { clearInterval(keep); done(); }
});

test('the same loop re-sent with the same id after a timed-out send is booked once, and earned once', async () => {
  const { bot, chain, done } = setup();
  try {
    await assert.rejects(bot.loopCheck(), /node timeout/); // first send: never reached a node (not found)
    assert.strictEqual(bot.unsettled.size, 1);
    chain.send = async ops => { chain.sent.push(ops); return { id: '0xslow', receipt: { rc_used: '500000000' } }; }; // identical tx, goes through
    await bot.loopCheck();
    assert.strictEqual(loopRows(bot).length, 1);
    const earned = bot.earned;
    chain.fate = () => landed();
    await bot.settlePending();
    assert.strictEqual(loopRows(bot).length, 1, 'not booked a second time by the late check');
    assert.strictEqual(bot.earned, earned, 'earned counted once (it caps how much KOIN goes into the pools)');
  } finally { done(); }
});

test('a refusal after a node hiccup (maybe sent) still gets its usual handling: mana busy waits, nothing parked', async () => {
  const { bot, chain, done } = setup();
  chain.send = async ops => { chain.sent.push(ops); throw Object.assign(new Error('insufficient pending account resources'), { txId: '0xslow', maybeSent: true }); };
  try {
    await bot.loopCheck();
    assert.strictEqual(chain.lookups, 1, 'looked up once (not a timeout: one try)');
    assert.ok(bot.manaShortUntil > Date.now(), 'mana-short branch as before');
    assert.ok(!bot.records.some(r => r.kind === 'loop-refused'), 'no loop parked');
    assert.strictEqual(loopRows(bot).length, 0);
  } finally { done(); }
});

test('many unsettled sends: at most 3 looked up a pass, and each gets its turn', async () => {
  const { bot, chain, done } = setup();
  try {
    const seen = [];
    chain.confirmedTx = async id => { seen.push(id); return { state: 'missing' }; };
    bot.unsettled = new Map(['0x1', '0x2', '0x3', '0x4', '0x5'].map(id => [id, { at: Date.now() }]));
    await bot.settlePending();
    assert.deepStrictEqual(seen, ['0x1', '0x2', '0x3']);
    await bot.settlePending();
    assert.deepStrictEqual(seen.slice(3), ['0x4', '0x5', '0x1']);
  } finally { done(); }
});
