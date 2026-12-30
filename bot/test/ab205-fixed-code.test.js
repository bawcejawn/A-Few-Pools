// AB-205/133/134 (audit 2026-12-20). The KoinDX router, the KOIN/VHP pair and our own pool contract must run code that
// is fixed in the bot (code-check.js): unknown code is refused the first time too, for loops, VHP buys, fee claims, fee
// conversion and reinvesting. Pause, owner, upgrade state and fee settings come from the first node only; every
// transaction names Koinos mainnet itself; the peg check takes a pair's word only when it runs the KoinDX pair code
// and holds at least its reserves.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR, MAINNET_ID, makeChain } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE, POOL_BUILDS } = require('../src/code-check');
const { Provider, Transaction, Signer } = require('koilib');

const POOL = '1PoolContractxxxxxxxxxxxxxxxxxxxxx', X = '1L1stedTokenxxxxxxxxxxxxxxxxxxxxx';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx', E8 = 100000000n, BAD = 'd'.repeat(64);

function mk(code = {}, extra = {}, loops = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab205-'));
  // B-04: the test's KoinDX pairs (P..) run the KoinDX pair code
  const known = { [ADDR.PERIPHERY]: ROUTER_CODE, [ADDR.VHP_PAIR]: PAIR_CODE, [POOL]: POOL_BUILDS[0] };
  const st = { code, alerts: [], logs: [], records: [], sent: [], h: 1 };
  const chain = { get lastHead() { return { height: st.h }; }, async codeHash(id) { const c = st.code[id] ?? known[id] ?? (/^P[A-Z0-9]$/.test(id) ? PAIR_CODE : 'a'.repeat(64)); if (c instanceof Error) throw c; return c; }, ...extra };
  const bot = new Bot({ mode: 'live', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: true, allowTokens: [], ...loops }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] }, fees: { compound: false } },
  { chain, dataDir: dir, signer: { getAddress: () => BOT }, notifier: { async send(k, key) { st.alerts.push(key); return true; }, dailyDue() { return null; } }, stopFile: path.join(dir, 'STOP') });
  bot.address = BOT; bot.guardOn = true;
  bot.log = m => st.logs.push(m); bot.logEvery = (k, ms, m) => st.logs.push(m); bot.record = r => st.records.push(r);
  return { bot, st, dir, chain };
}

for (const [name, id] of [['the KoinDX router', ADDR.PERIPHERY], ['the KOIN/VHP pair', ADDR.VHP_PAIR], ['our pool contract', POOL]]) {
  test(`AB-205: ${name} running unknown code is refused on a fresh data folder, and never pinned`, async () => {
    const { bot, st, dir } = mk({ [id]: BAD });
    assert.strictEqual(await bot.codePinsOk([], [id]), false);
    assert.deepStrictEqual(st.alerts, ['token-code']);
    assert.ok(st.logs.some(l => /CODE CHANGED/.test(l)) && st.records.some(r => r.kind === 'token-code-changed' && r.token === id));
    assert.ok(!fs.readFileSync(path.join(dir, 'code-pins.json'), 'utf8').includes(BAD));
    // a pins file that already trusts the bad code does not help it
    bot.pinsLoad().tokens[id] = { hash: BAD, kind: 'contract' }; st.h++;
    assert.strictEqual(await bot.codePinsOk([], [id]), false);
    // the checked code is back: used again, no restart
    st.code = {}; st.h++;
    assert.strictEqual(await bot.codePinsOk([], [id]), true);
    assert.ok(!bot.pinBlocked.has(id));
  });
}

test('AB-205: every reviewed pool build passes (v4 live, v5 next); code Carl accepted in config passes too', async () => {
  for (const h of POOL_BUILDS) assert.strictEqual(await mk({ [POOL]: h }).bot.codePinsOk([], [POOL]), true);
  assert.strictEqual(await mk({ [POOL]: BAD }, {}, { codePins: { [POOL]: BAD } }).bot.codePinsOk([], [POOL]), true);
});

test('AB-205: the bot and the site know the same pool builds', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'code-pin.js'), 'utf8');
  const site = src.slice(src.indexOf('contract: Object.freeze(['), src.indexOf('baskets: Object.freeze([')).match(/[0-9a-f]{64}/g);
  assert.deepStrictEqual([...POOL_BUILDS], site);
});

test('AB-205: a loop through our pools reads our pool contract; changed code stops only loops that use our pools', async () => {
  const own = `own:${POOL}:${ADDR.KOIN}:${X}`;
  const loop = (id, venue) => ({ l: { start: 'koin', edges: [{ p: { id, venue }, to: X }, { p: { id: 'P2' }, to: 'koin' }] }, hops: [{ pool: id, venue }, { pool: 'P2', venue: 'koindx' }], reals: [],
    plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } });
  const { bot, st } = mk({ [POOL]: BAD });
  bot.verified = async () => true;
  assert.strictEqual(await bot.loopReady(loop(own, 'own'), () => true, { keepProfitPct: 50 }), null);
  assert.ok(bot.pinBlockedPath(loop(own, 'own').l));
  assert.ok(!bot.pinBlockedPath(loop('P1', 'koindx').l), 'KoinDX-only loops carry on');
  assert.ok(await bot.loopReady(loop('P1', 'koindx'), () => true, { keepProfitPct: 50 }));
  st.code = {}; st.h++;
  assert.ok(await bot.loopReady(loop(own, 'own'), () => true, { keepProfitPct: 50 }));
});

test('AB-205: no fee claim and no deposit into our pool contract while it runs unknown code', async () => {
  const pool = { tokenA: ADDR.KOIN, tokenB: X, feesA: 300n * E8, feesB: 20n * E8, reserveA: 1000n * E8, reserveB: 100n * E8, totalShares: 1000n * E8 };
  const extra = { async feeSettings() { return { collector: BOT, fee_to: BOT }; }, async ownFees() { return [pool]; }, async claimOp() { return { claim: 1 }; },
    async balance() { return 1000n * E8; }, async approveOp() { return { approve: 1 }; }, async guardAllowanceOp() { return { guard: 1 }; }, async addLiquidityOp() { return { add: 1 }; } };
  const run = async code => {
    const { bot, st } = mk(code, extra);
    bot.isPaused = async () => false; bot.vhpManaReserve = () => 0n; bot.ownPairs = async () => [[ADDR.KOIN, X]]; bot.guardOffPoolOk = async () => true;
    bot.wallet = async () => ({ koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 });
    bot.priceNearAverage = async () => true; bot.claimedOf = () => 10n * E8; bot.earned = 100n * E8;
    bot.sign = async ops => { st.sent.push(...ops.filter(Boolean)); return { id: '0x1' }; };
    await bot.feeCheck(() => 100);
    await bot.compound({ contract: POOL }, [pool]).catch(e => st.logs.push(e.message));
    return st;
  };
  const bad = await run({ [POOL]: BAD });
  assert.deepStrictEqual(bad.sent, []);
  const good = await run({});
  assert.ok(good.sent.some(o => o.claim) && good.sent.some(o => o.add), JSON.stringify(good.sent) + good.logs.join('\n'));
});

test('AB-134: a pair that does not run the KoinDX pair code, or holds less than its reserves, gives no peg price', async () => {
  const R = { PT: { a: 1000n * E8, b: 20000n * E8, token0: VUSDT, token1: ADDR.KOIN }, PC: { a: 1000n * E8, b: 19000n * E8, token0: VUSDC, token1: ADDR.KOIN } };
  const mkPeg = (code, extraBal = 0n) => {
    const { bot } = mk({ PT: PAIR_CODE, PC: PAIR_CODE, ...code }, { async primaryPool(id) { return { ...R[id] }; },
      async primaryBalance(t, id) { return t === R[id].token0 ? R[id].a + (id === 'PC' ? extraBal : 0n) : R[id].b; } });
    bot.scan = { koindx: [{ id: 'PT', t0: VUSDT, t1: 'koin', usd: 2000 }, { id: 'PC', t0: VUSDC, t1: 'koin', usd: 2000 }] };
    return bot.pegOnChain(VUSDT, VUSDC);
  };
  assert.ok(Math.abs((await mkPeg({})) - 20 / 19 + 1) < 1e-9);
  assert.strictEqual(await mkPeg({ PC: BAD }), null, 'other code');
  assert.strictEqual(await mkPeg({}, -1n), null, 'less than its reserves');
  // a stranger sending coins to the pair (here 5% on top) neither switches the check off nor moves the price
  assert.ok(Math.abs((await mkPeg({}, 50n * E8)) - 20 / 19 + 1) < 1e-9);
});

test('AB-134: a trade landing between the two reads is read once more instead of switching the check off', async () => {
  let n = 0;
  const { bot } = mk({ PT: PAIR_CODE, PC: PAIR_CODE }, { async primaryPool(id) { return { a: id === 'PT' && n++ === 0 ? 1001n * E8 : 1000n * E8, b: 20000n * E8, token0: id === 'PT' ? VUSDT : VUSDC, token1: ADDR.KOIN }; },
    async primaryBalance(t) { return t === 'koin' ? 20000n * E8 : 1000n * E8; } });
  bot.scan = { koindx: [{ id: 'PT', t0: VUSDT, t1: 'koin', usd: 2000 }, { id: 'PC', t0: VUSDC, t1: 'koin', usd: 2000 }] };
  assert.strictEqual(await bot.pegOnChain(VUSDT, VUSDC), 0);
  assert.strictEqual(n, 2);
});

test('AB-133: a first node that does not answer the pause question is not asked again for 10 seconds, then it is', async () => {
  let n = 0, up = false;
  const { bot } = mk({}, { async poolPaused() { n++; if (!up) throw new Error('fetch failed'); return false; } });
  await assert.rejects(bot.ownPaused()); await assert.rejects(bot.ownPaused());
  assert.strictEqual(n, 1);
  up = true; bot._ownPauseErr.at -= 11e3;
  assert.strictEqual(await bot.ownPaused(), false);
  assert.strictEqual(await bot.ownPaused(), false);
  assert.strictEqual(n, 2);
});

test('AB-205: claiming pool by pool reads the code again before every claim: once it changes, nothing more is sent', async () => {
  const mkP = b => ({ tokenA: ADDR.KOIN, tokenB: b, feesA: 300n * E8, feesB: 20n * E8 });
  const pools = [mkP(X), mkP(VUSDT), mkP(VUSDC)];
  const { bot, st } = mk({}, { async feeSettings() { return { collector: BOT, fee_to: BOT }; }, async ownFees() { return pools; }, async claimOp(c, a, b) { return { claim: b }; } });
  bot.isPaused = async () => false; bot.vhpManaReserve = () => 0n; bot.ownPairs = async () => []; bot.guardOffPoolOk = async () => true;
  bot.wallet = async () => ({ koin: 1000n * E8, vhp: 0n, mana: 1000n * E8 });
  bot.claimHolding = async () => null;
  bot.sign = async ops => {
    if (ops.length > 1) throw new Error('batch refused');
    st.sent.push(ops[0].claim); st.code = { [POOL]: BAD }; // our pool contract is replaced right after the first claim (the bot saw no new block yet)
    return { id: '0x1' };
  };
  await bot.feeCheck(() => 100);
  assert.deepStrictEqual(st.sent, [X]);
});

test('AB-133: the Bot Guard installer names Koinos mainnet in its upload too', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'install-guard.js'), 'utf8');
  const calls = src.match(/c\.deploy\(\{[^\n]*/g);
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0], /chainId: MAINNET_ID/);
});

test('AB-133: with the first node down, pause, owner, upgrade state and fee settings fail; the second node is never asked', async () => {
  const c0 = Provider.prototype.call, m0 = Provider.prototype.invokeGetContractMetadata, asked = [];
  Provider.prototype.call = async function () { asked.push(this.rpcNodes.join()); throw new Error('{"error":"no answer here","code":1}'); };
  Provider.prototype.invokeGetContractMetadata = async function () { asked.push(this.rpcNodes.join()); throw new Error('no answer here'); };
  try {
    const ch = makeChain(['http://first', 'http://second']);
    const P = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
    for (const f of [() => ch.poolPaused(P), () => ch.getOwner(P), () => ch.getOwner(P, 'baskets'), () => ch.getOwner(P, 'votes'), () => ch.feeSettings(P),
      () => ch.upgradeState(P), () => ch.upgradeState(P, undefined, 'baskets'), () => ch.upgradeState(P, undefined, 'votes'), () => ch.upgradeState(P, undefined, 'sharelock')]) await assert.rejects(f());
    assert.ok(asked.length >= 9);
    assert.deepStrictEqual([...new Set(asked)], ['http://first']);
  } finally { Provider.prototype.call = c0; Provider.prototype.invokeGetContractMetadata = m0; }
});

test('AB-133: a transaction always names Koinos mainnet, whatever chain id the node gives; the local test chain sets its own', async () => {
  assert.strictEqual(MAINNET_ID, 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==');
  const p = Provider.prototype, keep = { getChainId: p.getChainId, getAccountRc: p.getAccountRc, getNextNonce: p.getNextNonce, sendTransaction: p.sendTransaction };
  const seen = [];
  p.getChainId = async () => 'EiEvilEvilEvilEvilEvilEvilEvilEvilEvilEvilEvilA=='; p.getAccountRc = async () => '1000000000'; p.getNextNonce = async () => 'OAE=';
  p.sendTransaction = async function (tx) { seen.push(tx.header.chain_id); return { receipt: { rc_used: '5' }, transaction: tx }; };
  try {
    const signer = Signer.fromSeed('ab205 test only');
    for (const [opts, want] of [[undefined, MAINNET_ID], [{ chainId: 'EiCUjhs5s7c6JhIaJW3H5YMWjXdzpzQ0byOUqQc4mcBxWQ==' }, 'EiCUjhs5s7c6JhIaJW3H5YMWjXdzpzQ0byOUqQc4mcBxWQ==']]) {
      const ch = makeChain(['http://a'], [], opts);
      ch.waitIncluded = async () => ({ blockNumber: 1, reverted: false });
      seen.length = 0;
      await ch.send(signer, [{ set_system_call: { call_id: 1, target: {} } }]).catch(e => assert.fail(e));
      await ch.measureMana(signer, [{ set_system_call: { call_id: 1, target: {} } }]);
      assert.deepStrictEqual(seen, [want, want]);
    }
  } finally { Object.assign(p, keep); }
});

test('code reads: checks at the same time share one read; a read from before a claim cleared the cache is never kept; a failed read is asked again', async () => {
  const { bot, chain } = mk();
  const waiting = []; let n = 0;
  chain.codeHash = () => { n++; return new Promise((yes, no) => waiting.push({ yes, no })); };
  const both = Promise.all([bot.codeNow(X), bot.codeNow(X)]);
  assert.strictEqual(n, 1, 'one read for two checks');
  bot.pinCache.clear();               // as before every claim
  const fresh = bot.codeNow(X);
  assert.strictEqual(n, 2, 'asked again after the clear');
  waiting[1].yes('b'.repeat(64)); assert.strictEqual(await fresh, 'b'.repeat(64));
  waiting[0].yes('a'.repeat(64)); await both;
  assert.strictEqual(await bot.codeNow(X), 'b'.repeat(64), 'the older answer that came in late does not win');
  bot.pinCache.clear();
  const failed = bot.codeNow(X); waiting[2].no(new Error('no answer'));
  await assert.rejects(failed, /no answer/);
  const again = bot.codeNow(X); assert.strictEqual(n, 4, 'a failed read is not kept'); waiting[3].yes('c'.repeat(64));
  assert.strictEqual(await again, 'c'.repeat(64));
});
