// While our pool contract is paused (pool.get_paused), the bot leaves our pools out: no loop through them is sent,
// nothing is refused or parked, fee conversion routes skip them and reinvesting waits. Unpaused: back on by itself.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
const C = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWN = `own:${C}:${ADDR.KOIN}:${X}`;
const PAUSED_MSG = '{"error":"paused: swaps and deposits are stopped (withdrawals still work)","code":1}';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-paused-'));
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };

function setup({ paused, sendErr } = {}) {
  const sent = [];
  const st = { paused, reads: 0 };
  const chain = {
    async head() { return { height: Date.now() }; },
    // X is cheap on KoinDX (PA) and dear in our pool: KOIN > X on KoinDX, X > KOIN in our pool pays
    async reserves(id) { return id === 'PA' ? { a: 10000n * E8, b: 10500n * E8 } : { a: 10500n * E8, b: 10000n * E8 }; },
    async token0() { return ADDR.KOIN; },
    async primaryPool(p) { return { ...(await this.reserves(p)), token0: ADDR.KOIN, feeBps: 30 }; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 100000n * E8 : 0n; },
    async mana() { return 100000n * E8; },
    async allowance() { return 0n; },
    async approveOp(t, o, v) { return { kind: 'approve', t, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async ownSwapOp(c, o, a, b, i, m) { return { kind: 'ownswap', c, a, b, i, m }; },
    async send(signer, ops) { if (sendErr) throw new Error(sendErr); sent.push(ops); return { id: '0xtest' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async poolPaused(c) { assert.strictEqual(c, C); st.reads++; if (st.paused instanceof Error) throw st.paused; return st.paused; },
    async ownPools() { return [{ id: OWN, venue: 'own', feeBps: 30, t0: 'koin', t1: X, d0: 8, d1: 8, r0: 10500, r1: 10000, usd: 1e9 }]; },
  };
  const api = { result: [{ id: 'PA', token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: '10000', reserve1: '10500', reserveUSD: '1000' }] };
  const cfg = {
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, ownPools: { contract: C, pairs: [['koin', X]], discover: false },
    loops: { enabled: true, starts: ['koin'], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [X], minPoolUsd: 1, scanEverySec: 60 },
    paper: { startKoin: 1000 },
  };
  const bot = new Bot(cfg, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true; // not a Bot Guard test (AB-068 has its own)
  const logs = []; bot.log = m => logs.push(String(m));
  return { bot, chain, sent, st, logs, api };
}
async function withApi(api, fn) {
  const orig = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : api) });
  try { return await fn(); } finally { global.fetch = orig; }
}
const viaOwn = ops => ops.some(o => o.kind === 'ownswap');

test('paused pool contract: no loop through our pools is sent, nothing refused or parked, one notice', async () => {
  const { bot, sent, logs, api } = setup({ paused: true });
  await withApi(api, async () => {
    for (let i = 0; i < 3; i++) { bot.blockRes = new Map(); await bot.loopCheck(); }
  });
  assert.strictEqual(sent.filter(viaOwn).length, 0, 'nothing sent through our paused pool');
  assert.strictEqual(logs.filter(m => /refused|parked/i.test(m)).length, 0, logs.join('\n'));
  assert.strictEqual(logs.filter(m => /pool contract is PAUSED/.test(m)).length, 1, 'told once, not every block');
  assert.strictEqual((bot.badLoops || new Map()).size, 0, 'no loop parked');
});

test('unpaused again: loops through our pools come back without a restart', async () => {
  const { bot, sent, st, logs, api } = setup({ paused: true });
  await withApi(api, async () => {
    await bot.loopCheck();
    assert.strictEqual(sent.length, 0);
    st.paused = false; bot._ownPause.at = 0; bot.blockRes = new Map();
    await bot.loopCheck();
  });
  assert.ok(sent.some(viaOwn), 'loop through our pool sent once unpaused');
  assert.ok(logs.some(m => /pool contract is unpaused/.test(m)));
});

test('not paused: the paused state is read from the bot node at most every 10 s', async () => {
  const { bot, st } = setup({ paused: false });
  for (let i = 0; i < 5; i++) await bot.ownPaused();
  assert.strictEqual(st.reads, 1);
  bot._ownPause.at = Date.now() - 11e3;
  await bot.ownPaused();
  assert.strictEqual(st.reads, 2);
});

test('paused a moment before sending: the refusal parks nothing and our pools are left out from then on', async () => {
  const { bot, chain, logs, api, st } = setup({ paused: false, sendErr: PAUSED_MSG });
  let tries = 0; const send = chain.send; chain.send = async (...a) => { tries++; return send.apply(chain, a); };
  await withApi(api, async () => {
    await bot.loopCheck();
    const first = tries;
    assert.ok(first >= 1, 'tried once');
    assert.strictEqual(bot._ownPause.paused, true, 'noted as paused');
    assert.strictEqual((bot.badLoops || new Map()).size, 0, 'nothing parked');
    bot.blockRes = new Map();
    await bot.loopCheck();
    assert.strictEqual(tries, first, 'not sent again while paused');
  });
  assert.strictEqual(logs.filter(m => /LOOP refused/.test(m)).length, 0, logs.join('\n'));
  assert.strictEqual(st.reads, 1);
});

test('an unreadable paused state counts as paused (fail closed); a node that is down throws as before', async () => {
  const a = setup({ paused: new Error('unexpected answer') });
  assert.strictEqual(await a.bot.ownPaused(), true);
  assert.ok(a.logs.some(m => /could not read whether your pool contract is paused/.test(m)));
  const b = setup({ paused: new Error('fetch failed') });
  await assert.rejects(b.bot.ownPaused(), /fetch failed/);
});

test('paused: fee conversion routes leave our pools out and reinvesting waits', async () => {
  const { bot, chain } = setup({ paused: true });
  let ownCalls = 0; const ownPools = chain.ownPools; chain.ownPools = async (...a) => { ownCalls++; return ownPools.apply(chain, a); };
  assert.deepStrictEqual(await bot.ownPoolsLive(), []);
  assert.strictEqual(ownCalls, 0);
  let added = 0; chain.addLiquidityOp = async () => { added++; return {}; };
  await bot.compound(bot.cfg.ownPools, [{ tokenA: ADDR.KOIN, tokenB: X, reserveA: 1n, reserveB: 1n, feesA: 5n * E8, feesB: 5n * E8 }]);
  assert.strictEqual(added, 0);
});

test('no pool contract configured: never paused, nothing read', async () => {
  const { bot, st } = setup({ paused: true });
  bot.cfg.ownPools = {};
  assert.strictEqual(await bot.ownPaused(), false);
  assert.deepStrictEqual(await bot.ownPoolsLive(), []);
  assert.strictEqual(st.reads, 0);
});

test('an unreadable state is never announced as PAUSED; a real pause and unpause are told once each', async () => {
  const { bot, st, logs } = setup({ paused: new Error('unexpected answer') });
  await bot.ownPaused();
  assert.ok(!logs.some(m => /PAUSED|unpaused/.test(m)), logs.join('\n'));
  st.paused = true; bot._ownPause.at = 0; await bot.ownPaused();
  st.paused = new Error('unexpected answer'); bot._ownPause.at = 0; await bot.ownPaused();
  st.paused = true; bot._ownPause.at = 0; await bot.ownPaused();
  st.paused = false; bot._ownPause.at = 0; await bot.ownPaused();
  assert.strictEqual(logs.filter(m => /pool contract is PAUSED/.test(m)).length, 1);
  assert.strictEqual(logs.filter(m => /pool contract is unpaused/.test(m)).length, 1);
});

test('paused a moment before a reinvest: nothing is parked, no error, and the fees wait', async () => {
  const { bot, chain, logs } = setup({ paused: false, sendErr: PAUSED_MSG });
  let adds = 0; chain.addLiquidityOp = async () => { adds++; return { kind: 'add' }; };
  chain.balance = async () => 100000n * E8;
  bot.address = fakeSigner.getAddress();
  bot.priceNearAverage = async () => true; bot.guardOffPoolOk = async () => true;
  bot.addClaimed(X, 50n * E8); bot.earned = 50n * E8;
  const pools = [{ tokenA: ADDR.KOIN, tokenB: X, reserveA: 10000n * E8, reserveB: 10000n * E8, totalShares: 10000n * E8, feesA: 0n, feesB: 0n }];
  await bot.compound(bot.cfg.ownPools, pools, 1n);
  assert.strictEqual(adds, 1, 'the add was tried (the pool read as not paused)');
  assert.strictEqual(bot._ownPause.paused, true, 'noted as paused');
  assert.deepStrictEqual(bot._reinvestParked || {}, {}, 'no pool parked for 6 hours');
  assert.ok(!logs.some(m => /skipped|failed|refused/i.test(m)), logs.join('\n'));
});

test('a bare "paused: swaps and deposits are stopped" refusal (no data field) is noted, not silently retried', async () => {
  const { bot, chain, api } = setup({ paused: false, sendErr: 'paused: swaps and deposits are stopped (withdrawals still work)' });
  let tries = 0; const send = chain.send; chain.send = async (...a) => { tries++; return send.apply(chain, a); };
  await withApi(api, () => bot.loopCheck());
  assert.ok(tries >= 1);
  assert.strictEqual(bot._ownPause.paused, true);
});


test('paused: our pools are no price source for the peg check or the price book', async () => {
  const { bot } = setup({ paused: true });
  assert.deepStrictEqual(await bot.ownPoolsNow(), []);
  const b = setup({ paused: false });
  assert.strictEqual((await b.bot.ownPoolsNow()).length, 1);
});

test('a pause or unpause drops the cached read of our pools and the price book, so prices follow at once', async () => {
  const { bot } = setup({ paused: false });
  bot.ownSeen = { at: Date.now(), pools: [{ id: OWN }] };
  bot.noteOwnPaused(true);
  assert.strictEqual(bot.ownSeen, null);
  bot.ownSeen = { at: Date.now(), pools: [] };
  bot.noteOwnPaused(true);
  assert.ok(bot.ownSeen, 'no change: cache kept');
});
