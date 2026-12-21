// AB-089 / AB-093 regression tests.
// AB-089: a fee token is sold only near a price that does not depend on this moment (the median of its earlier
// main-node prices), never at "whatever the pool says now, less 1%"; and fee rounds never overlap.
// AB-093: the Bot Guard switch, the reinvest oracle and the on-chain peg check read the first rpc node only.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Provider } = require('koilib');
const { Bot } = require('../src/bot');
const { makeChain, ADDR } = require('../src/chain');

const E8 = 100000000n;
const BOT = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx';
const X = '1XtokenXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const notifier = { async send() { return true; }, dailyDue() { return null; } };

// 1000 X of fees waiting; the X/KOIN pool holds `res.a` X and `res.b` KOIN
function makeBot(res = { a: 100000n * E8, b: 10000n * E8 }, aggFees = {}) {
  const sent = [];
  const chain = {
    sent, res,
    async head() { return { height: 1 }; },
    async mana() { return 4900n * E8; },
    async reserves() { return { ...this.res }; },
    async token0() { return X; },
    async primaryPool() { return { ...this.res, token0: X }; },
    async balance(t) { return t === X ? 1000n * E8 : 4900n * E8; },
    async allowance() { return 0n; },
    async approveOp(t, o, v, sp) { return { kind: 'approve', t, v, sp }; },
    async guardAllowanceOp(b, t, sp, to, v) { return { kind: 'guard', t, sp, to, v }; },
    async swapOp(o, i, m, p) { return { kind: 'swap', amountIn: i, minOut: m, path: p }; },
    async send(s, ops) { sent.push(ops); return { id: '0xsent' + sent.length }; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async accountHistory() { return []; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab089-'));
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false, includeUnlisted: false, allowTokens: [] }, paper: { startKoin: 1000 }, aggFees,
  }, { chain, dataDir: dir, notifier, signer: { getAddress: () => BOT }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.address = BOT; bot.guardOn = true;
  bot._fetchPairs = async () => [{ id: 'PAIRX', t0: X, t1: 'koin', r0: 100000, r1: 10000, usd: 50000, feeBps: 25 }];
  bot._fetchListed = async () => new Set([X]);
  bot.agg.owed[X] = String(1000n * E8); bot.saveAgg();
  return { bot, chain };
}
const swapOf = ops => ops.find(o => o.kind === 'swap');
const run = async bot => { bot.lastAgg = 0; await bot.aggCheck(); };
// pretend the readings so far were taken `mins` minutes earlier (as if the checks had run then)
const age = (bot, mins) => { for (const r of bot.agg.ref[X] || []) r.at -= mins * 60e3; };

test('AB-089: a new fee token is not sold at the first look: the bot learns its price over 20 minutes first', async () => {
  const { bot, chain } = makeBot();
  await run(bot);
  assert.strictEqual(chain.sent.length, 0, 'first look: waits');
  assert.strictEqual(bot.agg.ref[X].length, 1);
  age(bot, 10); await run(bot);
  assert.strictEqual(chain.sent.length, 0, 'second look, 10 minutes: still learning');
  age(bot, 15); await run(bot);
  assert.strictEqual(chain.sent.length, 1, 'readings over 25 minutes at a steady price: sold');
});

test('AB-089: a price pushed down just now (20% under its usual price) is not sold into; the minimum is never below usual - 5%', async () => {
  const { bot, chain } = makeBot();
  await run(bot); age(bot, 10); await run(bot); age(bot, 15);
  const usualOut = BigInt(chain.res.b) * 1000n * E8 / (chain.res.a + 1000n * E8); // about what 1000 X fetched before
  chain.res = { a: chain.res.a * 5n / 4n, b: chain.res.b * 4n / 5n }; // someone dumped X: 1000 X now fetches ~36% less
  await run(bot);
  assert.strictEqual(chain.sent.length, 0, 'pushed price: waits');
  assert.ok(bot.agg.ref[X].length >= 3, 'the pushed reading is recorded, but only counts in later medians');
  // a small dip (2%) is sold, and the minimum is the reference less 5%, not the pushed price less 1%
  const b2 = makeBot(); await run(b2.bot); age(b2.bot, 10); await run(b2.bot); age(b2.bot, 15);
  b2.chain.res = { a: b2.chain.res.a, b: b2.chain.res.b * 98n / 100n };
  await run(b2.bot);
  assert.strictEqual(b2.chain.sent.length, 1);
  const m = swapOf(b2.chain.sent[0]).minOut;
  assert.ok(m >= usualOut * 94n / 100n, `minOut ${m} keeps to the usual price less 5% (usual ~${usualOut})`);
});

test('AB-089: aggFees.refMinutes 0 (the owner turned the check off) sells at once, as before', async () => {
  const { bot, chain } = makeBot(undefined, { refMinutes: 0 });
  await run(bot);
  assert.strictEqual(chain.sent.length, 1);
});

test('AB-089: two aggregator checks never run at once; the 5-minute fee round never overlaps itself', async () => {
  const { bot, chain } = makeBot(undefined, { refMinutes: 0 });
  let scans = 0, release;
  const gate = new Promise(r => { release = r; });
  bot.aggScan = async () => { scans++; await gate; };
  bot.lastAgg = 0;
  const first = bot.aggCheck();
  bot.lastAgg = 0;
  await bot.aggCheck(); // the first is still busy: this one returns at once
  release(); await first;
  assert.strictEqual(scans, 1);
  assert.strictEqual(chain.sent.length, 1, 'sold once');
  let rounds = 0, go;
  const g2 = new Promise(r => { go = r; });
  bot.isPaused = async () => false;
  bot.feeCheck = async () => { rounds++; await g2; };
  bot.aggCheck = async () => {}; bot.reinvestCheck = async () => {};
  bot.prices = async () => new Map();
  const r1 = bot.feeRound();
  await bot.feeRound();
  go(); await r1;
  assert.strictEqual(rounds, 1, 'the second round was skipped while the first ran');
  await bot.feeRound();
  assert.strictEqual(rounds, 2, 'and the next one runs again');
});

test('AB-093: the Guard needs two "on" answers in a row too', async () => {
  const { bot } = makeBot();
  bot.guardOn = false;
  bot.chain.guardActive = async () => true;
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, false);
  bot.chain.guardActive = async () => false;
  await bot.guardRecheck(); // the odd "on" is forgotten
  bot.chain.guardActive = async () => true;
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, false, 'on, off, on: never two in a row');
  await bot.guardRecheck();
  assert.strictEqual(bot.guardOn, true);
});

test('AB-093: chain.guardActive asks the first rpc node only: a fallback node saying "on" is never heard', async () => {
  const m0 = Provider.prototype.invokeGetContractMetadata;
  // the failover provider holds both nodes; the primary one holds the first node only
  Provider.prototype.invokeGetContractMetadata = async function () { return { value: this.rpcNodes.length > 1 ? { authorizes_call_contract: true, hash: '0x1220ab' } : {} }; };
  try {
    const ch = makeChain(['http://127.0.0.1:1', 'http://127.0.0.1:2']);
    assert.strictEqual(await ch.guardActive(BOT, { strict: true }), false);
  } finally { Provider.prototype.invokeGetContractMetadata = m0; }
});

test('AB-093: the on-chain peg check reads the pools from the first rpc node only', async () => {
  const { bot } = makeBot();
  const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  bot.scan = { koindx: [{ id: 'PT', t0: VUSDT, t1: 'koin', usd: 2000 }, { id: 'PC', t0: VUSDC, t1: 'koin', usd: 2000 }] };
  const R = { PT: { a: 1000n * E8, b: 20000n * E8, token0: VUSDT, token1: ADDR.KOIN }, PC: { a: 1000n * E8, b: 12000n * E8, token0: VUSDC, token1: ADDR.KOIN } };
  bot.chain.reserves = async () => ({ a: 1000n * E8, b: 20000n * E8 }); // a fallback node saying "no gap"
  bot.chain.token0 = async id => R[id].token0;
  bot.chain.primaryPool = async id => ({ ...R[id] });
  // AB-103 (merged later): both sides' token balances are read too; the pairs really hold their reserves
  bot.chain.balance = async (t, id) => (t === R[id].token0 ? R[id].a : R[id].b);
  const gap = await bot.pegOnChain(VUSDT, VUSDC);
  assert.ok(gap > 0.6, `the primary node's 40% gap is what counts (got ${gap})`);
});

test('AB-093: chain.poolOracle (the reinvest price check) asks the first rpc node only', async () => {
  const c0 = Provider.prototype.call;
  const asked = [];
  Provider.prototype.call = async function (method) { asked.push(this.rpcNodes.length); throw new Error('{"error":"no answer here","code":1}'); };
  try {
    const ch = makeChain(['http://127.0.0.1:1', 'http://127.0.0.1:2']);
    await assert.rejects(ch.poolOracle('17JXKTCKbhAemkUnU7414frEXBj2X6DebR', '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'));
    assert.ok(asked.length > 0 && asked.every(n => n === 1), JSON.stringify(asked));
  } finally { Provider.prototype.call = c0; }
});

test('AB-089: on a 4.5% dip the minimum comes from the reference (above the quote now less 1%)', async () => {
  const { bot, chain } = makeBot();
  await run(bot); age(bot, 10); await run(bot); age(bot, 15);
  chain.res = { a: chain.res.a, b: chain.res.b * 955n / 1000n };
  const quote = chain.res.b * 1000n * E8 * 9975n / (chain.res.a * 10000n + 1000n * E8 * 9975n); // what 1000 X fetches now (0.25% fee)
  await run(bot);
  assert.strictEqual(chain.sent.length, 1);
  const m = swapOf(chain.sent[0]).minOut;
  assert.ok(m > quote * 99n / 100n + quote / 400n, `minOut ${m} is set by the reference, above quote - 1% (${quote * 99n / 100n})`);
  assert.ok(m <= quote, 'never above what the trade fetches now');
});

test('AB-089: a growing pile is not mistaken for a price drop (the price is read for a small probe amount)', async () => {
  const { bot, chain } = makeBot({ a: 20000n * E8, b: 2000n * E8 }); // a shallow pool: 1000 X is 5% of it
  bot.agg.owed[X] = String(10n * E8); bot.saveAgg();
  await run(bot); age(bot, 10); await run(bot); age(bot, 15);
  bot.agg.owed[X] = String(1000n * E8); bot.saveAgg(); // fees piled up: a 100x bigger pile
  await run(bot);
  assert.strictEqual(chain.sent.length, 1, 'same price, bigger pile: sold');
});
