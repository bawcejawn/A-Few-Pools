// Carl 2027-01-01: "When we have more than 50,000 mana can we run loop profits all the way down to 0.0001 koin value.
// But only when theres guaranteed gain and more than plenty of mana available". Above loops.manaRichKoin (50,000) the
// loop minimum drops to loops.manaRichMinKoin (0.0001 KOIN); at or below it the normal minimum is back the next block
// (no restart). Such a small loop rides next to a loop that pays the normal minimum and never leads a transaction, so it
// can't hold the bot back from a bigger one; each loop still must return its profit or the transaction reverts.
// Tests 2 to 7 fail on the code before the change (test 1 only checks the pools the others use).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const E8 = 100000000n;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-tiny-'));
const notifier = { async send() { return true }, dailyDue() { return null } };
const fakeSigner = { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' };
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Y = '1Ytokenxxxxxxxxxxxxxxxxxxxxxxxxxx', Z = '1Ztokenxxxxxxxxxxxxxxxxxxxxxxxxxx';

// A/B: KOIN/X with a big gap (or none); C/D: KOIN/Y with a gap worth only ~0.0003 KOIN
function setup({ mana = 60000, big = true, mid = false, loops = {} } = {}) {
  // (reserves in tenths of a token, 8 decimals)
  const res = { A: [100000n, 100000n], B: big ? [101000n, 99000n] : [100000n, 100000n], C: [100000n, 100000n], D: [100275n, 99725n], E: [100000n, 100000n], F: mid ? [100600n, 99400n] : [100000n, 100000n] };
  const pair = (id, t) => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: t, decimals: 8 }, reserve0: String(Number(res[id][0]) / 10), reserve1: String(Number(res[id][1]) / 10), reserveUSD: '1000' });
  const api = { result: [pair('A', X), pair('B', X), pair('C', Y), pair('D', Y), pair('E', Z), pair('F', Z)] };
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: Y }, { address: Z }, { address: 'koin' }] } : api) });
  const state = { mana: BigInt(mana) * E8 };
  const chain = {
    async head() { this.lastHead = { height: 100, id: '0xh100' }; return this.lastHead; },
    async reserves(id) { const r = res[id]; return { a: r[0] * E8 / 10n, b: r[1] * E8 / 10n }; },
    async token0() { return ADDR.KOIN; },
    async ownPools() { return []; },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n; },
    async mana() { return state.mana; },
    async poolMoves() { const m = new Map(); m.movers = []; m.gains = new Map(); return m; },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.0005, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 10, nearEdge: 0.99, chainExtras: true, fastLaneKoin: 0, ...loops },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: tmp(), notifier, signer: fakeSigner });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  return { bot, chain, state, done: () => { global.fetch = origFetch; } };
}
const ids = l => l.edges.map(e => e.p.id).sort().join('');

test('the small loop pays between 0.0001 and 0.0005 KOIN (what the other tests rely on)', async () => {
  const { bot, done } = setup({ loops: { minProfitKoin: 0.00001, manaRichKoin: 0 } });
  try {
    await bot.chain.head();
    const f = await bot.loopFind(0);
    const cd = [f.best, ...f.best.extra].find(x => ids(x.l) === 'CD');
    assert.ok(cd, 'C/D loop found');
    assert.ok(cd.plan.profit >= 10000n && cd.plan.profit < 50000n, String(cd.plan.profit));
  } finally { done(); }
});

test('over 50,000 mana a 0.0001+ KOIN loop rides with the big one; at 50,000 or less it is left out again, no restart', async () => {
  const { bot, state, done } = setup({ mana: 60000 });
  try {
    await bot.chain.head();
    let f = await bot.loopFind(0);
    assert.strictEqual(ids(f.best.l), 'AB');
    assert.deepStrictEqual(f.best.extra.map(x => ids(x.l)), ['CD'], 'the small loop rides along');
    state.mana = 50000n * E8; // mana used up to the line: the next block uses the normal minimum again
    f = await bot.loopFind(0);
    assert.strictEqual(ids(f.best.l), 'AB');
    assert.deepStrictEqual(f.best.extra.map(x => ids(x.l)), [], 'back to the 0.0005 minimum');
  } finally { done(); }
});

test('a small loop never leads a transaction, so it never holds the bot back from a bigger one', async () => {
  const { bot, done } = setup({ mana: 60000, big: false });
  try {
    await bot.chain.head();
    const f = await bot.loopFind(0);
    assert.ok(!f || !f.best, 'nothing under the normal minimum is sent on its own');
    assert.ok(bot.lastLoopCount >= 1, 'it is priced (and counted), just not sent alone');
  } finally { done(); }
});

test('its safety net is the same: the transaction asks back the amount in plus half the profit, or it reverts', async () => {
  const { bot, done } = setup({ mana: 60000 });
  try {
    await bot.chain.head();
    const f = await bot.loopFind(0);
    const cd = f.best.extra[0];
    bot.codePinsOk = async () => true; bot.verified = async () => true;
    const r = await bot.loopReady(cd, () => true, bot.cfg.loops);
    assert.ok(r.minOut > cd.plan.amountIn, 'never less back than was put in');
    assert.strictEqual(r.minOut, cd.plan.amountIn + cd.plan.profit * 5000n / 10000n);
  } finally { done(); }
});

test('the floor is only used with plenty of mana and only below the normal minimum', () => {
  const { bot, done } = setup({});
  try {
    const c = bot.cfg.loops;
    assert.strictEqual(bot.manaRichFloor({ mana: 50001n * E8 }, c), 10000n);
    assert.strictEqual(bot.manaRichFloor({ mana: 50000n * E8 }, c), null);
    assert.strictEqual(bot.manaRichFloor({ mana: 90000n * E8 }, { ...c, manaRichKoin: 0 }), null, '0 = off');
    assert.strictEqual(bot.manaRichFloor({ mana: 90000n * E8 }, { ...c, manaRichMinKoin: 0.001 }), null, 'never raises the minimum');
  } finally { done(); }
});

test('a small loop never shares a transaction with a loop worth more than it', async () => {
  const one = setup({ mana: 60000, loops: { chainExtras: false } });
  const two = setup({ mana: 60000, mid: true });
  try {
    await one.bot.chain.head();
    const f1 = await one.bot.loopFind(0);
    assert.ok(!f1.best.extra.some(x => x.tiny), 'one transaction for all: the small loop waits');
    await two.bot.chain.head();
    const f2 = await two.bot.loopFind(0);
    const ex = f2.best.extra.map(x => ids(x.l));
    assert.ok(ex.includes('EF'), 'the normal extra rides');
    assert.ok(!ex.includes('CD'), 'the small one does not ride with it');
  } finally { one.done(); two.done(); }
});

test('small loops do not enter the gap book', async () => {
  const { bot, done } = setup({ mana: 60000 });
  try {
    await bot.chain.head();
    let seen = null; const tg = bot.trackGaps.bind(bot); bot.trackGaps = async (pays, short) => { seen = pays; return tg(pays, short); };
    await bot.loopFind(0);
    assert.ok(seen && seen.length >= 1 && seen.every(x => !x.tiny));
  } finally { done(); }
});
