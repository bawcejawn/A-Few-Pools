// Carl 2026-12-15: his biggest fear is the bot looping through a token that turns malicious. Every token a loop passes
// through has its contract code pinned the first time it is traded and read again before every trade (Guard on or
// off); a change stops trading through it and alerts (nothing in our pools is paused). New tokens trade small first.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE } = require('../src/code-check'); // AB-205: the router's code is fixed in the bot
const PC = [ADDR.PERIPHERY, 'P1', 'P2']; // the router and the loop's pairs are pinned too

const E8 = 100000000n;
const DRUGS = '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG';
const X = '1L1stedTokenxxxxxxxxxxxxxxxxxxxxx';
const A = 'aa'.repeat(32), B = 'bb'.repeat(32);

function mk({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-')), code = {}, loops = {} } = {}) {
  const reads = [], alerts = [];
  const chain = {
    lastHead: { height: 1 },
    async codeHash(id) { reads.push(id); const c = code[id]; if (c instanceof Error) throw c; return c !== undefined ? c : id === ADDR.PERIPHERY ? ROUTER_CODE : /^P\d$/.test(id) ? PAIR_CODE : A; }, // B-04: KoinDX pairs run the pair code
  };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 }, loops: { enabled: true, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], trialLoops: 5, ...loops } }, // trials are off by default: on here to test them
  { chain, dataDir: dir, notifier: { state: {}, async send(kind, key) { alerts.push(key); return true; }, dailyDue() { return null; } }, stopFile: path.join(dir, 'STOP') });
  bot.live = true; bot.guardOn = true; bot.verified = async () => true;
  bot.records = [];
  const rec = bot.record.bind(bot); bot.record = e => { bot.records.push(e); return rec(e); };
  return { bot, chain, reads, alerts, dir, code };
}
const loop = (mid, start = 'koin') => ({ l: { start, edges: [{ p: { id: 'P1' }, to: mid }, { p: { id: 'P2' }, to: start }] }, hops: [{ pool: 'P1' }, { pool: 'P2' }], reals: [],
  plan: { segs: [{ venue: 'koindx' }], amountIn: 10n * E8, amountOut: 11n * E8, profit: E8 } });
const known = () => true;
const C = { keepProfitPct: 50 };

test('the first trade through a token records its code; KOIN itself is never read', async () => {
  const { bot, reads, dir } = mk();
  assert.ok(await bot.loopReady(loop(X), known, C));
  assert.deepStrictEqual(reads, [X, ...PC]);
  const pins = JSON.parse(fs.readFileSync(path.join(dir, 'code-pins.json'), 'utf8'));
  assert.strictEqual(pins.tokens[X].hash, A);
  assert.strictEqual(pins.tokens[X].trial, false, 'a token first traded in the first day of pins was already being traded: no trial');
});

test('changed code: not sent, the token stays out of loops, a row and an alert (no pool is paused)', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  t.code[X] = B; t.chain.lastHead = { height: 2 };
  assert.strictEqual(await t.bot.loopReady(loop(X), known, C), null);
  assert.ok(t.bot.pinBlockedPath(loop(X).l), 'every loop through it waits');
  assert.ok(!t.bot.pinBlockedPath(loop('1Otherxxxxxxxxxxxxxxxxxxxxxxxxxxx').l), 'other loops go on');
  assert.deepStrictEqual(t.alerts, ['token-code']);
  assert.ok(t.bot.records.some(r => r.kind === 'token-code-changed' && r.token === X && r.pinned === A && r.now === B));
  // the pin is NOT moved to the new code by itself
  assert.strictEqual(t.bot.pinsLoad().tokens[X].hash, A);
  // the code goes back to what was pinned: loops through it come back (no restart)
  t.code[X] = A; t.chain.lastHead = { height: 3 };
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.ok(!t.bot.pinBlockedPath(loop(X).l));
});

test('new code accepted in config (loops.codePins) is pinned and trades', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  t.code[X] = B; t.chain.lastHead = { height: 2 };
  t.bot.cfg.loops.codePins = { [X]: B };
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.strictEqual(t.bot.pinsLoad().tokens[X].hash, B);
  assert.strictEqual(t.bot.pinsLoad().tokens[X].was, A);
});

test('a code read that fails: not sent, its loops wait a minute (fail closed)', async () => {
  const t = mk({ code: { [X]: new Error('node down') } });
  assert.strictEqual(await t.bot.loopReady(loop(X), known, C), null);
  assert.ok(t.bot.pinBlockedPath(loop(X).l));
  assert.ok(!t.bot.pinsLoad().tokens[X], 'nothing pinned from a failed read');
  assert.ok(t.bot.pinBlocked.get(X) <= Date.now() + 60e3);
});

test('one read per token per block (a 5-loop group through the same token reads it once)', async () => {
  const t = mk();
  for (let i = 0; i < 5; i++) assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.deepStrictEqual(t.reads, [X, ...PC]);
  t.chain.lastHead = { height: 2 };
  await t.bot.loopReady(loop(X), known, C);
  assert.deepStrictEqual(t.reads, [X, ...PC, X, ...PC], 'read again in the next block');
});

test('pins survive a restart', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  const again = mk({ dir: t.dir, code: { [X]: B } });
  assert.strictEqual(await again.bot.loopReady(loop(X), known, C), null, 'changed while the bot was off: still caught');
});

test('new tokens trade small: DRUGS/KOINDX/MK and tokens first seen after the first day are capped until 5 clean loops', async () => {
  const t = mk();
  t.bot.prices = async () => new Map([[ADDR.KOIN, 1], [DRUGS, 0.5]]);
  assert.strictEqual(await t.bot.trialCap(loop(X).l), null, 'an old token: no cap');
  assert.strictEqual(await t.bot.trialCap(loop(DRUGS).l), 25n * E8, 'a KOIN loop through DRUGS: 25 KOIN');
  assert.strictEqual(await t.bot.trialCap(loop(X, DRUGS).l), 50n * E8, 'a loop from DRUGS: 25 KOIN worth of DRUGS');
  t.bot.prices = async () => new Map([[ADDR.KOIN, 1]]);
  assert.strictEqual(await t.bot.trialCap(loop(X, DRUGS).l), 0n, 'no DRUGS price: not traded while on trial');
  // pinned on its first trade, then 5 landed loops end the trial
  assert.ok(await t.bot.loopReady(loop(DRUGS), known, C));
  assert.strictEqual(t.bot.pinsLoad().tokens[DRUGS].trial, true);
  for (let i = 0; i < 4; i++) t.bot.pinClean(['koin', DRUGS, 'koin']);
  assert.ok(t.bot.onTrial(DRUGS));
  t.bot.pinClean(['koin', DRUGS, 'koin']);
  assert.ok(t.bot.onTrial(DRUGS), '5 clean transactions in a few minutes are not enough: a trial also lasts 24 h');
  t.bot.pinsLoad().tokens[DRUGS].at = new Date(Date.now() - 25 * 3600e3).toISOString();
  assert.ok(!t.bot.onTrial(DRUGS));
  assert.strictEqual(await t.bot.trialCap(loop(DRUGS).l), null);
  // a token first seen more than a day after pins started is new too
  t.bot.pins.since = Date.now() - 25 * 3600e3;
  assert.ok(t.bot.onTrial('1Brandnewxxxxxxxxxxxxxxxxxxxxxxxx'));
  // loops.trialLoops 0 turns trials off; loops.trialMaxKoin sets the size
  t.bot.cfg.loops.trialMaxKoin = 10;
  assert.strictEqual(await t.bot.trialCap(loop('1Brandnewxxxxxxxxxxxxxxxxxxxxxxxx').l), 10n * E8);
  t.bot.cfg.loops.trialLoops = 0;
  assert.ok(!t.bot.onTrial('1Brandnewxxxxxxxxxxxxxxxxxxxxxxxx'));
});

test('the real chain reads code fingerprints (so pins are never skipped live)', () => {
  const { makeChain } = require('../src/chain');
  assert.strictEqual(typeof makeChain(['http://127.0.0.1:8080']).codeHash, 'function');
});

test('the KoinDX router or a pair with changed code stops those loops too (their code runs in the signed transaction)', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  t.code[ADDR.PERIPHERY] = B; t.chain.lastHead = { height: 2 };
  assert.strictEqual(await t.bot.loopReady(loop(X), known, C), null);
  assert.ok(t.bot.pinBlockedPath(loop(X).l));
  assert.ok(!t.bot.pinsLoad().tokens[ADDR.PERIPHERY], 'the router is held to the code fixed in the bot, not to a saved pin');
  // a pair: held to the KoinDX pair code fixed in the bot (B-04), never pinned; a change stops its loops
  t.code[ADDR.PERIPHERY] = ROUTER_CODE; t.chain.lastHead = { height: 3 };
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.ok(!t.bot.pinsLoad().tokens.P1, 'a KoinDX pair is not trusted on first use');
  assert.ok(!t.bot.onTrial('P1'), 'contracts are never on trial');
  t.code.P1 = B; t.chain.lastHead = { height: 4 };
  assert.strictEqual(await t.bot.loopReady(loop(X), known, C), null);
  assert.ok(t.bot.pinBlockedPath(loop(X).l));
});

test('a damaged pins file is kept aside and every token starts again as new (trades small), never silently trusted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-bad-'));
  fs.writeFileSync(path.join(dir, 'code-pins.json'), '{"since": 1, "tok');
  const t = mk({ dir });
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.ok(fs.existsSync(path.join(dir, 'code-pins.json.bad')));
  assert.strictEqual(t.bot.pinsLoad().tokens[X].trial, true);
  assert.ok(t.bot.onTrial(X));
  // saved whole (temp file, then renamed)
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'code-pins.json'), 'utf8')).tokens[X]);
  assert.ok(!fs.existsSync(path.join(dir, 'code-pins.json.tmp')));
});

test('accepted new code starts a new trial; an odd trialLoops setting falls back to the default (off)', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  t.code[X] = B; t.chain.lastHead = { height: 2 }; t.bot.cfg.loops.codePins = { [X]: B };
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  assert.ok(t.bot.onTrial(X));
  t.bot.cfg.loops.trialLoops = 'abc';
  assert.strictEqual(t.bot.trialLoops(), 0);
});

test('a trial counts landed transactions only, once per transaction (a group of 5 through it counts 1)', async () => {
  const t = mk();
  const bot = t.bot;
  const it = loop(DRUGS); it.hops = [{ pool: 'P1' }, { pool: 'P2' }];
  assert.ok(await bot.loopReady(it, known, C)); // pins DRUGS (on trial)
  bot.loopReady = async x => ({ ...x, plan: { ...x.plan, segs: [{ venue: 'koindx', tokens: ['koin', DRUGS, 'koin'], hops: [{ pool: 'P1' }], amountIn: x.plan.amountIn, minOut: x.plan.amountOut }] }, pathIds: ['koin', DRUGS, 'koin'], minOut: x.plan.amountOut, info: { venues: ['koindx'] } });
  bot.spendOp = async () => ({ kind: 'spend' });
  bot.chain.swapOp = async () => ({ kind: 'swap' });
  bot.loopBook = async () => {};
  let included = false;
  bot.sign = async () => ({ id: '0xt', receipt: {}, included });
  const best = { ...loop(DRUGS), extra: [loop(DRUGS), loop(DRUGS)] };
  await bot.loopTrade({ best, known, c: { ...bot.cfg.loops, maxRounds: 1 } });
  assert.strictEqual(bot.pinsLoad().tokens[DRUGS].clean, 0, 'sent but not seen in a block: not counted');
  included = true;
  await bot.loopTrade({ best, known, c: { ...bot.cfg.loops, maxRounds: 1 } });
  assert.strictEqual(bot.pinsLoad().tokens[DRUGS].clean, 1, 'one transaction of 3 loops: counted once');
});

test('only one loop through a token on trial rides in a group (its trial size is per transaction)', () => {
  const t = mk();
  t.bot.cfg.rpc = ['http://127.0.0.1:8080'];
  const mkp = (id, v) => ({ l: { start: 'koin' }, hops: [{ pool: 'A' + id }, { pool: 'B' + id }], plan: { amountIn: E8 }, value: BigInt(v), trialToks: id === 3 ? undefined : [DRUGS] });
  const pays = [mkp(1, 9), mkp(2, 8), mkp(3, 7)];
  const ex = t.bot.batchExtras(pays[0], pays, { koin: 10000n * E8, mana: 1000n * E8, vhp: 0n });
  assert.deepStrictEqual(ex.map(p => p.hops[0].pool), ['A3']);
});

test('a pins file that exists but cannot be read just now (locked) is never written over; loops wait and it is read again', async () => {
  const t = mk();
  assert.ok(await t.bot.loopReady(loop(X), known, C));
  const file = path.join(t.dir, 'code-pins.json');
  const before = fs.readFileSync(file, 'utf8');
  const again = mk({ dir: t.dir });
  const orig = fs.readFileSync;
  fs.readFileSync = (f, ...a) => { if (String(f) === file) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return orig(f, ...a); };
  try {
    assert.strictEqual(await again.bot.loopReady(loop(X), known, C), null, 'no pins: nothing is sent');
    assert.ok(again.bot.onTrial(X), 'and anything sized meanwhile is sized small');
  } finally { fs.readFileSync = orig; }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'the file is unchanged');
  assert.ok(await again.bot.loopReady(loop(X), known, C), 'readable again: loops go on');
});

test('a changed or unreadable KoinDX router does not stop loops that only use our own pools', async () => {
  const t = mk();
  t.code[ADDR.PERIPHERY] = new Error('node hiccup');
  assert.strictEqual(await t.bot.loopReady(loop(X), known, C), null);
  const kdx = loop(X).l;
  const own = { start: 'koin', edges: [{ p: { id: 'own:1Pool:a:b', venue: 'own' }, to: X }, { p: { id: 'own:1Pool:c:d', venue: 'own' }, to: 'koin' }] };
  assert.ok(t.bot.pinBlockedPath(kdx));
  assert.ok(!t.bot.pinBlockedPath(own));
});

test('loops.trialLoops 0: no trial cap (full size)', async () => {
  const t = mk({ loops: { trialLoops: 0 } });
  assert.strictEqual(await t.bot.trialCap(loop(DRUGS).l), null);
});

test('trials are OFF by default (Carl 2026-12-15: full size from the first loop); code pins still apply', async () => {
  const t = mk({ loops: { trialLoops: undefined } });
  assert.strictEqual(t.bot.trialLoops(), 0);
  assert.strictEqual(await t.bot.trialCap(loop(DRUGS).l), null);
  assert.ok(await t.bot.loopReady(loop(DRUGS), known, C));
  assert.strictEqual(t.bot.pinsLoad().tokens[DRUGS].trial, true, 'still marked new, so turning trials on later covers it');
  t.code[DRUGS] = B; t.chain.lastHead = { height: 2 };
  assert.strictEqual(await t.bot.loopReady(loop(DRUGS), known, C), null, 'a code change still stops it');
});

test('the pin log line only mentions small trial loops when trials are on (off by default)', async () => {
  const off = mk({ loops: { trialLoops: 0 } });
  const lines = []; off.bot.log = m => lines.push(m);
  assert.ok(await off.bot.loopReady(loop(DRUGS), known, C));
  assert.ok(lines.some(l => /code pin: recorded/.test(l) && /checked again before every trade/.test(l)));
  assert.ok(!lines.some(l => /stay small/.test(l)), 'no trial wording while trials are off');
  const on = mk();
  const l2 = []; on.bot.log = m => l2.push(m);
  assert.ok(await on.bot.loopReady(loop(DRUGS), known, C));
  assert.ok(l2.some(l => /stay small/.test(l)));
});
