// 24-hour volume (js/pool-volume.js). 2026-12-08: the home page showed "—" for "Volume, 24 hours" although our pool
// had swaps that evening: the old scan timed every swap in the recent history (all-time), a few hundred node calls,
// and one slow answer left no number. These tests pin the cheaper scan and its result.
const test = require('node:test');
const assert = require('node:assert');
const { scan } = require('../../js/pool-volume.js');

const H = 3600e3, NOW = Date.UTC(2026, 11, 8, 7, 0), CUTOFF = NOW - 24 * H;

// fake node: `hist` is newest-last [{ seq, t (ms), swap: bool }]; every entry is its own transaction in its own block
function node(hist) {
  const calls = [];
  const byId = Object.fromEntries(hist.map(h => ['tx' + h.seq, h]));
  const call = async (m, p) => {
    calls.push({ m, p });
    if (m === 'account_history.get_account_history') {
      const start = p.seq_num != null ? +p.seq_num : Infinity;
      const vals = hist.filter(h => h.seq <= start).sort((a, b) => b.seq - a.seq).slice(0, p.limit)
        .map(h => ({ seq_num: String(h.seq), trx: { transaction: { id: 'tx' + h.seq }, receipt: { events: h.swap ? [{ swap: true }] : [] } } }));
      return { values: vals };
    }
    if (m === 'transaction_store.get_transactions_by_id') return { transactions: p.transaction_ids.map(id => ({ transaction: { id }, containing_blocks: ['b' + id] })) };
    if (m === 'block_store.get_blocks_by_id') return { block_items: p.block_ids.map(b => ({ block_id: b, block: { header: { timestamp: String(byId[b.slice(1)].t) } } })) };
    throw new Error('unexpected ' + m);
  };
  return { call, calls, count: m => calls.filter(c => c.m === m).length };
}
const swapsOf = vals => vals.filter(v => v.trx.receipt.events.length).map(v => ({ id: v.trx.transaction.id, seq: +v.seq_num }));

// 300 old entries (2-10 days ago, many swaps), then 5 swaps and an add in the last 24 hours
function history() {
  const h = [];
  for (let i = 0; i < 300; i++) h.push({ seq: i, t: NOW - 10 * 24 * H + i * 30 * 60e3 / 2, swap: i % 2 === 0 });
  const recent = [-23, -20, -9, -2.5, -2, -1].map(x => NOW + x * H);
  recent.forEach((t, k) => h.push({ seq: 300 + k, t, swap: k !== 3 }));
  return h;
}

test('counts only the swaps of the last 24 hours', async () => {
  const n = node(history());
  const got = await scan({ call: n.call, contract: 'C', cutoff: CUTOFF, swapsOf, pageSize: 100 });
  assert.deepStrictEqual(got.map(x => x.seq).sort((a, b) => a - b), [300, 301, 302, 304, 305]);
});

test('few node calls: old swaps are never timed one by one', async () => {
  const n = node(history());
  await scan({ call: n.call, contract: 'C', cutoff: CUTOFF, swapsOf, pageSize: 100 });
  // one history page (its oldest entry is already older than 24 hours), then the swaps of that page are timed in batches of 50
  assert.strictEqual(n.count('account_history.get_account_history'), 1);
  assert.ok(n.calls.length <= 10, `${n.calls.length} calls`);
});

test('a busy day spanning several pages: whole pages inside the 24 hours count without timing each swap', async () => {
  const h = [];
  for (let i = 0; i < 50; i++) h.push({ seq: i, t: NOW - 3 * 24 * H + i * 60e3, swap: true });
  for (let i = 0; i < 250; i++) h.push({ seq: 50 + i, t: NOW - 20 * H + i * 60e3, swap: true });
  const n = node(h);
  const got = await scan({ call: n.call, contract: 'C', cutoff: CUTOFF, swapsOf, pageSize: 100 });
  assert.strictEqual(got.length, 250);
  assert.strictEqual(n.count('account_history.get_account_history'), 3);
  // pages 1 and 2: one tx + one block lookup each for their oldest entry; page 3 (crosses the line) times its 100 swaps
  const txIds = n.calls.filter(c => c.m === 'transaction_store.get_transactions_by_id').reduce((a, c) => a + c.p.transaction_ids.length, 0);
  assert.ok(txIds <= 3 + 100, `${txIds} transactions timed`);
});

test('a quiet contract with nothing in the last 24 hours gives no swaps (shown as $0), not an error', async () => {
  const h = [{ seq: 0, t: NOW - 3 * 24 * H, swap: true }, { seq: 1, t: NOW - 2 * 24 * H, swap: true }];
  const got = await scan({ call: node(h).call, contract: 'C', cutoff: CUTOFF, swapsOf });
  assert.deepStrictEqual(got, []);
});

test('pools.js uses the scan and retries a failed read after 30 seconds', () => {
  const fs = require('fs'), path = require('path');
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'pools.js'), 'utf8');
  assert.match(s, /window\.AFPVolume\.scan\(/);
  assert.match(s, /volRetry = setTimeout\([\s\S]{0,60}30e3\)/);
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/pool-volume.js') > 0 && html.indexOf('js/pool-volume.js') < html.indexOf('js/pools.js'), 'pool-volume.js loads before pools.js');
});
