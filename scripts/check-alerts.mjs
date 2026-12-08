// Checks four opportunities and opens/closes one GitHub issue per type (GitHub emails new issues to the owner).
//  1. VHP buy edge  - buying VHP in the KoinDX pool beats burning by >= VHP_EDGE_PCT
//  2. Loop trade    - a KoinDX loop (listed tokens only) returns >= LOOP_MIN_KOIN extra KOIN
//  3. Cross-chain   - bridged KOIN price gap after pool fees >= XCHAIN_NET_PCT, at a price you could really trade at
//  4. Order book    - Trade Koinos holds an order within OB_FAIR_PCT of the pool price with >= OB_MIN_USD left
//                     (js/orderbook-watch.js; read only, in this same run: no extra workflow runs)
// Anti-spam: one open issue per type, a cooldown per type after it closes, and a daily cap across all types.
import { appendFileSync } from 'node:fs';
await import('../js/loopcore.js');
await import('../js/koinprice.js');
await import('../js/orderbook-watch.js');
const LoopCore = globalThis.LoopCore;
const KoinPrice = globalThis.KoinPrice;
const OrderbookWatch = globalThis.OrderbookWatch;
import * as XG from './xchain-gap.mjs';

const env = (k, d) => parseFloat(process.env[k] || d);
const CFG = {
  vhp: { pct: env('VHP_EDGE_PCT', '5'), cooldownH: env('VHP_COOLDOWN_H', '1') },
  loop: { minKoin: env('LOOP_MIN_KOIN', '25'), cooldownH: env('LOOP_COOLDOWN_H', '6') },
  orderbook: { fairPct: env('OB_FAIR_PCT', '2'), minUsd: env('OB_MIN_USD', '25'), minRefUsd: env('OB_MIN_REF_USD', '1000'), cooldownH: env('OB_COOLDOWN_H', '24') },
  xchain: { netPct: env('XCHAIN_NET_PCT', '5'), cooldownH: env('XCHAIN_COOLDOWN_H', '12'), testUsd: env('XCHAIN_TEST_USD', '100') },
  maxPerDay: env('MAX_ALERTS_PER_DAY', '6'),
  quiet: { min: env('BOT_QUIET_MIN', '45'), cooldownH: env('BOT_QUIET_COOLDOWN_H', '1') },
  bot: { minKoin: env('BOT_LOW_KOIN', '10000'), cooldownH: env('BOT_COOLDOWN_H', '2') },
};
const REPO = process.env.GITHUB_REPOSITORY || 'bawcejawn/A-Few-Pools';
const TOKEN = process.env.GH_TOKEN;
const NOTIFY = process.env.NOTIFY_USER || REPO.split('/')[0];
// The VHP buy panel and the cross-chain gap table live on the VHP chart page (vhp.html), not the home page.
const SITE = 'https://afewpools.com/';
const PAGE = SITE + 'vhp.html';
const VHP_PAIR = '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1';
const f = (x, d = 2) => (+x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

async function retry(fn, n = 3) {
  for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= n - 1) throw e; await new Promise(r => setTimeout(r, 2000 * (i + 1))); } }
}
const getJson = url => retry(async () => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); });
async function rpc(method, params) {
  return retry(async () => {
    const r = await fetch('https://api.koinos.io', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await r.json(); if (j.error) throw new Error(j.error.data || j.error.message); return j.result;
  });
}
function pb(buf) {
  const o = {}; let i = 0;
  const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
  while (i < buf.length) { const k = Number(vr()), fl = k >> 3, t = k & 7; if (t === 0) o[fl] = vr(); else if (t === 2) { const l = Number(vr()); i += l; } else break; }
  return o;
}
async function reserves(pair) {
  const r = await rpc('chain.read_contract', { contract_id: pair, entry_point: 0x6d0c5abf, args: '' });
  const d = pb(Buffer.from(r.result || '', 'base64url'));
  return { a: BigInt(d[2] || 0n), b: BigInt(d[3] || 0n) };
}

// ---------- 1. VHP edge ----------
async function checkVhp() {
  const r = await reserves(VHP_PAIR);
  const V = Number(r.a) / 1e8, K = Number(r.b) / 1e8, F = 0.9975;
  const edge = (F * V / K - 1) * 100;
  const best = Math.max(0, (Math.sqrt(K * V * F) - K) / F);
  const out = V * F * best / (K + F * best);
  return {
    open: edge >= CFG.vhp.pct, value: edge,
    title: `VHP buy edge +${edge.toFixed(2)}% vs burning`,
    body: [`Buying VHP in the pool beats burning by **${edge.toFixed(2)}%** (alert level ${CFG.vhp.pct}%).`,
      `Best amount: **${f(best)} KOIN** → about ${f(out)} VHP (**+${f(out - best)} VHP** vs burning).`,
      `Open the page and use **Buy best amount**: ${PAGE}#buy`].join('\n\n'),
    closeNote: `edge is back to ${edge.toFixed(2)}%`,
  };
}

// ---------- 4. Bot needs a top-up ----------
const BOT_ADDRESS = (process.env.BOT_ADDRESS || '').trim();
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
function b58decode(str) {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n; for (const c of str) { const v = A.indexOf(c); if (v < 0) throw new Error('bad address'); n = n * 58n + BigInt(v); }
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of str) { if (c !== '1') break; bytes.unshift(0); }
  return Buffer.from(bytes);
}
async function checkBot() {
  const addr = b58decode(BOT_ADDRESS);
  const args = Buffer.concat([Buffer.from([0x0a, addr.length]), addr]).toString('base64url');
  const r = await rpc('chain.read_contract', { contract_id: KOIN, entry_point: 0x5c721497, args });
  const koin = Number(pb(Buffer.from(r.result || '', 'base64url'))[1] || 0n) / 1e8;
  const spendable = Math.max(0, koin - 100); // the bot always keeps 100 KOIN
  // what the best VHP buy would want right now
  const p = await reserves(VHP_PAIR);
  const V = Number(p.a) / 1e8, K = Number(p.b) / 1e8, F = 0.9975;
  const edge = (F * V / K - 1) * 100;
  const best = edge >= 1 ? Math.max(0, (Math.sqrt(K * V * F) - K) / F) : 0;
  const short = best > spendable + 1 ? best - spendable : 0;
  const low = koin < CFG.bot.minKoin;
  const lines = [];
  if (short) {
    const outAll = V * F * best / (K + F * best), outBot = V * F * spendable / (K + F * spendable);
    lines.push(`A VHP buy at **+${edge.toFixed(2)}%** wants **${f(best)} KOIN** for best return, but the bot can spend only **${f(spendable)} KOIN**.`,
      `Topping up **${f(short)} KOIN** gets about **+${f(outAll - best - (outBot - spendable))} more VHP** vs burning. Or take it yourself on the page: ${PAGE}#buy`);
  }
  if (low) lines.push(`The bot has **${f(koin)} KOIN** (alert below ${f(CFG.bot.minKoin, 0)}). It always keeps 100 KOIN.`);
  lines.push(`Bot address: \`${BOT_ADDRESS}\``);
  return {
    open: low || !!short, value: koin,
    title: short ? `Bot needs ${f(short, 0)} more KOIN for a +${edge.toFixed(1)}% VHP buy` : `Bot needs KOIN: ${f(koin)} left`,
    body: lines.join('\n\n'),
    closeNote: `bot has ${f(koin)} KOIN and nothing is waiting on more`,
  };
}

// ---------- 5. Bot went quiet (live bot only) ----------
async function checkHeartbeat() {
  const r = await fetch(`https://raw.githubusercontent.com/${process.env.STATUS_REPO || 'bawcejawn/A-Few-Pools-status'}/bot-status/status.json?t=${Date.now()}`);
  if (!r.ok) return { open: false, value: 0 };
  const s = await r.json();
  const ageMin = (Date.now() - new Date(s.at).getTime()) / 60e3;
  const live = s.mode === 'live';
  return {
    open: live && ageMin > CFG.quiet.min, value: Math.round(ageMin),
    title: `Bot is quiet: no heartbeat for ${Math.round(ageMin)} minutes`,
    body: [`The bot last reported at **${s.at}** (${Math.round(ageMin)} minutes ago). It reports every 30 minutes.`,
      'Check that your PC is on, the bot window is open (start-bot.bat restarts it), and your node is synced.',
      `Last known: ${f(s.koin)} KOIN, ${f(s.vhp)} VHP, ${s.paused ? 'PAUSED' : 'running'}.`].join('\n\n'),
    closeNote: 'the bot is reporting again',
  };
}

// ---------- 2. Loops ----------
// KoinDX's pair list, read once per run (loops and the order-book check both use it)
let kdxPairsP = null;
function kdxPairs() {
  kdxPairsP ||= (async () => {
    const pairs = [];
    for (let page = 1; page < 12; page++) {
      const j = await getJson(`https://api.koindx.com/v2/pairs?pageSize=100&page=${page}`);
      if (!j.result || !j.result.length) break;
      // dd0/dd1 = KoinDX's decimals as given (the order-book check skips a token without them; loops keep the 8 default)
      pairs.push(...j.result.map(p => ({ id: p.id, t0: p.token0.id, t1: p.token1.id, s0: p.token0.symbol, s1: p.token1.symbol, d0: +p.token0.decimals || 8, d1: +p.token1.decimals || 8, dd0: p.token0.decimals, dd1: p.token1.decimals, r0: +p.reserve0, r1: +p.reserve1, usd: +p.reserveUSD || 0 })));
      if (j.result.length < 100) break;
    }
    return pairs;
  })();
  return kdxPairsP;
}

async function checkLoops() {
  const pairs = await kdxPairs();
  let listed = new Set(['koin', 'vhp']);
  try { listed = new Set(((await getJson('https://tokens.koindx.com/mainnet.json')).tokens || []).map(t => t.address)); } catch {}
  const sym = {}; for (const p of pairs) { sym[p.t0] = p.t0 === 'koin' ? 'KOIN' : p.t0 === 'vhp' ? 'VHP' : p.s0; sym[p.t1] = p.t1 === 'koin' ? 'KOIN' : p.t1 === 'vhp' ? 'VHP' : p.s1; }
  const cands = LoopCore.findLoops(pairs, ['koin'], { maxHops: 4, minEdge: 1.003, minUsd: 1, allowToken: id => listed.has(id) })
    .map(l => ({ l, est: LoopCore.estimate(l) })).filter(x => x.est.profit > 0n)
    .sort((x, y) => (y.est.profit > x.est.profit ? 1 : -1)).slice(0, 10);
  let best = null;
  for (const { l } of cands) {
    const hops = [];
    for (const e of l.edges) { const r = await reserves(e.p.id); const fwd = e.from === e.p.t0; hops.push({ rin: fwd ? r.a : r.b, rout: fwd ? r.b : r.a }); }
    const b = LoopCore.bestSize(hops, hops[0].rin);
    if (!best || b.profit > best.profit) best = { ...b, path: [l.start, ...l.edges.map(e => e.to)].map(t => sym[t] || t) };
  }
  const profit = best ? Number(best.profit) / 1e8 : 0;
  return {
    open: profit >= CFG.loop.minKoin, value: profit,
    title: `Loop trade worth +${f(profit)} KOIN`,
    body: best ? [`A loop returns **+${f(profit)} KOIN** (alert level ${CFG.loop.minKoin} KOIN).`,
      `Route: **${best.path.join(' → ')}**, putting in ${f(Number(best.amountIn) / 1e8)} KOIN.`,
      `The bot runs loops by itself; its trades show on ${SITE}bot.html`].join('\n\n') : '',
    closeNote: `the best loop is now worth ${f(profit)} KOIN`,
  };
}

// ---------- 3. Cross-chain ----------
// Uses prices you could really trade at (scripts/xchain-gap.mjs): Ethereum pools are checked with Uniswap's quoters,
// so a one-sided pool (alert #30) no longer raises a false gap.
async function checkXchain() {
  // native KOIN price: the liquidity-weighted median of the KOIN/stablecoin pools (js/koinprice.js). One near-empty
  // pool (KoinDX KOIN/vUSDT since 2026-12-03) would otherwise raise a false gap on any small trade. When little money
  // is behind the price, or it disagrees with the exchanges' price, the alert neither opens nor closes this run.
  const src = await KoinPrice.read(rpc);
  if (!src) throw new Error('no KOIN/stablecoin pool could be read');
  if (src.thin) throw new Error(`KOIN price too thin to trust (${src.used} pool(s), about $${f(src.depthUsd, 0)}); skipped`);
  let ref = 0;
  try { ref = +(await getJson('https://api.coingecko.com/api/v3/simple/price?ids=koinos&vs_currencies=usd')).koinos.usd || 0; } catch (e) { console.log('xchain: exchange price unavailable, using the on-chain median alone'); }
  const sane = KoinPrice.offChainCheck(src, ref);
  if (!sane.ok) throw new Error(`on-chain KOIN $${src.price.toFixed(5)} is ${f(sane.diffPct)}% from the exchange price $${ref.toFixed(5)}; skipped`);
  const native = src.price;
  const pools = { eth: ['0xd833a3afa936ca389966a9ed3a3d9abf7ec45c11b0d575aaaf6ca4d354687da6', '0xe447e81e2d7e7ca63a25ac0ee9de835dc6aae79a', '0xf3fb8ddbfb8845eb5caf0c7951a7bfc31826f6569ed4408a4d249b4de01b4fb4'], base: ['0x67e2b4bf9917e1ab76bff55dbe125d27858c04bfe77da71b8721d526059859c3'], solana: ['2kbZSkxa3M7VAWMnZDqBNarkFFBYUyskeavXnq1oK3gT'] };
  const names = { eth: 'Ethereum', base: 'Base', solana: 'Solana' };
  const all = [];
  for (const [net, addrs] of Object.entries(pools)) {
    const j = await getJson(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/multi/${addrs.join(',')}`);
    for (const d of j.data || []) all.push({ ...XG.readPool(net, d), chain: names[net] });
  }
  const quotes = new Map();
  const eth = all.filter(p => p.net === 'eth' && p.liq >= XG.MIN_LIQ_USD);
  if (eth.length) {
    const quoteLeg = XG.loadEthQuoteLeg();
    const weth = all.find(p => p.net === 'eth' && /WETH/i.test(p.name));
    const ethUsd = weth ? weth.otherUsd : 0;
    for (const p of eth) quotes.set(p.addr, await XG.quoteEthPool(p, { native, testUsd: CFG.xchain.testUsd, quoteLeg, ethUsd }));
  }
  const { best, skipped } = XG.bestGap(native, all, quotes);
  if (skipped.length) console.log('xchain skipped: ' + skipped.map(s => `${s.name} (${s.why})`).join('; '));
  const v = best ? best.netGap : 0;
  const how = best && best.checked
    ? `Checked with Uniswap's own quote for a $${f(CFG.xchain.testUsd, 0)} trade (pool fee and price impact included).`
    : 'Estimate from the pool\'s listed price (this chain has no quote check); vKOIN did trade this way in the last 24 hours.';
  return {
    open: v >= CFG.xchain.netPct, value: v,
    title: `Cross-chain KOIN gap ${f(v)}% after pool fees`,
    body: best ? [`Bridged KOIN on **${best.chain}** (${best.name}) is ${best.gap >= 0 ? 'above' : 'below'} native KOIN by **${f(Math.abs(best.gap))}%** (${f(best.netGap)}% after pool fees; alert level ${CFG.xchain.netPct}%).`,
      `Native KOIN $${native.toFixed(5)} vs vKOIN $${best.price.toFixed(5)}. ${how} Bridge fees and gas are not included.`,
      `Details: ${PAGE}#crosschain`].join('\n\n') : '',
    closeNote: `the gap after fees, at prices you can really trade at, is now ${f(v)}%`,
  };
}

// ---------- 4. Order book (Trade Koinos) ----------
// Read only. Opens when any market of two tokens we can price has a resting order near the pool price with real money
// left on it, so we know it is worth routing swaps through. Closes only after a complete read (alertDecision); any
// failed read throws, so the issue neither opens nor closes this run. Tokens other than KOIN/vETH/stablecoins need a
// KoinDX pool with at least OB_MIN_REF_USD in it, so a small made-up pool can't set their price.
async function checkOrderbook() {
  const kp = await KoinPrice.read(rpc);
  if (!kp) throw new Error('no KOIN price');
  let pairs = [], pairsOk = true;
  try { pairs = (await kdxPairs()).map(p => ({ ...p, d0: p.dd0, d1: p.dd1 })); }
  catch (e) { pairsOk = false; console.log('orderbook: KoinDX prices unavailable, KOIN/vETH/stablecoins only'); }
  const ref = OrderbookWatch.refsFrom(kp, pairs, { minRefUsd: CFG.orderbook.minRefUsd });
  const { markets, books } = await OrderbookWatch.read(rpc, ref);
  const a = OrderbookWatch.assess(markets, books, ref, { fairPct: CFG.orderbook.fairPct, minUsd: CFG.orderbook.minUsd });
  const d = OrderbookWatch.alertDecision(a, { pairsOk });
  if (d.act === 'skip') throw new Error(`${d.why}; skipped`);
  const good = a.rows.filter(r => r.usable);
  const px = x => (x >= 1 ? f(x, 4) : x.toPrecision(4));
  const vs = p => (Math.abs(p) < 0.005 ? 'at the pool price' : `${f(Math.abs(p))}% ${p > 0 ? 'above' : 'below'} the pool price`);
  const side = (o, word) => (o && o.ok ? `${word} at ${px(o.price)} (${vs(o.diffPct)}, $${f(o.sizeUsd, 0)} left)` : '');
  return {
    open: d.act === 'open', value: good.length,
    title: `Trade Koinos has usable orders in ${good.length} market${good.length === 1 ? '' : 's'}`,
    body: good.length ? [`Trade Koinos (order book ${OrderbookWatch.BOOK}) has orders within ${f(a.fairPct, 1)}% of the pool price (or better for the taker) with at least $${f(a.minUsd, 0)} left:`,
      good.map(r => `- **${r.pair}** (market ${r.id}): ${[side(r.bestAsk, 'sell order'), side(r.bestBid, 'buy order')].filter(Boolean).join('; ') || 'deeper in the book'}; usable total about $${f(r.usableUsd, 0)}. Pool price ${px(r.fair)}.`).join('\n'),
      `Worth a look: an order below the pool price (sell order) or above it (buy order) beats the pool; one slightly the other way can still beat a pool trade once the pool fee and price impact are counted. If this lasts, swaps could route through it. Nothing is traded automatically. Details: ${SITE}route.html#orderbooks`].join('\n\n') : '',
    closeNote: 'no order near the pool price with real money left',
  };
}

// ---------- GitHub issues ----------
async function gh(method, path, body) {
  const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method, headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok && r.status !== 422) throw new Error(`GitHub ${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}
const LABELS = { vhp: 'vhp-alert', loop: 'loop-alert', xchain: 'xchain-alert', orderbook: 'orderbook-alert', bot: 'bot-topup', quiet: 'bot-offline' };

async function handle(type, res) {
  const label = LABELS[type];
  const open = (await gh('GET', `/issues?labels=${label}&state=open&per_page=5`)) || [];
  if (open.length) {
    if (!res.open) {
      for (const is of open) {
        const mins = Math.round((Date.now() - new Date(is.created_at)) / 60000);
        await gh('POST', `/issues/${is.number}/comments`, { body: `Window closed: ${res.closeNote}. It lasted about ${mins} minutes (checked on GitHub's schedule, which can run hours late, so this is rough).` });
        await gh('PATCH', `/issues/${is.number}`, { state: 'closed' });
      }
      return 'closed';
    }
    return 'still open';
  }
  if (!res.open) return 'quiet';
  const closed = (await gh('GET', `/issues?labels=${label}&state=closed&sort=updated&direction=desc&per_page=1`)) || [];
  const cool = CFG[type].cooldownH * 3600e3;
  if (closed[0] && closed[0].closed_at && Date.now() - new Date(closed[0].closed_at) < cool) return 'cooldown';
  const since = new Date(Date.now() - 864e5).toISOString();
  let recent = 0;
  for (const l of Object.values(LABELS)) recent += ((await gh('GET', `/issues?labels=${l}&state=all&since=${since}&per_page=50`)) || []).filter(i => new Date(i.created_at) > new Date(since)).length;
  if (recent >= CFG.maxPerDay) return 'daily cap reached';
  await gh('POST', '/labels', { name: label, color: '26a69a', description: 'A Few Pools alert' });
  await gh('POST', '/issues', { title: res.title, labels: [label], assignees: [NOTIFY], body: `@${NOTIFY} ${res.body}\n\nThis issue closes automatically when the opportunity is gone.` });
  return 'opened';
}

const checks = { vhp: checkVhp, loop: checkLoops, xchain: checkXchain, orderbook: checkOrderbook, ...(BOT_ADDRESS ? { bot: checkBot, quiet: checkHeartbeat } : {}) };
const summary = [];
let failed = 0;
for (const [type, fn] of Object.entries(checks)) {
  try {
    const res = await fn();
    const action = TOKEN ? await handle(type, res) : 'dry run (no token)';
    summary.push(`${type}: value=${res.value.toFixed(3)} open=${res.open} -> ${action}`);
  } catch (e) { failed++; summary.push(`${type}: ERROR ${e.message}`); }
}
console.log(summary.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary.join('\n') + '\n```\n');
if (failed === Object.keys(checks).length) process.exit(1);
