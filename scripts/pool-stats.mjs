// Daily: snapshot our pools (for the public stats on pools.html) and KoinDX pair volumes (for the weekly scout).
// Weekly (SCOUT=1): email a short list of pairs worth opening a pool for.
// Writes to ./stats (a checkout of the `stats` branch). Needs only public data; posts the weekly issue with GITHUB_TOKEN.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const DIR = process.env.STATS_DIR || 'stats';
const RPC = 'https://api.koinos.io';
const REPO = process.env.GITHUB_REPOSITORY || 'bawcejawn/A-Few-Pools';
const NOTIFY_USER = process.env.NOTIFY_USER || 'bawcejawn';
fs.mkdirSync(DIR, { recursive: true });

// ---- config from the page's own settings file ----
const cfgText = fs.readFileSync('js/pools-config.js', 'utf8');
const CONTRACT = (cfgText.match(/contract:\s*'([^']*)'/) || [])[1] || '';
const OWNER = (cfgText.match(/owner:\s*'([^']*)'/) || [])[1] || '';
const TOKENS = [...cfgText.matchAll(/\{ sym: '([^']+)', id: '([^']+)'/g)].map(m => ({ sym: m[1], id: m[2] }));
const PAIRS = [...cfgText.matchAll(/\['(\w+)', '(\w+)'\]/g)].map(m => [m[1], m[2]]);

async function rpc(method, params) {
  for (const url of [RPC, 'https://api.koinosblocks.com']) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30e3) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) { /* next node */ }
  }
  throw new Error('no node answered');
}
const getJson = async u => (await fetch(u)).json();

// minimal protobuf for get_pool: args = token_a(1), token_b(2); result = pool_object
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58d(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); const b = []; while (n > 0n) { b.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; b.unshift(0); } return Buffer.from(b); }
function b58e(buf) { let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x !== 0) break; s = '1' + s; } return s; }
function pb(buf) { const o = {}; let i = 0; const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; }; while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.subarray(i, i + l); i += l; } else break; } return o; }
const ABI = JSON.parse(fs.readFileSync('contracts/pool/build/pool-abi.json', 'utf8'));

// Pools made from the Owner panel (e.g. KOIN/UP) are not in pools-config.js: find them the same way the pools page
// does (js/pool-discovery.js reads pool.pool_created_event from the owner wallet's history). Where the read got to is
// kept in stats/discover.json so each daily run reads only a few pages. A failed read just means the listed pairs.
const B58RE = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
function decodeCreated(e) { const d = pb(Buffer.from(e.data || '', 'base64')); return { args: { token_a: d[1] ? b58e(d[1]) : '', token_b: d[2] ? b58e(d[2]) : '' } }; }
async function ownerPairs() {
  const file = path.join(DIR, 'discover.json');
  let state = {}; try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
  let owner = OWNER, onChain = false;
  try { const r = await rpc('chain.read_contract', { contract_id: CONTRACT, entry_point: ABI.methods.get_owner.entry_point, args: '' }); const d = pb(Buffer.from(r.result || '', 'base64url')); if (d[1]) { owner = b58e(d[1]); onChain = true; } } catch (e) { /* config owner */ }
  // a guessed owner (node didn't answer) never throws away the progress saved for the real one
  const keep = !onChain && state.owner && state.owner !== owner;
  if (!B58RE.test(owner)) return [];
  try {
    const { discover } = require('../js/pool-discovery.js');
    const pairs = await discover({ call: rpc, decode: decodeCreated, owner, contract: CONTRACT, state });
    if (!keep) fs.writeFileSync(file, JSON.stringify(state) + '\n');
    return pairs;
  } catch (e) { console.log('pool discovery failed: ' + e.message); return []; }
}

async function snapshotPools(found = []) {
  if (!CONTRACT) return null;
  const ep = ABI.methods.get_pool.entry_point;
  const T = Object.fromEntries(TOKENS.map(t => [t.sym, t.id]));
  const listed = PAIRS.length;
  const ids = PAIRS.map(([a, b]) => [T[a], T[b]]).concat(found.filter(p => B58RE.test(p[0]) && B58RE.test(p[1])));
  const done = new Set();
  const out = [];
  for (const [i, [ia, ib]] of ids.entries()) {
    const key = [ia, ib].sort().join('/'); if (done.has(key)) continue; done.add(key);
    const A = b58d(ia), B = b58d(ib);
    const args = Buffer.concat([Buffer.from([0x0a, A.length]), A, Buffer.from([0x12, B.length]), B]).toString('base64url');
    let r;
    try { r = await rpc('chain.read_contract', { contract_id: CONTRACT, entry_point: ep, args }); }
    catch (e) { if (i < listed) throw e; console.log(`skipped found pool ${key}: ${e.message}`); continue; } // a found pool's failed read never costs the listed pools their snapshot
    const d = pb(Buffer.from(r.result || '', 'base64url'));
    if (!d[1]) continue;
    out.push({ a: b58e(d[2]), b: b58e(d[3]), ra: String(d[4] || 0n), rb: String(d[5] || 0n), fee: Number(d[6] || 0n), shares: String(d[8] || 0n), ofa: String(d[9] || 0n), ofb: String(d[10] || 0n) });
  }
  return out;
}

async function koindxPairs() {
  const all = [];
  for (let p = 1; p < 12; p++) { const j = await getJson(`https://api.koindx.com/v2/pairs?pageSize=100&page=${p}`); if (!j.result || !j.result.length) break; all.push(...j.result); if (j.result.length < 100) break; }
  return all.map(p => ({ id: p.id, t0: p.token0.id, s0: p.token0.symbol, t1: p.token1.id, s1: p.token1.symbol, usd: +p.reserveUSD || 0, vol: +p.volumeUSD || 0, tx: +p.txCount || 0 }));
}

function appendLine(file, obj, keep = 400) {
  let lines = []; try { lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean); } catch (e) {}
  lines.push(JSON.stringify(obj));
  fs.writeFileSync(file, lines.slice(-keep).join('\n') + '\n');
}

async function scout(pairs) {
  // weekly volume = this snapshot's cumulative volumeUSD minus the one ~7 days ago
  let hist = []; try { hist = fs.readFileSync(path.join(DIR, 'koindx.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch (e) {}
  const weekAgo = hist.filter(h => Date.now() - new Date(h.at).getTime() >= 6.5 * 864e5).pop();
  const prev = weekAgo ? new Map(weekAgo.pairs.map(p => [p.id, p.vol])) : null;
  const listed = new Set(((await getJson('https://tokens.koindx.com/mainnet.json')).tokens || []).map(t => t.address).concat(['koin', 'vhp']));
  const rows = pairs.filter(p => p.usd >= 5 && listed.has(p.t0) && listed.has(p.t1)).map(p => {
    const wk = prev && prev.has(p.id) ? Math.max(0, p.vol - prev.get(p.id)) : null;
    return { ...p, wk, turnover: wk != null ? wk / p.usd : null, feesAt3: wk != null ? wk * 0.003 * 10 : null };
  });
  // 1) busy pairs: lots of weekly volume for their liquidity -> a deeper pool of ours could take part of that flow
  const busy = rows.filter(r => r.wk && !['vhp', 'VHP', 'KOINDX'].some(x => [r.t0, r.s0, r.t1, r.s1].includes(x))).sort((x, y) => y.turnover - x.turnover).slice(0, 5);
  // 2) missing pairs: two well-funded listed tokens with no direct KoinDX pair -> traders route through 2 hops today
  const depth = new Map();
  for (const p of rows) for (const [t, s] of [[p.t0, p.s0], [p.t1, p.s1]]) { const d = depth.get(t) || { s, usd: 0 }; d.usd += p.usd; depth.set(t, d); }
  // never suggest VHP (that's mining power) or KoinDX's own token; focus stays on the planned pairs
  const SKIP = new Set(['vhp', 'VHP', 'KOINDX']);
  const big = [...depth].filter(([t, d]) => d.usd >= 50 && !SKIP.has(t) && !SKIP.has(d.s)).sort((a, b) => b[1].usd - a[1].usd).slice(0, 12);
  const have = new Set(pairs.map(p => [p.t0, p.t1].sort().join('|')));
  const missing = [];
  for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
    const k = [big[i][0], big[j][0]].sort().join('|');
    if (!have.has(k)) missing.push({ pair: `${big[i][1].s}/${big[j][1].s}`, depth: Math.min(big[i][1].usd, big[j][1].usd) });
  }
  missing.sort((a, b) => b.depth - a.depth);
  const $ = x => '$' + (+x).toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 2 : 0 });
  const lines = [`@${NOTIFY_USER} Weekly pair scout (listed tokens only).`, ''];
  lines.push('**Busiest KoinDX pairs for their size** (weekly volume ÷ liquidity). A pool of yours on these pairs competes for real flow:');
  lines.push(busy.length ? busy.map(r => `- ${r.s0}/${r.s1}: ${$(r.wk)} volume on ${$(r.usd)} liquidity (${(r.turnover * 100).toFixed(0)}% turnover)`).join('\n') : '- Not enough history yet (needs a week of daily snapshots).');
  lines.push('', '**Well-funded tokens with no direct pair** (traders pay two fees today):');
  lines.push(missing.length ? missing.slice(0, 5).map(m => `- ${m.pair} (thinner side has ${$(m.depth)} of liquidity on KoinDX)`).join('\n') : '- None this week.');
  lines.push('', 'Opening a pool is your call: the fee is permanent once set. Reply here with the pair and fee if you want me to prepare it.');
  return lines.join('\n');
}

// UP liquidity planner: where the next UP deposit would earn the most.
// Per UP pair: trades this week (txCount change), liquidity, and how often the bot's loops went through that pair
// (from the paper/live ledgers on the paper-results branch). Ranked by trades per $ of liquidity, weighted by loop use.
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW';
async function upPlanner(pairs) {
  let hist = []; try { hist = fs.readFileSync(path.join(DIR, 'koindx.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch (e) {}
  const weekAgo = hist.filter(h => Date.now() - new Date(h.at).getTime() >= 6.5 * 864e5).pop();
  const prevTx = weekAgo ? new Map(weekAgo.pairs.map(p => [p.id, p.tx])) : null;
  // loop usage: count UP-adjacent hops in ledgers from the last 7 days
  const uses = new Map();
  try {
    // AB-051: no shell, and only folder names that look like a run stamp (the branch's names are data, not commands)
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['fetch', '-q', 'origin', 'paper-results'], { stdio: 'ignore' });
    const runs = execFileSync('git', ['ls-tree', '--name-only', 'origin/paper-results:runs']).toString().trim().split('\n').filter(r => /^[0-9]{8}T[0-9]{4}Z$/.test(r)).slice(-30);
    for (const r of runs) {
      let txt = ''; try { txt = execFileSync('git', ['show', `origin/paper-results:runs/${r}/ledger.jsonl`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (e) { continue; }
      for (const line of txt.trim().split('\n')) {
        let e; try { e = JSON.parse(line); } catch (x) { continue; }
        if (e.kind !== 'loop' || Date.now() - new Date(e.t).getTime() > 7 * 864e5) continue;
        for (let i = 0; i + 1 < e.path.length; i++) if (e.path[i] === UP || e.path[i + 1] === UP) { const o = e.path[i] === UP ? e.path[i + 1] : e.path[i]; uses.set(o, (uses.get(o) || 0) + 1); }
      }
    }
  } catch (e) { /* no ledgers yet */ }
  const rows = pairs.filter(p => p.t0 === UP || p.t1 === UP).map(p => {
    const other = p.t0 === UP ? p.t1 : p.t0, sym = p.t0 === UP ? p.s1 : p.s0;
    const wkTx = prevTx && prevTx.has(p.id) ? Math.max(0, p.tx - prevTx.get(p.id)) : null;
    const loops = uses.get(other) || 0;
    return { sym, usd: p.usd, wkTx, loops, score: ((wkTx ?? 0) + 5 * loops) / Math.max(5, p.usd) };
  }).filter(r => !['vhp', 'VHP', 'KOINDX'].includes(r.sym));
  rows.sort((a, b) => b.score - a.score);
  const $ = x => '$' + (+x).toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 2 : 0 });
  const lines = ['', '**UP liquidity planner** (where your next UP deposit would work hardest):'];
  if (!rows.length) return lines.concat('- No UP pairs found.').join('\n');
  lines.push('| Pair | Liquidity | Trades this week | Bot loops through it (7 days) |', '|---|---|---|---|');
  for (const r of rows.slice(0, 8)) lines.push(`| UP/${r.sym} | ${$(r.usd)} | ${r.wkTx == null ? 'next week' : r.wkTx} | ${r.loops} |`);
  lines.push('', 'Top of the list = most trading and loop use per dollar of liquidity, so a deposit there earns more fees and lets loops trade bigger. Add both sides at the current price (no KOIN sold).');
  return lines.join('\n');
}

async function postIssue(title, body) {
  const token = process.env.GITHUB_TOKEN;
  if (!token || process.env.DRY === '1') { console.log('(dry run, no issue posted)'); return; }
  const h = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
  await fetch(`https://api.github.com/repos/${REPO}/issues`, { method: 'POST', headers: h, body: JSON.stringify({ title, body, labels: ['pair-scout'] }) });
}

const at = new Date().toISOString();
const pools = CONTRACT ? await snapshotPools(await ownerPairs()) : null;
if (pools) appendLine(path.join(DIR, 'pools.jsonl'), { at, pools });
// Public summary for listing sites and trackers (see scripts/pool-summary.mjs). A failure only skips the file.
if (pools) try {
  const { summarize, tokensFrom } = await import('./pool-summary.mjs');
  let off = ''; try { off = fs.readFileSync('js/official-tokens.js', 'utf8'); } catch (e) { /* config tokens only */ }
  fs.writeFileSync(path.join(DIR, 'summary.json'), JSON.stringify(summarize({ pools, tokens: tokensFrom(cfgText, off), contract: CONTRACT, at }), null, 1) + '\n');
} catch (e) { console.log('summary skipped: ' + e.message); }
const kp = await koindxPairs();
appendLine(path.join(DIR, 'koindx.jsonl'), { at, pairs: kp.map(p => ({ id: p.id, vol: p.vol, usd: p.usd, tx: p.tx })) }, 60);
console.log(`snapshot: ${pools ? pools.length : 0} own pools, ${kp.length} KoinDX pairs`);
// "This week on Koinos" (market.html): the whole chain since the last run, plus the Koinos Fund proposals.
// Never stops the snapshot above: any failure just leaves yesterday's file.
try {
  const { updateKoinosWeek, FUND } = await import('./koinos-week.mjs');
  const file = path.join(DIR, 'koinos-week.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* first run */ }
  const known = { [FUND]: { l: 'Koinos Fund', src: 'fund' } };
  const off = fs.readFileSync('js/official-tokens.js', 'utf8');
  // KoinDX pairs count as "known" only when both tokens are on our official list (anyone can pair a fake "KOIN");
  // names then come from our list, never from the tokens' own symbols. Other pairs get no name from us.
  const offSym = new Map([...off.matchAll(/\{ sym: '([^']+)', name: '[^']*', id: '([1-9A-HJ-NP-Za-km-z]{25,35})'/g)].map(m => [m[2], m[1]]).concat([['koin', 'KOIN'], ['vhp', 'VHP']]));
  for (const p of kp) if (offSym.has(p.t0) && offSym.has(p.t1)) known[p.id] = { l: `KoinDX ${offSym.get(p.t0)}/${offSym.get(p.t1)} pool`, src: 'koindx' };
  for (const m of off.matchAll(/\{ sym: '([^']+)', name: '[^']*', id: '([1-9A-HJ-NP-Za-km-z]{25,35})'/g)) known[m[2]] = { l: m[1], src: 'official' };
  for (const m of off.matchAll(/\{ net: 'koinos', name: '([^']+)', id: '([^']+)'/g)) known[m[2]] = { l: m[1], src: 'official' };
  if (CONTRACT) known[CONTRACT] = { l: 'A Few Pools pool', src: 'ours-pool' };
  // our other contracts (Carl confirmed 2026-12-04; its upload was paid by the owner wallet in pools-config.js)
  known['175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch'] = { l: 'A Few Pools Baskets', src: 'ours' };
  known['13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24'] = { l: 'A Few Pools Roadmap votes', src: 'ours' };
  // the bot's own address carries Bot Guard (koinosbox SmartWalletAllowance, bot/src/install-guard.js)
  const FEE_TO = (cfgText.match(/feeTo:\s*'([^']*)'/) || [])[1];
  if (FEE_TO) known[FEE_TO] = { l: 'A Few Pools bot (Bot Guard)', src: 'ours-bot' };
  const week = await updateKoinosWeek({ rpc, state: prev, known, log: console.log });
  fs.writeFileSync(file, JSON.stringify(week) + '\n');
} catch (e) { console.log('koinos week skipped: ' + e.message); }
if (process.env.SCOUT === '1') {
  const body = (await scout(kp)) + '\n' + (await upPlanner(kp));
  await postIssue(`Pair scout ${at.slice(0, 10)}`, body);
  console.log(body);
}
