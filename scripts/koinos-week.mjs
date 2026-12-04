// "This week on Koinos": what happened on the whole Koinos chain, read once a day by the existing pool-stats job
// (no new GitHub runs, no paid services; only the public Koinos node). Saved to stats/koinos-week.json for market.html.
//  - every block since the last run: transactions, active wallets (payers), calls per contract,
//    contract uploads (new contract or upgrade) and system changes (set_system_call / set_system_contract)
//  - the Koinos Fund proposals (title, KOIN per month, votes, dates), straight from the fund contract
//  - a short label per contract: our own list, the Koinos name service, or the token's symbol
// Read-only: it never signs or sends anything.

export const FUND = '1A5BmMqV5jN5zBrdkhQumAfDZBzXLPBeN9';
export const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';      // koinos-fund (name service)
export const NAMESERVICE = '19WxDJ9Kcvx4VqQFkpwVmwVEy1hMuwXtQE';
// Entry points checked against the live contracts' ABIs on 2026-12-03 (contract_meta_store): name service get_name
// 0xe5070a16; Koinos Fund get_global_vars 776169940 and get_project 3495374342 (its dates are in ms).
const EP = { getName: 0xe5070a16, symbol: 0xb76a7ca1, name: 0x82a3537f, fundVars: 776169940, fundProject: 3495374342, submitProject: 1001044925 };
const BLOCKS_PER_DAY = 28800;   // 3 s blocks
const DAY = 864e5;
const CHUNK = 1000;             // blocks per node request
const KEEP_DAYS = 9, KEEP_EVENTS_DAYS = 30, TOP_CALLS = 100, MAX_PAYERS = 5000;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58RE = /^[1-9A-HJ-NP-Za-km-z]{25,35}$/;
export function b58d(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); const b = []; while (n > 0n) { b.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; b.unshift(0); } return Buffer.from(b); }
export function b58e(buf) { let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x !== 0) break; s = '1' + s; } return s; }
// the node wants padded base64 (url alphabet) for read_contract args
export const b64 = buf => { const s = Buffer.from(buf).toString('base64url'); return s + '='.repeat((4 - s.length % 4) % 4); };
// protobuf reader that keeps repeated fields: {field: [values]}
export function pbAll(buf) {
  const o = {}; let i = 0;
  const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; if (b === undefined) throw new Error('bad varint'); r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
  while (i < buf.length) {
    const k = Number(vr()), f = k >> 3, t = k & 7; let v;
    if (t === 0) v = vr(); else if (t === 2) { const l = Number(vr()); v = buf.subarray(i, i + l); i += l; } else break;
    (o[f] ||= []).push(v);
  }
  return o;
}
const str = v => (v ? Buffer.from(v).toString('utf8') : '');
const clean = (s, n) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, n);

export function emptyState() { return { v: 1, cursor: 0, cursorAt: null, days: {}, uploads: [], system: [], fund: null, labels: {}, info: {} }; }
// known labels come as 'name' or {l, src} (src: ours | official | koindx | fund)
const kn = v => (typeof v === 'string' ? { l: v, src: '' } : { l: String((v && v.l) || ''), src: String((v && v.src) || '') });

// What a contract offers, from its current ABI: its function names (read-only or not) and whether it looks like a token.
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
export function contractInfo(meta) {
  let a; try { a = JSON.parse((meta && meta.abi) || '{}'); } catch (e) { return null; }
  const ms = Object.entries((a && a.methods) || {}).filter(([n]) => NAME_RE.test(n));
  if (!ms.length) return null;
  const ro = m => !!(m && (m['read-only'] || m.read_only));
  const names = new Set(ms.map(([n]) => n));
  return {
    pkg: abiPackage(meta),
    token: ['transfer', 'balance_of', 'symbol'].every(n => names.has(n)),
    n: ms.length,
    methods: ms.slice(0, 40).map(([n, m]) => ({ n, ro: ro(m) })),
  };
}

// Add a batch of blocks (node JSON) to the state. Pure: no network.
export function foldBlocks(state, items) {
  for (const it of items || []) {
    const blk = it && it.block; if (!blk || !blk.header) continue;
    const h = +it.block_height || +blk.header.height || 0, ts = +blk.header.timestamp || 0;
    if (!ts) continue;
    const day = new Date(ts).toISOString().slice(0, 10);
    const d = state.days[day] ||= { blocks: 0, tx: 0, calls: {}, payers: [] };
    const payers = new Set(d.payers);
    d.blocks++;
    for (const t of blk.transactions || []) {
      d.tx++;
      const payer = t.header && t.header.payer;
      if (payer && payers.size < MAX_PAYERS) payers.add(payer);
      for (const op of t.operations || []) {
        if (op.call_contract) {
          const c = op.call_contract.contract_id; if (c) d.calls[c] = (d.calls[c] || 0) + 1;
        } else if (op.upload_contract) {
          const u = op.upload_contract;
          // flags: the contract approves its own calls / transactions / code uploads (then whoever controls it can upgrade it)
          const flags = { call: !!u.authorizes_call_contract, tx: !!u.authorizes_transaction_application, up: !!u.authorizes_upload_contract };
          if (u.contract_id && !state.uploads.some(x => x.tx === t.id && x.id === u.contract_id)) state.uploads.push({ at: new Date(ts).toISOString(), h, tx: t.id, id: u.contract_id, kind: null, abi: !!u.abi, flags, by: payer || null }); // by: who paid for the upload
        } else if (op.set_system_call || op.set_system_contract) {
          const s = op.set_system_call ? { op: 'set_system_call', call: op.set_system_call.call_id ?? null, target: (op.set_system_call.target && op.set_system_call.target.system_call_bundle && op.set_system_call.target.system_call_bundle.contract_id) || null }
            : { op: 'set_system_contract', target: op.set_system_contract.contract_id || null, on: !!op.set_system_contract.system_contract };
          state.system.push({ at: new Date(ts).toISOString(), h, tx: t.id, ...s });
        }
      }
    }
    d.payers = [...payers];
    if (h > state.cursor) { state.cursor = h; state.cursorAt = new Date(ts).toISOString(); }
  }
  return state;
}

// Drop old days and events, keep only the busiest contracts per day (file size stays small).
export function prune(state, now) {
  const cut = new Date(now - KEEP_DAYS * DAY).toISOString().slice(0, 10);
  for (const k of Object.keys(state.days)) {
    if (k < cut) { delete state.days[k]; continue; }
    const c = state.days[k].calls, ids = Object.keys(c);
    if (ids.length > TOP_CALLS) state.days[k].calls = Object.fromEntries(ids.sort((a, b) => c[b] - c[a]).slice(0, TOP_CALLS).map(i => [i, c[i]]));
  }
  const ev = new Date(now - KEEP_EVENTS_DAYS * DAY).toISOString();
  state.uploads = state.uploads.filter(u => u.at >= ev);
  state.system = state.system.filter(u => u.at >= ev);
  for (const [k, v] of Object.entries(state.labels)) if (!v || !v.at || Date.parse(v.at) < now - 30 * DAY) delete state.labels[k];
  return state;
}

// Did the upload take effect? Its own block's receipt says (asked only for the few blocks that hold an upload).
async function reverted(rpc, headId, u) {
  const r = await rpc('block_store.get_blocks_by_height', { head_block_id: headId, ancestor_start_height: u.h, num_blocks: 1, return_block: false, return_receipt: true });
  const it = ((r && r.block_items) || [])[0];
  const rc = ((((it || {}).receipt || {}).transaction_receipts) || []).find(t => t.id === u.tx);
  if (!rc) throw new Error('no receipt for ' + u.tx);
  return !!rc.reverted;
}
// New contract or upgrade? The contract's own history: its first successful upload_contract. If that is not in the
// first 100 entries we can't tell, and the page just says "Uploaded".
async function classify(rpc, u) {
  const v = ((await rpc('account_history.get_account_history', { address: u.id, ascending: true, limit: 100 })) || {}).values || [];
  const ups = e => (((e.trx || {}).transaction || {}).operations || []).some(o => o.upload_contract && o.upload_contract.contract_id === u.id);
  const ok = e => !((e.trx || {}).receipt || {}).reverted;
  const first = v.find(e => ups(e) && ok(e));
  if (!first) return 'upload';
  return first.trx.transaction.id === u.tx ? 'new' : 'upgrade';
}

async function readText(rpc, contract, ep, args = '') {
  const r = await rpc('chain.read_contract', { contract_id: contract, entry_point: ep, args });
  return clean(str((pbAll(Buffer.from((r && r.result) || '', 'base64url'))[1] || [])[0]), 40);
}
// The app's own name from its uploaded ABI: the package most of its methods use (e.g. "fogata" for a mining pool).
const ABI_SKIP = new Set(['common', 'authority', 'ownable', 'koinos', 'koinos.chain', 'google.protobuf', 'token', 'nft']);
export function abiPackage(meta) {
  let a; try { a = JSON.parse((meta && meta.abi) || '{}'); } catch (e) { return ''; }
  const c = {};
  for (const m of Object.values(a.methods || {})) for (const t of [m && m.argument, m && m.return]) {
    if (typeof t !== 'string' || !t.includes('.')) continue;
    const k = t.split('.').slice(0, -1).join('.'); if (!ABI_SKIP.has(k)) c[k] = (c[k] || 0) + 1;
  }
  const best = Object.keys(c).sort((x, y) => c[y] - c[x])[0] || '';
  return /^[A-Za-z][\w.]{0,39}$/.test(best) ? best : '';
}
// A short name for a contract: our list first, then the Koinos name service, the token symbol, then the ABI's app name.
async function label(rpc, state, known, id, now, left = () => true) {
  if (known[id]) return kn(known[id]).l;
  const c = state.labels[id];
  if (c && (c.l || Date.parse(c.at) > now - DAY)) return c.l; // a blank is retried the next day
  let l = '', kind = '';
  try {
    const r = await rpc('chain.read_contract', { contract_id: NAMESERVICE, entry_point: EP.getName, args: b64(Buffer.concat([Buffer.from([0x0a, 25]), b58d(id)])) });
    const rec = (pbAll(Buffer.from((r && r.result) || '', 'base64url'))[1] || [])[0];
    if (rec) { l = clean(str((pbAll(rec)[1] || [])[0]), 40); if (l) kind = 'name'; }
  } catch (e) { /* not registered */ }
  if (!l && left()) try { l = await readText(rpc, id, EP.symbol); if (l) kind = 'token'; } catch (e) { /* not a token */ }
  if (!l && left()) try { l = await readText(rpc, id, EP.name); if (l) kind = 'token'; } catch (e) { /* no name */ }
  if (!l && left()) try { const a = abiPackage(((await rpc('contract_meta_store.get_contract_meta', { contract_id: id })) || {}).meta); if (a) { l = a; kind = 'app'; } } catch (e) { /* no ABI */ }
  if (!l && !left()) return ''; // ran out of time: try again next run instead of caching a blank
  state.labels[id] = { l, kind, at: new Date(now).toISOString() };
  return l;
}

// Koinos Fund proposals. First read ever: nothing is "new" (we don't know when the old ones came in).
export async function readFund(rpc, prev, now, deadline = Infinity) {
  const vars = pbAll(Buffer.from(((await rpc('chain.read_contract', { contract_id: FUND, entry_point: EP.fundVars, args: '' })) || {}).result || '', 'base64url'));
  const total = Math.min(100, Number((vars[2] || [0n])[0]));
  const seen = new Map(((prev && prev.projects) || []).map(p => [p.id, p.firstSeen]));
  const projects = [];
  for (let id = 1; id <= total; id++) {
    if (Date.now() > deadline) throw new Error('out of time');
    const r = await rpc('chain.read_contract', { contract_id: FUND, entry_point: EP.fundProject, args: b64(Buffer.from([0x08, ...varint(id)])) });
    const q = pbAll(Buffer.from((r && r.result) || '', 'base64url'));
    if (!q[1]) continue;
    const n = f => Number((q[f] || [0n])[0]);
    projects.push({
      id, title: clean(str((q[4] || [])[0]), 120), desc: clean(str((q[5] || [])[0]), 400),
      // total_votes adds up balance x weight, and weight counts 5% steps (20 = 100%), so KOIN of votes = total / 20
      // (matches kfs.koinscan.com exactly; Carl 2026-12-04 saw ours 20x too high)
      koinMonth: n(6) / 1e8, start: n(7), end: n(8), status: ['upcoming', 'active', 'past'][n(9)] || 'past', votes: n(10) / 1e8 / 20,
      toFund: q[3] && q[3][0] ? b58e(q[3][0]) === FUND : false, // "Save the Funds for Later": its share stays in the fund
      firstSeen: seen.has(id) ? seen.get(id) : (prev ? new Date(now).toISOString() : null),
    });
  }
  return { at: new Date(now).toISOString(), unit: 'koin', total, active: Number((vars[4] || [0n])[0]), upcoming: Number((vars[3] || [0n])[0]), projects,
    payout: await nextPayout(rpc, vars, now) };
}
// The next monthly payout and its budget, the way the fund's docs give it: budget = min(balance, 2 x (balance - remaining_balance)),
// where remaining_balance is what was left after the last payout. The balance at payout time is a guess: what came in since
// the last payout, carried on at the same pace (kfs.koinscan.com does the same; it gave 277,870 KOIN when we got 277,886).
export async function nextPayout(rpc, vars, now) {
  try {
    const at = Number(((vars[5] || []).map(Number).filter(t => t > now).sort((a, b) => a - b))[0] || 0);
    const remaining = Number((vars[6] || [0n])[0]) / 1e8;
    if (!at) return null;
    const d = new Date(at), last = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0, 12); // payouts: noon UTC, last day of the month
    const r = await rpc('chain.read_contract', { contract_id: KOIN, entry_point: 0x5c721497, args: b64(Buffer.concat([Buffer.from([0x0a, 25]), b58d(FUND)])) });
    const balance = Number((pbAll(Buffer.from((r && r.result) || '', 'base64url'))[1] || [0n])[0]) / 1e8;
    if (!(now > last) || !(balance >= remaining)) return { at, balance, remaining, budget: null };
    const est = remaining + (balance - remaining) * (at - last) / (now - last);
    return { at, balance, remaining, budget: Math.max(0, Math.min(est, 2 * (est - remaining))) };
  } catch (e) { return null; }
}
function varint(n) { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return o; }

// The daily step. Errors stop the step but keep everything read so far (the cursor only moves with saved blocks).
// budgetMs bounds the whole step (blocks get 70% of it); every loop checks it, and a few failures in a row stop a loop.
export async function updateKoinosWeek({ rpc, state, known = {}, now = Date.now(), budgetMs = 10 * 60e3, log = () => {} }) {
  state = state && state.v === 1 ? state : emptyState();
  const t0 = Date.now(), deadline = t0 + budgetMs, blocksBy = t0 + 0.7 * budgetMs;
  const left = () => Date.now() < deadline;
  const head = await rpc('chain.get_head_info', {});
  const lib = +((head || {}).last_irreversible_block || 0), headId = ((head || {}).head_topology || {}).id;
  if (!lib || !headId) throw new Error('no head info');
  let from = state.cursor ? state.cursor + 1 : lib - 7 * BLOCKS_PER_DAY;
  if (lib - from > KEEP_DAYS * BLOCKS_PER_DAY) { log('koinos week: gap too long, starting a fresh 7 days'); state = { ...emptyState(), fund: state.fund, labels: state.labels }; from = lib - 7 * BLOCKS_PER_DAY; }
  let scanned = 0;
  try {
    while (from <= lib && Date.now() < blocksBy) {
      const n = Math.min(CHUNK, lib - from + 1);
      const r = await rpc('block_store.get_blocks_by_height', { head_block_id: headId, ancestor_start_height: from, num_blocks: n, return_block: true, return_receipt: false });
      const items = ((r && r.block_items) || []).filter(it => +it.block_height >= from && +it.block_height <= lib);
      if (!items.length) break;
      foldBlocks(state, items);
      from = state.cursor + 1; scanned += items.length;
    }
  } catch (e) { log('koinos week: block read stopped: ' + e.message); } // keep what was read; the next run carries on
  log(`koinos week: ${scanned} blocks read, now at ${state.cursor} (irreversible ${lib})`);
  let fails = 0;
  // newest first; an upload that fails on 3 runs is shown as plain "Code uploaded" so it never blocks the others
  for (const u of state.uploads.filter(x => !x.kind).sort((x, y) => y.h - x.h).slice(0, 40)) {
    if (!left() || fails >= 3) break;
    try { u.kind = (await reverted(rpc, headId, u)) ? 'reverted' : await classify(rpc, u); fails = 0; }
    catch (e) { fails++; u.tries = (u.tries || 0) + 1; if (u.tries >= 3) u.kind = 'upload'; log('upload check failed: ' + e.message); }
  }
  state.uploads = state.uploads.filter(u => u.kind !== 'reverted');
  // uploads saved before we kept the uploader: look the payer up once (one call for up to 50 transactions)
  const noBy = state.uploads.filter(u => u.by === undefined && u.tx).slice(0, 50);
  if (noBy.length && left()) try {
    const r = await rpc('transaction_store.get_transactions_by_id', { transaction_ids: [...new Set(noBy.map(u => u.tx))] });
    const payer = {}; for (const t of (r && r.transactions) || []) { const x = t && t.transaction; if (x && x.id) payer[x.id] = (x.header && x.header.payer) || null; }
    for (const u of noBy) if (u.tx in payer) u.by = B58RE.test(payer[u.tx] || '') ? payer[u.tx] : null;
  } catch (e) { log('uploader lookup failed: ' + e.message); }
  if (left()) try { state.fund = await readFund(rpc, state.fund, now, deadline); } catch (e) { log('fund read failed: ' + e.message); }
  // labels: uploads, system targets and the busiest contracts of the week
  const tally = {};
  for (const d of Object.values(state.days)) for (const [c, k] of Object.entries(d.calls)) tally[c] = (tally[c] || 0) + k;
  const want = new Set([...state.uploads.map(u => u.id), ...state.system.map(s => s.target).filter(Boolean), ...Object.keys(tally).sort((a, b) => tally[b] - tally[a]).slice(0, 20)]);
  let looked = 0;
  for (const id of want) { if (looked++ >= 60 || !left()) break; try { await label(rpc, state, known, id, now, left); } catch (e) { /* label() swallows misses; a throw here is unexpected */ } }
  for (const [id, v] of Object.entries(known)) if (want.has(id)) { const k = kn(v); state.labels[id] = { l: k.l, kind: 'known', src: k.src, at: new Date(now).toISOString() }; }
  // taken off our lists (e.g. a token we no longer trust): forget the trusted name at once
  for (const [id, v] of Object.entries(state.labels)) if (v && v.kind === 'known' && !Object.prototype.hasOwnProperty.call(known, id)) delete state.labels[id];
  // what each uploaded contract offers (read again after a new upload, since the code changed)
  state.info ||= {};
  for (const id of [...new Set(state.uploads.map(u => u.id))]) {
    if (!left()) break;
    const last = state.uploads.filter(u => u.id === id).reduce((m, u) => Math.max(m, +u.h || 0), 0);
    const have = state.info[id];
    if (have && have.h >= last && (have.n || Date.parse(have.at) > now - DAY)) continue; // an empty read is retried after a day
    try {
      const meta = ((await rpc('contract_meta_store.get_contract_meta', { contract_id: id })) || {}).meta;
      if (meta) state.info[id] = { ...(contractInfo(meta) || { n: 0, methods: [] }), h: last, at: new Date(now).toISOString() };
    }
    catch (e) { /* try again next run */ }
  }
  const upIds = new Set(state.uploads.map(u => u.id));
  for (const id of Object.keys(state.info)) if (!upIds.has(id)) delete state.info[id];
  return prune(state, now);
}
