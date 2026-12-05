// Price history of KoinDX's KOIN/vUSDT pool (the "KOIN price (USD)" source) for the pools page chart.
// Koinos has no candle API, and finding the time of each trade takes two lookups per trade, which is too slow
// for a web page. So this job keeps the history in one file: each run reads only what's new since last time.
//   OUT=stats node scripts/market-history.mjs
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.env.OUT || 'stats';
// KOIN/vUSDT first (the chart); then the KoinDX KOIN pools of the other Basket tokens (VHP, vETH, vUSDC, UP, RLE,
// KOINDX) for "How each Basket has done" on the Baskets page (js/basket-perf.js keeps the same list). Same run, no extra
// runs: these pools trade a few times a day, so each adds a few rows per run.
const PAIRS = (process.env.PAIRS || ['1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1',
  '1PWto4ZxqG9HMiBLzesRUiBULuzosKexsg', '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL', '1914pEZsFMmAUJ1BkPgRzhTSn8muxKgRYa',
  '156dxwshpLoFfcfQLchk8LRYw7WXSjLb1X', '14U6hjB6mdDj3HtHiT2Cgjmv2TfKmcveXR'].join(',')).split(',').filter(Boolean);
const KEEP_DAYS = +process.env.KEEP_DAYS || 45;
const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];

async function rpc(method, params) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const url of NODES) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
        return j.result;
      } catch (e) { last = e; }
    }
    await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
  }
  throw last;
}
const unb64 = s => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
function fields(buf) {
  const f = {}; let i = 0;
  const varint = () => { let x, v = 0n, sh = 0n; do { x = buf[i++]; v |= BigInt(x & 0x7f) << sh; sh += 7n; } while (x & 0x80); return v; };
  while (i < buf.length) { const tag = Number(varint()), n = tag >> 3, w = tag & 7; if (w === 2) { const len = Number(varint()); f[n] = buf.subarray(i, i + len); i += len; } else if (w === 0) f[n] = varint(); else break; }
  return f;
}

async function timesOf(txIds) {
  const blockOf = {}, tsOf = {}, out = {};
  for (let i = 0; i < txIds.length; i += 50) {
    const r = await rpc('transaction_store.get_transactions_by_id', { transaction_ids: txIds.slice(i, i + 50) });
    (r.transactions || []).forEach((t, k) => { blockOf[t.transaction?.id || txIds[i + k]] = (t.containing_blocks || [])[0]; });
  }
  const bids = [...new Set(Object.values(blockOf).filter(Boolean))];
  for (let i = 0; i < bids.length; i += 50) {
    const r = await rpc('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
    for (const b of r.block_items || []) tsOf[b.block_id] = Math.floor(Number(b.block?.header?.timestamp || 0) / 1000);
  }
  for (const id of txIds) out[id] = tsOf[blockOf[id]] || 0;
  return out;
}

// rows newer than `cut`, plus the newest older one: a quiet pool's price from before the cut still holds after it
// (needed to know its price 30 days ago when it did not trade for weeks). Ordered by seq.
export function trim(rows, cut) {
  const s = rows.slice().sort((x, y) => x[1] - y[1]);
  let k = -1; s.forEach((r, i) => { if (r[0] < cut) k = i; });
  return s.filter((r, i) => r[0] >= cut || i === k);
}

async function update(pair) {
  const file = path.join(OUT, `market-${pair}.json`);
  let st = { pair, rows: [], seq: 0 };
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  // first run: start from the last ~3000 entries rather than the pool's whole life
  if (!st.seq) {
    const r = await rpc('account_history.get_account_history', { address: pair, limit: 1, ascending: false, irreversible: false });
    st.seq = Math.max(0, Number(r?.values?.[0]?.seq_num || 0) - 3000);
  }
  const fresh = [];
  for (let page = 0; page < 40; page++) {
    const r = await rpc('account_history.get_account_history', { address: pair, seq_num: String(st.seq), limit: 500, ascending: true, irreversible: false });
    const vals = r?.values || [];
    for (const v of vals) {
      for (const e of v.trx?.receipt?.events || []) {
        if (e.source !== pair || e.name !== 'core.sync_event') continue;
        const d = fields(unb64(e.data));
        fresh.push({ s: +v.seq_num, id: v.trx.transaction.id, a: String(d[1] || 0n), b: String(d[2] || 0n) });
      }
    }
    if (!vals.length) break;
    st.seq = Number(vals[vals.length - 1].seq_num) + 1;
    if (vals.length < 500) break;
  }
  if (fresh.length) {
    const t = await timesOf([...new Set(fresh.map(x => x.id))]);
    for (const x of fresh) if (t[x.id]) st.rows.push([t[x.id], x.s, x.a, x.b]);
  }
  st.rows = trim(st.rows, Date.now() / 1000 - KEEP_DAYS * 86400);
  st.updated = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(st));
  console.log(`${pair}: +${fresh.length} price changes, ${st.rows.length} kept, next seq ${st.seq}`);
}

if (process.argv[1] && import.meta.url === new URL('file://' + path.resolve(process.argv[1])).href) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const p of PAIRS) { try { await update(p); } catch (e) { console.warn(p, e.message); } }
}
export { PAIRS };
