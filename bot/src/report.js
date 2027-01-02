// How has the bot done? Reads the bot's own trade log (data/ledger.jsonl) and its live balances.
//   node src/report.js           one report
//   node src/report.js --watch   refresh every minute (Ctrl+C to stop)
// Read-only: it never signs or sends anything, so it's safe to run while the bot is running.
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const { loopProfitOf } = require('./notify');

const DIR = path.join(__dirname, '..');
const LEDGER = path.join(DIR, 'data', 'ledger.jsonl');
const NAMES = {
  koin: 'KOIN',
  '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP',
  '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH',
  '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT',
  '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
};
const name = id => NAMES[id] || (id ? id.slice(0, 6) + '…' : '?');
const n = (x, d = 4) => (+x || 0).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) });

function readLedger() {
  try {
    return fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
      .filter(r => r && r.mode === 'live');
  } catch (e) { return []; }
}

function stats(rows) {
  const s = { loops: 0, koin: 0, other: {}, otherKoin: {}, viaOwn: 0, refused: 0, groupsRefused: 0, buys: 0, koinIn: 0, vhpOut: 0, extraVhp: 0, claims: 0, claimUsd: 0, reinvests: 0, mana: 0, byEdge: {} };
  for (const r of rows) {
    if (r.kind === 'loop') {
      s.loops++;
      const start = (r.path || [])[0];
      if (start === 'koin') s.koin += loopProfitOf(r); else { s.other[start] = (s.other[start] || 0) + (+r.profit || 0); s.otherKoin[start] = (s.otherKoin[start] || 0) + (+r.profitKoinValue || 0); }
      if ((r.venues || []).includes('own')) s.viaOwn++;
      s.mana += +r.manaUsed || 0;
    } else if (r.kind === 'loop-refused') s.refused++;
    else if (r.kind === 'loop-batch-refused') s.groupsRefused++;
    else if (r.kind === 'vhp-buy') { const k = edgeBucket(r.edgePct); const e = s.byEdge[k] || (s.byEdge[k] = { buys: 0, koinIn: 0, extraVhp: 0 }); e.buys++; e.koinIn += +r.koinIn || 0; e.extraVhp += +r.extraVhp || 0; s.buys++; s.koinIn += +r.koinIn || 0; s.vhpOut += +r.vhpOut || 0; s.extraVhp += +r.extraVhp || 0; s.mana += +r.manaUsed || 0; }
    else if (r.kind === 'fee-claim') { s.claims++; s.claimUsd += +r.usd || 0; }
    else if (r.kind === 'compound') s.reinvests++;
  }
  return s;
}

// VHP buys grouped by how big the gap was when the bot bought: shows whether many tiny buys or a few big ones
// earn the extra VHP (to choose vhp.minEdgePct / vhp.stopEdgePct)
const EDGES = [[0.1, 'under 0.1%'], [0.5, '0.1-0.5%'], [1, '0.5-1%'], [3, '1-3%'], [Infinity, '3% or more']];
function edgeBucket(pct) { const v = +pct || 0; return EDGES.find(([max]) => v < max)[1]; }
function edgeLines(s) {
  return EDGES.map(([, k]) => k).filter(k => s.byEdge[k]).map(k => {
    const e = s.byEdge[k];
    return `      gap ${k.padEnd(11)} ${String(e.buys).padStart(5)} buys  ${n(e.koinIn, 0).padStart(9)} KOIN  +${n(e.extraVhp)} VHP${e.koinIn ? `  (${n(e.extraVhp / e.koinIn * 100, 3)}% per KOIN)` : ''}`;
  });
}

function block(title, s) {
  const out = [`  ${title}`];
  out.push(`    Loops done        ${s.loops}${s.viaOwn ? `  (${s.viaOwn} through your pools)` : ''}${s.refused ? `   refused: ${s.refused}` : ''}${s.groupsRefused ? `   groups refused (resent one by one): ${s.groupsRefused}` : ''}`);
  out.push(`    KOIN profit       +${n(s.koin)} KOIN`);
  for (const [t, v] of Object.entries(s.other)) out.push(`    ${(name(t) + ' profit').padEnd(18)}+${n(v)} ${name(t)}${s.otherKoin[t] ? `  (≈ ${n(s.otherKoin[t], 6)} KOIN)` : ''}`);
  if (s.buys) out.push(`    VHP buys          ${s.buys}: ${n(s.koinIn, 2)} KOIN -> ${n(s.vhpOut, 2)} VHP (+${n(s.extraVhp)} VHP over 1:1 burn)`);
  if (s.buys) out.push(...edgeLines(s));
  if (s.claims || s.reinvests) out.push(`    Pool owner fees   ${s.claims} claims (~$${n(s.claimUsd, 2)}), ${s.reinvests} reinvested`);
  if (s.mana) out.push(`    Mana used         ${n(s.mana, 1)} (refills by itself)`);
  return out.join('\n');
}

async function balances() {
  try {
    const cfg = readConfig(path.join(DIR, 'config.json'));
    const { makeChain, loadSigner } = require('./chain');
    const wif = fs.readFileSync(path.join(DIR, cfg.keyFile || 'bot.key'), 'utf8');
    const address = loadSigner(wif).getAddress();
    const chain = makeChain(cfg.rpc);
    const others = ['1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'];
    const [koin, mana, vhp, up, ...held] = await Promise.all([
      chain.balance('koin', address), chain.mana(address), chain.balance('vhp', address),
      chain.balance('17t977jJZ7DYKPQsjqtStbpvmde1DditXW', address).catch(() => 0n),
      ...others.map(t => chain.balance(t, address).catch(() => 0n)),
    ]);
    const k = v => Number(v) / 1e8;
    // vETH, vUSDT, vUSDC: loops can only start from a token the bot holds, and only as big as what it holds
    const tokens = others.map((t, i) => `${name(t)} ${n(k(held[i]), 6)}`).join('   ');
    return `  Bot wallet now (${address.slice(0, 6)}…${address.slice(-4)})\n    KOIN ${n(k(koin), 2)}   mana ${n(k(mana), 2)}   UP ${n(k(up), 0)}${vhp > 0n ? `   VHP ${n(k(vhp), 4)} (sweeps to producer)` : ''}\n    ${tokens}`;
  } catch (e) { return `  Bot wallet now: couldn't read (${String(e.message || e).slice(0, 80)})`; }
}

async function report() {
  const rows = readLedger();
  const now = Date.now();
  const since = ms => rows.filter(r => new Date(r.t).getTime() >= now - ms);
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const today = rows.filter(r => new Date(r.t) >= midnight);
  const first = rows.length ? new Date(rows[0].t) : null;
  const lines = [
    '',
    `A Few Pools bot report  ${new Date().toLocaleString()}`,
    '-'.repeat(60),
    await balances(),
    '',
    block('Last hour', stats(since(3600e3))),
    '',
    block('Today', stats(today)),
    '',
    block('Last 7 days', stats(since(7 * 864e5))),
    '',
    block(`Since going live${first ? ' (' + first.toLocaleDateString() + ')' : ''}`, stats(rows)),
  ];
  const lastLoop = [...rows].reverse().find(r => r.kind === 'loop');
  if (lastLoop) lines.push('', `  Last loop ${new Date(lastLoop.t).toLocaleTimeString()}: ${(lastLoop.path || []).map(name).join(' > ')} +${n(loopProfitOf(lastLoop))} ${name((lastLoop.path || [])[0])}`);
  if (!rows.length) lines.push('', '  No live trades in the log yet.');
  return lines.join('\n');
}

if (require.main !== module) { module.exports = { stats, block, edgeBucket }; return; }
(async () => {
  if (process.argv.includes('--watch')) {
    for (;;) { const r = await report(); console.clear(); console.log(r + '\n\n  (refreshes every minute, Ctrl+C to stop)'); await new Promise(res => setTimeout(res, 60e3)); }
  } else console.log(await report());
})();
