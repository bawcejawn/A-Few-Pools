// Sends the bot's emails. Two routes:
// 1. (since 2026-12-11, used when set) config.json "alerts": { "url", "secret" }: a POST to the afp-alerts Cloudflare
//    worker (workers/alerts), which emails ONE fixed inbox. The secret lives only in config.json and the worker.
// 2. (old) GitHub: the bot fires a repository_dispatch event to the separate STATUS repo (bawcejawn/A-Few-Pools-status)
//    and its "Bot notifications" workflow posts it as an issue, which emails you. Dead while the GitHub account is
//    suspended. Without either route it just logs what it would send.
const fs = require('fs');
const path = require('path');

class Notifier {
  constructor(cfg, log, dataDir) {
    const g = cfg.github || {};
    this.token = g.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
    this.repo = g.statusRepo || 'bawcejawn/A-Few-Pools-status';
    const a = cfg.alerts || {};
    this.alertUrl = typeof a.url === 'string' && /^https:\/\/[^\s/]+\/send$/.test(a.url) ? a.url : '';
    this.alertSecret = typeof a.secret === 'string' && a.secret.length >= 32 ? a.secret : '';
    this.log = log;
    this.stateFile = path.join(dataDir, 'notify-state.json');
    try { this.state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch (e) { this.state = {}; }
    this.fetch = globalThis.fetch;
  }
  // is there any way to email? (the worker route, or the old GitHub one)
  get canEmail() { return !!(this.alertUrl && this.alertSecret) || !!this.token; }
  get route() { return this.alertUrl && this.alertSecret ? 'email worker' : this.token ? 'GitHub' : 'none'; }
  save() { try { fs.writeFileSync(this.stateFile, JSON.stringify(this.state)); } catch (e) {} }

  // at most once per `everyMs` for the same key. The clock starts only when an email really went out (AB-067):
  // a failed or impossible send never mutes the next try. Without a token the log line itself is kept to once an hour.
  // publicKey: the key the (public) status repo sees, when the local one would say too much (audit AB-081)
  async send(kind, key, title, body, everyMs = 0, { quiet = false, publicKey = key } = {}) {
    // the heartbeat (a status record every few minutes) was for the GitHub status repo; it is never an email
    if (kind === 'heartbeat' && this.alertUrl && this.alertSecret) return false;
    const last = this.state['k:' + key] || 0;
    if (everyMs && Date.now() - last < everyMs) return false;
    // after a FAILED send, a rate-limited email waits a short while before the next try (never every scan of a fast
    // loop, and a GitHub outage can't eat the API limit the upgrade alerts need); it never waits its full limit
    const failedAt = this.state['f:' + key] || 0;
    if (everyMs && Date.now() - failedAt < Math.min(everyMs, Notifier.RETRY_MS)) return false;
    if (!this.canEmail) {
      const at = this.state['nt:' + key] || 0;
      if (!quiet && Date.now() - at >= 3600e3) { this.state['nt:' + key] = Date.now(); this.save(); this.log(`(email not sent, no email route in config.json) ${title}`); }
      return false;
    }
    let r;
    try {
      r = this.alertUrl && this.alertSecret
        ? await this.fetch(this.alertUrl, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.alertSecret}`, 'content-type': 'application/json', 'user-agent': 'a-few-pools-bot' },
          // urgent: the upgrade alerts (AB-067) have their own allowance at the worker, so other emails can't crowd them out
          body: JSON.stringify({ kind, title, body: body.slice(0, 20000), key: publicKey, urgent: /^upgrade/.test(key) }),
          signal: AbortSignal.timeout(30e3),
        })
        : await this.fetch(`https://api.github.com/repos/${this.repo}/dispatches`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'a-few-pools-bot' },
          body: JSON.stringify({ event_type: `bot-${kind}`, client_payload: { title, body: body.slice(0, 60000), key: publicKey } }),
        });
    } catch (e) { this.state['f:' + key] = Date.now(); this.save(); throw e; }
    if (!r.ok) {
      this.state['f:' + key] = Date.now(); this.save();
      this.log(`email failed (${this.route}): HTTP ${r.status}` + (r.status === 401 && this.route === 'email worker' ? ' - the alerts secret in config.json does not match the worker: run workers/alerts/setup-alerts.mjs again, then restart the bot' : ''));
      return false;
    }
    this.state['k:' + key] = Date.now(); delete this.state['f:' + key]; this.save();
    if (!quiet) this.log(`email queued: ${title}`);
    return true;
  }

  // true once per day when the local time in `tz` reaches `hour`
  dailyDue(hour = 8, tz = 'America/New_York', now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map(p => [p.type, p.value]));
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    if (+parts.hour < hour || this.state.dailyDay === day) return null;
    this.state.dailyDay = day; this.save();
    return day;
  }
}

Notifier.RETRY_MS = 15 * 60e3;

// Summarise ledger entries from the last 24 hours
function dailyReport(ledgerFile, summary, extra = {}) {
  const since = Date.now() - 864e5;
  let rows = [];
  try { rows = fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => new Date(r.t).getTime() >= since); } catch (e) {}
  const sum = (kind, f) => rows.filter(r => r.kind === kind).reduce((a, r) => a + (+r[f] || 0), 0);
  const n = kind => rows.filter(r => r.kind === kind).length;
  const fmt = x => (+x).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const buys = n('vhp-buy'), koinIn = sum('vhp-buy', 'koinIn'), vhpOut = sum('vhp-buy', 'vhpOut');
  // KOIN loops only: UP loops make UP, which must not be added to KOIN
  const koinLoops = rows.filter(r => r.kind === 'loop' && (!Array.isArray(r.path) || r.path[0] === 'koin'));
  const loops = koinLoops.length, loopProfit = koinLoops.reduce((a, r) => a + (+r.profit || 0), 0);
  const lines = [
    `**Last 24 hours** (${extra.mode || 'paper'} mode)`,
    '',
    '| | |', '|---|---|',
    `| VHP buys | ${buys} |`,
    `| KOIN spent on VHP | ${fmt(koinIn)} |`,
    `| VHP bought | ${fmt(vhpOut)} (**+${fmt(vhpOut - koinIn)}** vs burning) |`,
    `| VHP sent to producer | ${fmt(vhpOut)} |`,
    `| KOIN loops | ${loops} (**+${fmt(loopProfit)}** KOIN) |`,
    ...Object.entries(rows.filter(r => r.kind === 'loop' && Array.isArray(r.path) && r.path[0] !== 'koin').reduce((m, r) => { const k = r.path[0]; m[k] = m[k] || { n: 0, p: 0 }; m[k].n++; m[k].p += +r.profit || 0; return m; }, {}))
      .map(([k, v]) => `| ${k === '17t977jJZ7DYKPQsjqtStbpvmde1DditXW' ? 'UP' : k.slice(0, 8) + '…'} loops | ${v.n} (+${fmt(v.p)} in that token) |`),
    `| Net KOIN (loops − VHP buys) | ${fmt(loopProfit - koinIn)} |`,
    `| Mana used by trades | ${fmt(rows.reduce((a, r) => a + (+r.manaUsed || 0), 0))} KOIN (refills by itself) |`,
    `| Top-ups needed | ${n('paper-refill') + n('topup-needed')} |`,
    `| Skipped (sources disagreed) | ${n('verify-fail')} |`,
  ];
  if (extra.balances) lines.push('', `Bot now holds **${fmt(extra.balances.koin)} KOIN** and ${fmt(extra.balances.vhp)} VHP.`);
  if (extra.ownerFees && extra.ownerFees.length) lines.push('', 'Unclaimed owner fees in your pools: ' + extra.ownerFees.map(f => `${f.pair}: ${f.text}`).join(', '));
  lines.push('', `Since start: ${summary.buys} buys, +${fmt(summary.extraVhpVsBurn)} VHP vs burning, ${summary.loops} loops, +${fmt(summary.loopProfitKoin)} KOIN, ${summary.errors} errors.`);
  return lines.join('\n');
}

// #7 Loss-free proof: every trade of a month with its transaction link, and the totals.
// Writes data/reports/YYYY-MM.csv and returns a markdown summary for the email.
function monthlyReport(ledgerFile, outDir, month /* 'YYYY-MM' */, explorer = 'https://koinosscan.com/tx/') {
  let rows = [];
  try { rows = fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => String(r.t).startsWith(month)); } catch (e) {}
  const trades = rows.filter(r => ['vhp-buy', 'loop', 'vhp-sweep', 'fee-claim', 'compound'].includes(r.kind));
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['time,kind,koin_in,out,gain,gain_unit,tx_link'].concat(trades.map(r => {
    const gain = r.kind === 'vhp-buy' ? r.extraVhp : r.kind === 'loop' ? r.profit : '';
    const unit = r.kind === 'vhp-buy' ? 'VHP vs burning' : r.kind === 'loop' ? (!r.path || r.path[0] === 'koin' ? 'KOIN' : r.path[0] === 'vhp' ? 'VHP' : r.path[0] === '17t977jJZ7DYKPQsjqtStbpvmde1DditXW' ? 'UP' : r.path[0]) : '';
    const out = r.kind === 'vhp-buy' ? r.vhpOut : r.kind === 'loop' ? r.amountOut : r.kind === 'vhp-sweep' ? r.vhp : '';
    return [r.t, r.kind, r.koinIn ?? r.amountIn ?? '', out, gain, unit, r.tx ? explorer + r.tx : ''].map(q).join(',');
  })).join('\n') + '\n';
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${month}.csv`);
  fs.writeFileSync(file, csv);
  const sum = (k, f) => trades.filter(r => r.kind === k).reduce((a, r) => a + (+r[f] || 0), 0);
  const losing = trades.filter(r => (r.kind === 'vhp-buy' && r.extraVhp < 0) || (r.kind === 'loop' && r.profit < 0)).length;
  const fmt = x => (+x).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const md = [
    `**${month} proof report**`, '',
    '| | |', '|---|---|',
    `| VHP buys | ${trades.filter(r => r.kind === 'vhp-buy').length} (+${fmt(sum('vhp-buy', 'extraVhp'))} VHP vs burning) |`,
    `| KOIN loops | ${trades.filter(r => r.kind === 'loop' && (!Array.isArray(r.path) || r.path[0] === 'koin')).length} (+${fmt(trades.filter(r => r.kind === 'loop' && (!Array.isArray(r.path) || r.path[0] === 'koin')).reduce((a, r) => a + (+r.profit || 0), 0))} KOIN) |`,
    `| VHP sent to producer | ${fmt(sum('vhp-buy', 'vhpOut'))} |`,
    `| Fee claims | ${trades.filter(r => r.kind === 'fee-claim').length} (~$${fmt(sum('fee-claim', 'usd'))}) |`,
    `| Trades that lost | **${losing}** |`,
    '', `Every trade with its transaction link is in \`bot/data/reports/${month}.csv\` on your PC.`,
  ].join('\n');
  return { file, md, trades: trades.length, losing };
}

module.exports = { Notifier, dailyReport, monthlyReport };
