// "This week on Koinos" data (scripts/koinos-week.mjs, run by the daily pool-stats job, no new GitHub runs):
// every block since the last run, contract uploads sorted into new vs upgraded, reverted uploads dropped,
// Koinos Fund proposals with "new" only after the first read, and a failed node never loses what was read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..', '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'koinos-week.mjs')).href);

const T0 = Date.parse('2026-12-01T00:00:00Z');
const C1 = '1GJxaZw2BPU7NhB7fuVGKfQxaQ3tkhVKb8', C2 = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', C3 = '1J7FY3j9vWRXBF4yUrtPNoDnJWAWdBXXci';
const blk = (h, ms, txs) => ({ block_height: String(h), block: { header: { height: String(h), timestamp: String(ms) }, transactions: txs } });
const call = (id, payer, c) => ({ id, header: { payer }, operations: [{ call_contract: { contract_id: c, entry_point: 1, args: '' } }] });
const upload = (id, payer, c) => ({ id, header: { payer }, operations: [{ upload_contract: { contract_id: c, bytecode: 'AA', abi: '{}' } }] });

test('foldBlocks: transactions, wallets, calls, uploads and system changes per day; cursor moves', async () => {
  const K = await load();
  const s = K.emptyState();
  K.foldBlocks(s, [
    blk(10, T0 + 1000, [call('a', 'w1', C1), call('b', 'w2', C1), upload('u', C3, C3)]),
    blk(11, T0 + 864e5 + 5, [{ id: 's', header: { payer: 'w1' }, operations: [{ set_system_call: { call_id: 7, target: { system_call_bundle: { contract_id: C2, entry_point: 3 } } } }] }]),
    blk(12, T0 + 864e5 + 9, []),
    { block: null },
  ]);
  assert.strictEqual(s.cursor, 12);
  const d0 = s.days['2026-12-01'], d1 = s.days['2026-12-02'];
  assert.deepStrictEqual([d0.blocks, d0.tx, d0.calls[C1], d0.payers.sort().join()], [1, 3, 2, [C3, 'w1', 'w2'].sort().join()]);
  assert.deepStrictEqual([d1.blocks, d1.tx], [2, 1]);
  assert.deepStrictEqual(s.uploads.map(u => [u.id, u.tx, u.kind]), [[C3, 'u', null]]);
  assert.deepStrictEqual(s.system.map(e => [e.op, e.call, e.target]), [['set_system_call', 7, C2]]);
  K.foldBlocks(s, [blk(10, T0 + 1000, [upload('u', C3, C3)])]);
  assert.strictEqual(s.uploads.length, 1, 'the same upload is never listed twice');
});

test('prune: old days and events go, only the busiest contracts per day are kept', async () => {
  const K = await load();
  const s = K.emptyState();
  const calls = Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['c' + i, i]));
  s.days = { '2026-11-01': { calls: {} }, '2026-12-05': { calls } };
  s.uploads = [{ at: '2026-10-01T00:00:00Z' }, { at: '2026-12-05T00:00:00Z' }];
  K.prune(s, Date.parse('2026-12-06T00:00:00Z'));
  assert.deepStrictEqual(Object.keys(s.days), ['2026-12-05']);
  assert.strictEqual(Object.keys(s.days['2026-12-05'].calls).length, 100);
  assert.ok('c149' in s.days['2026-12-05'].calls && !('c0' in s.days['2026-12-05'].calls));
  assert.strictEqual(s.uploads.length, 1);
});

test('abiPackage: the app name from the ABI, never junk', async () => {
  const K = await load();
  const abi = m => ({ abi: JSON.stringify({ methods: m }) });
  assert.strictEqual(K.abiPackage(abi({ a: { argument: 'fogata.x_arguments', return: 'common.str' }, b: { argument: 'fogata.y', return: 'fogata.z' }, c: { argument: 'authority.q' } })), 'fogata');
  assert.strictEqual(K.abiPackage(abi({ a: { argument: '<img src=x>.y' } })), '');
  assert.strictEqual(K.abiPackage({ abi: 'not json' }), '');
  assert.strictEqual(K.abiPackage(null), '');
});

// a fake node: blocks 1..LIB, account history per contract, the Koinos Fund, labels
function fakeNode({ lib = 2500, failAt = 0, uploads = {}, fundTotal = 2, slowMs = 0, slowReadMs = 0, noReceipt = [] } = {}) {
  const K = { calls: [] };
  const hist = {
    [C3]: [{ trx: { transaction: { id: 'up3', operations: [{ upload_contract: { contract_id: C3 } }] }, receipt: {} } }], // first upload = this one -> new
    [C2]: [{ trx: { transaction: { id: 'old', operations: [{ upload_contract: { contract_id: C2 } }] }, receipt: {} } },
      { trx: { transaction: { id: 'up2', operations: [{ upload_contract: { contract_id: C2 } }] }, receipt: {} } }], // -> upgrade
    [C1]: [{ trx: { transaction: { id: 'up0', operations: [{ upload_contract: { contract_id: C1 } }] }, receipt: {} } }], // earlier good upload
  };
  const pb = (f, s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([(f << 3) | 2, b.length]), b]); };
  const vi = (f, n) => { const o = [(f << 3)]; let v = BigInt(n); do { let x = Number(v & 127n); v >>= 7n; if (v) x |= 128; o.push(x); } while (v); return Buffer.from(o); };
  K.rpc = async (method, p) => {
    K.calls.push(method);
    if (method === 'chain.get_head_info') return { last_irreversible_block: String(lib), head_topology: { id: '0xhead' } };
    if (slowReadMs && method !== 'block_store.get_blocks_by_height' && method !== 'chain.get_head_info') { const t = Date.now(); while (Date.now() - t < slowReadMs); }
    if (method === 'block_store.get_blocks_by_height' && p.return_receipt) {
      if (noReceipt.includes(p.ancestor_start_height)) return { block_items: [] };
      const u = uploads[p.ancestor_start_height];
      return { block_items: [{ block_height: String(p.ancestor_start_height), receipt: { transaction_receipts: u ? [{ id: u.tx, ...(u.reverted ? { reverted: true } : {}) }] : [] } }] };
    }
    if (method === 'block_store.get_blocks_by_height') {
      if (slowMs) { const t = Date.now(); while (Date.now() - t < slowMs); }
      if (failAt && p.ancestor_start_height >= failAt) throw new Error('node down');
      const out = [];
      for (let h = p.ancestor_start_height; h < p.ancestor_start_height + p.num_blocks && h <= lib + 5; h++) {
        const txs = uploads[h] ? [upload(uploads[h].tx, 'w', uploads[h].id)] : [call('t' + h, 'w' + (h % 4), C1)];
        out.push(blk(h, T0 + h * 3000, txs));
      }
      return { block_items: out };
    }
    if (method === 'account_history.get_account_history') { const v = hist[p.address] || []; return { values: p.ascending ? v : [...v].reverse() }; }
    if (method === 'chain.read_contract' && p.entry_point === 776169940) return { result: Buffer.concat([vi(2, fundTotal), vi(4, 1)]).toString('base64url') };
    if (method === 'chain.read_contract' && p.entry_point === 3495374342) {
      const id = Buffer.from(p.args, 'base64url')[1];
      return { result: Buffer.concat([vi(1, id), pb(4, 'Proposal ' + id), pb(5, 'Text'), vi(6, 35000e8), vi(7, Date.parse('2026-10-15T00:00:00Z')), vi(8, Date.parse('2027-01-15T00:00:00Z')), vi(9, 1), vi(10, 5e8)]).toString('base64url') };
    }
    if (method === 'chain.read_contract') throw new Error('no record');
    if (method === 'contract_meta_store.get_contract_meta') return { meta: { abi: JSON.stringify({ methods: { a: { argument: 'chat_groups.x' } } }) } };
    throw new Error('unexpected ' + method);
  };
  return K;
}

test('updateKoinosWeek: reads every block once, sorts uploads, drops reverted ones, reads the Fund, labels', async () => {
  const K = await load();
  // C1's upload reverted (its block receipt says so) although C1 has an earlier good upload: it must not show as an upgrade
  const node = fakeNode({ uploads: { 2000: { id: C3, tx: 'up3' }, 2100: { id: C2, tx: 'up2' }, 2200: { id: C1, tx: 'up1', reverted: true } } });
  const now = T0 + 2500 * 3000;
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc: node.rpc, state: st, known: { [C2]: 'A Few Pools pool' }, now });
  assert.strictEqual(st.cursor, 2500, 'stops at the last irreversible block');
  const total = Object.values(st.days).reduce((s, d) => s + d.blocks, 0);
  assert.strictEqual(total, 1500, 'blocks 1001..2500, each once');
  assert.deepStrictEqual(st.uploads.map(u => [u.id, u.kind]), [[C3, 'new'], [C2, 'upgrade']]);
  assert.strictEqual(st.fund.projects.length, 2);
  assert.ok(st.fund.projects.every(p => p.firstSeen === null), 'first Fund read: nothing is marked new');
  assert.deepStrictEqual([st.fund.projects[0].title, st.fund.projects[0].koinMonth, st.fund.projects[0].status, st.fund.projects[0].votes], ['Proposal 1', 35000, 'active', 0.25], 'votes in KOIN: raw total / 1e8 / 20 (5% steps)');
  assert.strictEqual(st.fund.unit, 'koin');
  assert.strictEqual(new Date(st.fund.projects[0].start).toISOString().slice(0, 10), '2026-10-15', 'Fund dates are ms');
  assert.strictEqual(new Date(st.fund.projects[0].end).toISOString().slice(0, 10), '2027-01-15');
  assert.deepStrictEqual(st.labels[C2], { l: 'A Few Pools pool', kind: 'known', src: '', at: new Date(now).toISOString() });
  assert.deepStrictEqual([st.labels[C3].l, st.labels[C3].kind], ['chat_groups', 'app']);
  // next day: one more proposal shows up -> only that one is new
  const node2 = fakeNode({ lib: 2600, fundTotal: 3 });
  st = await K.updateKoinosWeek({ rpc: node2.rpc, state: JSON.parse(JSON.stringify(st)), now: now + 864e5 });
  assert.strictEqual(st.cursor, 2600);
  assert.deepStrictEqual(st.fund.projects.map(p => p.firstSeen !== null), [false, false, true]);
});

test('updateKoinosWeek: a node failure keeps the blocks already read; a long gap starts a fresh week', async () => {
  const K = await load();
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc: fakeNode({ failAt: 2001 }).rpc, state: st, now: T0 + 2500 * 3000 });
  assert.strictEqual(st.cursor, 2000, 'progress up to the failure is kept for the next run');
  const far = K.emptyState(); far.cursor = 5; far.days = { '2020-01-01': { blocks: 1, tx: 1, calls: {}, payers: [] } };
  const lib = 5 + 10 * 28800;
  const out = await K.updateKoinosWeek({ rpc: fakeNode({ lib }).rpc, state: far, now: T0 + lib * 3000, budgetMs: 0 });
  assert.ok(!out.days['2020-01-01'], 'stale days dropped');
  assert.strictEqual(out.cursor, 0, 'budget 0: nothing read yet, but the fresh start is set');
  await assert.rejects(K.updateKoinosWeek({ rpc: async () => ({}), state: null }), /no head info/);
});

test('updateKoinosWeek: one time limit for the whole step, so a slow node can never hold up the daily job', async () => {
  const K = await load();
  let st = K.emptyState(); st.cursor = 1000;
  const t = Date.now();
  st = await K.updateKoinosWeek({ rpc: fakeNode({ slowMs: 60, lib: 60000, fundTotal: 100 }).rpc, state: st, now: T0, budgetMs: 400 });
  assert.ok(Date.now() - t < 1500, 'stopped near the limit: ' + (Date.now() - t) + ' ms');
  assert.ok(st.cursor > 1000 && st.cursor < 60000, 'some blocks read, the rest left for the next run');
});

test('the time limit also stops the upload, Fund and label steps when those calls are slow', async () => {
  const K = await load();
  const ups = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [1100 + i, { id: C3, tx: 'x' + i }]));
  let st = K.emptyState(); st.cursor = 1000;
  const t = Date.now();
  st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1200, uploads: ups, fundTotal: 100, slowReadMs: 40 }).rpc, state: st, now: T0, budgetMs: 300 });
  assert.ok(Date.now() - t < 800, 'stopped near the limit: ' + (Date.now() - t) + ' ms');
  assert.strictEqual(st.cursor, 1200, 'blocks were fast and all read');
  assert.ok(st.uploads.some(u => !u.kind), 'some uploads left for the next run');
});

test('uploads that keep failing never block the others: newest first, given up after 3 runs', async () => {
  const K = await load();
  const ups = { 1100: { id: C3, tx: 'a' }, 1101: { id: C3, tx: 'b' }, 1102: { id: C3, tx: 'c' }, 1150: { id: C2, tx: 'up2' } };
  const bad = [1100, 1101, 1102];
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1200, uploads: ups, noReceipt: bad }).rpc, state: st, now: T0 });
  assert.strictEqual(st.uploads.find(u => u.tx === 'up2').kind, 'upgrade', 'the newest upload is sorted first');
  for (let run = 0; run < 2; run++) st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1200, uploads: ups, noReceipt: bad }).rpc, state: st, now: T0 });
  assert.deepStrictEqual(st.uploads.filter(u => bad.includes(u.h)).map(u => u.kind), ['upload', 'upload', 'upload'], 'given up: shown as "Code uploaded"');
});

test('a blank contract name is retried the next day, never cached when time ran out', async () => {
  const K = await load();
  let metaCalls = 0;
  const node = fakeNode({ lib: 1100, uploads: { 1050: { id: C3, tx: 'up3' } } });
  const rpc = async (m, p) => { if (m === 'contract_meta_store.get_contract_meta') { if (p.contract_id === C3) metaCalls++; return { meta: { abi: '{}' } }; } return node.rpc(m, p); };
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc, state: st, now: T0 });
  assert.deepStrictEqual([st.labels[C3].l, metaCalls], ['', 2], 'one call for the name, one for the contract card');
  st = await K.updateKoinosWeek({ rpc, state: st, now: T0 + 3600e3 });
  assert.strictEqual(metaCalls, 2, 'not asked again within a day');
  st = await K.updateKoinosWeek({ rpc, state: st, now: T0 + 25 * 3600e3 });
  assert.strictEqual(metaCalls, 4, 'the next day both the blank name and the empty card are read again');
  const st2 = K.emptyState(); st2.cursor = 1000;
  const out = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1100, uploads: { 1050: { id: C3, tx: 'up3' } }, slowReadMs: 30 }).rpc, state: st2, now: T0, budgetMs: 100 });
  assert.ok(!(C3 in out.labels) || out.labels[C3].l, 'no blank cached after running out of time');
});

test('contract cards: upload flags, what each uploaded contract offers, and where a known name came from', async () => {
  const K = await load();
  const s0 = K.emptyState();
  K.foldBlocks(s0, [blk(10, T0, [{ id: 'u', header: { payer: 'w' }, operations: [{ upload_contract: { contract_id: C3, authorizes_upload_contract: true } }] }])]);
  assert.deepStrictEqual(s0.uploads[0].flags, { call: false, tx: false, up: true });
  const abi = JSON.stringify({ methods: { transfer: { argument: 'tok.a', 'read-only': false }, balance_of: { argument: 'tok.b', 'read-only': true }, symbol: { argument: 'tok.c', read_only: true }, 'bad name': {} } });
  assert.deepStrictEqual(K.contractInfo({ abi }), { pkg: 'tok', token: true, n: 3, methods: [{ n: 'transfer', ro: false }, { n: 'balance_of', ro: true }, { n: 'symbol', ro: true }] });
  assert.strictEqual(K.contractInfo({ abi: 'nope' }), null);
  const node = fakeNode({ lib: 1100, uploads: { 1050: { id: C3, tx: 'up3' }, 1060: { id: C2, tx: 'up2' } } });
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc: node.rpc, state: st, known: { [C2]: { l: 'A Few Pools pool', src: 'ours' } }, now: T0 });
  assert.strictEqual(st.labels[C2].src, 'ours');
  assert.strictEqual(st.info[C3].pkg, 'chat_groups');
  assert.ok(st.info[C2], 'every uploaded contract gets its card data');
  st.uploads = st.uploads.filter(u => u.id === C3);
  st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1110 }).rpc, state: st, now: T0 + 1000 });
  assert.ok(!st.info[C2], 'card data dropped with its uploads');
});

test('a contract taken off our lists loses its trusted name on the next run; an empty card read is not kept', async () => {
  const K = await load();
  let st = K.emptyState(); st.cursor = 1000;
  st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1100, uploads: { 1050: { id: C2, tx: 'up2' } } }).rpc, state: st, known: { [C2]: { l: 'Trusted', src: 'official' } }, now: T0 });
  assert.strictEqual(st.labels[C2].src, 'official');
  st = await K.updateKoinosWeek({ rpc: fakeNode({ lib: 1110 }).rpc, state: st, known: {}, now: T0 + 1000 });
  assert.ok(!st.labels[C2] || st.labels[C2].kind !== 'known', 'no longer trusted');
  const node = fakeNode({ lib: 1100, uploads: { 1050: { id: C3, tx: 'up3' } } });
  const rpc = async (m, p) => (m === 'contract_meta_store.get_contract_meta' ? {} : node.rpc(m, p));
  let s2 = K.emptyState(); s2.cursor = 1000;
  s2 = await K.updateKoinosWeek({ rpc, state: s2, now: T0 });
  assert.ok(!s2.info[C3], 'no meta: nothing cached, read again next run');
});

test('KoinDX pairs are "known" only when both tokens are on our official list, named from our list', () => {
  const ps = fs.readFileSync(path.join(ROOT, 'scripts', 'pool-stats.mjs'), 'utf8');
  assert.match(ps, /if \(offSym\.has\(p\.t0\) && offSym\.has\(p\.t1\)\) known\[p\.id\] = \{ l: `KoinDX \$\{offSym\.get\(p\.t0\)\}\/\$\{offSym\.get\(p\.t1\)\} pool`, src: 'koindx' \}/);
  assert.ok(!/p\.s0|p\.s1/.test(ps.slice(ps.indexOf('This week on Koinos'))), 'token-chosen symbols never become a trusted name');
});

test('wired into the existing daily job only (no new workflow), read-only node calls', () => {
  const ps = fs.readFileSync(path.join(ROOT, 'scripts', 'pool-stats.mjs'), 'utf8');
  assert.match(ps, /import\('\.\/koinos-week\.mjs'\)/);
  assert.match(ps, /koinos-week\.json/);
  const kw = fs.readFileSync(path.join(ROOT, 'scripts', 'koinos-week.mjs'), 'utf8');
  const methods = [...kw.matchAll(/rpc\('([\w.]+)'/g)].map(m => m[1]);
  for (const m of methods) assert.ok(/^(chain\.(get_head_info|read_contract)|block_store\.get_blocks_by_height|account_history\.get_account_history|transaction_store\.get_transactions_by_id|contract_meta_store\.get_contract_meta)$/.test(m), 'not a read call: ' + m);
  const wf = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter(f => fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8').includes('koinos-week'));
  assert.deepStrictEqual(wf, [], 'no workflow names it directly; it rides on pool-stats');
});

test('Fund payout estimate: budget = min(balance, 2 x (balance - left after last payout)), balance carried on to payout day', async () => {
  const K = await load();
  const at = Date.parse('2026-12-31T12:00:00Z'), last = Date.parse('2026-11-30T12:00:00Z'), now = last + (at - last) / 4;
  const vi = (f, n) => { const o = [f << 3]; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return Buffer.from(o); };
  const rpc = async (m, p) => {
    assert.strictEqual(p.contract_id, K.KOIN); assert.strictEqual(p.entry_point, 0x5c721497);
    return { result: vi(1, 110000e8).toString('base64url') };
  };
  const vars = { 5: [BigInt(at), BigInt(at + 31 * 864e5)], 6: [100000n * 100000000n] };
  const p = await K.nextPayout(rpc, vars, now);
  assert.strictEqual(p.at, at);
  // 10,000 came in over a quarter of the month -> 40,000 by payout day -> balance 140,000 -> budget min(140k, 80k)
  assert.strictEqual(Math.round(p.budget), 80000);
  assert.strictEqual(await K.nextPayout(async () => { throw new Error('down'); }, vars, now), null, 'node down: no estimate, no crash');
  assert.strictEqual((await K.nextPayout(rpc, vars, last - 1)).budget, null, 'before the last payout: no guess');
});

test('uploads remember who paid for them (the uploader), for the "Uploaded by" check', async () => {
  const K = await load();
  const st = K.emptyState();
  K.foldBlocks(st, [{ block_height: 5, block: { header: { height: 5, timestamp: Date.parse('2026-12-03T00:00:00Z') }, transactions: [
    { id: 't1', header: { payer: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' }, operations: [{ upload_contract: { contract_id: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch', abi: '{}' } }] },
    { id: 't2', operations: [{ upload_contract: { contract_id: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR' } }] },
  ] } }]);
  assert.deepStrictEqual(st.uploads.map(u => u.by), ['1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', null]);
});
