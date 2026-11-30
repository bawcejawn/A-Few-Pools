// Token holder list for a Koinos token, built from the chain (no third-party index needed).
// Koinos has no "list all holders" call, so this reads the token contract's own account history: every
// transfer, mint and burn event names the accounts it touched. Those accounts are then asked for their
// balance. Runs hourly in GitHub Actions; keeps its progress, so each run only reads what's new.
//   TOKENS=17t977...,1ABC...  OUT=stats  node scripts/token-holders.mjs
import fs from 'node:fs';
import path from 'node:path';

const TOKENS = (process.env.TOKENS || '17t977jJZ7DYKPQsjqtStbpvmde1DditXW').split(',').map(s => s.trim()).filter(Boolean);
const OUT = process.env.OUT || 'stats';
const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
const FULL = process.env.FULL === '1' || new Date().getUTCHours() === 5; // re-read every balance once a day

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

// --- tiny protobuf / base58 helpers (balance_of / symbol / decimals / total_supply) ---
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad address ' + s); n = n * 58n + BigInt(i); }
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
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
  const f = await read(token, 0x5c721497, Uint8Array.from([0x0a, a.length, ...a]));
  return f[1] || 0n;
}

async function holders(token) {
  const stateFile = path.join(OUT, `holders-${token}.state.json`);
  const outFile = path.join(OUT, `holders-${token}.json`);
  let st = { seq: 0, bal: {}, all: [] };
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (e) {}
  if (!Array.isArray(st.all)) st = { seq: 0, bal: {}, all: [] }; // older state without the full account list: rebuild

  const sym = (await read(token, 0xb76a7ca1))[1]?.toString() || '?';
  const dec = Number((await read(token, 0xee80fd2f))[1] || 8n);
  const supply = (await read(token, 0xb0da3934))[1] || 0n;

  // 1) walk the token's account history from where we stopped, noting every account its events touched
  const touched = new Set();
  let seq = st.seq, pages = 0;
  for (;;) {
    const r = await rpc('account_history.get_account_history', { address: token, seq_num: String(seq), limit: 500, ascending: true, irreversible: false });
    const vals = (r && r.values) || [];
    for (const v of vals) {
      for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) if (e.source === token) for (const a of e.impacted || []) if (a !== token) touched.add(a);
      for (const e of ((v.block && v.block.receipt && v.block.receipt.events) || [])) if (e.source === token) for (const a of e.impacted || []) if (a !== token) touched.add(a);
    }
    if (vals.length) seq = Number(vals[vals.length - 1].seq_num || seq) + 1;
    pages++;
    if (vals.length < 500 || pages > 1000) break;
  }

  // 2) ask the chain for the balance of every account that changed (and, once a day, everyone)
  // every account ever touched is remembered, so one that failed to read is asked again next time
  const all = new Set([...st.all, ...touched]);
  st.all = [...all];
  const failed = new Set(st.failed || []);
  const ask = FULL ? all : new Set([...touched, ...failed]);
  st.failed = [];
  const list = [...ask];
  for (let i = 0; i < list.length; i += 8) {
    await Promise.all(list.slice(i, i + 8).map(async a => {
      try { const b = await balanceOf(token, a); if (b > 0n) st.bal[a] = b.toString(); else delete st.bal[a]; } catch (e) { st.failed.push(a); console.warn('balance', a, e.message); }
    }));
  }
  st.seq = seq;
  fs.writeFileSync(stateFile, JSON.stringify(st));

  const rows = Object.entries(st.bal).map(([a, b]) => [a, BigInt(b)]).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
  const out = {
    token, symbol: sym, decimals: dec, totalSupply: supply.toString(), updated: new Date().toISOString(), historySeq: seq,
    holders: rows.map(([a, b]) => ({ a, b: b.toString() })),
  };
  fs.writeFileSync(outFile, JSON.stringify(out));
  console.log(`${sym}: ${rows.length} holders of ${all.size} accounts seen, ${touched.size} touched since last run, ${st.failed.length} reads to retry, history up to #${seq}${FULL ? ' (full balance refresh)' : ''}`);
}

fs.mkdirSync(OUT, { recursive: true });
for (const t of TOKENS) await holders(t);
