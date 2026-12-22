// W4 + W6 (Carl's loop-bot spec, 2026-12-15): the bot follows every gap it sees until it closes and tells, in the
// window, who took the ones it lost and why they were not ours; it notices when the other loop bot stops trading.
// The email for a big lost gap is the neutral note (no levels, paths or sizes: audit AB-081).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { GapBook, MAX_GAPS } = require('../src/gaps');
const { Bot } = require('../src/bot');
const { ADDR } = require('../src/chain');

const ME = '1BotAddressxxxxxxxxxxxxxxxxxxxxxx', OTHER = '162GhJwsciDiKsgwzj2t6VoFHt3RMzGKdG', SOMEONE = '1Someonexxxxxxxxxxxxxxxxxxxxxxxxx';
const gap = (value, pools = ['A', 'B'], why = null) => ({ value, path: ['koin', 'X', 'koin'], pools, why });

test('gap book: a gap closed by the other loop bot is lost, by us is ours, with no move seen it only faded', () => {
  const b = new GapBook({ self: ME, watch: [OTHER] });
  b.update(100, new Map([['g1', gap(3)], ['g2', gap(2, ['C'])], ['g3', gap(1, ['D'])]]));
  b.noteMovers([{ pool: 'B', payer: OTHER, height: 101, tx: '0xt1' }, { pool: 'C', payer: ME, height: 101, tx: '0xt2' }]);
  const closed = b.update(101, new Map());
  const by = k => closed.find(g => g.key === k);
  assert.ok(by('g1').lost && !by('g1').ours); assert.strictEqual(by('g1').closer.payer, OTHER); assert.strictEqual(by('g1').blocks, 1);
  assert.ok(by('g2').ours && !by('g2').lost, 'closed by our own trade: not lost');
  assert.ok(!by('g3').ours && !by('g3').lost, 'no move seen: neither');
  assert.deepStrictEqual({ ...b.stats }, { seen: 3, ours: 0, lost: 1, faded: 1, lostKoin: 3 }, 'g2 was closed by our trade but not sent as its own loop: not counted as ours');
});

// Carl 2026-12-16: "ours 1237 (+2.94 KOIN)" while the summary said 106 loops (+0.29 KOIN). One trade closes many
// overlapping loops through the same pools: they were each counted. Now ours = loops the bot landed, and a lost
// chance is one per other bot's transaction, valued at its biggest gap.
test('gap book: overlapping loops are one chance, not many', () => {
  const b = new GapBook({ self: ME, watch: [OTHER] });
  const many = new Map(); for (let i = 0; i < 50; i++) many.set('o' + i, gap(0.5 + i / 100, ['A', 'P' + i]));
  many.set('mine', gap(0.6, ['A']));
  b.update(100, many);
  b.markSent(['mine'], 'landed');
  b.noteMovers([{ pool: 'A', payer: ME, height: 101, tx: '0xours' }]);
  b.update(101, new Map());
  assert.strictEqual(b.stats.ours, 1, 'one loop landed = 1, not 51');
  assert.strictEqual(b.stats.lost, 0);
  const c = new GapBook({ self: ME, watch: [OTHER] });
  c.update(100, many);
  c.noteMovers([{ pool: 'A', payer: OTHER, height: 101, tx: '0xtheirs' }, { pool: 'P3', payer: SOMEONE, height: 101, tx: '0xsomeone' }]);
  const closed = c.update(101, new Map());
  assert.strictEqual(c.stats.lost, 1, 'one transaction took them all');
  assert.ok(Math.abs(c.stats.lostKoin - 0.99) < 1e-9, 'valued at its biggest gap, not the sum');
  assert.strictEqual(closed.filter(g => g.txBest).length, 1);
});

test('gap book: a move from before the gap opened is not its closer; a still-open gap is not closed', () => {
  const b = new GapBook({ self: ME, watch: [OTHER] });
  b.noteMovers([{ pool: 'A', payer: OTHER, height: 90 }]);
  b.update(100, new Map([['g', gap(5)]]));
  assert.deepStrictEqual(b.update(101, new Map([['g', gap(6)]])), [], 'still open');
  const [g] = b.update(102, new Map());
  assert.ok(!g.lost && !g.ours, 'the old move did not close it');
  assert.strictEqual(g.value, 6, 'the biggest value seen is kept');
});

test('gap book: the trade that OPENED a gap (same block) is not its closer; a bad watch list is ignored', () => {
  const b = new GapBook({ self: ME, watch: [OTHER] });
  b.noteMovers([{ pool: 'A', payer: SOMEONE, height: 100 }]);
  b.update(100, new Map([['g', gap(20)]]));
  const [g] = b.update(101, new Map()); // the bot stopped pricing it (e.g. parked), nothing moved since
  assert.ok(!g.lost && !g.ours);
  for (const w of [42, {}, OTHER, null]) assert.strictEqual(new GapBook({ self: ME, watch: w }).watch.size, 0);
  const s = new GapBook({ self: ME });
  s.update(1, new Map([['g', gap(5, ['A'], 'koin')]]));
  s.update(2, new Map([['g', gap(5, ['A'])]])); // the bot has the KOIN now
  s.noteMovers([{ pool: 'A', payer: OTHER, height: 3 }]);
  assert.strictEqual(s.update(3, new Map())[0].why, null, 'no longer blamed on missing KOIN');
});

test('gap book: why a lost gap was not ours', () => {
  assert.match(GapBook.whyLost({ sent: 'refused' }), /we sent it, but the chain refused it/);
  assert.match(GapBook.whyLost({ why: 'held' }), /held back for a VHP buy/);
  assert.match(GapBook.whyLost({ why: 'koin' }), /did not have the KOIN/);
  assert.match(GapBook.whyLost({}), /not sent in time/);
  const b = new GapBook({ self: ME, watch: [OTHER] });
  b.update(1, new Map([['g', gap(1)]]));
  b.markSent(['g', 'unknown'], 'landed');
  const [g] = b.update(2, new Map());
  assert.ok(g.ours, 'a loop we landed is ours even if no move was read');
});

test('gap book: a burst of gaps is capped (oldest dropped), bad mover rows are ignored', () => {
  const b = new GapBook({ self: ME });
  const m = new Map(); for (let i = 0; i < MAX_GAPS + 50; i++) m.set('g' + i, gap(0.01, ['P' + i]));
  b.update(1, m);
  assert.strictEqual(b.gaps.size, MAX_GAPS);
  b.noteMovers([null, { pool: 1, payer: 'x' }, { pool: 'A' }]);
  assert.strictEqual(b.lastMover.size, 0);
});

test('other loop bot: quiet for hours while pools move = probably offline; a quiet market or a short watch says nothing', () => {
  let now = 0;
  const b = new GapBook({ self: ME, watch: [OTHER], now: () => now });
  assert.strictEqual(b.otherQuiet(6, 1), null, 'blocks not read yet');
  b.noteMovers([], 0);
  now = 5 * 3600e3; assert.strictEqual(b.otherQuiet(6, now), null, 'watched for under 6 h');
  now = 7 * 3600e3;
  assert.deepStrictEqual(b.otherQuiet(6, now - 60e3), { since: 0, seen: false });
  assert.strictEqual(b.otherQuiet(6, now - 3600e3), null, 'pools quiet for an hour: nobody trades, not a sign');
  b.noteMovers([{ pool: 'A', payer: OTHER, height: 5 }], now);
  assert.strictEqual(b.otherQuiet(6, now), null, 'it traded');
  now += 6 * 3600e3; assert.deepStrictEqual(b.otherQuiet(6, now), { since: 7 * 3600e3, seen: true });
  assert.strictEqual(new GapBook({ self: ME, watch: [] }).otherQuiet(6, now), null, 'nobody to watch');
});

test('poolMoves also says who moved each pool (the mana payer, block and transaction), skipping reverted ones', async () => {
  const koilib = require('koilib');
  const { makeChain } = require('../src/chain');
  const P = koilib.Provider.prototype, orig = P.call;
  const ev = source => ({ source, name: 'core.sync_event', data: 'CAEQAg==' });
  P.call = async () => ({ block_items: [
    { block_height: '120', receipt: { transaction_receipts: [{ id: '0xa', payer: OTHER, events: [ev('P1')] }] } },
    { block_height: '121', receipt: { transaction_receipts: [{ id: '0xr', payer: SOMEONE, reverted: true, events: [ev('P2')] }, { id: '0xb', payer: ME, events: [ev('P2'), { source: 'P3', name: 'token.transfer_event', data: 'AA==' }] }] } },
  ] });
  try {
    const m = await makeChain(['http://a']).poolMoves(120, { height: 121, id: '0xhead' });
    assert.deepStrictEqual(m.movers, [{ pool: 'P1', payer: OTHER, height: 120, tx: '0xa' }, { pool: 'P2', payer: ME, height: 121, tx: '0xb' }]);
    assert.ok(m.has('P1') && m.has('P2'));
  } finally { P.call = orig; }
});

// the bot end to end: pools A and B (10000 KOIN / 10000 X). Someone's trade opens a loop; the bot has no spare KOIN;
// the other loop bot closes it the next block
function setup({ koin = 0n } = {}) {
  const E8 = 100000000n;
  const res = { A: [10000n, 10000n], B: [10000n, 10000n] };
  const X = '1Xtokenxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const api = () => ({ result: ['A', 'B'].map(id => ({ id, token0: { id: 'koin', decimals: 8 }, token1: { id: X, decimals: 8 }, reserve0: String(res[id][0]), reserve1: String(res[id][1]), reserveUSD: '1000' })) });
  const origFetch = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => (String(url).includes('tokens.koindx') ? { tokens: [{ address: X }, { address: 'koin' }] } : api()) });
  let height = 100;
  let moved = new Map(); moved.movers = [];
  const emails = [], logs = [], records = [];
  const notifier = { async send(...a) { emails.push(a); return true }, dailyDue() { return null } };
  const chain = {
    async head() { return { height, id: '0xh' + height } },
    async reserves(id) { const r = res[id]; return { a: r[0] * E8, b: r[1] * E8 } },
    async token0() { return ADDR.KOIN },
    async ownPools() { return [] },
    async balance(t) { return t === 'koin' || t === ADDR.KOIN ? koin * E8 : 0n },
    async mana() { return 1000n * E8 },
    async poolMoves() { const m = moved; moved = new Map(); moved.movers = []; return m; },
  };
  const bot = new Bot({
    mode: 'live', rpc: ['http://127.0.0.1:8080'], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false, minEdgePct: 1, slippagePct: 0.5, minTradeKoin: 1, sweepMinVhp: 1 },
    loops: { enabled: true, starts: ['koin'], alsoStart: [], minProfitKoin: 0.001, keepProfitPct: 50, includeUnlisted: false, allowTokens: [], minPoolUsd: 1, scanEverySec: 60, maxRounds: 1, nearEdge: 0.999 },
    paper: { startKoin: 1000 },
  }, { chain, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kcbot-gaps-')), notifier, signer: { getAddress: () => ME } });
  bot.guardOffToken = () => true; bot.guardOffCodeNow = async () => true;
  bot.log = m => logs.push(m); bot.record = r => records.push(r);
  const next = () => { height++; chain.lastHead = { height, id: '0xh' + height }; };
  const move = (id, r, payer) => { res[id] = r; moved.set(id, { a: r[0] * E8, b: r[1] * E8 }); moved.movers.push({ pool: id, payer, height: height + 1, tx: '0x' + payer.slice(0, 4) }); };
  return { bot, next, move, emails, logs, records, done: () => { global.fetch = origFetch; } };
}

test('bot: a big gap it lacked the KOIN for, taken by the other loop bot, is logged with who and why; the email is the neutral note', async () => {
  const { bot, next, move, emails, logs, records, done } = setup();
  try {
    next(); await bot.loopFind();
    move('B', [12000n, 10000n], SOMEONE); next(); await bot.loopFind(); // someone's trade opens the gap
    assert.strictEqual(bot.gapBook().gaps.size, 1, 'the gap is followed');
    move('B', [10000n, 10000n], OTHER); next(); await bot.loopFind(); // the other loop bot closes it
    const line = logs.find(l => l.startsWith('GAP LOST'));
    assert.ok(line, 'logged: ' + logs.join(' / '));
    assert.match(line, /1 trade by the other loop bot \(162GhJ…\) took gaps worth about/);
    assert.match(line, /Why not ours: the bot did not have the KOIN for it/);
    assert.match(line, /1 block after it opened/);
    const r = records.find(x => x.kind === 'gap-lost');
    assert.strictEqual(r.by, OTHER); assert.strictEqual(r.why, 'koin'); assert.ok(r.value > 10);
    const mail = emails.find(e => e[1] === 'gap-lost');
    assert.ok(mail, 'a big lost gap sends a note');
    assert.strictEqual(mail[2], Bot.PUBLIC_NOTE_TITLE);
    assert.ok(!/\d/.test(mail[3]), 'the email has no numbers');
    assert.strictEqual(bot.gapLine(), ` | since start: our loops 0, gaps other bots took 1 (about +${r.value.toFixed(4)} KOIN)`);
  } finally { done(); }
});

test('bot: a lost gap is told and counted at what the closing trade really netted (from its transfers), with the price we had put on it', async () => {
  const { bot, next, move, logs, records, done } = setup();
  const SWAPPER = '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T';
  try {
    next(); await bot.loopFind();
    move('B', [12000n, 10000n], SOMEONE); next(); await bot.loopFind();
    move('B', [10000n, 10000n], OTHER);
    // the other bot's trade netted 2 KOIN for its swapper; the bot's own address (fees) is never counted
    bot.chain.poolMoves = (orig => async (...a) => { const m = await orig(...a); m.gains = new Map([['0x' + OTHER.slice(0, 4), { [SWAPPER]: { [ADDR.KOIN]: 200000000n }, [ME]: { [ADDR.KOIN]: 500000000n } }]]); return m; })(bot.chain.poolMoves);
    next(); await bot.loopFind();
    const line = logs.find(l => l.startsWith('GAP LOST'));
    assert.ok(line, logs.join(' / '));
    assert.match(line, /took gaps worth about \+2\.0000 KOIN/);
    assert.match(line, /it netted that; we had priced the gap at up to \+\d/);
    const r = records.find(x => x.kind === 'gap-lost');
    assert.strictEqual(r.value, 2); assert.strictEqual(r.netted, true); assert.ok(r.priced > 2);
    assert.match(bot.gapLine(), /gaps other bots took 1 \(about \+2\.0000 KOIN\)/);
  } finally { done(); }
});

test('GapBook.gainsOf: every gaining address but the bot itself; unknown tx = null; only the newest 500 are kept', () => {
  const b = new GapBook({ self: ME });
  b.noteGains(new Map([['0xa', { X1: { T: 5n }, [ME]: { T: 9n } }]]));
  assert.deepStrictEqual(b.gainsOf('0xa'), [{ token: 'T', raw: 5n }]);
  assert.strictEqual(b.gainsOf('0xnone'), null);
  b.noteGains(new Map(Array.from({ length: 600 }, (_, i) => ['0x' + i, { X: { T: 1n } }])));
  assert.strictEqual(b.txGains.size, 500);
  assert.strictEqual(b.gainsOf('0xa'), null, 'the oldest is dropped');
});

test('bot: a gap closed by someone not on the watch list is lost to them; a small lost gap is counted but not logged or emailed', async () => {
  const { bot, next, move, emails, logs, done } = setup();
  bot.cfg.loops.gapLogKoin = 1e9;
  try {
    next(); await bot.loopFind();
    move('B', [12000n, 10000n], SOMEONE); next(); await bot.loopFind();
    move('B', [10000n, 10000n], SOMEONE); next(); await bot.loopFind();
    assert.ok(!logs.some(l => l.startsWith('GAP LOST')));
    assert.ok(!emails.some(e => e[1] === 'gap-lost'));
    assert.strictEqual(bot.gapBook().stats.lost, 1);
  } finally { done(); }
});

test('bot: the other loop bot quiet for 6 h while pools move: logged (hourly) and one email, no levels; it trading again is logged', async () => {
  const { bot, next, emails, logs, done } = setup();
  try {
    next(); await bot.loopFind();
    const book = bot.gapBook();
    book.readingSince = Date.now() - 7 * 3600e3; bot.lastMoveAt = Date.now();
    await bot.trackGaps([], new Map());
    await bot.trackGaps([], new Map());
    assert.ok(logs.some(l => /the other loop bot has not traded for 7 h \(not since the bot started\) while the pools are moving/.test(l)), logs.join(' / '));
    const mails = emails.filter(e => e[1] === 'other-bot-quiet');
    assert.strictEqual(mails.length, 1, 'one email');
    assert.strictEqual(mails[0][2], Bot.PUBLIC_NOTE_TITLE);
    assert.ok(!/\d/.test(mails[0][2] + mails[0][3]), 'no numbers in the email');
    book.noteMovers([{ pool: 'A', payer: OTHER, height: 200 }], Date.now() + 1);
    await bot.trackGaps([], new Map());
    assert.ok(logs.includes('the other loop bot is trading again'));
  } finally { done(); }
});

test('bot: loops it sent are marked on their gaps (landed = ours, refused = says so); a malformed group never throws', async () => {
  const { bot, done } = setup();
  try {
    const l = { start: 'koin', edges: [{ p: { id: 'A' }, to: 'X' }, { p: { id: 'B' }, to: 'koin' }] };
    const book = bot.gapBook();
    book.update(10, new Map([[Bot.loopKey(l), gap(4)]]));
    bot.markGaps([{ l }], 'refused');
    assert.strictEqual(book.gaps.get(Bot.loopKey(l)).sent, 'refused');
    bot.markGaps([{ l }], 'landed');
    assert.ok(book.update(11, new Map())[0].ours);
    assert.doesNotThrow(() => bot.markGaps([{}, null], 'landed'));
  } finally { done(); }
});
