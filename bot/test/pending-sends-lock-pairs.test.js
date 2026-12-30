// 2026-12-30 bot fixes B-01 to B-05. Each test of a new behaviour fails on the code before the fix.
// B-01: an owner-fee claim no block showed yet was booked as earned, and booked again by the next claim.
// B-02: the same for a sale of collected website-fee tokens.
// B-03: a PC clock jumping forward 30+ minutes made a running bot's lock look left over, so a second bot could start.
// B-04: KoinDX pairs other than the VHP pair were trusted on first use (their code pinned, whatever it was).
// B-05: DRUGS, KOINDX and MK were "never sold" only when config.json listed them.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-'));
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

const { takeLock, beforeBoot } = require('../src/lock');
const { PAIR_CODE, ROUTER_CODE } = require('../src/code-check');
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', KOINDX = '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', MK = '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';

// ---- B-01 ----
function feeBot() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-fee-'));
  const chain = {
    sent: [], inc: false, fees: 300n * E8, feesB: 20n * E8,
    async head() { return { height: 1 }; }, async reserves() { return { a: 1n, b: 1n }; }, async token0() { return ADDR.VHP; },
    async primaryPool() { return { a: 1n, b: 1n, token0: ADDR.VHP }; },
    async balance(t) { return t === 'koin' ? 1000n * E8 : 0n; }, async mana() { return 1000n * E8; }, async allowance() { return 0n; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async feeSettings() { return { collector: BOT, fee_to: BOT }; },
    // the pool still owes the fees until a claim lands
    async ownFees() { return [{ tokenA: ADDR.KOIN, tokenB: VUSDT, feesA: chain.fees, feesB: chain.feesB }]; },
    async claimOp(c, a, b) { return { claim: [a, b] }; }, async poolVersion() { return 4; },
    async send(s, ops) { chain.sent.push(ops); return { id: '0xclaim' + chain.sent.length, included: chain.inc }; },
  };
  const bot = new Bot({ mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, starts: ['koin'], allowTokens: [] }, ownPools: { contract: '1PoolContractxxxxxxxxxxxxxxxxxxxxx', pairs: [] },
    fees: { claimUsd: 1, compound: false, checkEveryMin: 0 }, paper: { startKoin: 1000 } },
  { chain, dataDir, signer: { getAddress: () => BOT }, stopFile: path.join(dataDir, 'STOP'), notifier });
  bot.address = BOT; bot.live = true; bot.guardOn = true; bot.guardOffPoolOk = async () => true; bot.ownPairs = async () => [];
  bot.records = []; const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain };
}
const usd = (t, a) => Number(a) / 1e8;

test('B-01: a claim no block showed yet is not booked, no second claim is sent meanwhile, and it is booked once when it lands', async () => {
  const { bot, chain } = feeBot();
  const e0 = bot.earned;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 1);
  assert.strictEqual(bot.earned, e0, 'nothing booked before a block shows the claim');
  assert.ok(!bot.records.some(r => r.kind === 'fee-claim'));
  assert.ok(bot.unsettled && bot.unsettled.has('0xclaim1'), 'watched by the late check');
  // the next fee check (the claim still not in a block): no second claim of the same fees
  bot.lastFeeCheck = 0;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 1, 'no second claim while the first is not settled');
  // it lands: booked once, from the late check
  bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  chain.fees = 0n; chain.feesB = 0n;
  await bot.settlePending();
  assert.strictEqual(bot.earned - e0, 300n * E8, 'booked exactly once');
  assert.strictEqual(bot.records.filter(r => r.kind === 'fee-claim').length, 1);
  assert.strictEqual(bot.claimedOf(VUSDT), 20n * E8);
  // and claims go on as usual afterwards (nothing owed now: nothing sent)
  bot.lastFeeCheck = 0;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 1);
  assert.strictEqual(bot.earned - e0, 300n * E8);
});

test('B-01: a claim that never lands books nothing, and the fees are claimed again later', async () => {
  const { bot, chain } = feeBot();
  const e0 = bot.earned;
  bot.cfg.settleForgetMs = -1; // forgotten at the first late check
  await bot.feeCheck(usd);
  bot.settleSent = async () => null; // never seen in a block
  await bot.settlePending();
  assert.strictEqual(bot.earned, e0);
  chain.inc = true; bot.lastFeeCheck = 0;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 2, 'claimed again');
  assert.strictEqual(bot.earned - e0, 300n * E8, 'the landed claim alone is booked');
});

test('B-01: a claim seen in its block is booked at once, as before', async () => {
  const { bot, chain } = feeBot();
  chain.inc = true;
  const e0 = bot.earned;
  await bot.feeCheck(usd);
  assert.strictEqual(bot.earned - e0, 300n * E8);
  assert.strictEqual(bot.records.filter(r => r.kind === 'fee-claim').length, 1);
});

test('B-01: a claim whose send timed out is booked if it lands, and the pools are not claimed again meanwhile', async () => {
  const { bot, chain } = feeBot();
  const e0 = bot.earned;
  chain.send = async (s2, ops) => { chain.sent.push(ops); throw Object.assign(new Error('request timed out'), { txId: '0xslowclaim', maybeSent: true }); };
  bot.settleSent = async () => null;
  await bot.feeCheck(usd).catch(() => {});
  assert.strictEqual(chain.sent.length, 1, 'no pool-by-pool claims after a timeout (the batch may still land)');
  assert.strictEqual(bot.earned, e0);
  bot.lastFeeCheck = 0;
  await bot.feeCheck(usd).catch(() => {});
  assert.strictEqual(chain.sent.length, 1, 'no second claim while it is not settled');
  bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  await bot.settlePending();
  assert.strictEqual(bot.earned - e0, 300n * E8, 'booked once when it landed');
});

test('B-01: a v5 claim that holds one token back, not in a block yet, is booked only once it lands', async () => {
  const { bot, chain } = feeBot();
  chain.poolVersion = async () => 5;
  const e0 = bot.earned;
  // the batch and the full single claim are refused; the claim holding vUSDT back is sent but not seen in a block
  chain.send = async (s2, ops) => { chain.sent.push(ops); if (chain.sent.length < 3) throw new Error('reverted: transfer refused'); return { id: '0xheld', included: false }; };
  chain.claimOp = async (c, a, b, to, hold) => ({ claim: [a, b], hold });
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 3);
  assert.ok(chain.sent[2][0].hold, 'the third send holds one token back');
  assert.strictEqual(bot.earned, e0, 'not booked before its block');
  assert.strictEqual(bot.claimedOf(VUSDT), 0n, 'the paid token is not booked before its block either');
  assert.ok(!bot.records.some(r => r.kind === 'fee-claim'));
  bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  await bot.settlePending();
  assert.ok(bot.earned > e0 || bot.claimedOf(VUSDT) > 0n, 'booked when it landed');
  assert.strictEqual(bot.records.filter(r => r.kind === 'fee-claim').length, 1, 'booked once');
});

test('B-01: pool by pool after a refused batch: a claim not in a block yet is booked once it lands, never claimed twice', async () => {
  const { bot, chain } = feeBot();
  const e0 = bot.earned;
  bot.lastClaim = 12345;
  chain.send = async (s2, ops) => { chain.sent.push(ops); if (chain.sent.length === 1) throw new Error('reverted: batch refused'); return { id: '0xone' + chain.sent.length, included: false }; };
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 2, 'the batch, then the one pool');
  assert.strictEqual(bot.earned, e0);
  assert.strictEqual(bot.lastClaim, 12345, 'the weekly timer moves only when a claim is booked');
  bot.lastFeeCheck = 0;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 2, 'no second claim while it is not settled');
  bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  chain.fees = 0n; chain.feesB = 0n;
  await bot.settlePending();
  assert.strictEqual(bot.earned - e0, 300n * E8);
  assert.ok(bot.lastClaim > 12345);
});

test('B-01: two pools, one claim lands and one is late: the first is booked now, the second only once it lands', async () => {
  const { bot, chain } = feeBot();
  const UPX = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
  chain.ownFees = async () => [{ tokenA: ADDR.KOIN, tokenB: VUSDT, feesA: 300n * E8, feesB: 0n }, { tokenA: ADDR.KOIN, tokenB: UPX, feesA: 50n * E8, feesB: 0n }];
  chain.send = async (s2, ops) => { chain.sent.push(ops); if (chain.sent.length === 1) throw new Error('reverted: batch refused'); return { id: '0xp' + chain.sent.length, included: chain.sent.length === 2 }; };
  const e0 = bot.earned;
  await bot.feeCheck(usd);
  assert.strictEqual(chain.sent.length, 3);
  assert.strictEqual(bot.earned - e0, 300n * E8, 'the landed claim alone');
  bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  await bot.settlePending();
  assert.strictEqual(bot.earned - e0, 350n * E8, 'the late one once it landed');
  assert.strictEqual(bot.records.filter(r => r.kind === 'fee-claim').length, 2);
});

// ---- B-02 ----
test('B-02: a sale whose send timed out is watched: booked if it lands, the pile not sold again meanwhile', async () => {
  const o = makeBot(h(tx(X, 11n * E8)));
  o.chain.send = async (s2, ops) => { o.chain.sent.push(ops); throw Object.assign(new Error('request timed out'), { txId: '0xslowsale', maybeSent: true }); };
  o.bot.settleSent = async () => null;
  const e0 = o.bot.earned;
  await o.bot.aggCheck().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 1);
  assert.strictEqual(o.bot.earned, e0);
  await o.bot.aggConvert().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 1, 'not sold again while the first sale may still land');
  o.bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  await o.bot.settlePending();
  assert.ok(o.bot.earned > e0, 'booked when it landed');
  assert.strictEqual(o.ledger().filter(r => r.kind === 'agg-convert').length, 1);
});

test('B-02: a fee-token sale no block showed yet is not booked, the token is not sold again meanwhile, and it is booked once when it lands', async () => {
  const o = makeBot(h(tx(X, 11n * E8)));
  let inc = false;
  const send0 = o.chain.send;
  o.chain.send = async (s, ops) => ({ ...(await send0.call(o.chain, s, ops)), included: inc });
  const e0 = o.bot.earned;
  await o.bot.aggCheck();
  assert.strictEqual(o.chain.sent.length, 1, 'the sale was sent');
  assert.strictEqual(o.bot.earned, e0, 'not booked yet');
  assert.ok(o.bot.agg.owed[X], 'the pile is still owed until the sale shows in a block');
  assert.ok(!o.ledger().some(r => r.kind === 'agg-convert'));
  o.bot.lastAggCheck = 0;
  await o.bot.aggConvert();
  assert.strictEqual(o.chain.sent.length, 1, 'not sold a second time while the first sale is not settled');
  o.bot.settleSent = async () => ({ state: 'ok', receipt: {} });
  await o.bot.settlePending();
  assert.ok(o.bot.earned > e0, 'booked when it landed');
  const once = o.bot.earned;
  assert.strictEqual(o.ledger().filter(r => r.kind === 'agg-convert').length, 1);
  assert.ok(!o.bot.agg.owed[X], 'the sold pile is no longer owed');
  await o.bot.settlePending();
  assert.strictEqual(o.bot.earned, once, 'booked once only');
});

test('B-02: a sale that never lands books nothing and the pile is sold again later', async () => {
  const o = makeBot(h(tx(X, 11n * E8)));
  let inc = false;
  const send0 = o.chain.send;
  o.chain.send = async (s, ops) => ({ ...(await send0.call(o.chain, s, ops)), included: inc });
  o.bot.cfg.settleForgetMs = -1; // forgotten at the first late check
  const e0 = o.bot.earned;
  await o.bot.aggCheck();
  o.bot.settleSent = async () => null;
  await o.bot.settlePending();
  assert.strictEqual(o.bot.earned, e0);
  inc = true;
  await o.bot.aggConvert();
  assert.strictEqual(o.chain.sent.length, 2, 'sold again');
  assert.strictEqual(o.ledger().filter(r => r.kind === 'agg-convert').length, 1);
});

function twoTokenBot() {
  const Y = '1YtokenYYYYYYYYYYYYYYYYYYYYYYYYYYY';
  const o = makeBot(h(tx(X, 11n * E8), tx(Y, 11n * E8)));
  o.bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }, { id: 'PAIRY', t0: Y, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  o.bot._fetchListed = async () => new Set([X, Y]);
  o.chain.token0 = async p => (p === 'PAIRY' ? Y : X);
  return { ...o, Y };
}
test('B-02: in a split sale, a token whose sale timed out waits; the other token is still sold', async () => {
  const o = twoTokenBot();
  o.bot.settleSent = async () => null;
  o.chain.send = async (s2, ops) => {
    o.chain.sent.push(ops);
    if (o.chain.sent.length === 1) throw new Error('reverted: batch refused');
    if (o.chain.sent.length === 2) throw Object.assign(new Error('request timed out'), { txId: '0xslow1', maybeSent: true });
    return { id: '0xok' + o.chain.sent.length };
  };
  await o.bot.aggCheck().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 3, 'the batch, then each token');
  const sold = o.ledger().filter(r => r.kind === 'agg-convert');
  assert.strictEqual(sold.length, 1, 'only the sale that answered is booked');
  const pendingToken = sold[0].token === X ? o.Y : X;
  assert.ok(o.bot.agg.owed[pendingToken], 'the timed-out token is still owed');
  await o.bot.aggConvert().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 3, 'and it is not sold again while its sale may still land');
});

test('B-04: a fee-token sale route through a pair that does not run the KoinDX pair code is not sent, and the pair is not pinned', async () => {
  const o = makeBot(h(tx(X, 11n * E8)));
  o.chain.lastHead = { height: 1 };
  o.chain.codeHash = async id => (id === ADDR.PERIPHERY ? ROUTER_CODE : id === 'PAIRX' ? 'bb'.repeat(32) : 'aa'.repeat(32));
  await o.bot.aggCheck().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 0);
  const pins = o.bot.pinsLoad();
  assert.ok(pins && !pins.tokens.PAIRX);
  // with the KoinDX pair code it goes
  o.chain.codeHash = async id => (id === ADDR.PERIPHERY ? ROUTER_CODE : id === 'PAIRX' ? PAIR_CODE : 'aa'.repeat(32));
  o.bot.pinBlocked = new Map(); o.chain.lastHead = { height: 2 };
  await o.bot.aggConvert().catch(() => {});
  assert.strictEqual(o.chain.sent.length, 1);
});

// ---- B-03 ----
test('B-03: a running bot keeps its lock when the PC clock jumps forward 40 minutes or 2 hours', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-lock-'));
  const f = path.join(dir, 'bot.lock');
  const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)']);
  try {
    const boot0 = Date.now() - 60e3, up0 = 60;
    // the running program's lock, as takeLock writes it (with the time since the PC started)
    fs.writeFileSync(f, JSON.stringify({ pid: child.pid, at: new Date().toISOString(), up: up0, id: 'x' }));
    for (const min of [40, 120]) {
      // the clock jumped: the boot time computed from it jumps too, the uptime does not
      const bootTime = () => boot0 + min * 60e3, uptime = () => up0 + 30;
      assert.notStrictEqual(beforeBoot(JSON.parse(fs.readFileSync(f, 'utf8')), bootTime, uptime), true, 'never "left over" at +' + min);
      assert.throws(() => takeLock(f, {}, { bootTime, uptime, beatMs: 0 }), /may still be running/, 'a second program is refused at +' + min);
      assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).id, 'x', 'the running program keeps its lock');
    }
    // no clock jump: refused as before, with the "already running" answer that closes the second window
    assert.throws(() => takeLock(f, {}, { bootTime: () => boot0, uptime: () => up0 + 30, beatMs: 0 }), e => e.code === 'BOT_RUNNING');
  } finally { child.kill(); }
});

test('B-03: a lock from before a restart is still taken over, even when its PID is in use again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-lock-'));
  const f = path.join(dir, 'bot.lock');
  // PID of this test process's parent: alive. Written 3 hours ago, 5 days into the previous start of the PC
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, at: new Date(Date.now() - 3 * 3600e3).toISOString(), up: 5 * 86400, id: 'old' }));
  const bootTime = () => Date.now() - 10 * 60e3, uptime = () => 600;
  const release = takeLock(f, {}, { bootTime, uptime, beatMs: 0 });
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).pid, process.pid);
  release();
  // and an old lock with no heartbeat in it (written by an older bot) is judged by the clock as before
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, at: new Date(Date.now() - 3 * 3600e3).toISOString(), id: 'older' }));
  takeLock(f, {}, { bootTime, uptime, beatMs: 0 })();
  // a quick restart (the PC was off 2 minutes; the bot had run 5 days): its uptime is ahead of ours, so it is left over
  // although its time is only minutes before this start (the 12-28 bug must not come back with the heartbeat)
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, at: new Date(Date.now() - 5 * 86400e3).toISOString(), up: 5 * 86400, id: 'quick' }));
  assert.strictEqual(beforeBoot(JSON.parse(fs.readFileSync(f, 'utf8')), () => Date.now() - 60e3, () => 60), true);
  takeLock(f, {}, { bootTime: () => Date.now() - 60e3, uptime: () => 60, beatMs: 0 })();
});

test('B-03: an update in progress keeps its lock for an hour without a heartbeat (its long steps stop the timer)', () => {
  const lock = { pid: 4242, at: new Date(Date.now() - 3 * 3600e3).toISOString(), up: 1000, id: 'u', by: 'update-bot' };
  const bootTime = () => Date.now() - 600e3;
  assert.strictEqual(beforeBoot(lock, bootTime, () => 1000 + 1800), 'unsure', '30 minutes without a beat: still not taken');
  assert.strictEqual(beforeBoot({ ...lock, by: undefined }, bootTime, () => 1000 + 1800), true, 'a bot lock that silent is left over');
  assert.strictEqual(beforeBoot(lock, bootTime, () => 1000 + 3700), true, 'after an hour it is');
});

test('B-03: the updater counts a lock it cannot judge as a running bot', () => {
  const { botRunning } = require('../src/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-upd-'));
  fs.mkdirSync(path.join(dir, 'data'));
  // a running bot's lock (this process), just beaten; whatever the clock does, never "not running"
  fs.writeFileSync(path.join(dir, 'data', 'bot.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), up: os.uptime(), id: 'run' }));
  assert.strictEqual(botRunning(dir), process.pid);
  // from an earlier start of the PC (uptime ahead of ours): not running, even if that PID is in use now
  fs.writeFileSync(path.join(dir, 'data', 'bot.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), up: os.uptime() + 86400, id: 'old' }));
  assert.strictEqual(botRunning(dir), 0);
});

test('B-03: the lock holder writes a heartbeat (time since the PC started) into its lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-lock-'));
  const f = path.join(dir, 'bot.lock');
  let up = 100;
  const release = takeLock(f, { by: 'test' }, { uptime: () => up, beatMs: 0 });
  const a = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(a.up, 100); assert.strictEqual(a.by, 'test');
  up = 160; release.beat();
  const b = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(b.up, 160); assert.strictEqual(b.id, a.id); assert.strictEqual(b.pid, process.pid);
  assert.strictEqual(b.at, a.at, 'the start time stays (a restart is still told by it)');
  assert.ok(!fs.existsSync(f + '.beat'));
  // a lock that is no longer this program's is never written over
  fs.writeFileSync(f, JSON.stringify({ pid: 1, at: new Date().toISOString(), id: 'other' }));
  up = 220; release.beat();
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).id, 'other');
  release();
  assert.ok(fs.existsSync(f), 'release leaves another program\'s lock alone');
});

// ---- B-04 ----
function pinBot(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-pin-'));
  const alerts = [];
  const chain = { lastHead: { height: 1 }, async codeHash(id) { return code[id] !== undefined ? code[id] : id === ADDR.PERIPHERY ? ROUTER_CODE : 'aa'.repeat(32); } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], trialLoops: 0 } },
  { chain, dataDir: dir, notifier: { state: {}, async send(k, key) { alerts.push(key); return true; }, dailyDue() { return null; } }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.guardOn = true;
  bot.scan = { koindx: [{ id: '1PairOnexxxxxxxxxxxxxxxxxxxxxxxxx', t0: 'koin', t1: X }, { id: '1PairTwoxxxxxxxxxxxxxxxxxxxxxxxxx', t0: X, t1: 'koin' }] };
  return { bot, alerts };
}
test('B-04: a KoinDX pair must run the KoinDX pair code: other code is never pinned on first use', async () => {
  const P1 = '1PairOnexxxxxxxxxxxxxxxxxxxxxxxxx', P2 = '1PairTwoxxxxxxxxxxxxxxxxxxxxxxxxx';
  const t = pinBot({ [P1]: 'bb'.repeat(32), [P2]: PAIR_CODE });
  assert.strictEqual(await t.bot.codePinsOk([X], [ADDR.PERIPHERY, P1, P2], [P1, P2]), false, 'a pair with other code is refused');
  assert.ok(!(t.bot.pinsLoad().tokens[P1]), 'its code is not pinned');
  assert.ok(t.bot.pinBlocked.get(P1) > Date.now());
  // all pairs on the KoinDX code: fine, and nothing about them goes into the pins file
  const ok = pinBot({ [P1]: PAIR_CODE, [P2]: PAIR_CODE });
  assert.strictEqual(await ok.bot.codePinsOk([X], [ADDR.PERIPHERY, P1, P2], [P1, P2]), true);
  assert.ok(!(ok.bot.pinsLoad().tokens[P1]));
  // a config line (loops.codePins) can still accept a pair's other code, as for the router and the VHP pair
  const acc = pinBot({ [P1]: 'bb'.repeat(32), [P2]: PAIR_CODE });
  acc.bot.cfg.loops.codePins = { [P1]: 'bb'.repeat(32) };
  assert.strictEqual(await acc.bot.codePinsOk([X], [ADDR.PERIPHERY, P1, P2], [P1, P2]), true);
  // also before any KoinDX list was read (fee-token sale routes, the first pass)
  const none = pinBot({ [P1]: 'bb'.repeat(32), [P2]: PAIR_CODE });
  none.bot.scan = undefined;
  assert.strictEqual(await none.bot.codePinsOk([X], [ADDR.PERIPHERY, P1, P2], [P1, P2]), false);
  assert.ok(!(none.bot.pinsLoad().tokens[P1]));
  // the pairs are the KoinDX swaps of a route, never our own pools
  assert.deepStrictEqual(Bot.pairContracts([{ venue: 'koindx', pool: P1 }, { venue: 'own', pool: 'own:x' }, { pool: P2 }]), [P1, P2]);
});

// ---- B-05 ----
test('B-05: DRUGS, KOINDX and MK fees are never sold, also with no keepTokens in config', () => {
  for (const over of [{}, { aggFees: {} }, { aggFees: { keepTokens: [] } }, { aggFees: { keepTokens: ['RLE'] } }]) {
    const keep = makeBot(h(), over).bot.aggKeep();
    for (const t of [DRUGS, KOINDX, MK, UP, VUSDT]) assert.ok(keep.has(t), JSON.stringify(over) + ' keeps ' + t);
  }
  assert.strictEqual(makeBot(h()).bot.aggKeep().size, 7, 'exactly UP, vETH, vUSDT, vUSDC, DRUGS, KOINDX, MK');
});

// ---- 2026-12-30: the vUSDT -> vUSDC trade in our pool (Carl: "why isn't the stable coin pool balancing?") ----
const { priceBook, resetPriceCache } = require('../src/bot');
const { LoopCore } = require('../src/chain');
test('stable trade: a deep one-pool loop is watched even when 60+ thin loops have a bigger price gap', () => {
  const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const pool = (id, t0, t1, r0, r1, feeBps = 100) => ({ id, t0, t1, r0, r1, d0: 8, d1: 8, feeBps, usd: 0 });
  // the deep peg trade: 68.09 vUSDT / 74.05 vUSDC, 1% fee (our pool on 12-30)
  const peg = { start: VUSDT, end: VUSDC, edges: [{ p: pool('own:peg', VUSDT, VUSDC, 68.09096522, 74.05002063), from: VUSDT, to: VUSDC }] };
  peg.edge = (74.05002063 / 68.09096522) * 0.99;
  // 90 thin loops with a slightly bigger gap that pay crumbs
  const thin = Array.from({ length: 90 }, (_, i) => {
    const e = [pool('T' + i + 'a', VUSDT, 'koin', 0.01, 1), pool('T' + i + 'b', 'koin', VUSDC, 1, 0.0112)];
    return { start: VUSDT, end: VUSDC, edges: [{ p: e[0], from: VUSDT, to: 'koin' }, { p: e[1], from: 'koin', to: VUSDC }], edge: 1.09 - i / 10000 };
  });
  const sorted = [...thin, peg].sort((x, y) => y.edge - x.edge);
  assert.ok(sorted.indexOf(peg) >= 60, 'it ranks below the first 60 by gap');
  const picked = Bot.watchPick(sorted, 60);
  assert.ok(picked.includes(peg), 'the deep trade is watched');
  assert.strictEqual(picked.slice(0, 60).every((l, i) => l === sorted[i]), true, 'the first 60 by gap stay as before');
  assert.ok(picked.length <= 70, 'at most n/6 extra loops');
  assert.ok(LoopCore.estimate(peg).profit > 9000000n, 'and it pays about 0.097 vUSDT');
  // a short list is unchanged
  assert.deepStrictEqual(Bot.watchPick(sorted.slice(0, 10), 60), sorted.slice(0, 10));
});

test('stable trade: with KoinDX down, vUSDT has a price even with no KOIN pool deep enough of its own ($1, like the KOIN price itself)', async () => {
  resetPriceCache();
  const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  // 12-30: KOIN/vUSDC deep (19,904 KOIN / 225 vUSDC), KOIN/vUSDT only ~$28 (1,247 KOIN / 12.6 vUSDT)
  const chainPools = [
    { id: 'C', t0: 'koin', t1: VUSDC, r0: 19904.05, r1: 225.006, usd: 0, k0: 8, k1: 8 },
    { id: 'T', t0: VUSDT, t1: 'koin', r0: 12.63, r1: 1247.75, usd: 0, k0: 8, k1: 8 },
  ];
  const down = async () => { throw new Error('502 https://api.koindx.com/v2/pairs'); };
  try {
    const book = await priceBook(null, down, chainPools);
    assert.ok(book.get(ADDR.KOIN) > 0.01 && book.get(ADDR.KOIN) < 0.0125);
    assert.strictEqual(book.get(VUSDC), 1);
    assert.strictEqual(book.get(VUSDT), 1, 'vUSDT counts $1 like vUSDC (before: no price, so its loops needed a million times their minimum)');
    // a KOIN/vUSDT pool deep enough gives vUSDT its own price: the $1 never hides a depeg the pools show
    resetPriceCache();
    // a deep KOIN/vUSDC pool sets the KOIN price; a smaller one (~$200) has vUSDT at about $0.50
    const depeg = [{ id: 'C', t0: 'koin', t1: VUSDC, r0: 199040.5, r1: 2250.06, usd: 0, k0: 8, k1: 8 }, { id: 'T', t0: VUSDT, t1: 'koin', r0: 200, r1: 8850, usd: 0, k0: 8, k1: 8 }];
    const b2 = await priceBook(null, down, depeg);
    assert.ok(b2.get(VUSDT) > 0.4 && b2.get(VUSDT) < 0.6, 'its own price, not $1: ' + b2.get(VUSDT));
  } finally { resetPriceCache(); }
});

test('stable trade: the loop list the bot builds (every block) watches the deep vUSDT -> vUSDC trade among many thin loops', async () => {
  const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leadsb-watch-'));
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, everyBlock: true, watchLoops: 60, starts: ['koin'], alsoStart: [VUSDT, VUSDC], includeUnlisted: true, allowTokens: [], maxHops: 3, minPoolUsd: 0 } },
  { chain: { lastHead: { height: 1 } }, dataDir: dir, notifier, stopFile: path.join(dir, 'STOP') });
  const peg = { id: 'own:17JXKTCKbhAemkUnU7414frEXBj2X6DebR:peg', t0: VUSDT, t1: VUSDC, r0: 68.09096522, r1: 74.05002063, d0: 8, d1: 8, feeBps: 100, usd: 0, venue: 'own' };
  // 80 thin two-pool routes vUSDT -> Tn -> vUSDC, each with a bigger gap than the peg trade but almost no depth
  const thin = [];
  for (let i = 0; i < 80; i++) {
    const t = '1Thin' + String(i).padStart(3, '0') + 'x'.repeat(26);
    thin.push({ id: 'A' + i, t0: VUSDT, t1: t, r0: 0.001, r1: 1, d0: 8, d1: 8, feeBps: 25, usd: 1000 }, { id: 'B' + i, t0: t, t1: VUSDC, r0: 1, r1: 0.0011 + i * 1e-7, d0: 8, d1: 8, feeBps: 25, usd: 1000 });
  }
  bot.scan = { koindx: thin, listed: new Set(['koin', VUSDT, VUSDC]), peg: bot.loopEquiv(), codeOk: new Set() };
  bot.ownPoolsLive = async () => [peg];
  bot.poolBig = () => true;
  try { await bot.loopFind(); } catch (e) { /* pricing reads the chain afterwards; only the list matters here */ }
  const from = (bot.cycles || []).filter(l => l.start === VUSDT);
  assert.ok(from.length > 60, 'more than the first 60 by gap');
  assert.ok(from.some(l => l.edges.length === 1 && l.edges[0].p.id === peg.id), 'the deep one-pool trade is watched');
});
