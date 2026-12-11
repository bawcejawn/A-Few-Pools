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
// Pool with VHP cheaper than burning: 330k VHP vs 300k KOIN -> ~9.7% edge
function mockChain(res = { a: 330000n * E8, b: 300000n * E8 }, wallet = { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 }) {
  const sent = [];
  return {
    sent, res, wallet,
    async head() { return { height: Date.now() } },
    async reserves() { return { ...this.res } },
    async token0() { return ADDR.VHP },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: await this.token0(p) }; }, // AB-079 primary node: same answers in this mock
    async balance(t) { return t === 'koin' ? this.wallet.koin : this.wallet.vhp },
    async mana() { return this.wallet.mana },
    async allowance() { return 0n },
    async approveOp(t, o, v) { return { kind: 'approve', t, v } },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p } },
    async transferOp(t, f, to, v) { return { kind: 'transfer', t, to, v } },
    async send(signer, ops) { sent.push(ops); return { id: '0xtest' + sent.length } },
    verifyResult: { ok: true, sources: 3, bad: [] },
    async verify() { return this.verifyResult },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-'));
const notes = [];
const notifier = { async send(kind, key, title) { notes.push({ kind, key, title }); return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };

test('paper: buys the best amount when edge >= 1% and sends VHP to the producer', async () => {
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain: mockChain(), dataDir: tmp(), notifier });
  await bot.vhpCheck();
  assert.equal(bot.stats.buys, 1);
  const s = bot.summary();
  assert.ok(s.extraVhpVsBurn > 0, 'must gain VHP vs burning');
  assert.ok(s.paperVhpSent > 0 && bot.paper.vhp === 0n, 'all VHP swept to producer');
  // best amount for these reserves is ~14,000 KOIN (closed form)
  const F = 0.9975, V = 330000, K = 300000, best = (Math.sqrt(K * V * F) - K) / F;
  assert.ok(Math.abs(s.koinSpent - best) < 1, `spent ${s.koinSpent} vs best ${best}`);
});

test('always keeps the 100 KOIN reserve', async () => {
  const bot = new Bot(cfg({ paper: { startKoin: 150 } }), { chain: mockChain(), dataDir: tmp(), notifier });
  await bot.vhpCheck();
  assert.equal(bot.stats.buys, 1);
  assert.ok(Math.abs(bot.summary().koinSpent - 50) < 0.01, 'spends exactly balance - reserve');
  assert.ok(bot.paper.koin >= 100n * E8, 'reserve kept');
  await bot.vhpCheck(); // nothing left to spend
  assert.equal(bot.stats.buys, 1);
});

test('does nothing when edge is below 1%', async () => {
  const bot = new Bot(cfg(), { chain: mockChain({ a: 302000n * E8, b: 300000n * E8 }), dataDir: tmp() });
  await bot.vhpCheck();
  assert.equal(bot.stats.buys, 0);
});

test('paper trade moves the shadow pool, so the same edge is not bought twice', async () => {
  const chain = mockChain();
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier });
  await bot.vhpCheck();
  await bot.vhpCheck();
  assert.equal(bot.stats.buys, 1, 'second check sees the pool after our pretend trade');
  chain.res = { a: 340000n * E8, b: 300000n * E8 }; // someone sold 10k VHP into the real pool: a new edge on top of ours
  await bot.vhpCheck();
  assert.equal(bot.stats.buys, 2);
});

test('live: one transaction approve+swap+send-to-producer, minOut >= amountIn', async () => {
  const chain = mockChain();
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.signer = fakeSigner; bot.address = fakeSigner.getAddress();
  chain.wallet = { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 };
  // after the swap the wallet holds VHP
  const origSend = chain.send.bind(chain);
  chain.send = async (s, ops) => { const r = await origSend(s, ops); if (ops.some(o => o.kind === 'swap')) chain.wallet.vhp = 500n * E8; return r; };
  await bot.vhpCheck();
  const swapTx = chain.sent[0];
  assert.deepEqual(swapTx.map(o => o.kind), ['approve', 'swap', 'transfer']);
  const sw = swapTx[1];
  assert.deepEqual(sw.path, ['koin', 'vhp']);
  assert.ok(sw.minOut > sw.amountIn, 'never accepts less than burning');
  assert.equal(sw.amountIn, 900n * E8, 'uses everything above the 100 KOIN reserve');
  assert.equal(swapTx[2].to, PRODUCER, 'VHP goes to the producer in the same transaction');
  assert.equal(swapTx[2].v, sw.minOut);
  // whatever came in above the minimum follows to the producer, never anywhere else
  assert.ok(chain.sent.slice(1).every(tx => tx.every(o => o.kind === 'transfer' && o.to === PRODUCER)));
});

test('live: limited by mana, not just balance', async () => {
  const chain = mockChain();
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.signer = fakeSigner; bot.address = fakeSigner.getAddress();
  chain.wallet = { koin: 1000n * E8, vhp: 0n, mana: 300n * E8 };
  await bot.vhpCheck();
  assert.ok(chain.sent[0][1].amountIn <= 298n * E8);
});

test('skips the trade when the other nodes report different reserves', async () => {
  const chain = mockChain();
  chain.verifyResult = { ok: false, sources: 2, bad: [{ pair: ADDR.VHP_PAIR, node: 'http://127.0.0.1:8081' }] };
  const dir = tmp();
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: dir, notifier });
  await bot.vhpCheck();
  assert.strictEqual(bot.stats.buys, 0);
  assert.match(fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8'), /verify-fail/);
});

test('STOP file stops all trading', async () => {
  const dir = tmp();
  const stopFile = path.join(dir, 'STOP');
  fs.writeFileSync(stopFile, '');
  const chain = mockChain();
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: dir, notifier, stopFile });
  await bot.tick();
  assert.strictEqual(bot.stats.buys, 0);
  fs.unlinkSync(stopFile);
  await bot.tick();
  assert.strictEqual(bot.stats.buys, 1);
});

test('live: emails when the best VHP buy needs more KOIN than the bot can spend', async () => {
  notes.length = 0;
  const chain = mockChain(undefined, { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 });
  // vhp.alertEdgePct 0: the edge email is off, so this ~9.7% gap gets the plain top-up email
  const bot = new Bot(cfg({ mode: 'live', vhp: { ...cfg().vhp, alertEdgePct: 0 } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  await bot.vhpCheck();
  assert.ok(notes.some(n => n.key === 'shortfall'), 'shortfall email queued');
  assert.strictEqual(bot.stats.buys, 1); // still buys what it can
  // default (5% level): the same gap sends ONE email, the edge email with the top-up numbers, instead
  notes.length = 0;
  const chain2 = mockChain(undefined, { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 });
  const bot2 = new Bot(cfg({ mode: 'live' }), { chain: chain2, dataDir: tmp(), notifier, signer: fakeSigner });
  await bot2.vhpCheck();
  assert.deepStrictEqual(notes.map(n => n.key).filter(k => k === 'shortfall' || k === 'vhp-edge'), ['vhp-edge']);
  assert.strictEqual(bot2.stats.buys, 1);
});

test('mixed-venue loop: each segment passes on only its guaranteed minimum, and the loop still profits', () => {
  const bot = new Bot(cfg({ loops: { ...cfg().loops, segmentSlippagePct: 0.3 } }), { chain: mockChain(), dataDir: tmp(), notifier });
  const hops = [
    { rin: 100000n * E8, rout: 2000n * E8, venue: 'koindx', from: 'koin', to: 'USDT', pool: 'p1' },        // KOIN -> USDT on KoinDX
    { rin: 1800n * E8, rout: 100000n * E8, venue: 'own', feeBps: 100, from: 'USDT', to: 'koin', pool: 'own:C:a:b' }, // USDT -> KOIN in our 1% pool
  ];
  const plan = bot.planSegments(hops, 500n * E8);
  assert.strictEqual(plan.segs.length, 2);
  assert.strictEqual(plan.segs[1].amountIn, plan.segs[0].minOut);
  assert.ok(plan.segs[0].minOut < plan.segs[0].expected);
  assert.ok(plan.profit > 0n, 'profitable even after the haircut');
});

test('own-pool math matches the contract: fee rounded up, 1%', () => {
  const { LoopCore } = require('../src/chain');
  // 150 units at 1%: fee 1.5 -> 2, 148 goes in
  const out = LoopCore.amountOutOwn(150n, 300000n * E8, 100n * E8, 100);
  assert.strictEqual(out, (148n * 100n * E8) / (300000n * E8 + 148n));
});

test('daily summary is due once per day at 8 AM New York time', () => {
  const { Notifier } = require('../src/notify');
  const n = new Notifier({}, () => {}, tmp());
  assert.strictEqual(n.dailyDue(8, 'America/New_York', new Date('2026-11-28T12:30:00Z')), null); // 7:30 ET
  assert.strictEqual(n.dailyDue(8, 'America/New_York', new Date('2026-11-28T13:05:00Z')), '2026-11-28'); // 8:05 ET
  assert.strictEqual(n.dailyDue(8, 'America/New_York', new Date('2026-11-28T15:00:00Z')), null); // already sent today
  assert.strictEqual(n.dailyDue(8, 'America/New_York', new Date('2026-11-29T13:01:00Z')), '2026-11-29');
});

test('paper: a real trade by someone else does not erase our pretend trade', async () => {
  const chain = mockChain();
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier });
  await bot.vhpCheck();
  assert.strictEqual(bot.stats.buys, 1);
  const after = await bot.reserves(ADDR.VHP_PAIR);
  // someone else sells 1 VHP into the real pool
  const real = await chain.reserves(ADDR.VHP_PAIR);
  chain.res = { a: real.a + 1n * E8, b: real.b - 1n * E8 };
  const shifted = await bot.reserves(ADDR.VHP_PAIR);
  assert.strictEqual(shifted.a, after.a + 1n * E8);
  assert.strictEqual(shifted.b, after.b - 1n * E8);
  await bot.vhpCheck(); // the edge is gone in our shadow book, so no second big buy
  assert.strictEqual(bot.stats.buys, 1);
});

test('node failover: a bad public-node response is retried on the next node, a real chain error is not', async () => {
  const { resilient } = require('../src/chain');
  let calls = 0;
  const fake = { rpcNodes: ['a', 'b'], currentNodeId: 0, async call() { calls++; if (calls === 1) throw new Error("invalid json response body: Unexpected token '<', \"<html>\""); return 'ok'; } };
  resilient(fake);
  assert.strictEqual(await fake.call('x', {}), 'ok');
  assert.strictEqual(calls, 2);
  const real = { rpcNodes: ['a'], currentNodeId: 0, async call() { calls++; throw new Error('transaction reverted: insufficient balance'); } };
  resilient(real);
  calls = 0;
  await assert.rejects(() => real.call('x', {}), /reverted/);
  assert.strictEqual(calls, 1);
});

test('live refuses unlisted-token loops until the Bot Guard is active', () => {
  const live = new Bot(cfg({ mode: 'live', loops: { ...cfg().loops, includeUnlisted: true } }), { chain: mockChain(), dataDir: tmp(), notifier, signer: fakeSigner });
  assert.strictEqual(live.unlistedAllowed(), false);
  live.guardOn = true;
  assert.strictEqual(live.unlistedAllowed(), true);
  const paper = new Bot(cfg({ loops: { ...cfg().loops, includeUnlisted: true } }), { chain: mockChain(), dataDir: tmp(), notifier });
  assert.strictEqual(paper.unlistedAllowed(), true);
});

test('single-instance lock refuses a second bot while the first is alive', () => {
  const { acquireLock } = require('../src/guard');
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'bot.lock'), JSON.stringify({ pid: process.ppid, at: 'earlier' })); // a live process that isn't us
  assert.throws(() => acquireLock(dir), /already running/);
  fs.writeFileSync(path.join(dir, 'bot.lock'), JSON.stringify({ pid: 999999, at: 'stale' })); // dead PID: take over
  const l = acquireLock(dir);
  assert.strictEqual(JSON.parse(fs.readFileSync(l.file, 'utf8')).pid, process.pid);
  l.release();
});

// a fake GitHub: the history of pause.json (newest first) and the file's content at each commit
function ghFake(commits, files) {
  return async url => {
    if (/\/commits\?/.test(url)) return { ok: true, json: async () => commits };
    const sha = (url.match(/ref=([^&]+)/) || [])[1];
    return files[sha] === undefined ? { ok: false, status: 404 } : { ok: true, text: async () => files[sha] };
  };
}
// like a real edit on github.com: committed (signed) by GitHub's web-flow (AB-024 also checks the committer)
// each fake commit is newer than the one made before it (AB-077: only a newer owner change can follow an older one)
let ghClock = Date.parse('2026-12-01T00:00:00Z');
const ghCommit = (sha, login, verified = true, committer = 'web-flow') => { const date = new Date(ghClock += 60e3).toISOString(); return { sha, author: login ? { login } : null, committer: committer ? { login: committer } : null, commit: { author: { date }, committer: { date }, verification: { verified } } }; };

test('remote pause: starts paused until the pause file is read; only the owner\'s verified edits count', async () => {
  const { RemotePause } = require('../src/guard');
  const rp = new RemotePause('o/r', '', 0);
  rp.fetch = async () => { throw new Error('offline'); };
  assert.strictEqual(await rp.check(), true, 'unreadable at start: paused');
  rp.fetch = ghFake([ghCommit('a1', 'o')], { a1: '{"paused": false}' });
  assert.strictEqual(await rp.check(), false, 'owner set paused:false: running');
  rp.fetch = ghFake([ghCommit('b2', 'helper'), ghCommit('a1', 'o')], { b2: '{"paused": true}', a1: '{"paused": false}' });
  assert.strictEqual(await rp.check(), false, 'a collaborator\'s change is ignored (no pause)');
  rp.fetch = ghFake([ghCommit('c3', 'helper'), ghCommit('a2', 'o')], { c3: '{"paused": false}', a2: '{"paused": true}' });
  assert.strictEqual(await rp.check(), true, 'a collaborator\'s change is ignored (no resume)');
  rp.fetch = ghFake([ghCommit('d4', 'o', false), ghCommit('a2', 'o')], { d4: '{"paused": false}', a2: '{"paused": true}' });
  assert.strictEqual(await rp.check(), true, 'an unverified commit in the owner\'s name is ignored');
  rp.fetch = ghFake([ghCommit('e5', 'o')], { e5: 'not json' });
  assert.strictEqual(await rp.check(), true, 'a broken file means paused');
  rp.fetch = ghFake([ghCommit('f6', 'o')], { f6: '{"paused": "no"}' });
  assert.strictEqual(await rp.check(), true, 'anything but exactly false means paused');
  rp.fetch = ghFake([], {});
  assert.strictEqual(await rp.check(), true, 'no owner edit yet: paused');
  // GitHub down after a good read: last state kept for a while, then paused again
  rp.fetch = ghFake([ghCommit('g7', 'o')], { g7: '{"paused": false}' });
  assert.strictEqual(await rp.check(), false);
  rp.fetch = async () => ({ ok: false, status: 403 });
  assert.strictEqual(await rp.check(), false, 'a short GitHub outage keeps the last state');
  rp.okAt = Date.now() - 31 * 60e3;
  assert.strictEqual(await rp.check(), true, 'unreadable for 30 minutes: paused');
  const chain = mockChain();
  const bot = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier, remotePause: { paused: true, reason: 'x', check: async () => true } });
  await bot.tick();
  assert.strictEqual(bot.stats.buys, 0);
});

test('mana reserve: spendable keeps 5 + one loop fee (20) + its own fees (10) of mana back for the next transactions', () => {
  const bot = new Bot(cfg(), { chain: mockChain(), dataDir: tmp(), notifier });
  assert.strictEqual(bot.spendable({ koin: 1000n * E8, mana: 50n * E8 }), 15n * E8);
});

test('auto-claim: claims all pools with fees once they pass $5, then compounds non-KOIN pairs', async () => {
  const chain = mockChain();
  const C = '1PoolContractxxxxxxxxxxxxxxxxxxxxx', ETH = '1ETHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  chain.feeSettings = async () => ({ collector: fakeSigner.getAddress(), fee_to: fakeSigner.getAddress() });
  chain.ownFees = async () => [
    { tokenA: ADDR.KOIN, tokenB: USDT, feesA: 300n * E8, feesB: 0n, reserveA: 1n, reserveB: 1n, totalShares: 1n },
    { tokenA: ETH, tokenB: USDT, feesA: 100000n, feesB: 3n * E8, reserveA: 3333333n, reserveB: 100n * E8, totalShares: 1000000n },
  ];
  chain.claimOp = async (c, a, b, to) => ({ claim: [a, b, to] });
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.approveOp = async (t, o, v, sp) => ({ approve: [t, v, sp] });
  chain.balance = async t => (t === ETH ? 100000n : t === USDT ? 3n * E8 : 0n);
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: C, pairs: [] } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.address = fakeSigner.getAddress();
  const usd = (t, raw) => (t === USDT ? 1 : t === ADDR.KOIN ? 0.02 : t === ETH ? 3000 : 0) * Number(raw) / 1e8;
  const r = await bot.feeCheck(usd);
  assert.ok(r && r.pools === 2, 'claimed both pools');
  assert.strictEqual(chain.sent[0].length, 2, 'one transaction, two claims');
  assert.ok(chain.sent[0].every(o => o.claim[2] === bot.address));
  assert.strictEqual(chain.sent.length, 2, 'then one compound transaction for the ETH/USDT pool');
  const add = chain.sent[1].find(o => o.add);
  assert.ok(add, 'adds liquidity');
  assert.notStrictEqual(add.add[7], PRODUCER, 'never the producer address');
});

test('auto-claim waits while fees are under $5 and it has been less than a week', async () => {
  const chain = mockChain();
  chain.feeSettings = async () => ({ collector: fakeSigner.getAddress(), fee_to: fakeSigner.getAddress() });
  chain.ownFees = async () => [{ tokenA: ADDR.KOIN, tokenB: 'x', feesA: 10n * E8, feesB: 0n, reserveA: 1n, reserveB: 1n, totalShares: 1n }];
  const bot = new Bot(cfg({ mode: 'live', ownPools: { contract: 'C', pairs: [] } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.address = fakeSigner.getAddress(); bot.lastClaim = Date.now();
  assert.strictEqual(await bot.feeCheck(() => 0.2), null);
  assert.strictEqual(chain.sent.length, 0);
});

test('backup: encrypts and opens with the right password only', () => {
  const { encrypt, decrypt } = require('../src/backup');
  const box = encrypt({ 'bot.key': 'L1secret', 'config.json': '{}' }, 'correct horse battery');
  assert.ok(!JSON.stringify(box).includes('L1secret'));
  assert.deepStrictEqual(decrypt(box, 'correct horse battery'), { 'bot.key': 'L1secret', 'config.json': '{}' });
  assert.throws(() => decrypt(box, 'wrong password!!'), /Wrong password/);
});

test('monthly proof report: one CSV row per trade with its link, and a count of losing trades', () => {
  const { monthlyReport } = require('../src/notify');
  const dir = tmp();
  const ledger = path.join(dir, 'ledger.jsonl');
  fs.writeFileSync(ledger, [
    { t: '2026-11-03T10:00:00Z', kind: 'vhp-buy', koinIn: 100, vhpOut: 110, extraVhp: 10, tx: '0xaa' },
    { t: '2026-11-04T10:00:00Z', kind: 'loop', path: ['koin', 'x', 'koin'], amountIn: 20, amountOut: 21, profit: 1, tx: '0xbb' },
    { t: '2026-12-01T10:00:00Z', kind: 'loop', amountIn: 5, amountOut: 6, profit: 1, tx: '0xcc' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const r = monthlyReport(ledger, path.join(dir, 'reports'), '2026-11');
  assert.strictEqual(r.trades, 2);
  assert.strictEqual(r.losing, 0);
  const csv = fs.readFileSync(r.file, 'utf8');
  assert.match(csv, /koinosscan\.com\/tx\/0xaa/);
  assert.doesNotMatch(csv, /0xcc/);
});

test('with the Bot Guard on, trades use a one-time guard allowance instead of approve', async () => {
  const chain = mockChain();
  chain.guardAllowanceOp = async (bot, token, caller, to, value) => ({ guard: { token, caller, to, value } });
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.signer = fakeSigner; bot.address = fakeSigner.getAddress(); bot.guardOn = true;
  chain.wallet = { koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 };
  await bot.vhpCheck();
  const ops = chain.sent[0];
  assert.ok(ops[0].guard, 'first op is the guard allowance');
  assert.strictEqual(ops[0].guard.caller, ADDR.PERIPHERY);
  assert.strictEqual(ops[0].guard.to, ADDR.VHP_PAIR);
  assert.ok(!ops.some(o => o.approve), 'no approve');
});

test('reinvesting into a KOIN pool uses only earned KOIN (fees + loop profits), never sells KOIN, shares to the liquidity wallet', async () => {
  const chain = mockChain();
  const USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx', LW = '1LiquidityWalletxxxxxxxxxxxxxxxxx';
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.approveOp = async (t, o, v, sp) => ({ approve: [t, v, sp] });
  chain.balance = async t => (t === USDT ? 3n * E8 : t === 'koin' ? 10000n * E8 : 0n);
  chain.wallet = { koin: 10000n * E8, vhp: 0n, mana: 10000n * E8 };
  const bot = new Bot(cfg({ mode: 'live', fees: { liquidityWallet: LW } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.address = fakeSigner.getAddress();
  bot.earned = 50n * E8; // earned so far
  bot.addClaimed(USDT, 3n * E8); // the 3 USDT of fees just claimed
  await bot.compound({ contract: 'C' }, [{ tokenA: ADDR.KOIN, tokenB: USDT, feesA: 0n, feesB: 3n * E8, reserveA: 100000n * E8, reserveB: 2000n * E8, totalShares: 1000000n }]);
  const add = chain.sent[0].find(o => o.add).add;
  assert.strictEqual(add[4], 50n * E8, 'only the 50 earned KOIN, not the bot\'s other 9,950');
  assert.strictEqual(add[5], 1n * E8, 'matched with 1 USDT; the other 2 wait for more earned KOIN');
  assert.strictEqual(add[7], LW);
  assert.strictEqual(bot.earned, 0n);
  assert.strictEqual(bot.claimedOf(USDT), 2n * E8, 'the 2 unmatched USDT stay claimed for next time');
  assert.ok(!chain.sent.flat().some(o => o.swap), 'no KOIN sold');
});

test('reinvesting never uses more than the claimed fees (not the bot\'s whole balance), and a refused deposit keeps them', async () => {
  const ETH = '1ETHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const chain = mockChain();
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.approveOp = async (t, o, v, sp) => ({ approve: [t, v, sp] });
  chain.balance = async t => (t === ETH ? 10n * E8 : t === USDT ? 30000n * E8 : 0n); // the bot holds far more than it claimed
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.address = fakeSigner.getAddress();
  bot.addClaimed(ETH, 100000n); bot.addClaimed(USDT, 3n * E8);
  const pool = { tokenA: ETH, tokenB: USDT, feesA: 0n, feesB: 0n, reserveA: 3333333n, reserveB: 100n * E8, totalShares: 1000000n };
  // 1) the chain refuses the deposit: nothing is forgotten
  const send0 = chain.send; chain.send = async () => { throw new Error('transaction reverted (min-return not met); nothing traded'); };
  await assert.rejects(() => bot.compound({ contract: 'C' }, [pool]));
  assert.strictEqual(bot.claimedOf(ETH), 100000n); assert.strictEqual(bot.claimedOf(USDT), 3n * E8);
  // 2) accepted: only the claimed amounts go in
  chain.send = send0;
  await bot.compound({ contract: 'C' }, [pool]);
  const add = chain.sent[0].find(o => o.add).add;
  assert.ok(add[4] <= 100000n && add[5] <= 3n * E8, 'never more than the claimed fees');
  assert.ok(bot.claimedOf(ETH) + add[4] === 100000n && bot.claimedOf(USDT) + add[5] === 3n * E8, 'claimed is lowered by exactly what went in');
});

test('reinvesting into a KOIN pool: a refused deposit leaves earned KOIN unchanged', async () => {
  const USDT = '1USDTxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const chain = mockChain();
  chain.addLiquidityOp = async (...a) => ({ add: a });
  chain.approveOp = async (t, o, v, sp) => ({ approve: [t, v, sp] });
  chain.balance = async t => (t === USDT ? 3n * E8 : 10000n * E8);
  chain.wallet = { koin: 10000n * E8, vhp: 0n, mana: 10000n * E8 };
  chain.send = async () => { throw new Error('transaction reverted'); };
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffPoolOk = async () => true; // not a Bot Guard test (AB-068 has its own)
  bot.priceNearAverage = async () => true; // not a price-reference test (AB-070 has its own)
  bot.address = fakeSigner.getAddress();
  bot.earned = 50n * E8; bot.addClaimed(USDT, 3n * E8);
  await assert.rejects(() => bot.compound({ contract: 'C' }, [{ tokenA: ADDR.KOIN, tokenB: USDT, feesA: 0n, feesB: 0n, reserveA: 100000n * E8, reserveB: 2000n * E8, totalShares: 1000000n }]));
  assert.strictEqual(bot.earned, 50n * E8, 'earned KOIN is not lost when the deposit fails');
  assert.strictEqual(bot.claimedOf(USDT), 3n * E8);
});

test('paper state carries over to the next run, so the same gap is not counted twice', async () => {
  const dir = tmp();
  const chain = mockChain();
  const a = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: dir, notifier });
  await a.vhpCheck();
  assert.strictEqual(a.stats.buys, 1);
  a.writeSummary();
  const b = new Bot(cfg({ paper: { startKoin: 100000 } }), { chain, dataDir: dir, notifier });
  assert.strictEqual(b.stats.buys, 1, 'stats carried');
  await b.vhpCheck();
  assert.strictEqual(b.stats.buys, 1, 'no second buy of the same gap');
  assert.strictEqual(b.paper.koin, a.paper.koin);
});

test('small VHP edge (0.43%): still buys the best size, ending at the burn rate', async () => {
  const chain = mockChain({ a: 303807n * E8, b: 301764n * E8 });
  const bot = new Bot(cfg({ vhp: { ...cfg().vhp, minEdgePct: 0.1, minGainVhp: 0.5 }, paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier });
  await bot.vhpCheck();
  assert.strictEqual(bot.stats.buys, 1);
  const r = await bot.reserves(ADDR.VHP_PAIR);
  const after = (Number(r.a) * 0.9975 / Number(r.b) - 1) * 100;
  assert.ok(after < 0.05 && after > -0.05, 'pool left at ~the burn rate: ' + after);
});

test('every-block loops: a loop the (stale) API shows as a loss is re-priced from the node and taken', async () => {
  const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
  // API (stale): koin/X 1:1 in both pools -> loses the fees. Chain (now): pool B moved, X is cheap in pool A.
  const api = { result: [
    { id: 'PA', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
    { id: 'PB', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
  ] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : api) });
  try {
    const run = async rpc => {
      const chain = mockChain();
      chain.reserves = async id => (id === 'PA' ? { a: 10000n * E8, b: 10500n * E8 } : { a: 10500n * E8, b: 10000n * E8 });
      chain.token0 = async () => ADDR.KOIN;
      chain.ownPools = async () => [];
      const bot = new Bot(cfg({ rpc, loops: { ...cfg().loops, enabled: true, starts: ['koin'], minProfitKoin: 0.001, scanEverySec: 60, minPoolUsd: 1 }, paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier });
      await bot.loopCheck();
      return bot.stats.loops;
    };
    assert.ok(await run(['http://127.0.0.1:8080']) >= 1, 'own node first: re-priced every block and taken');
    assert.strictEqual(await run(['https://api.koinos.io']), 0, 'public node: only the API view (no loop)');
  } finally { global.fetch = origFetch; }
});

test('a loop the chain refuses is parked, so the bot moves on instead of retrying it every block', async () => {
  const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const api = { result: [
    { id: 'PA', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
    { id: 'PB', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
  ] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : api) });
  try {
    const chain = mockChain();
    chain.reserves = async id => (id === 'PA' ? { a: 10000n * E8, b: 10500n * E8 } : { a: 10500n * E8, b: 10000n * E8 });
    chain.token0 = async () => ADDR.KOIN;
    chain.ownPools = async () => [];
    let tries = 0;
    chain.send = async () => { tries++; throw new Error('{"error":"from has not authorized transfer","code":1}'); };
    const bot = new Bot(cfg({ mode: 'live', rpc: ['http://127.0.0.1:8080'], loops: { ...cfg().loops, enabled: true, starts: ['koin'], minProfitKoin: 0.001, scanEverySec: 60, minPoolUsd: 1 } }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
    bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
    await bot.loopCheck();
    const first = tries;
    assert.ok(first >= 1, 'tried once');
    bot.blockRes = new Map();
    await bot.loopCheck();
    assert.strictEqual(tries, first, 'not retried while parked');
    assert.strictEqual(bot.stats.loops, 0);
  } finally { global.fetch = origFetch; }
});

test('with the Bot Guard on, KOIN uses the guard allowance and other tokens an exact approve to that one contract', async () => {
  const chain = mockChain();
  chain.guardAllowanceOp = async (bot, token, caller, to, value) => ({ guard: { token, caller, value } });
  chain.approveOp = async (t, o, v, sp) => ({ approve: [t, v, sp] });
  const bot = new Bot(cfg({ mode: 'live' }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.address = fakeSigner.getAddress(); bot.guardOn = true;
  const k = await bot.spendOp(ADDR.KOIN, 'POOL', 'POOL', 5n);
  const v = await bot.spendOp('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', 'POOL', 'POOL', 7n);
  assert.ok(k.guard, 'KOIN: guard allowance');
  assert.deepStrictEqual(v.approve, ['1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', 7n, 'POOL'], 'vUSDC: exact approve to the pool');
});

test('a loop split over KoinDX and our pool keeps its whole profit when priced from our own node', async () => {
  const mk = rpc => new Bot(cfg({ rpc, loops: { ...cfg().loops, segmentSlippagePct: 0.3 } }), { chain: mockChain(), dataDir: tmp(), notifier });
  const hops = [
    { rin: 10000n * E8, rout: 10100n * E8, venue: 'koindx', pool: 'P1', feeBps: 25, from: 'koin', to: 'X' },
    { rin: 10000n * E8, rout: 10100n * E8, venue: 'own', pool: 'own:C:a:b', feeBps: 30, from: 'X', to: 'koin' },
  ];
  const fast = mk(['http://127.0.0.1:8080']).planSegments(hops, 10n * E8);
  const slow = mk(['https://api.koinos.io']).planSegments(hops, 10n * E8);
  assert.ok(fast.profit > slow.profit, 'no 0.3% cushion taken out of the profit on our own node');
  assert.strictEqual(fast.segs[0].minOut, fast.segs[0].expected);
});

test('mana kept for VHP: loops only use mana above the reserve and pause at it; VHP buys can use it all', async () => {
  const bot = new Bot(cfg({ mode: 'live', vhpManaReserveKoin: 2000, reserveKoin: 100, manaReserveKoin: 5 }), { chain: mockChain(), dataDir: tmp(), notifier, signer: fakeSigner });
  const w = { koin: 4900n * E8, mana: 4250n * E8, vhp: 0n };
  assert.strictEqual(bot.loopSpendable(w), (4250n - 2000n - 5n - 20n) * E8, 'loops: mana above the 2,000 reserve');
  assert.strictEqual(bot.spendable(w), (4250n - 5n - 30n) * E8, 'VHP buys: everything but the next fees');
  assert.strictEqual(bot.manaHeld({ koin: 4900n * E8, mana: 2010n * E8 }, 'Loops'), true, 'paused at the reserve');
  assert.strictEqual(bot.manaHeld({ koin: 4900n * E8, mana: 2100n * E8 }, 'Loops'), false, 'resumes once refilled');
  // the hold is only what a VHP buy could spend: 139 KOIN with a 100 reserve -> 39; at or below the reserve -> none
  assert.strictEqual(bot.vhpManaReserve({ koin: 139n * E8, mana: 1n * E8 }), 39n * E8);
  assert.strictEqual(bot.vhpManaReserve({ koin: 100n * E8, mana: 1n * E8 }), 0n);
  assert.strictEqual(bot.manaHeld({ koin: 100n * E8, mana: 30n * E8 }, 'Loops'), false, 'nothing to buy VHP with: loops are not held');
  // with loops on, the 500 bankroll is not buyable either: 172 KOIN -> nothing to hold mana for
  const lb = new Bot(cfg({ mode: 'live', vhpManaReserveKoin: 100, reserveKoin: 100, loops: { ...cfg().loops, enabled: true } }), { chain: mockChain(), dataDir: tmp(), notifier, signer: fakeSigner });
  assert.strictEqual(lb.vhpManaReserve({ koin: 172n * E8, mana: 31n * E8 }), 0n);
  assert.strictEqual(lb.manaHeld({ koin: 172n * E8, mana: 31n * E8 }, 'KOIN loops'), false);
  assert.strictEqual(lb.vhpManaReserve({ koin: 650n * E8, mana: 31n * E8 }), 50n * E8);
});

test('a pool found on chain is announced once, not on every check', async () => {
  const chain = mockChain();
  const C = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
  let found = [];
  chain.discoverOwnPairs = async () => found;
  const bot = new Bot(cfg({ ownPools: { contract: C, pairs: [['koin', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG']] } }), { chain, dataDir: tmp(), notifier });
  const logs = []; bot.log = m => logs.push(m);
  await bot.ownPairs();
  found = [[UP, ADDR.KOIN]];
  for (let i = 0; i < 3; i++) { bot._ownPairsAt = 0; await bot.ownPairs(); }
  assert.strictEqual(logs.filter(m => /found 1 new pool/.test(m)).length, 1);
  assert.strictEqual((await bot.ownPairs()).length, 2);
});

test('aggregator fees: KOIN fees count as earned; other tokens are converted to KOIN once worth the minimum (20 KOIN), only the fee amount', async () => {
  const { utils } = require('koilib');
  const BOT = fakeSigner.getAddress(), X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX', Y = '1YtokenYYYYYYYYYYYYYYYYYYYYYYYYYYY', USER = '1UserUserUserUserUserUserUserUsr';
  const enc = a => Buffer.from(utils.decodeBase58(a));
  const ev = (src, from, to, v) => {
    const f = enc(from), t = enc(to);
    const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
    return { source: src, name: 'token.transfer_event', data: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') };
  };
  // what the website builds: a token.transfer OPERATION from the trader to the bot, next to the router call
  const xfer = (token, from, to, v) => {
    const f = enc(from), t = enc(to);
    const vb = []; let n = BigInt(v); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; vb.push(b); } while (n);
    return { call_contract: { contract_id: token, entry_point: 0x27f576ca, args: Buffer.from([0x0a, f.length, ...f, 0x12, t.length, ...t, 0x18, ...vb]).toString('base64') } };
  };
  const tx = (payer, ops, events) => ({ transaction: { id: '0x' + Math.random().toString(16).slice(2), header: { payer }, operations: ops.map(o => (typeof o === 'string' ? { call_contract: { contract_id: o } } : o)) }, receipt: { payer, events } });
  const chain = mockChain();
  chain.history = [
    { seq_num: '0', trx: tx(USER, [xfer(ADDR.KOIN, USER, BOT, 100000000n), ADDR.PERIPHERY], [ev(ADDR.KOIN, USER, BOT, 100000000n)]) }, // 1 KOIN fee
    { seq_num: '1', trx: tx(USER, [xfer(X, USER, BOT, 2000n * E8), ADDR.PERIPHERY], [ev(X, USER, BOT, 2000n * E8)]) },              // 2000 X fee
    { seq_num: '2', trx: tx(BOT, [ADDR.PERIPHERY], [ev(ADDR.KOIN, ADDR.PERIPHERY, BOT, 50n * E8)]) },                                // the bot's own loop: not a fee
    { seq_num: '3', trx: tx(USER, [xfer(ADDR.KOIN, USER, BOT, 7n * E8)], [ev(ADDR.KOIN, USER, BOT, 7n * E8)]) },                     // a plain gift, no swap: not a fee
    { seq_num: '4', trx: tx(USER, [xfer(Y, USER, BOT, 3n * E8), ADDR.PERIPHERY], [ev(Y, USER, BOT, 3n * E8)]) },                    // a tiny Y fee (worth ~0.03 KOIN): waits (under the 20 KOIN minimum)
    { seq_num: '5', trx: tx(USER, [ADDR.PERIPHERY], [ev(ADDR.KOIN, USER, BOT, 900n * E8)]) },                                        // an event with no transfer operation: not a fee
  ];
  chain.accountHistory = async (a, seq) => chain.history.filter(v => +v.seq_num >= (seq || 0));
  chain.confirmedTx = async id => { const v = chain.history.find(x => x.trx && x.trx.transaction && x.trx.transaction.id === id); return v ? { state: 'ok', trx: v.trx } : { state: 'missing' }; }; // the bot's own node agrees (AB-046)
  chain.balance = async t => (t === X ? 5000n * E8 : t === Y ? 3n * E8 : 1000n * E8); // the bot holds more X than the fee: only the fee is sold
  chain.reserves = async () => ({ a: 100000n * E8, b: 10000n * E8 });   // X:KOIN = 10:1
  chain.token0 = async id => (id === 'PAIRY' ? Y : X);
  const bot = new Bot(cfg({ live: true }), { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 5000, feeBps: 25 }, { id: 'PAIRY', t0: Y, t1: 'koin', r0: 100000, r1: 10000, usd: 5000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X, Y]);
  bot._priceBook = async () => new Map([[ADDR.KOIN, 0.015], [X, 0.0015]]);
  await bot.aggCheck();
  assert.strictEqual(bot.agg.seq, 6);
  const fees = require('fs').readFileSync(require('path').join(bot.dataDir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(r => r.kind === 'agg-fee');
  assert.deepStrictEqual(fees.map(r => [r.token, r.amount]), [[ADDR.KOIN, String(1n * E8)], [X, String(2000n * E8)], [Y, String(3n * E8)]], 'only real transfer operations next to a swap count (not the gift, not the bare event)');
  assert.strictEqual(chain.sent.length, 1, 'one conversion transaction');
  const swaps = chain.sent[0].filter(o => o.kind === 'swap');
  assert.strictEqual(swaps.length, 1, 'only X is converted: the tiny Y fee is under the minimum and waits');
  const sw = swaps.find(o => o.path[0] === X);
  assert.strictEqual(sw.amountIn, 2000n * E8, 'converts exactly the fee, not the bot\'s other X');
  assert.deepStrictEqual(sw.path, [X, 'koin']);
  assert.ok(sw.minOut > 190n * E8 && sw.minOut < 200n * E8, 'about 199 KOIN out, 1% minimum');
  assert.ok(!bot.agg.owed[X], 'X is no longer owed after converting');
  assert.strictEqual(bot.agg.owed[Y], String(3n * E8), 'the tiny Y fee still waits');
  assert.ok(bot.earned >= 1n * E8 + sw.minOut, 'KOIN fee + converted KOIN count as earned');
  // a second check reads only new history and sends nothing
  bot.lastAgg = 0; await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 1);
});

test('aggregator fees: with the Bot Guard off, listed fee tokens wait (never converted); untrusted entries already on file are dropped', async () => {
  const { utils } = require('koilib');
  const BOT = fakeSigner.getAddress(), X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX', BAD = '1ZtokenZZZZZZZZZZZZZZZZZZZZZZZZZZZ';
  const chain = mockChain();
  chain.accountHistory = async () => [];
  chain.balance = async () => 5000n * E8;
  const dir = tmp();
  require('fs').writeFileSync(require('path').join(dir, 'agg-fees.json'), JSON.stringify({ seq: 0, owed: { [X]: String(10n * E8), [BAD]: String(10n * E8) } }));
  const bot = new Bot(cfg({ live: true }), { chain, dataDir: dir, notifier, signer: fakeSigner });
  bot.live = true; bot.address = BOT; bot.guardOn = false;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 5000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  await bot.aggCheck();
  assert.strictEqual(chain.sent.length, 0, 'nothing signed while the Guard is off');
  assert.ok(bot.agg.owed[X], 'the listed fee token is kept for later');
  assert.strictEqual(bot.agg.owed[BAD], undefined, 'an untrusted token on file is dropped, never converted');
});

test('pause: the single signing gate refuses every transaction while the STOP file, config pause or remote pause is on', async () => {
  const dir = tmp(), stopFile = require('path').join(dir, 'STOP');
  const chain = mockChain();
  const bot = new Bot(cfg({ live: true }), { chain, dataDir: dir, notifier, signer: fakeSigner, stopFile });
  bot.live = true; bot.address = fakeSigner.getAddress();
  await bot.sign([{ kind: 'x' }]);
  assert.strictEqual(chain.sent.length, 1, 'not paused: sent');
  require('fs').writeFileSync(stopFile, 'stop');
  await assert.rejects(() => bot.sign([{ kind: 'x' }]), /paused/);
  require('fs').unlinkSync(stopFile);
  bot.cfg.paused = true;
  await assert.rejects(() => bot.sign([{ kind: 'x' }]), /paused/);
  bot.cfg.paused = false;
  bot.remotePause = { reason: 'test', check: async () => true };
  await assert.rejects(() => bot.sign([{ kind: 'x' }]), /paused/);
  assert.strictEqual(chain.sent.length, 1, 'nothing more was sent while paused');
});

test('notifications go to the status repo only, never the code repo (even if config names the code repo)', async () => {
  const { Notifier } = require('../src/notify');
  const urls = [];
  const n = new Notifier({ github: { repo: 'bawcejawn/A-Few-Pools', token: 't' } }, () => {}, tmp());
  n.fetch = async url => { urls.push(url); return { ok: true }; };
  await n.send('alert', 'k', 'title', 'body');
  assert.deepStrictEqual(urls, ['https://api.github.com/repos/bawcejawn/A-Few-Pools-status/dispatches']);
});

// VHP buys and KOIN loops compete for the same KOIN: extra VHP (vs burning) and extra KOIN count 1:1
async function choiceRun(vhpGain, loopGain, loopStart = 'koin', loopsOver = {}) {
  const bot = new Bot(cfg({ loops: { ...cfg().loops, enabled: true, ...loopsOver }, paper: { startKoin: 100000 } }), { chain: mockChain(), dataDir: tmp(), notifier });
  const did = [];
  bot.isPaused = async () => false; bot.sweepVhp = async () => {};
  bot.vhpPlan = async () => (vhpGain == null ? null : { gain: BigInt(Math.round(vhpGain * 1e8)) });
  bot.loopFind = async () => (loopGain == null ? null : { best: { l: { start: loopStart }, plan: { profit: BigInt(Math.round(loopGain * 1e8)) } } });
  bot.vhpBuy = async () => { did.push('vhp'); };
  bot.loopTrade = async (f) => { if (f.best) did.push('loop'); };
  await bot.tick();
  return did;
}
test('VHP buy vs loop: loops go first while they pay 1+ KOIN; below that the bigger gain goes first (1:1)', async () => {
  assert.deepStrictEqual(await choiceRun(20, 12), ['loop'], 'a loop paying 1+ KOIN goes first even if the buy gains more: it gives the KOIN back');
  assert.deepStrictEqual(await choiceRun(20, 12, 'koin', { loopsFirstMinKoin: 50 }), ['vhp', 'loop'], 'threshold is a setting');
  assert.deepStrictEqual(await choiceRun(5, 0.5), ['vhp', 'loop'], 'small loop, bigger buy: buy first');
  assert.deepStrictEqual(await choiceRun(0.2, 0.5), ['loop'], 'small loop, smaller buy: loop first (1:1)');
  assert.deepStrictEqual(await choiceRun(5, null), ['vhp'], 'no paying loop: buy');
  assert.deepStrictEqual(await choiceRun(null, 12), ['loop'], 'no buy: loop');
  assert.deepStrictEqual(await choiceRun(5, 12, 'up'), ['vhp', 'loop'], 'UP loops do not use KOIN, so they do not hold the buy back');
});

test('loop float: while loops pay, VHP buys leave loops.floatKoin for loops (unless the VHP gap is very big); when loops are quiet, only the standing bankroll', async () => {
  const mk = (loops, res) => new Bot(cfg({ loops: { ...cfg().loops, enabled: true, ...loops }, paper: { startKoin: 1500 } }), { chain: mockChain(res), dataDir: tmp(), notifier });
  const quiet = await mk({}).vhpPlan(); // no loop has paid 1+ KOIN lately: only the 500 bankroll stays, the rest goes to VHP
  assert.strictEqual(quiet.amountIn, 900n * E8);
  assert.strictEqual((await mk({ bankrollKoin: 0 }).vhpPlan()).amountIn, 1400n * E8, 'no bankroll set: all to VHP');
  const mkHot = (loops, res) => { const b = mk(loops, res); b.lastGoodLoopAt = Date.now(); return b; };
  const p1 = await mkHot({}).vhpPlan(); // ~9.7% gap, loops paying: 1500 - 100 reserve - 1000 float
  assert.strictEqual(p1.amountIn, 400n * E8);
  const p2 = await mkHot({ floatKoin: 0 }).vhpPlan(); // no float: the 500 bankroll still stays
  assert.strictEqual(p2.amountIn, 900n * E8);
  const p3 = await mkHot({}, { a: 400000n * E8, b: 300000n * E8 }).vhpPlan(); // ~33% gap: float released, bankroll kept
  assert.strictEqual(p3.amountIn, 900n * E8);
  const p4 = await new Bot(cfg({ paper: { startKoin: 1500 } }), { chain: mockChain(), dataDir: tmp(), notifier }).vhpPlan(); // loops off: no float
  assert.strictEqual(p4.amountIn, 1400n * E8);
});


test('out of mana for now: the loop is not parked and no other loop is tried this block', async () => {
  const bot = new Bot(cfg({ mode: 'live', loops: { ...cfg().loops, enabled: true } }), { chain: mockChain(), dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
  let tries = 0;
  bot.sign = async () => { tries++; throw new Error('{"error":"insufficient pending account resources","code":104}'); };
  bot.verified = async () => true;
  bot.spendOp = async () => ({});
  bot.chain.ownSwapOp = async () => ({});
  const l = { start: 'koin', edges: [{ p: { id: 'p1' }, to: 'x' }, { p: { id: 'p2' }, to: 'koin' }] };
  const best = { l, hops: [{ pool: 'p1' }, { pool: 'p2' }], reals: [], plan: { amountIn: 10n * E8, amountOut: 11n * E8, profit: E8, segs: [{ venue: 'koindx', hops: [{ pool: 'p1' }], tokens: ['koin', 'x', 'koin'], amountIn: 10n * E8, minOut: 11n * E8 }] } };
  await bot.loopTrade({ best, known: () => true, c: bot.cfg.loops }, 0);
  assert.strictEqual(tries, 1, 'one try, no burst through other loops');
  assert.ok(!bot.badLoops || !bot.badLoops.size, 'loop not parked');
  assert.ok(bot.manaShortUntil > Date.now());
  assert.strictEqual(await bot.loopFind(0), null, 'loops wait a few blocks');
});

test('a KoinDX router swap never passes the same pool twice (split into two swaps instead)', () => {
  const bot = new Bot(cfg({ loops: { ...cfg().loops, enabled: true } }), { chain: mockChain(), dataDir: tmp(), notifier });
  const h = (pool, from, to) => ({ pool, from, to, rin: 100000n * E8, rout: 100000n * E8, venue: 'koindx', feeBps: 25 });
  const plan = bot.planSegments([h('ku', 'koin', 'u'), h('ux', 'u', 'x'), h('xu', 'x', 'u'), h('ku', 'u', 'koin')], 10n * E8);
  for (const sg of plan.segs) { const ids = sg.hops.map(x => x.pool); assert.strictEqual(new Set(ids).size, ids.length); }
  assert.strictEqual(plan.segs.length, 2);
});

test('only the mempool "mana busy" refusal waits; a too-low mana ceiling still parks the loop', async () => {
  const run = async (err) => {
    const bot = new Bot(cfg({ mode: 'live', loops: { ...cfg().loops, enabled: true } }), { chain: mockChain(), dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
    bot.sign = async () => { throw new Error(err); };
    bot.verified = async () => true; bot.spendOp = async () => ({}); bot.loopCheck = async () => {};
    const l = { start: 'koin', edges: [{ p: { id: 'p1' }, to: 'x' }, { p: { id: 'p2' }, to: 'koin' }] };
    const best = { l, hops: [{ pool: 'p1' }, { pool: 'p2' }], reals: [], plan: { amountIn: E8, amountOut: 2n * E8, profit: E8, segs: [{ venue: 'koindx', hops: [{ pool: 'p1' }], tokens: ['koin', 'x', 'koin'], amountIn: E8, minOut: 2n * E8 }] } };
    await bot.loopTrade({ best, known: () => true, c: bot.cfg.loops }, 0);
    return bot.badLoops ? bot.badLoops.size : 0;
  };
  assert.strictEqual(await run('{"error":"insufficient pending account resources","code":104}'), 0);
  assert.strictEqual(await run('insufficient rc'), 1);
});

test('a loop the bot is too small for is reported (log + email), with how much KOIN it needs', async () => {
  const sent = [];
  const n = { async send(kind, key, title, body) { sent.push({ kind, key, title, body }); return true }, dailyDue() { return null } };
  const bot = new Bot(cfg({ mode: 'live', loops: { ...cfg().loops, enabled: true, alertExtraKoin: 10 } }), { chain: mockChain(), dataDir: tmp(), notifier: n, signer: fakeSigner });
  bot.reportMissedLoop({ more: 250n * E8, need: 900n * E8, size: 1000n * E8, profit: 260n * E8, path: ['koin', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', 'koin'] });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].title, Bot.PUBLIC_NOTE_TITLE, 'the public note is neutral (audit AB-081)');
  assert.ok(!/900/.test(sent[0].body), 'no amount in the public note');
  bot.reportMissedLoop({ more: 2n * E8, need: 10n * E8, size: 20n * E8, profit: 3n * E8, path: ['koin', 'x', 'koin'] });
  assert.strictEqual(sent.length, 1, 'small misses are not emailed');
});

test('after a VHP buy that spends all it can, an UP loop (fee mana only) still fits', () => {
  const bot = new Bot(cfg({ vhpManaReserveKoin: 100 }), { chain: mockChain(), dataDir: tmp(), notifier });
  const w = { koin: 297n * E8, mana: 177n * E8 };
  const buy = bot.spendable(w);
  const after = w.mana - buy - 5n * E8 /* buy fee, measured ~4.3 */ - 1n * E8 /* VHP send */;
  assert.ok(after >= 25n * E8, 'mana left ' + after / E8);
});

test('results by period: 24 h / 7 d / 30 d / lifetime, KOIN loops and UP loops kept apart, other modes ignored', () => {
  const dir = tmp();
  const ago = d => new Date(Date.now() - d * 864e5).toISOString();
  const rows = [
    { t: ago(40), mode: 'live', kind: 'vhp-buy', koinIn: 100, vhpOut: 110, extraVhp: 10 },
    { t: ago(10), mode: 'live', kind: 'loop', path: ['koin', 'x', 'koin'], profit: 5 },
    { t: ago(3), mode: 'live', kind: 'loop', path: ['17t977jJZ7DYKPQsjqtStbpvmde1DditXW', 'koin', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'], profit: 2 },
    { t: ago(0.5), mode: 'live', kind: 'vhp-buy', koinIn: 50, vhpOut: 52, extraVhp: 2 },
    { t: ago(0.5), mode: 'paper', kind: 'loop', path: ['koin', 'x', 'koin'], profit: 999 },
  ];
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const bot = new Bot(cfg({ mode: 'live' }), { chain: mockChain(), dataDir: dir, notifier, signer: fakeSigner });
  const p = bot.periodTotals();
  assert.deepStrictEqual([p.d1.buys, p.d7.buys, p.d30.buys, p.all.buys], [1, 1, 1, 2]);
  assert.strictEqual(p.all.extraVhp, 12);
  assert.strictEqual(p.d30.loopProfitKoin, 5);
  assert.strictEqual(p.d7.loopProfitKoin, 0);
  assert.deepStrictEqual(p.d7.other, { '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': { loops: 1, profit: 2 } });
  assert.strictEqual(p.all.loopProfitKoin, 5, 'paper rows and UP profit are not counted as KOIN');
  assert.strictEqual(p.since, rows[0].t);
});

test('step 2: loops also start from vETH, vUSDT and vUSDC by default; vUSDT/vUSDC are one 1:1 group', () => {
  const bot = new Bot(cfg({ loops: { ...cfg().loops, enabled: true, starts: ['koin', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'] } }), { chain: mockChain(), dataDir: tmp(), notifier });
  assert.deepStrictEqual(bot.loopStarts(), ['koin', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj']);
  const eq = bot.loopEquiv();
  assert.strictEqual(eq.get('12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'), eq.get('1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'));
  const off = new Bot(cfg({ loops: { ...cfg().loops, alsoStart: [] } }), { chain: mockChain(), dataDir: tmp(), notifier });
  assert.deepStrictEqual(off.loopStarts(), ['koin']);
});

test('one pool the node cannot read only skips the loops through it: other loops and the VHP buy still run', async () => {
  const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Y = '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
  // PC/PD look like the best loop (bigger gap), but reading PC fails; PA/PB pay too
  const api = { result: [
    { id: 'PA', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
    { id: 'PB', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10000', reserveUSD: '1000' },
    { id: 'PC', token0: { id: 'koin', decimals: 8 }, token1: { id: Y, decimals: 8 }, reserve0: '10000', reserve1: '11000', reserveUSD: '1000' },
    { id: 'PD', token0: { id: 'koin', decimals: 8 }, token1: { id: Y, decimals: 8 }, reserve0: '11000', reserve1: '10000', reserveUSD: '1000' },
  ] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: Y }, { address: 'koin' }] } : api) });
  try {
    const mk = failWith => {
      const chain = mockChain();
      chain.reserves = async id => {
        if (id === 'PC') throw new Error(failWith);
        return id === 'PA' ? { a: 10000n * E8, b: 10500n * E8 } : id === 'PB' ? { a: 10500n * E8, b: 10000n * E8 } : { a: 11000n * E8, b: 10000n * E8 };
      };
      chain.token0 = async () => ADDR.KOIN;
      chain.ownPools = async () => [];
      // allowTokens: the listed-token list is cached across tests, so name both tokens here
      return new Bot(cfg({ rpc: ['http://127.0.0.1:8080'], loops: { ...cfg().loops, enabled: true, starts: ['koin'], minProfitKoin: 0.001, scanEverySec: 60, minPoolUsd: 1, allowTokens: [X, Y] }, paper: { startKoin: 100000 } }), { chain, dataDir: tmp(), notifier });
    };
    // a contract error on one pool: that loop is skipped (and parked), the PA/PB loop is still taken
    const bot = mk('{"error":"contract reverted","code":1}');
    await bot.loopCheck();
    assert.ok(bot.stats.loops >= 1, 'the readable loop is taken');
    assert.ok((bot.badPools.get('PC') || 0) > Date.now(), 'the unreadable pool is skipped for a while');
    assert.ok(![...bot.badLoops.keys()].some(k => k.includes('PC')), 'the loop itself is not parked for the long refusal time');
    // a token0 read that fails is not remembered: it is tried again on the next pass
    const bot4 = mk('fetch failed');
    bot4.chain.reserves = async () => ({ a: 10000n * E8, b: 10500n * E8 });
    const n = {};
    bot4.chain.token0 = async id => { n[id] = (n[id] || 0) + 1; if (id === 'PC' && n[id] === 1) throw new Error('{"error":"contract reverted","code":1}'); return ADDR.KOIN; };
    await bot4.loopCheck();
    assert.strictEqual(n.PC, 1);
    bot4.badPools.clear();
    await bot4.loopCheck();
    assert.ok(n.PC >= 2, 'token0 of the failed pool is read again after a failure');
    // a bug in the code (TypeError) still stops the check, so it is counted as an error and seen
    const bot5 = mk('x');
    bot5.chain.reserves = async () => null;
    await assert.rejects(bot5.loopCheck(), TypeError);
    // the VHP buy is not held back by a loop pool that cannot be read
    const bot2 = mk('{"error":"contract reverted","code":1}');
    const did = [];
    bot2.isPaused = async () => false; bot2.sweepVhp = async () => {};
    bot2.vhpPlan = async () => ({ gain: 5n * E8 });
    bot2.vhpBuy = async () => { did.push('vhp'); };
    bot2.loopFind = async () => { throw new Error('boom'); };
    bot2.loopTrade = async () => {};
    await bot2.tick();
    assert.deepStrictEqual(did, ['vhp'], 'a failed loop check does not stop the VHP buy');
    // the node itself being down is still an error for the whole check (nothing is priced from a dead node)
    const bot3 = mk('fetch failed');
    await assert.rejects(bot3.loopCheck(), /fetch failed/);
  } finally { global.fetch = origFetch; }
});
