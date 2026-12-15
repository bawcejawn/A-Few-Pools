// Loop race report (W6 in the loop-bot spec, 2026-12-15): what our loop bot and the other loop bot on Koinos did,
// day by day, and who got to the same pools first. Read-only: public JSON-RPC reads, nothing is signed or sent.
//
//   node scripts/loop-race.mjs                       last 7 days from https://api.koinos.io
//   node scripts/loop-race.mjs --days 2 --node http://127.0.0.1:8080
//   node scripts/loop-race.mjs --json out.json       also write the rows as JSON
//
// Limits (say them with every number): account history shows only transactions that went through (refused or
// reverted ones are not there, so a lost race is invisible); "first" means the lower block height, then the earlier
// transaction in that block; "loops" counts KoinDX router swaps whose path ends where it starts, so a loop split
// across our own pools and the router counts by its router part only.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ACTORS = Object.freeze({
  ours: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ',
  other: '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T', // its mana is paid by 162GhJwsciDiKsgwzj2t6VoFHt3RMzGKdG
});
export const ROUTER = '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s';
export const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const SWAP_IN = 2335548678; // periphery swap_tokens_in (js/abi.js)

// ---- tiny decoders (tested in tests/site/loop-race.test.js) ----
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}
// protobuf fields: varints as BigInt, length-delimited as Uint8Array; repeated fields as arrays
export function pb(buf) {
  const o = {}; let i = 0;
  const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
  const put = (f, v) => { if (f in o) o[f] = [].concat(o[f], [v]); else o[f] = v; };
  while (i < buf.length) {
    const k = Number(vr()), f = k >> 3, t = k & 7;
    if (t === 0) put(f, vr()); else if (t === 2) { const l = Number(vr()); put(f, buf.subarray(i, i + l)); i += l; } else break;
  }
  return o;
}
const b64 = s => new Uint8Array(Buffer.from(String(s || ''), 'base64'));
const str = u => Buffer.from(u).toString('utf8');
// swap_tokens_in args -> { amountIn, path: [token ids] }
export function decodeSwap(argsB64) {
  const d = pb(b64(argsB64));
  return { amountIn: d[3] || 0n, path: [].concat(d[5] || []).map(str) };
}
// token.transfer_event data -> { from, to, value }
export function decodeTransfer(dataB64) {
  const d = pb(b64(dataB64));
  return { from: d[1] ? base58(d[1]) : '', to: d[2] ? base58(d[2]) : '', value: d[3] || 0n };
}

// One transaction of `actor` as a row: swaps, loops, start tokens, net change per token, pools touched, mana.
export function txRow(actor, trx) {
  const t = trx.transaction || {}, rc = trx.receipt || {};
  const swaps = [];
  for (const op of t.operations || []) {
    const c = op.call_contract;
    if (c && c.contract_id === ROUTER && Number(c.entry_point) === SWAP_IN) swaps.push(decodeSwap(c.args));
  }
  const net = {};
  const pools = new Set();
  for (const e of rc.events || []) {
    if (/transfer_event$/.test(e.name)) {
      const x = decodeTransfer(e.data);
      if (x.to === actor) net[e.source] = (net[e.source] || 0n) + x.value;
      if (x.from === actor) net[e.source] = (net[e.source] || 0n) - x.value;
    } else if (e.name === 'core.sync_event') pools.add(e.source);
  }
  const loops = swaps.filter(s => s.path.length > 2 && s.path[0] === s.path[s.path.length - 1]);
  return { id: t.id, swaps: swaps.length, loops: loops.length, starts: loops.map(s => s.path[0]), net, pools: [...pools], mana: Number(BigInt(rc.rc_used || 0)) / 1e8 };
}

// ---- reads ----
async function rpc(node, method, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(node, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.error) throw new Error(JSON.stringify(j.error).slice(0, 200));
      return j.result;
    } catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 500 * 3 ** i)); }
  }
}
// block height and time (ms) for each transaction id
async function placeTxs(node, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const tx = await rpc(node, 'transaction_store.get_transactions_by_id', { transaction_ids: part });
    const blockOf = new Map();
    for (const it of (tx && tx.transactions) || []) if (it.transaction && (it.containing_blocks || [])[0]) blockOf.set(it.transaction.id, it.containing_blocks[0]);
    const bids = [...new Set(blockOf.values())];
    const meta = new Map();
    for (let j = 0; j < bids.length; j += 50) {
      const b = await rpc(node, 'block_store.get_blocks_by_id', { block_ids: bids.slice(j, j + 50), return_block: true, return_receipt: false });
      for (const x of (b && b.block_items) || []) meta.set(x.block_id, { height: Number(x.block_height), time: Number((x.block && x.block.header && x.block.header.timestamp) || 0), order: ((x.block && x.block.transactions) || []).map(t => t.id) });
    }
    for (const [id, bid] of blockOf) { const m = meta.get(bid); if (m) out.set(id, { height: m.height, time: m.time, pos: m.order.indexOf(id) }); }
  }
  return out;
}
async function history(node, actor, sinceMs) {
  const rows = [];
  let seq = null;
  for (let page = 0; page < 40; page++) {
    const params = { address: actor, limit: 500, ascending: false, irreversible: false };
    if (seq != null) params.seq_num = String(seq);
    const r = await rpc(node, 'account_history.get_account_history', params);
    const vals = ((r && r.values) || []).filter(v => v.trx && v.trx.transaction);
    if (!vals.length) break;
    const place = await placeTxs(node, vals.map(v => v.trx.transaction.id));
    let older = false;
    for (const v of vals) {
      const p = place.get(v.trx.transaction.id);
      if (!p) continue;
      if (p.time < sinceMs) { older = true; continue; }
      rows.push({ ...txRow(actor, v.trx), ...p, seq: Number(v.seq_num || 0) });
    }
    const last = Number(r.values[r.values.length - 1].seq_num || 0);
    if (older || last <= 0 || r.values.length < 500) break;
    seq = last - 1;
  }
  return rows.sort((a, b) => a.height - b.height || a.pos - b.pos);
}

// ---- report ----
const day = ms => new Date(ms).toISOString().slice(0, 10);
export function summarize(rowsBy, { raceBlocks = 3, silenceH = 6 } = {}) {
  const days = {};
  for (const [who, rows] of Object.entries(rowsBy)) for (const r of rows) {
    const d = (days[day(r.time)] = days[day(r.time)] || {}), s = (d[who] = d[who] || { txs: 0, loops: 0, koin: 0, mana: 0, batch: {}, starts: {} });
    s.txs++; s.loops += r.loops; s.koin += Number(r.net[KOIN] || 0n) / 1e8; s.mana += r.mana;
    if (r.loops) s.batch[r.loops] = (s.batch[r.loops] || 0) + 1;
    for (const t of r.starts) s.starts[t] = (s.starts[t] || 0) + 1;
  }
  const silences = {};
  for (const [who, rows] of Object.entries(rowsBy)) {
    silences[who] = [];
    for (let i = 1; i < rows.length; i++) if (rows[i].time - rows[i - 1].time > silenceH * 3600e3) silences[who].push({ from: new Date(rows[i - 1].time).toISOString(), to: new Date(rows[i].time).toISOString(), hours: +((rows[i].time - rows[i - 1].time) / 3600e3).toFixed(1) });
  }
  // races: a transaction of ours and one of theirs within raceBlocks blocks that touched the same pool
  const races = [];
  const [a, b] = [rowsBy.ours || [], rowsBy.other || []];
  for (const x of a) for (const y of b) {
    if (Math.abs(x.height - y.height) > raceBlocks || !x.pools.some(p => y.pools.includes(p))) continue;
    const oursFirst = x.height < y.height || (x.height === y.height && x.pos < y.pos);
    races.push({ ours: x.id, other: y.id, oursHeight: x.height, otherHeight: y.height, first: oursFirst ? 'ours' : 'other', blocksApart: Math.abs(x.height - y.height), oursKoin: Number(x.net[KOIN] || 0n) / 1e8, otherKoin: Number(y.net[KOIN] || 0n) / 1e8 });
  }
  return { days, silences, races, raceWins: { ours: races.filter(r => r.first === 'ours').length, other: races.filter(r => r.first === 'other').length } };
}

async function main() {
  const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
  const node = arg('node', 'https://api.koinos.io'), daysBack = Number(arg('days', 7)), json = arg('json', '');
  const since = Date.now() - daysBack * 86400e3;
  const rowsBy = {};
  for (const [who, addr] of Object.entries(ACTORS)) rowsBy[who] = await history(node, addr, since);
  const rep = summarize(rowsBy);
  console.log(`Loop race report, last ${daysBack} days (${node}). Only transactions that went through are visible.\n`);
  for (const [d, v] of Object.entries(rep.days).sort()) for (const who of Object.keys(ACTORS)) {
    const s = v[who]; if (!s) continue;
    console.log(`${d} ${who.padEnd(5)} txs ${String(s.txs).padStart(4)}  loops ${String(s.loops).padStart(4)}  net KOIN ${s.koin.toFixed(2).padStart(10)}  mana ${s.mana.toFixed(1).padStart(7)}  loops/tx ${JSON.stringify(s.batch)}`);
  }
  for (const [who, list] of Object.entries(rep.silences)) for (const s of list) console.log(`silent: ${who} ${s.from} -> ${s.to} (${s.hours} h)`);
  console.log(`\nSame pools within 3 blocks: ${rep.races.length}; first: ours ${rep.raceWins.ours}, other ${rep.raceWins.other}`);
  for (const r of rep.races.slice(-15)) console.log(`  ${r.first.padEnd(5)} first, ${r.blocksApart} blocks apart (ours ${r.oursHeight} ${r.oursKoin.toFixed(2)} KOIN, other ${r.otherHeight} ${r.otherKoin.toFixed(2)} KOIN)`);
  if (json) writeFileSync(json, JSON.stringify({ node, since: new Date(since).toISOString(), ...rep, rows: rowsBy }, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch(e => { console.error('loop-race failed: ' + e.message); process.exit(1); });
