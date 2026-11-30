// Holder lists for every token in A Few Pools (and any extra in TOKENS), built from the chain.
// Koinos has no "list all holders" call, so this reads each token contract's own account history: every
// transfer, mint and burn event names the accounts it touched. Those accounts are then asked for their balance.
// Big histories (KOIN has millions of entries) are read a slice per run and resume next hour.
//   STATE=holders-state OUT=stats node scripts/token-holders.mjs
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.env.OUT || 'stats';            // published files (holders-<token>.json, holders-index.json)
const STATE = process.env.STATE || 'holders-state'; // progress files (kept on a branch with no history)
const BUDGET_MS = (+process.env.BUDGET_MIN || 40) * 60e3;
const TOP_N = 2000;                                 // holders published per token (the page searches these)
const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
const started = Date.now();
const timeLeft = () => BUDGET_MS - (Date.now() - started);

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
  if (contract && owner) {
    try {
      let seq = 0;
      for (let page = 0; page < 20; page++) {
        const r = await rpc('account_history.get_account_history', { address: owner, seq_num: String(seq), limit: 500, ascending: true, irreversible: false });
        const vals = (r && r.values) || [];
        for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
          if (e.source !== contract || e.name !== 'pool.pool_created_event') continue;
          const f = fields(unb64(e.data));
          for (const k of [1, 2]) if (f[k]) { const id = b58encode(f[k]); if (!ids.includes(id)) ids.push(id); }
        }
        if (vals.length < 500) break;
        seq = Number(vals[vals.length - 1].seq_num || 0) + 1;
      }
    } catch (e) { console.warn('pool discovery', e.message); }
  }
  for (const t of (process.env.TOKENS || '').split(',').map(s => s.trim()).filter(Boolean)) if (!ids.includes(t)) ids.push(t);
  return ids;
}

async function historyEnd(token) {
  const r = await rpc('account_history.get_account_history', { address: token, limit: 1, ascending: false, irreversible: false });
  return Number(((r && r.values) || [])[0]?.seq_num || 0) + 1;
}

async function holders(token, budgetMs) {
  const stateFile = path.join(STATE, `${token}.json`);
  let st = { seq: 0, bal: {}, all: [], failed: [] };
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (e) {}
  st.failed = st.failed || []; st.all = st.all || []; st.bal = st.bal || {};
  const until = Date.now() + budgetMs;
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(st));

  const sym = (await read(token, 0xb76a7ca1))[1]?.toString() || '?';
  const dec = Number((await read(token, 0xee80fd2f))[1] ?? 8n);
  const supply = (await read(token, 0xb0da3934))[1] || 0n;
  const end = await historyEnd(token);

  // 1) read new history, noting every account the token's events touched; balances read and saved as we go
  const all = new Set(st.all);
  let touched = new Set();
  const flush = async () => {
    const list = [...new Set([...touched, ...st.failed])]; st.failed = [];
    for (let i = 0; i < list.length; i += 8) {
      await Promise.all(list.slice(i, i + 8).map(async a => {
        try { const b = await balanceOf(token, a); if (b > 0n) st.bal[a] = b.toString(); else delete st.bal[a]; } catch (e) { st.failed.push(a); }
      }));
    }
    touched = new Set(); st.all = [...all]; save();
  };
  let pages = 0;
  while (st.seq < end && Date.now() < until) {
    const r = await rpc('account_history.get_account_history', { address: token, seq_num: String(st.seq), limit: 500, ascending: true, irreversible: false });
    const vals = (r && r.values) || [];
    for (const v of vals) {
      const evs = [...((v.trx && v.trx.receipt && v.trx.receipt.events) || []), ...((v.block && v.block.receipt && v.block.receipt.events) || [])];
      for (const e of evs) if (e.source === token) for (const a of e.impacted || []) if (a !== token) { touched.add(a); all.add(a); }
    }
    if (!vals.length) break;
    st.seq = Number(vals[vals.length - 1].seq_num) + 1;
    if (++pages % 40 === 0) await flush();
  }
  // a small token gets every balance re-read once a day (catches anything an event missed)
  if (all.size <= 5000 && new Date().getUTCHours() === 5) for (const a of all) touched.add(a);
  await flush();

  const complete = st.seq >= end;
  const rows = Object.entries(st.bal).map(([a, b]) => [a, BigInt(b)]).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
  const sumAll = rows.reduce((s, [, b]) => s + b, 0n);
  const out = {
    token, symbol: sym, decimals: dec, totalSupply: supply.toString(), updated: new Date().toISOString(),
    holderCount: rows.length, heldTotal: sumAll.toString(), complete, historyRead: st.seq, historyTotal: end,
    holders: rows.slice(0, TOP_N).map(([a, b]) => ({ a, b: b.toString() })),
  };
  fs.writeFileSync(path.join(OUT, `holders-${token}.json`), JSON.stringify(out));
  console.log(`${sym}: ${rows.length} holders, history ${st.seq}/${end}${complete ? '' : ' (continues next run)'}, ${st.failed.length} reads to retry`);
  return { token, symbol: sym, decimals: dec, holders: rows.length, complete, progress: end ? Math.min(1, st.seq / end) : 1, updated: out.updated };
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
  const share = Math.max(60e3, timeLeft() / (sized.length - i));
  try {
    const info = await holders(t, i === sized.length - 1 ? Math.max(60e3, timeLeft()) : share);
    index = index.filter(x => x.token !== t).concat(info);
  } catch (e) { console.warn('token', t, e.message); }
}
index.sort((a, b) => tokens.indexOf(a.token) - tokens.indexOf(b.token));
fs.writeFileSync(path.join(OUT, 'holders-index.json'), JSON.stringify(index));
console.log('index:', index.map(x => `${x.symbol}${x.complete ? '' : ' ' + Math.round(x.progress * 100) + '%'}`).join(', '));
