// 2026-12-04 speed fix: the home-page price chart re-read our pool's whole account history (about 3.4 MB, 700 KB
// compressed) and looked up the time of every trade again, once a minute. These tests pin the fix in
// js/chart-history.js: rows already read are kept (page memory and this browser's storage), later reads ask only for
// newer entries, and only new rows get time lookups.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const DISK = new Map();
globalThis.localStorage = { getItem: k => (DISK.has(k) ? DISK.get(k) : null), setItem: (k, v) => DISK.set(k, String(v)), removeItem: k => DISK.delete(k) };
require('../../js/chart-history.js');
const { ChartHistory: CH } = globalThis;
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', A = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', B = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';

// a fake node holding entries 0..head (seq 0 has no seq_num, as on the real node); records every history call
function node(head) {
  const st = { head, calls: [], gone: new Set() };
  st.call = async (m, q) => {
    if (m !== 'account_history.get_account_history') throw new Error('unexpected ' + m);
    st.calls.push(q);
    if (q.ascending && st.ascFails) throw new Error('node refuses');
    let seqs = [];
    for (let s = 0; s <= st.head; s++) if (!st.gone.has(s)) seqs.push(s);
    if (q.ascending) seqs = seqs.filter(s => s >= Number(q.seq_num)).slice(0, q.limit);
    else { seqs = seqs.reverse(); if (q.seq_num != null) seqs = seqs.filter(s => s <= Number(q.seq_num)); seqs = seqs.slice(0, q.limit); }
    return seqs.length ? { values: seqs.map(s => ({ ...(s ? { seq_num: String(s) } : {}), trx: { transaction: { id: 'tx' + s + (st.gone.has(-s) ? 'b' : '') } } })) } : {};
  };
  return st;
}
const parse = (v, seq) => [{ k: 's', seq, id: v.trx.transaction.id, a: A, b: B, ra: BigInt(1000 + seq), rb: 5n }];
function stamper() {
  const s = { looked: [] };
  s.stamp = async rows => { for (const r of rows) { s.looked.push(r.id); if (!s.noTime || !s.noTime.has(r.id)) r.t = 1700000000 + r.seq; } };
  return s;
}
const reset = () => { CH.forget(); DISK.clear(); };

test('first read takes the newest page; the next only asks for entries after it and stamps only new rows', async () => {
  reset();
  const n = node(165), s = stamper();
  let rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse, pages: 8 });
  assert.strictEqual(rows.length, 166);
  assert.deepStrictEqual(rows.map(r => r.seq).slice(0, 3), [0, 1, 2], 'oldest first, seq 0 included');
  assert.strictEqual(n.calls.length, 1);
  assert.strictEqual(s.looked.length, 166);
  n.calls.length = 0; s.looked.length = 0;
  n.head = 167;
  rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse, pages: 8 });
  assert.strictEqual(rows.length, 168);
  assert.strictEqual(n.calls.length, 1);
  assert.ok(n.calls[0].ascending && +n.calls[0].seq_num === 165 - CH.OVERLAP + 1 && n.calls[0].limit === CH.CATCH, 'reads only from just before the newest seen');
  assert.deepStrictEqual(s.looked, ['tx166', 'tx167'], 'only the two new rows get time lookups');
  assert.ok(rows.every(r => r.t), 'every row keeps its time');
});

test('a new page load starts from this browser\'s saved copy (BigInts survive)', async () => {
  reset();
  const n = node(50), s = stamper();
  await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  CH.forget(); // a new page: memory empty, storage kept
  n.calls.length = 0; s.looked.length = 0;
  const rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.strictEqual(n.calls.length, 1);
  assert.ok(n.calls[0].ascending, 'no full re-read');
  assert.deepStrictEqual(s.looked, []);
  assert.strictEqual(rows.length, 51);
  assert.strictEqual(typeof rows[10].ra, 'bigint');
  assert.strictEqual(rows[10].ra, 1010n);
});

test('a tampered saved copy drops odd rows and an odd file is ignored', async () => {
  reset();
  const key = CH.STORE + POOL;
  DISK.set(key, JSON.stringify({ address: POOL, seq: 10, rows: [
    { k: 's', seq: 1, id: 'tx1', t: 5, a: A, b: B, ra: '10', rb: '5' },
    { k: 's', seq: 2, id: 'tx2', t: 5, a: '<img>', b: B, ra: '10', rb: '5' },
    { k: 'x', seq: 2, id: 'tx2', t: 5 },
  ] }));
  const n = node(10), s = stamper();
  const rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.ok(rows.some(r => r.id === 'tx1' && r.ra === 10n), 'the good row is kept');
  assert.ok(!rows.some(r => r.a === '<img>'));
  reset();
  DISK.set(key, JSON.stringify({ address: 'someone else', seq: 2, rows: [] }));
  const n2 = node(2);
  await CH.rows(POOL, { call: n2.call, stamp: stamper().stamp, parse });
  assert.ok(!n2.calls[0].ascending, 'a copy for another address starts over');
});

test('falling far behind, or a node refusing the short read, starts over from the newest page', async () => {
  reset();
  const n = node(10), s = stamper();
  await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  n.head = 10 + CH.CATCH + 5; n.calls.length = 0;
  let rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.strictEqual(n.calls.length, 2);
  assert.ok(n.calls[0].ascending && !n.calls[1].ascending);
  assert.strictEqual(rows[rows.length - 1].seq, n.head);
  n.ascFails = true; n.head += 1; n.calls.length = 0;
  rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.strictEqual(rows[rows.length - 1].seq, n.head);
});

test('a rolled-back newest entry disappears; a node that is behind keeps what we have', async () => {
  reset();
  const n = node(20), s = stamper();
  await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  n.gone.add(20);
  let rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.ok(!rows.some(r => r.seq === 20), 'the rolled-back entry is gone');
  assert.strictEqual(rows.length, 20);
  n.head = 5; n.gone.clear(); // a node far behind returns nothing from our position
  rows = await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.strictEqual(rows.length, 20);
});

test('a row whose time cannot be found is looked up 3 more times at most', async () => {
  reset();
  const n = node(3), s = stamper();
  s.noTime = new Set(['tx3']);
  for (let i = 0; i < 6; i++) await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse });
  assert.strictEqual(s.looked.filter(x => x === 'tx3').length, 3);
});

test('two callers at once share one read; a separate key keeps a separate copy', async () => {
  reset();
  const n = node(30), s = stamper();
  await Promise.all([CH.rows(POOL, { call: n.call, stamp: s.stamp, parse }), CH.rows(POOL, { call: n.call, stamp: s.stamp, parse })]);
  assert.strictEqual(n.calls.length, 1);
  await CH.rows(POOL, { call: n.call, stamp: s.stamp, parse, key: POOL + ':tail', size: 200 });
  assert.strictEqual(n.calls.length, 2);
  assert.strictEqual(n.calls[1].limit, 200);
  assert.ok(DISK.has(CH.STORE + POOL + ':tail'));
});

test('the chart uses the kept history, and the home page loads it first with a new cache stamp', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/pools-insights.js'), 'utf8');
  const chart = src.split('Pool chart')[1] || src;
  assert.ok(/ChartHistory\.rows\(contract/.test(chart), 'our pool chart reads through ChartHistory');
  assert.ok(/ChartHistory\.rows\(src\.id/.test(chart), 'the market chart tail reads through ChartHistory');
  assert.ok(!/history\(contract/.test(chart), 'the chart no longer re-reads whole history pages itself');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const a = html.indexOf('js/chart-history.js?v='), b = html.indexOf('js/pools-insights.js?v=');
  assert.ok(a > 0 && a < b, 'chart-history.js loads before pools-insights.js');
  const v = html.match(/js\/pools-insights\.js\?v=(\d+)/)[1];
  assert.ok(v > '202612041700', 'pools-insights.js cache stamp bumped');
});
