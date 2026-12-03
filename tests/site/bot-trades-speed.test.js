// 2026-12-03 speed fix: the bot-trades feature (chart markers on the home page, trades list on the bot page) read
// the bot's last 200 history entries (about 1.8 MB) plus their transactions and blocks again EVERY minute, one
// batch after another. These tests pin the fix in js/bottrades.js: trades already read are kept (page memory and
// this browser's storage), later reads ask only for newer history, only new trades get time lookups, and the
// lookups run side by side.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

// a tiny in-memory localStorage (Node has none)
const DISK = new Map();
globalThis.localStorage = { getItem: k => (DISK.has(k) ? DISK.get(k) : null), setItem: (k, v) => DISK.set(k, String(v)), removeItem: k => DISK.delete(k) };
require('../../js/bottrades.js');
const { BotTrades } = globalThis;
const BOT = BotTrades.BOT, KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', POOL = '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN';

// address bytes in the fake events are one byte: 1 = the bot, 2 = the pool
const b58 = buf => (buf[0] === 1 ? BOT : POOL);
const b64 = a => Buffer.from(a).toString('base64');
// a swap where the bot sends `spent` raw KOIN to the pool
function entry(seq, spent = 5) {
  return { seq_num: String(seq), trx: { transaction: { id: 'tx' + seq }, receipt: { events: [
    { name: 'core.swap_event', source: POOL },
    { name: 'token.transfer_event', source: KOIN, data: b64([0x0a, 1, 1, 0x12, 1, 2, 0x18, spent]) },
  ] } } };
}
// a fake node holding history entries 1..head; records every call
function node(head) {
  const st = { head, calls: [], swap: {}, noTime: new Set() };
  st.call = async (m, q) => {
    st.calls.push({ m, q });
    if (m === 'account_history.get_account_history') {
      let seqs = [];
      for (let s = 1; s <= st.head; s++) seqs.push(s);
      if (q.ascending) seqs = seqs.filter(s => s >= Number(q.seq_num)).slice(0, q.limit);
      else seqs = seqs.reverse().slice(0, q.limit);
      if (q.ascending && st.ascFails) throw new Error('node refuses');
      return seqs.length ? { values: seqs.map(s => (st.swap[s] || entry)(s)) } : {};
    }
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: q.transaction_ids.map(id => ({ transaction: { id }, containing_blocks: st.noTime.has(id) ? [] : ['b-' + id] })) };
    if (m === 'block_store.get_blocks_by_id') return { block_items: q.block_ids.map(id => ({ block_id: id, block: { header: { timestamp: String(1796290000000 + 1000 * Number(id.slice(4))) } } })) };
    throw new Error('unexpected ' + m);
  };
  st.count = m => st.calls.filter(c => c.m === m).length;
  return st;
}
const fresh = () => { BotTrades.forget(); DISK.clear(); };

test('a second read asks only for the newest few entries and makes no time lookups when nothing is new', async () => {
  fresh();
  const n = node(30);
  const a = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(a.length, 30);
  assert.deepStrictEqual([a[0].seq, a[29].seq], [30, 1]);
  assert.strictEqual(a[0].t, 1796290000 + 30);
  n.calls.length = 0;
  const b = await BotTrades.recent(n.call, b58, 200);
  assert.deepStrictEqual(n.calls.map(c => c.m), ['account_history.get_account_history'], 'nothing new: one small history read only');
  // the last 5 entries already seen are read again (recent blocks can still be rolled back), 30 at most
  assert.deepStrictEqual(n.calls[0].q, { address: BOT, irreversible: false, seq_num: '26', limit: 30, ascending: true });
  assert.deepStrictEqual(b.map(x => x.id), a.map(x => x.id));
});

test('new trades are added on top and only they get time lookups', async () => {
  fresh();
  const n = node(10);
  await BotTrades.recent(n.call, b58, 200);
  n.head = 12; n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.deepStrictEqual(list.slice(0, 3).map(x => x.seq), [12, 11, 10]);
  assert.strictEqual(list.length, 12);
  const tx = n.calls.find(c => c.m === 'transaction_store.get_transactions_by_id');
  assert.deepStrictEqual(tx.q.transaction_ids.sort(), ['tx11', 'tx12']);
  assert.ok(list.every(x => x.t > 0));
});

test('a gap bigger than one page starts over from the newest entries', async () => {
  fresh();
  const n = node(5);
  await BotTrades.recent(n.call, b58, 20);
  n.head = 100; n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 20);
  const h = n.calls.filter(c => c.m === 'account_history.get_account_history').map(c => c.q.ascending);
  assert.deepStrictEqual(h, [true, false]);
  assert.deepStrictEqual([list[0].seq, list.length], [100, 20]);
});

test('time lookups run side by side, not one batch after another', async () => {
  fresh();
  const items = [];
  for (let i = 0; i < 120; i++) items.push({ id: 'tx' + i });
  let open = 0, most = 0;
  const call = async (m, q) => {
    open++; most = Math.max(most, open);
    await new Promise(r => setTimeout(r, 5));
    open--;
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: q.transaction_ids.map(id => ({ transaction: { id }, containing_blocks: ['b-' + id] })) };
    return { block_items: q.block_ids.map(id => ({ block_id: id, block: { header: { timestamp: '1796292714740' } } })) };
  };
  await BotTrades.stamp(call, items);
  assert.strictEqual(most, 3, '120 ids = 3 batches, all in flight at once');
  assert.ok(items.every(x => x.t === 1796292714));
});

test('the kept trades survive a page reload; a damaged saved copy is ignored', async () => {
  fresh();
  const n = node(8);
  const a = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(a[0].net[KOIN], -5n);
  assert.ok(DISK.get(BotTrades.STORE), 'saved in this browser');
  BotTrades.forget(); // a new page load: page memory gone, browser storage kept
  n.calls.length = 0;
  const b = await BotTrades.recent(n.call, b58, 200);
  assert.deepStrictEqual(n.calls.map(c => c.m), ['account_history.get_account_history']);
  assert.strictEqual(n.calls[0].q.seq_num, '4');
  assert.strictEqual(b[0].net[KOIN], -5n, 'amounts come back as exact numbers');
  // a damaged file (not one odd item: see below): start over with a normal read
  for (const bad of ['{not json', JSON.stringify({ bot: 'someone else', seq: 8, items: [] }), JSON.stringify({ bot: BOT, seq: '8', items: [] })]) {
    BotTrades.forget(); DISK.set(BotTrades.STORE, bad); n.calls.length = 0;
    await BotTrades.recent(n.call, b58, 200);
    assert.strictEqual(n.calls[0].q.ascending, false, bad.slice(0, 40));
  }
});

test('two readers at the same moment share one read', async () => {
  fresh();
  const n = node(4);
  const [a, b] = await Promise.all([BotTrades.recent(n.call, b58, 200), BotTrades.recent(n.call, b58, 200)]);
  assert.strictEqual(n.count('account_history.get_account_history'), 1);
  assert.deepStrictEqual(a.map(x => x.id), b.map(x => x.id));
});

test('a failed read keeps the trades already shown and tries again next time', async () => {
  fresh();
  const n = node(3);
  await BotTrades.recent(n.call, b58, 200);
  const broken = async () => { throw new Error('node down'); };
  await assert.rejects(BotTrades.recent(broken, b58, 200));
  n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(list.length, 3);
  assert.strictEqual(n.calls[0].q.seq_num, '0');
});

test('a node that refuses the short read: start over with a normal read instead of failing every minute', async () => {
  fresh();
  const n = node(6);
  await BotTrades.recent(n.call, b58, 200);
  n.ascFails = true; n.head = 7; n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.deepStrictEqual(n.calls.filter(c => c.m.startsWith('account_history')).map(c => c.q.ascending), [true, false]);
  assert.strictEqual(list[0].seq, 7);
});

test('a trade whose time could not be found gets it on a later read', async () => {
  fresh();
  const n = node(3);
  n.noTime.add('tx3');
  const a = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(a[0].t, 0);
  n.noTime.clear();
  const b = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(b[0].t, 1796290000 + 3);
});

test('a rolled-back history entry is replaced by what the node says now', async () => {
  fresh();
  const n = node(10);
  await BotTrades.recent(n.call, b58, 200);
  // block with entry 10 rolled back; another swap took number 10
  n.swap[10] = s => { const e = entry(s, 9); e.trx.transaction.id = 'other10'; return e; };
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.deepStrictEqual(list.filter(x => x.seq === 10).map(x => x.id), ['other10']);
  assert.ok(!list.some(x => x.id === 'tx10'));
});

test('a saved copy with one odd item keeps the good ones', async () => {
  fresh();
  const n = node(4);
  await BotTrades.recent(n.call, b58, 200);
  const j = JSON.parse(DISK.get(BotTrades.STORE));
  j.items[1].pools = ['<img src=x>'];
  DISK.set(BotTrades.STORE, JSON.stringify(j));
  BotTrades.forget(); n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(n.calls[0].q.ascending, true, 'still a short read');
  assert.ok(!list.some(x => x.pools.some(p => p.includes('<'))));
});

test('a node that is behind (answers nothing) does not drop the newest trades', async () => {
  fresh();
  const n = node(10);
  await BotTrades.recent(n.call, b58, 200);
  n.head = 2; // a lagging node: knows only entries 1 and 2
  for (let i = 0; i < 3; i++) assert.strictEqual((await BotTrades.recent(n.call, b58, 200)).length, 10);
  n.head = 11; n.calls.length = 0;
  const list = await BotTrades.recent(n.call, b58, 200);
  assert.strictEqual(n.calls[0].q.seq_num, '6', 'the saved number did not move back');
  assert.deepStrictEqual([list[0].seq, list.length], [11, 11]);
});

test('a trade whose time is never found stops being looked up after 3 tries', async () => {
  fresh();
  const n = node(3);
  n.noTime.add('tx1');
  for (let i = 0; i < 6; i++) await BotTrades.recent(n.call, b58, 200);
  const asked = n.calls.filter(c => c.m === 'transaction_store.get_transactions_by_id' && c.q.transaction_ids.includes('tx1')).length;
  assert.strictEqual(asked, 3);
});

test('the page scripts load the new bottrades.js (cache stamp bumped)', () => {
  for (const f of ['bot.html']) { // the pools page no longer loads it: no bot marks on the charts (Carl, 2026-12-03)
    const m = fs.readFileSync(path.join(ROOT, f), 'utf8').match(/js\/bottrades\.js\?v=(\d+)/);
    assert.ok(m && m[1] >= '202612031900', f + ' still loads the old bottrades.js');
  }
});
