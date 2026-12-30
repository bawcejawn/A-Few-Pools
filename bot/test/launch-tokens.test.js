// Launched pairs (Carl, 2026-12-06: the bot SHOULD loop through launched pools, its loops are our profit). A token made
// with the Koinos Tools launch template joins loops through the code scan only while its code is locked, the upload
// flag is on, the template name matches and both taxes are zero. Read before it joins, every 30 minutes, and right
// before every trade. Tokens of your own pools found on chain (pairs the owner created) are scanned too.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot, LAUNCH } = require('../src/bot');
const { ADDR } = require('../src/chain');
const { ROUTER_CODE, PAIR_CODE } = require('../src/code-check'); // AB-205: the router's code is fixed in the bot
const isPair = id => !/^1/.test(id); // B-04: the test's KoinDX pairs run the KoinDX pair code
const SITE = require('../../js/launch-rules.js');

const E8 = 100000000n;
const NEW = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
const TPL = 'f1e6c0ef417fec6c44ff50baf82dc7e466b1d73f4bf4760cb63570302bd33fc4';
const notifier = { async send() { return true; }, dailyDue() { return null; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'launchtok-'));
const pairs = [
  { id: 'PA', t0: 'koin', t1: NEW, r0: 10000, r1: 100000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PB', t0: NEW, t1: UP, r0: 100000, r1: 20000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
  { id: 'PC', t0: UP, t1: 'koin', r0: 10000, r1: 10000, usd: 2000, feeBps: 25, d0: 8, d1: 8 },
];
const goodSettings = () => ({ template: 'koinos-tools-launch-token/1', code_locked: true, buy_tax_bps: 0, sell_tax_bps: 0, decimals: 8 });
function loopBot() {
  const res = { PA: { a: 10000n * E8, b: 100000n * E8 }, PB: { a: 100000n * E8, b: 20000n * E8 }, PC: { a: 10000n * E8, b: 10000n * E8 } };
  const t0 = { PA: ADDR.KOIN, PB: NEW, PC: UP };
  const st = { hash: TPL, uploadFlag: true, settings: goodSettings(), fail: null };
  const reads = [];
  const c = {
    async head() { return { height: Date.now() }; }, async reserves(id) { return { ...res[id] }; }, async token0(id) { return t0[id]; },
    async balance() { return 1000n * E8; }, async mana() { return 100000n * E8; }, async allowance() { return 0n; },
    async verify() { return { ok: true, sources: 3, bad: [] }; },
    async codeHash(id) { reads.push(['hash', id]); if (st.fail) throw st.fail; return id === ADDR.PERIPHERY ? ROUTER_CODE : isPair(id) ? PAIR_CODE : st.hash; },
    async launchInfo(id) { reads.push(['info', id]); if (st.fail) throw st.fail; return { hash: st.hash, uploadFlag: st.uploadFlag, settings: st.settings }; },
  };
  const bot = new Bot({
    mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, paper: { startKoin: 1000 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.0001, keepProfitPct: 50, minPoolUsd: 1, scanEverySec: 60, everyBlock: true, includeUnlisted: false, allowTokens: [] },
  }, { chain: c, dataDir: tmp(), notifier });
  bot.inToken = async () => 1n; bot.koinValue = async (t, v) => v;
  return { bot, st, reads };
}
async function scan(bot, koindx = pairs, extra = []) {
  const listed = new Set(['koin', ADDR.KOIN, UP]);
  const codeOk = await bot.codeTokensOk(koindx, id => listed.has(id), extra);
  bot.scan = { koindx: pairs, listed, peg: new Map(), codeOk };
  bot.lastLoopScan = Date.now(); bot.cycles = null;
}
const usesNew = l => l && l.edges.some(e => e.to === NEW);

test('a locked, zero-tax launch token joins loops, and is read again right before the trade', async () => {
  const { bot, reads } = loopBot();
  await scan(bot);
  assert.ok(bot.scan.codeOk.has(NEW));
  const r = await bot.loopFind(0);
  assert.ok(r && r.best && usesNew(r.best.l), 'a KOIN loop through the launched token is chosen');
  const n = reads.length, before = bot.paper.koin;
  await bot.loopTrade(r, 0);
  assert.ok(bot.paper.koin > before, 'the paper loop traded and made KOIN');
  assert.ok(reads.slice(n).some(([k, id]) => k === 'info' && id === NEW), 'settings read again before the trade');
});

test('left out: any tax, code not locked, upload flag off, other template name, bad decimals, unreadable settings or a failed read', async () => {
  const cases = [
    ['buy tax', st => { st.settings.buy_tax_bps = 1; }],
    ['sell tax', st => { st.settings.sell_tax_bps = 50; }],
    ['code not locked', st => { st.settings.code_locked = false; }],
    ['upload flag off', st => { st.uploadFlag = false; }],
    ['other template', st => { st.settings.template = 'other/1'; }],
    ['decimals', st => { st.settings.decimals = 99; }],
    ['no settings', st => { st.settings = null; }],
    ['old template build', st => { st.hash = 'b3d5cf8e5dfa06d774cd201e456f86ef597c1293db8a41493a7beb8c87b7de23'; }],
    ['read fails', st => { st.fail = new Error('node down'); }],
  ];
  for (const [what, set] of cases) {
    const { bot, st } = loopBot(); set(st);
    await scan(bot);
    assert.ok(!bot.scan.codeOk.has(NEW), what);
    const r = await bot.loopFind(0);
    assert.ok(!(r && r.best && usesNew(r.best.l)), what + ': no loop through it');
  }
});

test('a tax switched on between the scan and the trade: no trade, and the token drops out', async () => {
  const { bot, st } = loopBot();
  await scan(bot);
  const r = await bot.loopFind(0);
  assert.ok(r && r.best && usesNew(r.best.l));
  let traded = false; const v = bot.verified; bot.verified = async (...a) => { traded = true; return v.apply(bot, a); };
  st.settings.sell_tax_bps = 100;
  await bot.loopTrade(r, 0);
  assert.strictEqual(traded, false, 'stopped before the pool check and before any transaction');
  assert.ok(!bot.scan.codeOk.has(NEW));
});

test('tokens of your own pools found on chain are scanned too, even if KoinDX has no pool for them', async () => {
  const { bot, reads } = loopBot();
  await scan(bot, [], [NEW, UP]);
  assert.ok(bot.scan.codeOk.has(NEW), 'the launched token joined from the own-pool list');
  assert.ok(!reads.some(([, id]) => id === UP), 'known tokens are not read');
});

test('live: launch tokens join only while the Bot Guard is on (their code runs inside the bot\'s transaction)', async () => {
  const { bot, reads } = loopBot();
  bot.live = true; bot.guardOn = false;
  await scan(bot);
  assert.strictEqual(bot.scan.codeOk.size, 0); assert.strictEqual(reads.length, 0);
  assert.strictEqual(await bot.codeOkNow(NEW), false);
  bot.guardOn = true; await scan(bot);
  assert.ok(bot.scan.codeOk.has(NEW));
});

test('the bot copy matches the site rules (code list, verified list, read ABI) and agrees on every case', () => {
  assert.deepStrictEqual([...LAUNCH.TEMPLATE_CODE], [...SITE.TEMPLATE.code]);
  assert.strictEqual(LAUNCH.TEMPLATE_NAME, SITE.TEMPLATE.name);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(LAUNCH.OWNER_VERIFIED)), JSON.parse(JSON.stringify(SITE.OWNER_VERIFIED)));
  assert.deepStrictEqual(LAUNCH.READ_ABI, JSON.parse(JSON.stringify(SITE.READ_ABI)));
  const variants = [{}, { buy_tax_bps: 1 }, { sell_tax_bps: 1 }, { code_locked: false }, { template: 'x' }, { decimals: 19 }];
  for (const v of variants) for (const uploadFlag of [true, false]) {
    const info = { hash: TPL, uploadFlag, settings: { ...goodSettings(), ...v } };
    const site = SITE.checkToken({ id: NEW, ...info });
    assert.strictEqual(LAUNCH.botOk(info), site.botOk, JSON.stringify({ v, uploadFlag }));
  }
});

test('the loop scan feeds your own pools\' tokens to the code scan (and a failing pool list does not stop the scan)', async () => {
  for (const [what, own, joins] of [['found', async () => [['koin', NEW], [UP, 'koin']], true], ['list fails', async () => { throw new Error('history node down'); }, false]]) {
    const { bot } = loopBot();
    bot._fetchPairs = async () => [];                      // KoinDX has no pool for the new token
    bot._fetchListed = async () => new Set(['koin', ADDR.KOIN, UP]);
    bot.ownPairs = own;
    await bot.loopFind(0);
    assert.ok(bot.scan, what + ': the scan finished');
    assert.strictEqual(bot.scan.codeOk.has(NEW), joins, what);
  }
});

test('owner-verified tokens are not trusted blindly: they go through the code scan like any other', () => {
  // the list is empty today; an entry only counts while the token runs exactly the code Carl checked
  assert.strictEqual(LAUNCH.OWNER_VERIFIED.length, 0);
  assert.strictEqual(LAUNCH.verifiedCode(NEW, TPL), false);
  assert.ok(!/OWNER_VERIFIED|verifiedCode/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'bot.js'), 'utf8').split('async tokenCodeOk')[0].split('loopStarts')[1] || ''));
});

test('the trimmed read ABI keeps the field numbers of the template (tools/token-launch/contract/launch-token.proto)', () => {
  // copied from the template's proto: buy_tax_bps = 5, sell_tax_bps = 6, code_locked = 8, template = 10, decimals = 3
  const f = LAUNCH.READ_ABI.koilib_types.nested.token.nested.token_settings.fields;
  assert.deepStrictEqual([f.decimals.id, f.buy_tax_bps.id, f.sell_tax_bps.id, f.code_locked.id, f.template.id], [3, 5, 6, 8, 10]);
  assert.deepStrictEqual([f.buy_tax_bps.type, f.sell_tax_bps.type, f.code_locked.type, f.template.type], ['uint32', 'uint32', 'bool', 'string']);
});

test('a decode round trip with koilib: tax and lock read back exactly (zero stays zero, not missing)', async () => {
  const { Serializer } = require('koilib');
  const ser = new Serializer(LAUNCH.READ_ABI.koilib_types, { defaultTypeName: 'token.token_settings' });
  for (const s of [{ ...goodSettings(), initial_supply: '1000' }, { ...goodSettings(), sell_tax_bps: 250, code_locked: false }]) {
    const bytes = await ser.serialize(s);
    const back = await ser.deserialize(bytes);
    // proto3 leaves zero and false off the wire: botOk reads a missing tax as 0 and a missing code_locked as NOT locked
    assert.deepStrictEqual([Number(back.buy_tax_bps || 0), Number(back.sell_tax_bps || 0), back.code_locked === true, back.template, back.decimals], [s.buy_tax_bps, s.sell_tax_bps, s.code_locked, s.template, s.decimals]);
    assert.strictEqual(LAUNCH.botOk({ hash: TPL, uploadFlag: true, settings: back }), s.code_locked === true && !s.sell_tax_bps);
  }
});
