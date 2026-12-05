// Owner income section (owner panel only): aggregator fees, the owner's pool-fee cut and bot loop profit per day,
// plus a before/after readout for each pool fee change. These pin how js/owner-income.js reads the chain and where
// the section lives (inside the owner box, which only the owner's wallet sees).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('../../js/bottrades.js');
require('../../js/owner-income.js');
const { OwnerIncome: OI, BotTrades: BT } = globalThis;

const BOT = BT.BOT, POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', USER = '1UserXXXXXXXXXXXXXXXXXXXXXXXXXXXX', KDX = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN';
// address bytes in fake events are one byte long
const ADDR = { 1: BOT, 2: USER, 3: KOIN, 4: VUSDT, 5: KDX };
const b58 = u8 => ADDR[u8[0]];
const b64 = a => Buffer.from(a).toString('base64');
const vint = n => { const o = []; let x = BigInt(n); do { let b = Number(x & 127n); x >>= 7n; if (x) b |= 128; o.push(b); } while (x); return o; };
const fld = (f, v) => [(f << 3) | 0, ...vint(v)];
const adr = (f, a) => [(f << 3) | 2, 1, a];
const transfer = (src, from, to, val) => ({ name: 'token.transfer_event', source: src, data: b64([...adr(1, from), ...adr(2, to), ...fld(3, val)]) });
const entry = (seq, id, payer, events) => ({ seq_num: String(seq), trx: { transaction: { id, header: { payer } }, receipt: { payer, events } } });

test('pool history: swaps carry the owner cut in the token that went in; fee changes are read', () => {
  const swap = { name: 'pool.swap_event', source: POOL, data: b64([...adr(1, 2), ...adr(2, 3), ...adr(3, 4), ...fld(4, 10000), ...fld(5, 50), ...fld(6, 100), ...fld(7, 10)]) };
  const fees = { name: 'pool.pool_fees_event', source: POOL, data: b64([...adr(1, 3), ...adr(2, 4), ...fld(3, 30), ...fld(4, 100), ...fld(5, 1000), ...fld(6, 2000)]) };
  const other = { name: 'pool.swap_event', source: KDX, data: swap.data }; // another contract's event is ignored
  const { swaps, changes } = OI.fromPoolHistory([entry(5, 'a', USER, [swap, other]), entry(6, 'b', BOT, [fees])], POOL, b58);
  assert.deepStrictEqual(swaps, [{ id: 'a', seq: 5, a: KOIN, b: VUSDT, amt: 10000n, fee: 100n, cut: 10n }]);
  assert.deepStrictEqual(changes, [{ id: 'b', seq: 6, a: KOIN, b: VUSDT, oldFee: 30, newFee: 100, oldCut: 1000, newCut: 2000 }]);
});

test('aggregator fees: only transfers to the bot inside someone else\'s swap', () => {
  const swapEv = { name: 'core.swap_event', source: KDX };
  const vals = [
    entry(1, 'fee', USER, [swapEv, transfer(KOIN, 2, 1, 7)]), // a site swap that paid the fee: counted
    entry(2, 'refill', USER, [transfer(KOIN, 2, 1, 900)]), // a plain refill (no swap): not income
    entry(3, 'botloop', BOT, [swapEv, transfer(KOIN, 5, 1, 1000), transfer(KOIN, 1, 5, 990)]), // the bot's own trade
    { seq_num: '4' }, // a block entry with no transaction
  ];
  assert.deepStrictEqual(OI.aggFees(vals, b58, BOT), [{ id: 'fee', seq: 1, net: { [KOIN]: 7n } }]);
});

test('bot loops: only trades that end with at least what they started with', () => {
  const swapEv = { name: 'core.swap_event', source: KDX };
  const vals = [
    entry(1, 'loop', BOT, [swapEv, transfer(KOIN, 1, 5, 1000), transfer(KOIN, 5, 1, 1012)]),
    entry(2, 'sell', BOT, [swapEv, transfer(KOIN, 1, 5, 1000), transfer(VUSDT, 5, 1, 30)]),
  ];
  assert.deepStrictEqual(OI.loops(vals, b58, BT), [{ id: 'loop', seq: 1, net: { [KOIN]: 12n } }]);
});

test('per day: empty days included, newest first, each kind summed in its own column', () => {
  const now = Date.UTC(2026, 11, 5, 12) / 1000, D = 86400;
  const rows = OI.perDay({
    agg: [{ t: now - 60, net: { [KOIN]: 5n } }, { t: now - 120, net: { [KOIN]: 2n } }],
    swaps: [{ t: now - 2 * D, a: VUSDT, cut: 3n }, { t: now - 2 * D, a: KOIN, cut: 0n }],
    loop: [{ t: now - D, net: { [KOIN]: 40n } }, { t: now - 30 * D, net: { [KOIN]: 1n } }], // too old: left out
  }, 3, now, 0);
  assert.deepStrictEqual(rows.map(r => r.day), ['2026-12-05', '2026-12-04', '2026-12-03']);
  assert.deepStrictEqual(rows[0].agg, { [KOIN]: 7n });
  assert.deepStrictEqual(rows[1].loop, { [KOIN]: 40n });
  assert.deepStrictEqual(rows[2].cut, { [VUSDT]: 3n });
  assert.strictEqual(rows[2].n.cut, 1, 'a swap with no owner cut is not counted');
});

test('before/after: equal time on both sides, cut at now and at the next change of the same pool', () => {
  const D = 86400, t0 = 1000 * D, now = t0 + 10 * D;
  const c1 = { t: t0, seq: 10, a: KOIN, b: VUSDT, oldFee: 30, newFee: 100, oldCut: 0, newCut: 1000 };
  const c2 = { t: t0 + 3 * D, seq: 20, a: VUSDT, b: KOIN, oldFee: 100, newFee: 50, oldCut: 1000, newCut: 1000 };
  const sw = (t, seq, amt, cut) => ({ t, seq, a: KOIN, b: VUSDT, amt, fee: amt / 100n, cut });
  const swaps = [sw(t0 - 2 * D, 1, 100n, 0n), sw(t0 - 4 * D, 2, 100n, 0n), sw(t0 + D, 11, 500n, 5n), sw(t0 + 5 * D, 21, 50n, 1n)];
  const [r2, r1] = OI.beforeAfter([c1, c2], swaps, now);
  assert.strictEqual(r1.change, c1);
  assert.strictEqual(r1.secs, 3 * D, 'the first change is compared only until the next one');
  assert.deepStrictEqual([r1.before.n, r1.after.n], [1, 1]);
  assert.deepStrictEqual(r1.after.cut, { [KOIN]: 5n });
  assert.strictEqual(r2.secs, 3 * D, 'the second change: back to the first, forward to now (7 days left)');
  assert.deepStrictEqual([r2.before.n, r2.after.n], [1, 1]);
});

test('history reading stops once it passes the start day, and says when it stopped early', async () => {
  const head = 350, calls = [];
  const call = async (m, q) => {
    calls.push(m);
    if (m === 'account_history.get_account_history') {
      const top = q.seq_num != null ? +q.seq_num : head, vals = [];
      for (let s = top; s > top - q.limit && s >= 0; s--) vals.push({ seq_num: String(s), trx: { transaction: { id: 'tx' + s } }, });
      return { values: vals };
    }
    return {};
  };
  // a fake clock: entry s happened at time s
  const fakeBT = { stamp: async (c, items) => items.map(x => ({ ...x, t: +x.id.slice(2) })) };
  const r = await OI.historySince(call, BOT, 200, fakeBT, 100, 20);
  assert.strictEqual(r.complete, true);
  assert.strictEqual(r.vals.length, 200, 'two pages: the second reaches entry 151, before the start');
  const r2 = await OI.historySince(call, BOT, 0, fakeBT, 100, 2);
  assert.strictEqual(r2.complete, false, 'page limit hit before the start: reported as incomplete');
});

test('the section sits inside the owner box and its scripts are loaded', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const box = html.slice(html.indexOf('id="ownerBox"'), html.indexOf('id="hoAcceptBox"'));
  for (const id of ['incBox', 'incGo', 'incDays', 'incBody', 'incFeeBody']) assert.ok(box.includes(`id="${id}"`), id + ' inside #ownerBox');
  assert.match(html, /<script src="js\/owner-income\.js\?v=\d+"><\/script>/);
  // the bot-trade reader loads only on "Show income" (the pools page keeps no bot-trade chart marks)
  assert.ok(!html.includes('js/bottrades.js'));
  const js = fs.readFileSync(path.join(ROOT, 'js', 'owner-income.js'), 'utf8');
  assert.match(js, /if \(!\$\('ownerBox'\) \|\| \$\('ownerBox'\)\.hidden\) return;/, 'reads nothing unless the owner box is showing');
  assert.ok(js.indexOf("$('ownerBox').hidden) return;") < js.indexOf('await loadBotTrades()'), 'the reader loads only after the owner check');
  const bot = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8').match(/js\/bottrades\.js\?v=\d+/)[0];
  assert.ok(js.includes(`'${bot}'`), 'same bottrades.js version as bot.html');
  assert.doesNotMatch(js, /localStorage|fetch\(|sendTransaction|signTransaction/, 'read-only, nothing saved or sent elsewhere');
});

test('before/after: a setting that lasted under a day does not cut the next change\'s "before" side short', () => {
  const D = 86400, t0 = 1000 * D, now = t0 + 5 * D;
  const quick = { t: t0, seq: 1, a: KOIN, b: VUSDT, oldFee: 300, newFee: 250, oldCut: 1000, newCut: 1000 };
  const back = { t: t0 + 1200, seq: 2, a: KOIN, b: VUSDT, oldFee: 250, newFee: 300, oldCut: 1000, newCut: 1000 };
  const [rb, rq] = OI.beforeAfter([quick, back], [], now);
  assert.strictEqual(rq.secs, 1200, 'the quick one itself has only 20 minutes after it');
  assert.ok(rb.secs > 4 * D, 'the change after it compares days, not minutes');
});

test('bot loops: a fee paid to the bot inside someone else\'s swap is not counted as a loop', () => {
  const swapEv = { name: 'core.swap_event', source: KDX };
  const vals = [entry(1, 'userswap', USER, [swapEv, transfer(KOIN, 2, 1, 7)])];
  assert.deepStrictEqual(OI.loops(vals, b58, BT), []);
  assert.strictEqual(OI.aggFees(vals, b58, BOT).length, 1, 'it is an aggregator fee instead');
});
