// Code scan (Carl 2026-12-04: "use all the Koincity tokens in the loops ... any new token should also get a code scan
// before being brought into our loops"). A token on no list (RLE here) joins the loops only while its code is exactly
// the checked KoinCity template: read before it joins, again every 30 minutes at scans, and right before every trade.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot, KNOWN_CODE } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE } = require('../src/code-check'); // AB-205: the router's code is fixed in the bot
const isPair = id => !/^1/.test(id); // B-04: the test's KoinDX pairs run the KoinDX pair code

const E8 = 100000000n;
const RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const CODE = 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc';
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'codetok-'));
// KOIN -> RLE -> UP -> KOIN pays: RLE is cheap in pool A and dear against UP in pool B
const pairs = [
  { id: 'PA', t0: 'koin', t1: RLE, r0: 10000, r1: 100000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PB', t0: RLE, t1: UP, r0: 100000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PC', t0: UP, t1: 'koin', r0: 10000, r1: 10000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
];
function loopBot({ hash = '0x1220' + CODE, over = {} } = {}) {
  const res = { PA: { a: 10000n * E8, b: 100000n * E8 }, PB: { a: 100000n * E8, b: 20000n * E8 }, PC: { a: 10000n * E8, b: 10000n * E8 } };
  const t0 = { PA: ADDR.KOIN, PB: RLE, PC: UP };
  const reads = [];
  const st = { hash };
  const c = {
    async head() { return { height: Date.now() }; }, async reserves(id) { return { ...res[id] }; }, async token0(id) { return t0[id]; },
    async balance() { return 1000n * E8; }, async mana() { return 100000n * E8; }, async allowance() { return 0n; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async codeHash(id) { reads.push(id); if (id === ADDR.PERIPHERY) return ROUTER_CODE; if (isPair(id)) return PAIR_CODE; if (st.hash instanceof Error) throw st.hash; const h = String(st.hash).toLowerCase().replace(/^0x/, '').replace(/^1220(?=[0-9a-f]{64}$)/, ''); return /^[0-9a-f]{64}$/.test(h) ? h : ''; },
  };
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.0001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true, includeUnlisted: false, allowTokens: [], ...over },
  }, { chain: c, dataDir: tmp(), notifier });
  bot.inToken = async () => 1n; bot.koinValue = async (t, v) => v;
  return { bot, reads, st };
}
async function scan(bot) {
  const listed = new Set(['koin', ADDR.KOIN, UP]);
  const codeOk = await bot.codeTokensOk(pairs, id => listed.has(id));
  bot.scan = { koindx: pairs, listed: new Set(['koin', ADDR.KOIN, UP]), peg: new Map(), codeOk };
  bot.lastLoopScan = Date.now(); bot.cycles = null;
}
const usesRle = l => l && l.edges.some(e => e.to === RLE);

test('one checked code: the KoinCity template (UP\'s exact code)', () => {
  assert.strictEqual(KNOWN_CODE.length, 1);
  assert.strictEqual(KNOWN_CODE[0], CODE);
  assert.ok(Object.isFrozen(KNOWN_CODE));
});

test('the scan reads only unknown tokens, once, and again after 30 minutes', async () => {
  const { bot, reads } = loopBot();
  await scan(bot);
  assert.strictEqual(JSON.stringify(reads), JSON.stringify([RLE]), 'listed KOIN and UP are never read');
  await scan(bot);
  assert.strictEqual(reads.length, 1, 'not read again within 30 minutes');
  bot.codeSeen.get(RLE).at -= 31 * 60e3;
  await scan(bot);
  assert.strictEqual(reads.length, 2, 're-read after 30 minutes');
});

test('with the checked code, loops through RLE are found and traded (paper)', async () => {
  const { bot, reads } = loopBot();
  await scan(bot);
  assert.ok(bot.scan.codeOk.has(RLE));
  const r = await bot.loopFind(0);
  assert.ok(r && r.best && usesRle(r.best.l), 'a KOIN loop through RLE is chosen');
  const n = reads.length, before = bot.paper.koin;
  await bot.loopTrade(r, 0);
  assert.ok(bot.paper.koin > before, 'the paper loop traded and made KOIN');
  assert.ok(reads.slice(n).includes(RLE), 'its code is read again right before the trade');
});

test('other code, an unreadable code, or the setting off: RLE stays out of loops', async () => {
  for (const [what, opt] of [['other code', { hash: '0x1220' + 'ab'.repeat(32) }], ['read fails', { hash: new Error('node down') }], ['empty', { hash: '' }], ['setting off', { over: { codeTokens: false } }]]) {
    const { bot } = loopBot(opt);
    await scan(bot);
    assert.ok(!bot.scan.codeOk.has(RLE), what);
    const r = await bot.loopFind(0);
    assert.ok(!(r && r.best && usesRle(r.best.l)), what + ': no RLE loop chosen');
    assert.ok(!(bot.cycles || []).some(usesRle), what + ': no RLE loop even watched');
  }
});

test('code changes between the scan and the trade: no trade, and RLE drops out until it matches again', async () => {
  const { bot, st } = loopBot();
  await scan(bot);
  const r = await bot.loopFind(0);
  assert.ok(r && r.best && usesRle(r.best.l));
  let traded = false; const v = bot.verified; bot.verified = async (...a) => { traded = true; return v.apply(bot, a); };
  st.hash = '0x1220' + 'cd'.repeat(32);
  await bot.loopTrade(r, 0);
  assert.strictEqual(traded, false, 'stopped before the pool check and before any transaction');
  assert.ok(!bot.scan.codeOk.has(RLE));
  const again = await bot.loopFind(0);
  assert.ok(!(again && again.best && usesRle(again.best.l)), 'not chosen again in this scan');
  st.hash = '0x1220' + CODE; await scan(bot);
  assert.ok(bot.scan.codeOk.has(RLE), 'back once a scan finds the checked code');
});

test('live: template tokens join loops only while the Bot Guard is on', async () => {
  const { bot, reads } = loopBot();
  bot.live = true; bot.guardOn = false;
  await scan(bot);
  assert.strictEqual(bot.scan.codeOk.size, 0);
  assert.strictEqual(reads.length, 0, 'not even read');
  assert.strictEqual(await bot.codeOkNow(RLE), false, 'and the before-trade check says no');
  bot.guardOn = true;
  await scan(bot);
  assert.ok(bot.scan.codeOk.has(RLE));
});

test('a failed read is retried after 5 minutes, not at every scan', async () => {
  const { bot, reads, st } = loopBot({ hash: new Error('node down') });
  await scan(bot); await scan(bot);
  assert.strictEqual(reads.length, 1);
  bot.codeSeen.get(RLE).at -= 5 * 60e3 + 1000;
  st.hash = '0x1220' + CODE;
  await scan(bot);
  assert.strictEqual(reads.length, 2); assert.ok(bot.scan.codeOk.has(RLE));
});

test('the scan logs one summary line for the tokens that joined, and stays quiet on re-checks', async () => {
  const { bot } = loopBot();
  const lines = []; bot.log = m => lines.push(m);
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 'T' + i, t0: 'koin', t1: '1Tok' + i + 'xxxxxxxxxxxxxxxxxxxxxxxxxxx', r0: 1, r1: 1, usd: 100, feeBps: 25, d0: 8, d1: 8 }));
  await bot.codeTokensOk([...pairs, ...many], id => id === 'koin' || id === UP);
  const scanLines = lines.filter(l => /^code scan/.test(l));
  assert.strictEqual(scanLines.length, 1, 'one line, not 13');
  assert.match(scanLines[0], /^code scan: 13 tokens run the checked token template and may join loops \(RLE, .* and 5 more\)$/);
  for (const v of bot.codeSeen.values()) v.at -= 31 * 60e3;
  await bot.codeTokensOk([...pairs, ...many], id => id === 'koin' || id === UP);
  assert.strictEqual(lines.filter(l => /^code scan/.test(l)).length, 1, 'a re-check that finds the same code logs nothing');
});
