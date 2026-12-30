// 2026-12-30 (Carl's bot log 12-23..12-29, and his restart at 10:25 PM ET with KoinDX's API giving 502):
// (1) the minute's KoinDX download ran inside a block's pricing pass (one pass took 5.4 s): with a list in memory it
//     now runs in the background and the pass prices the current list at once;
// (2) a fresh start while KoinDX is down had no loops at all: the last good list is kept on disk and used then,
//     with the 1:1 peg groups closed (fail closed) and every code check still run;
// (3) "a note for you" was queued 3 times in one minute: an email already on its way is not sent again.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { Notifier } = require('../src/notify');

const E8 = 100000000n;
const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
const notifier = { async send() { return true }, dailyDue() { return null } };

function setup({ dataDir, own = false } = {}) {
  const res = { A: [10000n, 10000n], B: [12000n, 10000n] }; // a gap between A and B, on chain and in the API
  const answer = () => ({ result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' })) });
  const origFetch = global.fetch;
  const api = { down: false, hold: null, calls: 0 };
  global.fetch = async url => {
    api.calls++;
    if (api.hold) await api.hold;
    if (api.down) return { ok: false, status: 502, json: async () => ({}) };
    return { ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : answer()) };
  };
  let height = 100;
  const chain = {
    async head() { return { height, id: '0xh' + height } },
    async reserves(id) { const r = res[id] || [10000n, 10000n]; return { a: r[0] * E8, b: r[1] * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? 5000n * E8 : 0n },
    async mana() { return 1000n * E8 },
    async poolMoves() { return new Map() },
    async verify() { return { ok: true, sources: 1, bad: [] } },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, nearEdge: 0.999, sweepMin: 0 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-scanbg-')), notifier, signer: { getAddress: () => '1BotAddressxxxxxxxxxxxxxxxxxxxxxx' } });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  if (own) { // two of our own KOIN/X pools with a gap between them (read on chain like any pool)
    res['own:C:koin:x'] = [10000n, 10000n]; res['own:C:koin:x2'] = [12000n, 10000n];
    bot.ownPoolsLive = async () => [['own:C:koin:x', 10000, 10000], ['own:C:koin:x2', 12000, 10000]].map(([id, r0, r1]) => ({ id, venue: 'own', feeBps: 30, t0: 'koin', t1: X, d0: 8, d1: 8, r0, r1, usd: 1e9 }));
  }
  const next = () => { height++; chain.lastHead = { height, id: '0xh' + height }; };
  return { bot, api, next, done: () => { global.fetch = origFetch; } };
}

test('a due scan no longer holds up the pass: the current list is priced while KoinDX answers in the background', async () => {
  const { bot, api, next, done } = setup();
  try {
    next(); const f0 = await bot.loopFind(); assert.ok(f0 && f0.best, 'first scan (in the pass: nothing in memory yet)');
    let release; api.hold = new Promise(r => { release = r; });
    bot.lastLoopScan = 0; next();
    const f1 = await bot.loopFind(); // KoinDX is slow now: this would have waited for it
    assert.ok(f1 && f1.best, 'priced from the current list without waiting');
    assert.ok(bot._scanBg, 'the refresh is running in the background');
    const before = bot.scan;
    release(); api.hold = null; await bot._scanBg;
    assert.notStrictEqual(bot.scan, before, 'the new list replaced the old one when it came');
  } finally { done(); }
});

test('KoinDX down at a fresh start: the last good list saved on disk is used, with the peg groups closed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-saved-'));
  const a = setup({ dataDir: dir });
  try { a.next(); await a.bot.loopFind(); } finally { a.done(); }
  assert.ok(fs.existsSync(path.join(dir, 'koindx-pairs.json')), 'a good scan saved its list');
  const b = setup({ dataDir: dir });
  try {
    b.bot._fetchListed = async () => { throw new Error('502'); }; // a fresh process: no token list read yet
    b.api.down = true; b.next();
    const f = await b.bot.loopFind();
    assert.ok(f && f.best, 'loops run from the saved list');
    assert.ok(b.bot.scan.saved);
    assert.strictEqual(b.bot.scan.peg.size, 0, 'no 1:1 peg groups without a fresh peg check');
    assert.ok(!b.bot.scan.listed.has(X), "the saved 'listed' set is not trusted: X goes through the code scan");
  } finally { b.done(); }
});

test('KoinDX down at a fresh start with no saved list (or one older than 7 days): our own pools still loop', async () => {
  for (const old of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-nosaved-'));
    if (old) fs.writeFileSync(path.join(dir, 'koindx-pairs.json'), JSON.stringify({ at: new Date(Date.now() - 8 * 864e5).toISOString(), pairs: [{ id: 'A', t0: 'koin', t1: X, r0: 1, r1: 1, usd: 1 }], listed: [] }));
    const b = setup({ dataDir: dir, own: true });
    try {
      b.api.down = true; b.next();
      const f = await b.bot.loopFind();
      assert.ok(f && f.best, 'a loop through our own pools');
      assert.ok(f.best.l.edges.every(e => e.p.venue === 'own'), 'only our pools: no KoinDX list to use');
      assert.deepStrictEqual(b.bot.scan.koindx, []);
      // KoinDX back: the next scan's background refresh brings its pools in
      b.api.down = false; b.bot.lastLoopScan = 0; b.next(); await b.bot.loopFind(); await b.bot._scanBg;
      assert.strictEqual(b.bot.scan.koindx.length, 2);
    } finally { b.done(); }
  }
});

test('the same rate-limited email asked for 3 times at once goes out once', async () => {
  const n = new Notifier({ alerts: { url: 'https://afp-alerts.example.workers.dev/send', secret: 's'.repeat(43) } }, () => {}, fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-mail-')));
  let calls = 0, release; const gate = new Promise(r => { release = r; });
  n.fetch = async () => { calls++; await gate; return { ok: true, json: async () => ({ ok: true }) }; };
  const sends = [1, 2, 3].map(() => n.send('alert', 'pause-expiring', 'A Few Pools bot: a note for you', 'x', 12 * 3600e3, { publicKey: 'note' }));
  release();
  await Promise.all(sends);
  assert.strictEqual(calls, 1);
  assert.strictEqual(await n.send('alert', 'pause-expiring', 't', 'x', 12 * 3600e3), false, 'and the limit holds after it');
});

test('a background list that lands in the middle of a pass does not break that pass', async () => {
  const { bot, api, next, done } = setup();
  try {
    bot.cfg.loops.starts = ['koin', X]; bot.cfg.loops.alsoStart = [];
    next(); await bot.loopFind();
    assert.ok(bot.cycles.some(l => l.start === X), 'X loops are watched, so the pass reads the X balance');
    let releaseBal; const balGate = new Promise(r => { releaseBal = r; });
    const tb = bot.tokenBalance.bind(bot);
    let waited = false;
    bot.tokenBalance = async t => { waited = true; await balGate; return tb(t); };
    let releaseApi; api.hold = new Promise(r => { releaseApi = r; });
    bot.lastLoopScan = 0; next();
    const pass = bot.loopFind(); // waits on the balance read; the refresh is waiting on KoinDX
    await new Promise(r => setTimeout(r, 20));
    assert.ok(waited, 'the pass is waiting on the balance read');
    releaseApi(); api.hold = null; await bot._scanBg; // the new list lands: this.cycles reset
    assert.strictEqual(bot.cycles, null);
    releaseBal();
    await pass; // used to throw "Cannot read properties of null"
  } finally { done(); }
});

test('KoinDX down at a fresh start: fixed-code tokens and pinned tokens KoinDX listed count as listed; nothing else does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-pinned-'));
  const Y = '1Ytokenyyyyyyyyyyyyyyyyyyyyyyyyyy', Z = '1Ztokenzzzzzzzzzzzzzzzzzzzzzzzzzz', C = '1Ccontractccccccccccccccccccccccc';
  const { GUARD_OFF_CODE } = require('../src/code-check');
  // a pool list made from chain data, with a "listed" set that claims Y is listed
  fs.writeFileSync(path.join(dir, 'koindx-pairs.json'), JSON.stringify({ at: new Date().toISOString(), listed: [Y], pairs: [
    { id: 'A', t0: 'koin', t1: X, d0: 8, d1: 8, k0: 8, k1: 8, r0: 10000, r1: 10000, usd: 0 }, { id: 'B', t0: 'koin', t1: X, d0: 8, d1: 8, k0: 8, k1: 8, r0: 12000, r1: 10000, usd: 0 }] }));
  const at = new Date(Date.now() - 864e5).toISOString();
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: Date.now() - 2 * 864e5, tokens: {
    [X]: { hash: 'ab'.repeat(32), at, listed: true }, [Z]: { hash: 'cd'.repeat(32), at }, [C]: { hash: 'ef'.repeat(32), at, kind: 'contract', listed: true } } }));
  for (const tokensUp of [false, true]) {
    const b = setup({ dataDir: dir });
    // KoinDX's token list (a different server from its pool list) answers, or not
    b.bot._fetchListed = async () => (tokensUp ? new Set(['koin', Y]) : new Set(['koin', 'vhp']));
    try {
      b.api.down = true; b.next();
      const f = await b.bot.loopFind();
      const L = b.bot.scan.listed;
      assert.ok(b.bot.scan.saved);
      assert.ok(L.has(X), 'X: pinned and marked listed at the last good scan');
      for (const t of Object.keys(GUARD_OFF_CODE)) assert.ok(L.has(t), 'fixed-code tokens count');
      assert.ok(!L.has(Z), 'a pinned token never marked listed goes through the code scan');
      assert.ok(!L.has(C), 'a pinned contract is not a token');
      assert.strictEqual(L.has(Y), tokensUp, "the file's own listed set is ignored (Y counts only when KoinDX's token list itself says so)");
      assert.ok(f && f.best, 'loops run through X from the chain-made list');
    } finally { b.done(); }
  }
});

test('a good KoinDX scan marks the pinned tokens it lists, and unmarks a delisted one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-mark-'));
  const Z = '1Ztokenzzzzzzzzzzzzzzzzzzzzzzzzzz';
  fs.writeFileSync(path.join(dir, 'code-pins.json'), JSON.stringify({ since: Date.now(), tokens: { [X]: { hash: 'ab'.repeat(32), at: 'x' }, [Z]: { hash: 'cd'.repeat(32), at: 'x', listed: true }, '1Ccontract': { hash: 'ef', at: 'x', kind: 'contract' } } }));
  const b = setup({ dataDir: dir });
  try {
    b.next(); await b.bot.loopFind();
    const pins = JSON.parse(fs.readFileSync(path.join(dir, 'code-pins.json'), 'utf8')).tokens;
    assert.strictEqual(pins[X].listed, true);
    assert.strictEqual(pins[Z].listed, undefined, 'Z is not on the list any more');
    assert.strictEqual(pins['1Ccontract'].listed, undefined);
  } finally { b.done(); }
});
