// Holder lists for every token in A Few Pools (and any extra in TOKENS), built from the chain.
// Koinos has no "list all holders" call, so this reads each token contract's own account history: every
// transfer, mint and burn event names the accounts it touched. Those accounts are then asked for their balance.
// Each run reads what's new, then older history newest-first within a small time budget (KOIN has ~17M entries,
// so its list is the accounts active since the date shown, growing further back every run).
//   STATE=holders-state OUT=stats node scripts/token-holders.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { accountKind, KIND_TOP, officialKoinosIds } = require('../js/holders-live.js');

const OUT = process.env.OUT || 'stats';            // published files (holders-<token>.json, holders-index.json)
const STATE = process.env.STATE || 'holders-state'; // progress files (kept on a branch with no history)
const BUDGET_MS = (+process.env.BUDGET_MIN || 12) * 60e3;
const TOP_N = 2000;                                 // holders published per token (the page searches these)
const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
const started = Date.now();
const timeLeft = () => BUDGET_MS - (Date.now() - started);

async function rpc(method, params) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const url of NODES) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
        return j.result;
      } catch (e) { last = e; }
    }
    await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
  }
  throw last;
}

// --- tiny base58 / protobuf helpers ---
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad address ' + s); n = n * 58n + BigInt(i); }
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
function b58encode(u8) {
  let n = 0n; for (const b of u8) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of u8) { if (b === 0) s = '1' + s; else break; }
  return s;
}
const b64 = u8 => Buffer.from(u8).toString('base64url'); // Koinos JSON-RPC wants URL-safe base64
const unb64 = s => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
function fields(buf) {
  const f = {}; let i = 0;
  const varint = () => { let x, v = 0n, sh = 0n; do { x = buf[i++]; v |= BigInt(x & 0x7f) << sh; sh += 7n; } while (x & 0x80); return v; };
  while (i < buf.length) { const tag = Number(varint()), n = tag >> 3, w = tag & 7; if (w === 2) { const len = Number(varint()); f[n] = buf.subarray(i, i + len); i += len; } else if (w === 0) f[n] = varint(); else break; }
  return f;
}
async function read(token, ep, argsU8 = new Uint8Array(0)) {
  const r = await rpc('chain.read_contract', { contract_id: token, entry_point: ep, args: b64(argsU8) });
  return fields(unb64(r && r.result));
}
async function balanceOf(token, addr) {
  const a = b58decode(addr);
  return (await read(token, 0x5c721497, Uint8Array.from([0x0a, a.length, ...a])))[1] || 0n;
}

// --- which tokens: the pools page's list + every token in a pool created on the A Few Pools contract ---
async function tokenList() {
  const cfg = fs.readFileSync('js/pools-config.js', 'utf8');
  const contract = (cfg.match(/contract:\s*'([^']+)'/) || [])[1];
  const owner = (cfg.match(/owner:\s*'([^']+)'/) || [])[1];
  const ids = [...cfg.matchAll(/\{ sym: '[^']+', id: '([^']+)'/g)].map(m => m[1]);
  // AB-057: the same reader as the pools page and pool-stats.mjs (js/pool-discovery.js: newest history first, then
  // forward from the position kept in STATE/discover.json), so padding the owner's history can't hide later pools
  if (contract && owner) {
    const file = path.join(STATE, 'discover.json');
    let state = {}; try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    try {
      const { discover } = require('../js/pool-discovery.js');
      const decode = e => { const f = fields(unb64(e.data)); return { args: { token_a: f[1] ? b58encode(f[1]) : '', token_b: f[2] ? b58encode(f[2]) : '' } }; };
      const pairs = await discover({ call: rpc, decode, owner, contract, state });
      for (const pr of pairs) for (const id of pr) if (/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(id) && !ids.includes(id)) ids.push(id);
      fs.mkdirSync(STATE, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(state) + '\n');
    } catch (e) { console.warn('pool discovery', e.message); }
  }
  // every Koinos token on the official list too (the Holders page shows these first, as verified tokens)
  try {
    for (const id of officialKoinosIds(fs.readFileSync('js/official-tokens.js', 'utf8'))) if (!ids.includes(id)) ids.push(id);
  } catch (e) { console.warn('official tokens', e.message); }
  for (const t of (process.env.TOKENS || '').split(',').map(s => s.trim()).filter(Boolean)) if (!ids.includes(t)) ids.push(t);
  return ids;
}

async function historyEnd(token) {
  const r = await rpc('account_history.get_account_history', { address: token, limit: 1, ascending: false, irreversible: false });
  return Number(((r && r.values) || [])[0]?.seq_num || 0) + 1;
}

// Which of the largest holders are contracts (pools, staking, locks…) and which are people's wallets, read from the
// chain's contract meta, so the page's pie chart can leave contracts out from the first paint. Unread = no mark.
// Bounded so the job always finishes well inside its 25 minutes: one try per account with a 10 s limit, and no new
// reads once the job is 6 minutes past its reading budget (unmarked holders just show without a tag).
const KIND_STOP = started + BUDGET_MS + 6 * 60e3;
async function metaOnce(id) {
  for (const url of NODES) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'contract_meta_store.get_contract_meta', params: { contract_id: id } }) });
      const j = await r.json(); if (!j.error) return j.result;
    } catch (e) { /* the other node */ }
  }
  throw new Error('no node answered');
}
// Returns how many of the largest holders were checked (kindsChecked in the file): the page checks the rest itself.
async function markKinds(list) {
  const top = list.slice(0, KIND_TOP);
  let i = 0;
  for (; i < top.length && Date.now() < KIND_STOP; i += 8) {
    await Promise.all(top.slice(i, i + 8).map(async h => {
      try { const k = accountKind(await metaOnce(h.a)); if (k) h.k = k; } catch (e) {}
    }));
  }
  return Math.min(i, top.length);
}

async function holders(token, budgetMs) {
  const stateFile = path.join(STATE, `${token}.json`);
  let st = {};
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (e) {}
  st.failed = st.failed || []; st.all = st.all || []; st.bal = st.bal || {};
  const until = Date.now() + budgetMs;
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(st));

  const sym = (await read(token, 0xb76a7ca1))[1]?.toString() || '?';
  const dec = Number((await read(token, 0xee80fd2f))[1] ?? 8n);
  const supply = (await read(token, 0xb0da3934))[1] || 0n;
  const end = await historyEnd(token);

  // What has been read is two ranges: [0, lo) from the old oldest-first reading, and [hi, top) read newest-first.
  // Each run: (1) read anything new since `top` (cheap: only what happened since last time), then (2) if there's a
  // gap, keep reading backwards from `hi`, so the most recently active accounts are found first. Done when hi <= lo.
  if (st.lo == null) { st.lo = st.seq || 0; delete st.seq; }
  if (st.top == null) { st.top = end; st.hi = end; }

  const all = new Set(st.all);
  let touched = new Set();
  const note = vals => {
    for (const v of vals) {
      const evs = [...((v.trx && v.trx.receipt && v.trx.receipt.events) || []), ...((v.block && v.block.receipt && v.block.receipt.events) || [])];
      for (const e of evs) if (e.source === token) for (const a of e.impacted || []) if (a !== token) { touched.add(a); all.add(a); }
    }
  };
  const flush = async () => {
    const list = [...new Set([...touched, ...st.failed])]; st.failed = [];
    for (let i = 0; i < list.length; i += 8) {
      await Promise.all(list.slice(i, i + 8).map(async a => {
        try { const b = await balanceOf(token, a); if (b > 0n) st.bal[a] = b.toString(); else delete st.bal[a]; } catch (e) { st.failed.push(a); }
      }));
    }
    touched = new Set(); st.all = [...all]; save();
  };
  let pages = 0, fresh = 0;
  // (1) new activity
  while (st.top < end) {
    const r = await rpc('account_history.get_account_history', { address: token, seq_num: String(st.top), limit: 500, ascending: true, irreversible: false });
    const vals = (r && r.values) || []; if (!vals.length) break;
    note(vals); fresh += vals.length;
    st.top = Number(vals[vals.length - 1].seq_num) + 1;
    if (++pages % 40 === 0) await flush();
  }
  // (2) older history, newest first, within the time budget
  while (st.hi > st.lo && Date.now() < until) {
    const r = await rpc('account_history.get_account_history', { address: token, seq_num: String(st.hi - 1), limit: 500, ascending: false, irreversible: false });
    const vals = ((r && r.values) || []).filter(v => +v.seq_num >= st.lo);
    if (!vals.length) { st.hi = st.lo; break; }
    note(vals);
    st.hi = Math.min(...vals.map(v => +v.seq_num));
    if (++pages % 40 === 0) await flush();
  }
  if (st.hi <= st.lo) st.hi = st.lo = 0; // whole history read
  // when the reading so far starts (for a list that isn't complete yet): one lookup per run
  if (st.hi > st.lo) {
    try {
      const r = await rpc('account_history.get_account_history', { address: token, seq_num: String(st.hi), limit: 1, ascending: true, irreversible: false });
      const id = r?.values?.[0]?.trx?.transaction?.id;
      if (id) {
        const t = await rpc('transaction_store.get_transactions_by_id', { transaction_ids: [id] });
        const blk = t?.transactions?.[0]?.containing_blocks?.[0];
        const b = blk && await rpc('block_store.get_blocks_by_id', { block_ids: [blk], return_block: true, return_receipt: false });
        const ts = Number(b?.block_items?.[0]?.block?.header?.timestamp || 0);
        if (ts) st.since = new Date(ts).toISOString();
      }
    } catch (e) {}
  } else delete st.since;
  // a small token gets every balance re-read once a day (catches anything an event missed)
  if (all.size <= 5000 && new Date().getUTCHours() === 5) for (const a of all) touched.add(a);
  await flush();

  const complete = st.hi <= st.lo;
  const readCount = (st.top - st.hi) + st.lo;
  const rows = Object.entries(st.bal).map(([a, b]) => [a, BigInt(b)]).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
  const sumAll = rows.reduce((s, [, b]) => s + b, 0n);
  const listed = rows.slice(0, TOP_N).map(([a, b]) => ({ a, b: b.toString() }));
  const out = {
    token, symbol: sym, decimals: dec, totalSupply: supply.toString(), updated: new Date().toISOString(),
    holderCount: rows.length, heldTotal: sumAll.toString(), complete, historyRead: readCount, historyTotal: end, activeSince: complete ? null : (st.since || null), newEntries: fresh,
    holders: listed, kindsChecked: await markKinds(listed),
  };
  fs.writeFileSync(path.join(OUT, `holders-${token}.json`), JSON.stringify(out));
  console.log(`${sym}: ${rows.length} holders, ${fresh} new entries, history ${readCount}/${end}${complete ? '' : ` (covers activity since ${st.since || '?'}; continues next run)`}, ${st.failed.length} reads to retry`);
  return { token, symbol: sym, decimals: dec, holders: rows.length, complete, progress: end ? Math.min(1, readCount / end) : 1, activeSince: out.activeSince, updated: out.updated };
}

// KOIN (and VHP) have millions of history entries, too many to read here. KoinosScan's free public indexer already
// keeps their complete holder lists, so those come from it, checked against the chain: the 25 largest balances are
// re-read on chain (and those on-chain values are used), and the indexer must be close to the chain head.
// If it's down, stale or disagrees, the token falls back to reading history here like every other token.
const KS = 'https://api.koinosscan.com/v1/indexer';
const KS_TOKENS = ['19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq'];
async function fromKoinosScan(token) {
  const get = async u => { const r = await fetch(u, { headers: { accept: 'application/json', 'user-agent': 'a-few-pools-holders' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); };
  const status = await get(`${KS}/status`);
  const head = Number((await rpc('chain.get_head_info', {}))?.head_topology?.height || 0);
  if (!head || head - Number(status.last_indexed_height || 0) > 1200) throw new Error(`indexer behind: ${status.last_indexed_height} vs ${head}`);
  const rows = new Map(); let total = Infinity;
  for (let off = 0; off < total && off < 50000; off += 1000) {
    const j = await get(`${KS}/holders/${token}?limit=1000&offset=${off}`);
    total = Number(j.total || 0);
    for (const h of j.holders || []) if (h && h.Address && BigInt(h.Balance || 0) > 0n) rows.set(h.Address, BigInt(h.Balance));
    if (!(j.holders || []).length) break;
  }
  if (!rows.size || rows.size < total * 0.98) throw new Error(`incomplete list: ${rows.size} of ${total}`);
  const top = [...rows.entries()].sort((x, y) => (y[1] > x[1] ? 1 : -1)).slice(0, 25);
  let off = 0;
  for (const [a, b] of top) {
    const live = await balanceOf(token, a);
    const diff = live > b ? live - b : b - live;
    if (diff * 100n > b) off++;
    if (live > 0n) rows.set(a, live); else rows.delete(a);
  }
  if (off > 5) throw new Error(`${off} of the top 25 balances disagree with the chain`);
  return { rows, total, indexed: Number(status.last_indexed_height) };
}
async function viaIndexer(token) {
  const sym = (await read(token, 0xb76a7ca1))[1]?.toString() || '?';
  const dec = Number((await read(token, 0xee80fd2f))[1] ?? 8n);
  const supply = (await read(token, 0xb0da3934))[1] || 0n;
  const { rows: m, total, indexed } = await fromKoinosScan(token);
  const rows = [...m.entries()].sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
  const listed = rows.slice(0, TOP_N).map(([a, b]) => ({ a, b: b.toString() }));
  const out = {
    token, symbol: sym, decimals: dec, totalSupply: supply.toString(), updated: new Date().toISOString(),
    holderCount: rows.length, heldTotal: rows.reduce((s, [, b]) => s + b, 0n).toString(), complete: true, source: 'koinosscan', indexedHeight: indexed,
    holders: listed, kindsChecked: await markKinds(listed),
  };
  fs.writeFileSync(path.join(OUT, `holders-${token}.json`), JSON.stringify(out));
  console.log(`${sym}: ${rows.length} holders from the KoinosScan indexer (of ${total}), top 25 checked on chain`);
  return { token, symbol: sym, decimals: dec, holders: rows.length, complete: true, progress: 1, source: 'koinosscan', updated: out.updated };
}

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
const tokens = await tokenList();
// small histories first, so a huge one (KOIN) only uses the time that's left
const sized = [];
for (const t of tokens) { try { sized.push([t, await historyEnd(t)]); } catch (e) { console.warn('skip', t, e.message); } }
sized.sort((a, b) => a[1] - b[1]);
let index = [];
try { index = JSON.parse(fs.readFileSync(path.join(OUT, 'holders-index.json'), 'utf8')); } catch (e) {}
for (let i = 0; i < sized.length; i++) {
  const [t] = sized[i];
  if (KS_TOKENS.includes(t)) {
    try { const info = await viaIndexer(t); index = index.filter(x => x.token !== t).concat(info); continue; }
    catch (e) { console.warn(`${t}: KoinosScan indexer not used (${e.message}); reading history instead`); }
  }
  const share = Math.max(60e3, timeLeft() / (sized.length - i));
  try {
    const info = await holders(t, i === sized.length - 1 ? Math.max(60e3, timeLeft()) : share);
    index = index.filter(x => x.token !== t).concat(info);
  } catch (e) { console.warn('token', t, e.message); }
}
index.sort((a, b) => tokens.indexOf(a.token) - tokens.indexOf(b.token));
fs.writeFileSync(path.join(OUT, 'holders-index.json'), JSON.stringify(index));
console.log('index:', index.map(x => `${x.symbol}${x.complete ? '' : ' ' + Math.round(x.progress * 100) + '%'}`).join(', '));
