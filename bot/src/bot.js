// A Few Pools trading bot.
// - Buys VHP in the KoinDX pool when it beats burning by >= minEdgePct, at the size that gives the most extra VHP,
//   always keeping reserveKoin in the wallet, then sends all VHP to the producer address.
// - Runs loss-proof loop trades (one transaction, minimum return >= amount in).
// - "paper" mode reads the real chain and records what it would do, without signing anything.
const fs = require('fs');
const path = require('path');
const { makeChain, loadSigner, ADDR, LoopCore, isOwn, ownParts, TRANSPORT, netTransfer } = require('./chain');
const { Serializer, utils } = require('koilib');
// Step 2: loops may also start from these (profit stays in that token, building balances for liquidity adds).
// vUSDT and vUSDC count 1:1 as one token for closing a loop (both 8 decimals), only while their KoinDX prices stay
// inside loops.pegBandPct (pegEquiv).
const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
// Code scan (Carl, 2026-12-04: "use all the Koincity tokens in the loops ... any new token should also get a code
// scan before being brought into our loops"). A token on no list may join the loops only if its code is byte-for-byte
// one we checked: KNOWN_CODE holds the sha256 of the KoinCity token template that UP (official), RLE and 17
// KoinDX-listed tokens run (the site's js/token-safety.js holds the same hash). RLE's code was read on chain 2026-12-04: exactly this hash. Each such token's code is read before it first
// joins (and again every CODE_RECHECK_MS at scans), and read again right before every loop trade that uses it:
// unreadable or changed code means it is left out (fail closed). loops.codeTokens: false turns this off.
const RLE = '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ';
// Launched pairs (Carl, 2026-12-06): tokens made with the Koinos Tools launch template may join loops through the same
// code scan, but only locked, zero-tax ones (src/launch-rules.js botOk); tokens Carl verified count as known.
const LAUNCH = require('./launch-rules');
// W6: the mana payer and the swapper of the only other loop bot on Koinos (seen on chain 12-08 and 12-13)
const OTHER_LOOP_BOT = ['162GhJwsciDiKsgwzj2t6VoFHt3RMzGKdG', '1N55NkbDiovpuZobzVa7ww6CtaWSjfdM8T'];
const { GapBook } = require('./gaps');
const Fair = require('./fairprice');
// the live pool and Baskets contracts (js/pools-config.js CFG.contract and CFG.baskets; a test checks they match).
// Used only by the read-only upgrade watch when config.json has no pool address (AB-047)
const LIVE_POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', LIVE_BASKETS = '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch';
// AB-067: the live Roadmap votes contract (upgradable) and the liquidity lock (sealed) are watched too
const LIVE_VOTES = '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24', LIVE_SHARELOCK = '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U';
// AB-171: the upgradeable escrow (afp-escrow/1). Empty until it is deployed: the PR that lists and pins it sets this,
// and from then on its code, flags and owner, guardian, pause, settings and upgrade events are emailed.
const LIVE_ESCROW = '';
const KNOWN_CODE = Object.freeze(['ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc']);
const CODE_RECHECK_MS = 30 * 60e3, CODE_SCAN_MAX = 120;
// Code pins (Carl 2026-12-15: his biggest fear is a loop token that turns malicious). Every token a loop passes
// through has its contract code fingerprint recorded the first time the bot trades it (data/code-pins.json) and read
// again before every trade; a changed fingerprint stops trading through that token and sends an alert. Nothing in
// our pools is paused. New tokens trade small at first: loops through a token on trial are capped at
// loops.trialMaxKoin (KOIN value) until loops.trialLoops loops through it have landed.
// B-05: fees in these are never sold, whatever config.json says (Carl 2026-12-18; with UP, vETH, vUSDT, vUSDC in aggKeep)
const ALWAYS_KEEP = ['1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']; // DRUGS, KOINDX, MK
const TRIAL_FIRST = new Set(['1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']); // DRUGS, KOINDX, MK
const PIN_BASELINE_MS = 24 * 3600e3; // tokens first traded in the first day of pins were already being traded: not on trial
const PIN_BLOCK_MS = 10 * 60e3, PIN_UNREAD_MS = 60e3;
// AB-068: with the Bot Guard OFF, a live loop may only pass through the tokens in GUARD_OFF_CODE, and only while each runs
// exactly that code (read on chain again right before signing). The list lives in code-check.js (withdraw/rescue use it too).
const { SYSTEM_TOKENS, GUARD_OFF_CODE, ROUTER_CODE, PAIR_CODE, POOL_BUILDS } = require('./code-check');
// AB-070: the bot adds its fees/earned KOIN to a pool only while the pool's price is within this % of its own
// time-weighted average since the previous check
const REINVEST_PRICE_BAND_PCT = 3;
// AB-204: a fee token's own price history (aggRef): over this many minutes at least, one reading per 15 minutes, a day of
// them (96), and never more than 10% under the oldest ones
const AGG_REF = Object.freeze({ minutes: 240, apartMs: 15 * 60e3, keep: 96, dayFall: 0.9 });
// DRUGS, KOINDX and MK are loop start tokens since 2026-12-15 (Carl); named here so the log never shows their address
// (DRUGS and MK are KoinCity tokens, not on the KoinDX token list the bot learns names from)
const SYMS = { [VETH]: 'vETH', [VUSDT]: 'vUSDT', [VUSDC]: 'vUSDC', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP', [RLE]: 'RLE', koin: 'KOIN', vhp: 'VHP',
  '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG': 'DRUGS', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': 'KOINDX', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca': 'MK' };
// names learned from the KoinDX token list / pairs API (only plain short symbols are kept: they go into the log)
const LEARNED = new Map();
// a different token calling itself KOIN, VHP, vUSDC... is refused, so a log line never passes it off as the real one
const BUILTIN = new Set(Object.values(SYMS).map(x => x.toLowerCase()));
const learnSym = (id, sym) => { if (id && typeof sym === 'string' && /^[A-Za-z0-9.$_-]{1,12}$/.test(sym) && !SYMS[id] && !BUILTIN.has(sym.toLowerCase())) LEARNED.set(id, sym); };
const symOf = t => SYMS[t] || LEARNED.get(t) || String(t).slice(0, 6) + '…';
// log amounts: 4 decimals, or 8 when small, so a tiny loop profit never shows as +0.0000
const amt = v => (v !== 0 && Math.abs(v) < 0.01 ? v.toFixed(8) : v.toFixed(4));
const LOOP_TX_MANA_KOIN = 20; // mana ceiling (rc_limit) for one loop or buy; measured use is 4-9
const BIG_TX_MANA = 5000000000n; // 50 KOIN ceiling for fee claims / conversions / liquidity adds (loops and buys use 20)
const MANA_SHORT = /insufficient pending account resources/i;
// the chain's answer when our pool contract is paused (contracts/pool/assembly/Pool.ts _notPaused)
const POOL_PAUSED = /paused: swaps and deposits are stopped/;
const { Notifier, dailyReport, monthlyReport, loopProfitOf } = require('./notify');
const SIZE_MEMO = new Map(), SIZE_MEMO_MAX = 5000; // Bot.bestSize: answers kept per loop and pool state (a block pass sizes ~500 loops; 5000 keys is a few MB)
const { WorkerPause, pauseUrlFrom } = require('./guard');

const E8 = 100000000n;
const toK = raw => Number(raw) / 1e8;
const fromK = x => BigInt(Math.floor(x * 1e8));
const nowIso = () => new Date().toISOString();

// Carl 2026-12-05: make the bot window easier to read. Each window line starts with a plain local time
// ("Sat, Dec 5, 12:29 AM") and every loop or VHP buy gets its own tag: green LOOP, purple VHP BUY.
// Only the window changes; data/bot.log keeps the exact UTC time for reports and troubleshooting.
// Carl picked mockup A: one line per trade, a coloured tag, then the route, the amounts and the gain.
const C = { loop: '\x1b[30;102m', vhp: '\x1b[97;45m', gain: '\x1b[92m', vgain: '\x1b[95m', dim: '\x1b[90m', off: '\x1b[0m' };
// LOOP KOIN>vUSDT>KOIN [koindx+afp]: 10.0000 -> 10.0100 (+0.0100 KOIN){ tx }
const LOOP_RE = /^LOOP (\S+) (\[[^\]]*\]): (\S+) -> (\S+) \(\+(.+?)\)( \{.*\})?$/;
// BUY VHP: 42.8754 KOIN -> 44.0123 VHP (+1.1369 vs burning, edge 2.65%){ tx }
const VHP_RE = /^BUY VHP: (\S+) KOIN -> (\S+) VHP \(\+(\S+) vs burning(?:, ([^)]*))?\)( \{.*\})?$/;
// quiet lines (nothing traded) are grey, so trades stand out
const QUIET_RE = /^(watching: |SENT |\(paper\) would send |summary )/;
function localTime(now = new Date(), tz) {
  const o = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  try { return new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz || undefined }).format(now); }
  catch (e) { return new Intl.DateTimeFormat('en-US', o).format(now); }
}
function consoleLine(msg, { live = false, tz, color = false, now = new Date() } = {}) {
  const paint = (code, s) => (color ? code + s + C.off : s);
  const head = `${localTime(now, tz)}  ${live ? 'LIVE ' : 'PAPER'}  `;
  const text = String(msg);
  let m = text.match(LOOP_RE);
  if (m) {
    const route = m[1].split('>').join(' > ');
    // the venues and the tx id stay on the line, in grey at the end (nothing is lost; bot.log has the full line too)
    return head + (color ? `${C.loop} LOOP ${C.off}` : '[LOOP]') + ` ${route}   ${m[3]} -> ${m[4]}   ${paint(C.gain, '+' + m[5])}   ${paint(C.dim, m[2] + (m[6] || ''))}`;
  }
  m = text.match(VHP_RE);
  if (m) return head + (color ? `${C.vhp} VHP BUY ${C.off}` : '[VHP BUY]') + ` ${m[1]} KOIN -> ${m[2]} VHP   ${paint(C.vgain, `+${m[3]} VHP vs burning`)}${m[4] || m[5] ? '   ' + paint(C.dim, [m[4], (m[5] || '').trim()].filter(Boolean).join(' ')) : ''}`;
  return QUIET_RE.test(text) ? paint(C.dim, head + text) : head + text;
}
// colours only in a real window (not when the output goes to a file), and never with NO_COLOR set
const useColor = () => !!(process.stdout && process.stdout.isTTY) && !process.env.NO_COLOR;

class Bot {
  constructor(cfg, opts = {}) {
    this.cfg = cfg;
    this.chain = opts.chain || makeChain(cfg.rpc, cfg.verifyRpc || [], { spreadUrls: Bot.spreadUrls(cfg) });
    this.live = cfg.mode === 'live';
    this.dataDir = opts.dataDir || path.join(__dirname, '..', 'data');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.signer = this.live ? (opts.signer || loadSigner(opts.wif || readKey(cfg))) : null;
    this.address = this.live ? this.signer.getAddress() : 'PAPER';
    this.paper = { koin: fromK(cfg.paper.startKoin), vhp: 0n, sentVhp: 0n, tokens: Object.fromEntries(Object.entries(cfg.paper.startTokens || {}).map(([t, v]) => [t, fromK(v)])) };
    this.shadow = new Map(); // paper mode: pool -> {realA, realB, simA, simB}
    this.lastHeight = 0;
    this.lastLoopScan = 0;
    this.busy = false;
    this.lowWarned = 0;
    this.notifier = opts.notifier || new Notifier(cfg, (m) => this.log(m), this.dataDir);
    this.stopFile = opts.stopFile || path.join(__dirname, '..', 'STOP');
    // Peg protector switch: ON by default (AB-069, the owner rule "1:1 unless >10% apart, checked on chain before signing").
    // OFF only while data/PEG-PROTECTOR-OFF exists (peg-protector-off.bat makes it, peg-protector-on.bat removes it;
    // read at every check, so no restart). Kept in data/, which updates never touch. (Before AB-069 the switch was a
    // PEG-PROTECTOR-ON file and OFF was the default; that old file no longer matters.)
    this.pegProtectorOffFile = opts.pegProtectorOffFile || path.join(this.dataDir, 'PEG-PROTECTOR-OFF');
    this.remotePause = opts.remotePause || (cfg.remotePause === false ? null : new WorkerPause(pauseUrlFrom((cfg.alerts || {}).url), (cfg.pause || {}).publicKey, 180e3, { stateFile: path.join(this.dataDir, 'remote-pause-seen.json'), runningMaxMs: Bot.runningDays(cfg) * 24 * 3600e3 }));
    this.stats = { buys: 0, koinSpent: 0n, vhpGot: 0n, loops: 0, loopProfit: 0n, skipped: 0, skipWhy: {}, errors: 0, startedAt: nowIso() };
    if (!this.live) this.loadPaperState();
  }

  log(msg, extra) {
    const tail = extra ? ' ' + JSON.stringify(extra) : '';
    const line = `[${nowIso()}] ${this.live ? 'LIVE ' : 'PAPER'} ${msg}${tail}`;
    // the window gets an easy-to-read local time and a coloured LOOP / VHP BUY tag; bot.log keeps the exact UTC line
    console.log(consoleLine(msg + tail, { live: this.live, tz: this.cfg.timeZone, color: useColor() }));
    fs.appendFileSync(path.join(this.dataDir, 'bot.log'), line + '\n');
  }
  // same message at most once per `everyMs` (keeps the log readable when nothing changes)
  logEvery(key, everyMs, msg, extra) {
    this.quiet = this.quiet || new Map();
    const last = this.quiet.get(key) || 0;
    if (Date.now() - last < everyMs) return;
    this.quiet.set(key, Date.now());
    this.log(msg, extra);
  }
  record(entry) {
    fs.appendFileSync(path.join(this.dataDir, 'ledger.jsonl'), JSON.stringify({ t: nowIso(), mode: this.cfg.mode, ...entry }, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) + '\n');
  }

  // ---- reserves, with paper-mode shadowing so a pretend trade "moves" the pool until a real trade does ----
  async reserves(pair) {
    return this.shadowOf(pair, await this.chain.reserves(pair));
  }
  // paper mode: the pool as it would be after our pretend trades
  shadowOf(pair, real) {
    const s = this.shadow.get(pair);
    if (!s) return real;
    if (s.realA === real.a && s.realB === real.b) return { a: s.simA, b: s.simB };
    // Someone else traded the real pool. Our pretend trade would still be in it, so apply their
    // change on top of our shadow instead of forgetting it (otherwise paper re-buys the same edge).
    const a = s.simA + (real.a - s.realA), b = s.simB + (real.b - s.realB);
    const next = { realA: real.a, realB: real.b, simA: a > 1n ? a : 1n, simB: b > 1n ? b : 1n };
    this.shadow.set(pair, next);
    return { a: next.simA, b: next.simB };
  }
  shadowTrade(pair, realBefore, simAfter) {
    if (this.live) return;
    this.shadow.set(pair, { realA: realBefore.a, realB: realBefore.b, simA: simAfter.a, simB: simAfter.b });
  }

  // ---- wallet ----
  async wallet() {
    if (!this.live) return { koin: this.paper.koin, vhp: this.paper.vhp, mana: this.paper.koin };
    const [koin, vhp, mana] = await Promise.all([
      this.chain.balance('koin', this.address), this.chain.balance('vhp', this.address), this.chain.mana(this.address),
    ]);
    return { koin, vhp, mana };
  }
  // KOIN the bot may spend now: keep the reserve, and KOIN can only move with its mana (minus ~2 KOIN for the tx itself)
  spendable(w) {
    const reserve = fromK(this.cfg.reserveKoin);
    const byBalance = w.koin - reserve;
    // keep enough mana for the next transactions after this one: the VHP transfer and at least one loop's fee
    // (a VHP buy that used it all left the bot at ~1 mana, so even UP loops, which move no KOIN, had to wait hours)
    // (+10: this transaction's own fee, ~4-5, and the follow-up VHP send, so a loop's 20 still fits afterwards)
    const byMana = w.mana - fromK(this.cfg.manaReserveKoin ?? 5) - fromK(LOOP_TX_MANA_KOIN + 10);
    const s = byBalance < byMana ? byBalance : byMana;
    return s > 0n ? s : 0n;
  }

  // Mana held back for VHP buys (cfg.vhpManaReserveKoin). Loops, fee claims and reinvesting only use mana
  // above it; VHP buys can use all of it. Mana refills by itself (~1/5 of the bot's KOIN per day).
  // Only as much as a VHP buy could actually spend: with no KOIN above the reserve there is nothing to keep mana for
  vhpManaReserve(w) {
    const r = fromK(this.cfg.vhpManaReserveKoin ?? 0);
    if (!w) return r;
    // a VHP buy can only spend KOIN above the reserve AND what it leaves for loops (bankroll, float while loops
    // pay, loopManaKoin): the same vhpKeep() vhpPlan uses, at the last VHP gap seen (none yet: a small gap)
    const canBuy = w.koin - fromK(this.cfg.reserveKoin) - this.vhpKeep(this.lastEdge ?? 0);
    return canBuy <= 0n ? 0n : canBuy < r ? canBuy : r;
  }
  // what a loop may spend: like spendable(), but never dipping into the VHP reserve
  loopSpendable(w) {
    const s = this.spendable(w);
    const room = w.mana - this.vhpManaReserve(w) - fromK(this.cfg.manaReserveKoin ?? 5) - fromK(LOOP_TX_MANA_KOIN); // 20 = one loop's own mana ceiling (rc_limit)
    const cap = room < s ? room : s;
    return cap > 0n ? cap : 0n;
  }
  // true when mana is down at the VHP reserve: loops and fee work wait for it to refill
  manaHeld(w, what) {
    const r = this.vhpManaReserve(w);
    if (r <= 0n || w.mana - r > fromK(15)) { this.manaPaused = false; return false; }
    if (!this.manaPaused) this.log(`${what} paused: mana ${toK(w.mana).toFixed(0)} is at the ${toK(r).toFixed(0)} kept for VHP buys. It refills by itself (about ${(toK(w.koin) / 5 / 24).toFixed(0)}/hour); loops resume above ${(toK(r) + 15).toFixed(0)}.`);
    this.manaPaused = true;
    return true;
  }

  // Cross-check the pools we are about to trade against the other nodes. A bad read can never lose money
  // (every trade carries an on-chain minimum return), but this stops us even trying on a wrong price.
  async verified(pairs, reals, what) {
    const v = await this.chain.verify(pairs, reals, this.cfg.verifyNeed || 1);
    if (v.ok) return true;
    this.skip('nodesDisagree');
    this.record({ kind: 'verify-fail', what, sources: v.sources, bad: v.bad });
    this.logEvery('verify:' + what, 300e3, `SKIP ${what}: nodes disagree on pool reserves (${v.bad.length} mismatches, ${v.sources} sources)`);
    return false;
  }

  // count one skip, by reason, so the summary says WHY (skipped is the total, kept for old readers):
  //  vhpNoKoin  VHP is under burn but the bot has no KOIN free above the reserve and the loop bankroll/float
  //  vhpNoMana  VHP is under burn and there is KOIN, but not the mana to move it (mana refills by itself)
  //  nodesDisagree  the nodes gave different pool reserves, so the trade was not tried
  skip(why) {
    this.stats.skipped++;
    const w = this.stats.skipWhy || (this.stats.skipWhy = {});
    w[why] = (w[why] || 0) + 1;
  }

  // Permission for `spender` (KoinDX router or our pool) to move exactly `value` of `token` to `to` in this transaction.
  // With the Bot Guard on: a one-time guard allowance (nothing else can move the bot's tokens).
  // Without it: an exact-amount approve on the token.
  async spendOp(token, spender, to, value) {
    // KOIN asks the bot's Bot Guard, which takes a one-shot allowance. Other tokens (vUSDC, vETH, vUSDT...)
    // check their own approve list first and refuse a contract caller otherwise ("from has not authorized
    // transfer"), so for them it's an exact-amount approve to the one contract, inside the same transaction:
    // the swap uses all of it, and if anything fails the approve is undone with the rest.
    const isKoin = token === 'koin' || token === ADDR.KOIN;
    if (this.guardOn && isKoin) return this.chain.guardAllowanceOp(this.address, token, spender, to, value);
    return this.chain.approveOp(token, this.address, value, spender);
  }

  // how much of `token` is worth `koinAmount` KOIN (KoinDX prices); used so a UP loop needs the same real profit as a KOIN loop
  async inToken(token, koinAmount) {
    try {
      const book = await this.prices();
      const pk = book.get(ADDR.KOIN), pt = book.get(token);
      if (!pk || !pt) return koinAmount * 1000000n; // unknown price: effectively never
      return BigInt(Math.ceil(Number(koinAmount) * pk / pt));
    } catch (e) { return koinAmount * 1000000n; }
  }

  async tokenBalance(token) {
    if (!this.live) return (this.paper.tokens || {})[token] || 0n;
    return this.chain.balance(token, this.address);
  }

  unlistedAllowed() {
    return !!(this.cfg.loops.includeUnlisted && (!this.live || this.guardOn));
  }

  // AB-106: how many days a signed "running" decision lasts: config.json "pause": { "runningDays" }, 1 to 30, default 7
  static runningDays(cfg) {
    const d = Number(((cfg || {}).pause || {}).runningDays);
    return Number.isFinite(d) && d > 0 ? Math.max(1, Math.min(30, d)) : 7;
  }
  // ONE pause check for everything the bot signs: the STOP file, "paused": true in config, or the remote pause.
  async isPaused() {
    if (this.stopped()) return true;
    if (this.remotePause && await this.remotePause.check()) {
      this.logEvery('remote-pause:' + this.remotePause.reason, 600e3, `PAUSED remotely: ${this.remotePause.reason}. ${typeof this.remotePause.resumeHint === 'function' ? this.remotePause.resumeHint() : 'To resume, run remote-pause-off.bat in the bot folder.'}`);
      return true;
    }
    const until = this.remotePause && typeof this.remotePause.expiresSoon === 'function' ? this.remotePause.expiresSoon() : 0;
    if (until) { // AB-106: warn a day ahead, so the bot doesn't pause by surprise when the "running" decision runs out
      this.logEvery('remote-pause-expiring', 6 * 3600e3, `Remote pause: your signed "running" decision runs out at ${new Date(until).toISOString()}; the bot then pauses. Run remote-pause-off.bat in the bot folder to renew it.`);
      if (this.live && this.notifier) this.notifier.send('alert', 'pause-expiring', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 12 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
    }
    return false;
  }
  // every transaction the bot signs goes through here, so a pause stops all of them (checked again at send time)
  // W9a (TASKS.md): when the node does not answer a send in time, the transaction may still have gone into a block.
  // Look it up by its id for a few blocks: in a block = it went through (booked as usual, once); reverted = refused
  // as usual; not found yet = the error goes up as before and the id is watched for 10 more minutes (settlePending), so
  // a late landing is still booked, by onLate (the caller's own booking) or as a 'late-landed' ledger row.
  async sign(ops, rcLimit, onLate, opts) {
    if (await this.isPaused()) throw new Error('paused: nothing was signed');
    // A transaction's id is a hash of its contents (no time in it): the same loop re-sent next block with the same nonce
    // can have the id of an earlier send that timed out. Once one send with that id went through, the watch for it ends,
    // so it is booked once, never again by the late check.
    const done = tx => { if (this.unsettled && tx && tx.id) this.unsettled.delete(tx.id); return tx; };
    try { return done(await (opts ? this.chain.send(this.signer, ops, rcLimit, opts) : rcLimit === undefined ? this.chain.send(this.signer, ops) : this.chain.send(this.signer, ops, rcLimit))); }
    catch (e) {
      if (!e || !e.maybeSent || !e.txId) throw e;
      // looked up for about a block or three, never longer than settleBudgetMs (the node that just timed out may be hung)
      const got = await this.settleSent(e.txId, TRANSPORT.test(String(e.message)) ? (this.cfg.settleTries ?? 4) : 1, this.settleBudgetMs ?? 10e3);
      if (got && got.state === 'ok') {
        this.log(`the node was slow to answer, but transaction ${e.txId} went through: booked once`);
        this.record({ kind: 'send-late-ok', tx: e.txId });
        return done({ id: e.txId, receipt: got.receipt, late: true });
      }
      if (got && got.state === 'reverted') { this.record({ kind: 'send-late-reverted', tx: e.txId }); throw new Error('transaction reverted (min-return not met); nothing traded'); }
      (this.unsettled = this.unsettled || new Map()).set(e.txId, { at: Date.now(), onLate });
      this.record({ kind: 'send-unknown', tx: e.txId });
      throw e;
    }
  }
  // one transaction's fate, read from the bot's own node: { state: 'ok', receipt } | { state: 'reverted' } | null (not
  // in a block yet, or the node could not say). Tries `tries` times, one block apart.
  // budgetMs caps the whole lookup (a hung node answers nothing; the next block's check tries again)
  async settleSent(id, tries = 1, budgetMs = 5e3) {
    let timer;
    const out = new Promise(r => { timer = setTimeout(() => r(null), budgetMs); if (timer.unref) timer.unref(); });
    const look = (async () => {
      for (let i = 0; i < tries; i++) {
        if (i) await new Promise(r => setTimeout(r, this.settleWaitMs ?? 3000));
        let r = null;
        try { r = typeof this.chain.confirmedTx === 'function' ? await this.chain.confirmedTx(id, { final: false }) : null; } catch (e) { r = null; }
        if (r && r.state === 'ok') {
          const rc = (r.trx && r.trx.receipt) || {};
          return rc.reverted ? { state: 'reverted' } : { state: 'ok', receipt: rc };
        }
      }
      return null;
    })();
    try { return await Promise.race([look, out]); } finally { clearTimeout(timer); }
  }
  // every block: sends that timed out and were not found yet. Found = booked now (once); still missing after
  // 10 minutes = it never went in (logged and dropped, nothing to book).
  async settlePending() {
    if (!this.unsettled || !this.unsettled.size) return;
    // at most 3 a pass, one shared time budget: a hung node never stalls the block check for long
    const until = Date.now() + (this.settleBudgetMs ?? 10e3);
    for (const [id, u] of [...this.unsettled].slice(0, 3)) {
      const left = until - Date.now();
      if (left <= 0) break;
      const got = await this.settleSent(id, 1, left);
      if (got && got.state === 'ok') {
        this.unsettled.delete(id);
        this.log(`transaction ${id} (its send timed out) went through after all: booked once`);
        if (u.onLate) { try { await u.onLate({ id, receipt: got.receipt, late: true }); } catch (e) { this.log('booking a late transaction failed: ' + (e && e.message ? e.message : e)); } }
        else this.record({ kind: 'late-landed', tx: id });
      } else if (got && got.state === 'reverted') {
        this.unsettled.delete(id);
        this.record({ kind: 'send-late-reverted', tx: id });
      } else if (Date.now() - u.at > (this.cfg.settleForgetMs ?? 600e3)) {
        this.unsettled.delete(id);
        this.log(`transaction ${id} (its send timed out) never went into a block: nothing was traded`);
        this.record({ kind: 'send-lost', tx: id });
      } else { this.unsettled.delete(id); this.unsettled.set(id, u); } // still missing: to the back, so every id gets its turn
    }
  }

  stopped() {
    if (this.cfg.paused || fs.existsSync(this.stopFile)) {
      this.logEvery('stopped', 600e3, `STOPPED: ${this.cfg.paused ? '"paused": true in config' : 'STOP file present'} - not trading. Delete the STOP file (or run resume-bot.bat) to resume.`);
      return true;
    }
    return false;
  }

  // a failed read throws (state kept); once the Guard's state is known, a change is believed only after two answers
  // in a row, so one odd node answer never switches it. Not known yet (the read at start failed): the first answer is
  // taken, exactly as a read at start would be (2026-12-21)
  async guardRecheck() {
    // AB-093: read from the first rpc node only (chain.js), and a change either way is believed only after two answers
    // in a row: a wrong "on" would let loops through unlisted tokens
    this.guardReadAt = Date.now();
    const g = await this.chain.guardActive(this.address, { strict: true }) === true;
    // never read before (the read at start failed): the first answer is taken, as a read at start would be
    if (this.guardKnown === false) {
      this.guardKnown = true; this.guardOffSeen = 0;
      if (g !== this.guardOn) { this.guardOn = g; this.cycles = null; }
      this.log(g ? 'Bot Guard is ON (read now): only the exact amounts the bot approves per trade can leave this address.'
        : 'Bot Guard is OFF (read now): trading listed tokens only. Run install-guard.bat to turn it on.');
      return;
    }
    if (g === this.guardOn) { this.guardOffSeen = 0; return; }
    if ((this.guardOffSeen = (this.guardOffSeen || 0) + 1) < 2) return;
    this.guardOffSeen = 0;
    this.log(g ? 'Bot Guard is now ON: listed tokens can be looped again.' : 'Bot Guard is now OFF: loops, fee claims and adds only use pinned tokens until it is back on.');
    this.guardOn = g; this.cycles = null;
  }
  // AB-068: may a live loop pass through this token while the Bot Guard is off? Only KOIN and the pinned core tokens.
  guardOffToken(id) { return SYSTEM_TOKENS.has(id) || Object.prototype.hasOwnProperty.call(GUARD_OFF_CODE, id); }
  // the same rule for a pool the bot claims fees from or adds liquidity to (the pool runs both tokens' transfer code
  // inside the bot's signed transaction): Guard on, or both tokens pinned and running their pinned code now
  async guardOffPoolOk(p) {
    if (!this.live || this.guardOn) return true;
    for (const t of [p.tokenA, p.tokenB]) if (!this.guardOffToken(t) || !(await this.guardOffCodeNow(t))) {
      this.logEvery('guard-off-pool:' + p.tokenA + '/' + p.tokenB, 3600e3, `${symOf(p.tokenA)}/${symOf(p.tokenB)} pool: fees are not claimed or added while the Bot Guard is off (${symOf(t)} is not a pinned token, or its code changed or could not be read just now)`);
      return false;
    }
    return true;
  }
  // ...and does it run exactly its pinned code, read on chain right now? Any error: no.
  async guardOffCodeNow(id) {
    if (SYSTEM_TOKENS.has(id)) return true;
    if (!Object.prototype.hasOwnProperty.call(GUARD_OFF_CODE, id) || !this.chain || typeof this.chain.codeHash !== 'function') return false;
    try { return (await this.chain.codeHash(id)) === GUARD_OFF_CODE[id]; } catch (e) { return false; }
  }
  pinsLoad() {
    if (this.pins) return this.pins;
    const file = path.join(this.dataDir, 'code-pins.json');
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      // only "no file yet" starts fresh. Anything else (the file is locked by a backup or virus scan...) must never
      // write over the pins: no pins this pass (loops wait, nothing is saved) and the file is read again next pass
      if (!e || e.code !== 'ENOENT') {
        this.logEvery('pins-read', 600e3, `code pins: data/code-pins.json could not be read just now (${String(e && (e.code || e.message) || e)}); loops wait and it is read again`);
        return null;
      }
    }
    if (raw != null) {
      try { const j = JSON.parse(raw); if (j && j.tokens && typeof j.tokens === 'object' && Number.isFinite(j.since)) this.pins = j; } catch (e) { /* below */ }
      if (!this.pins) {
        // a damaged pins file is kept (code-pins.json.bad) and every contract starts again as NEW: re-pinned at the code
        // it runs now, and every token trades small until it has traded cleanly again (never silently trusted)
        try { fs.renameSync(file, file + '.bad'); } catch (e) { /* keep going */ }
        this.pins = { since: 0, tokens: {}, damagedAt: new Date().toISOString() };
        this.log('code pins: data/code-pins.json could not be read (kept as code-pins.json.bad); every token is pinned again and trades small until it has traded cleanly');
        if (this.live && this.notifier) this.notifier.send('alert', 'token-code', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
        this.pinsSave();
      }
    }
    if (!this.pins) { this.pins = { since: Date.now(), tokens: {} }; this.pinsSave(); }
    return this.pins;
  }
  // written to a temp file, then renamed over the old one: a crash mid-write never leaves a half file
  pinsSave() {
    const file = path.join(this.dataDir, 'code-pins.json');
    try { fs.writeFileSync(file + '.tmp', JSON.stringify(this.pins, null, 1)); fs.renameSync(file + '.tmp', file); }
    catch (e) { this.logEvery('pins-save', 3600e3, `code pins could not be saved (${String(e && e.message || e).slice(0, 120)})`); }
  }
  // OFF by default (Carl 2026-12-15 chose full size from the first loop); loops.trialLoops > 0 turns trials on
  trialLoops() { const n = Number(this.cfg.loops.trialLoops ?? 0); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
  pinTokens(ids) { return [...new Set(ids)].filter(t => t && !SYSTEM_TOKENS.has(t)); }
  // is this token on trial (new: loops through it stay small)? A token without a pin is judged as it would be pinned now.
  // A trial ends after loops.trialLoops landed transactions AND loops.trialHours (24) since it was pinned
  onTrial(id) {
    const need = this.trialLoops();
    if (!need) return false;
    const pins = this.pinsLoad();
    if (!pins) return true;
    const pin = pins.tokens[id];
    if (pin) {
      if (pin.kind === 'contract' || !pin.trial) return false;
      const hrs = Number(this.cfg.loops.trialHours ?? 24);
      const age = Date.now() - Date.parse(pin.at);
      return (pin.clean || 0) < need || !(age >= (Number.isFinite(hrs) && hrs >= 0 ? hrs : 24) * 3600e3);
    }
    return TRIAL_FIRST.has(id) || Date.now() - pins.since > PIN_BASELINE_MS;
  }
  // would this token count as new (start on trial) if pinned now? Recorded even while trials are off, so turning them
  // on later still covers tokens first traded meanwhile
  isNewToken(id) { const pins = this.pinsLoad(); return TRIAL_FIRST.has(id) || !pins || Date.now() - pins.since > PIN_BASELINE_MS; }
  // the biggest amount (in the start token) a loop may put in while one of its tokens is on trial; null = no cap
  async trialCap(l) {
    const ids = this.pinTokens([l.start, ...l.edges.map(e => e.to)]);
    if (!ids.some(t => this.onTrial(t))) return null;
    const k = fromK(this.cfg.loops.trialMaxKoin ?? 25);
    if (l.start === 'koin') return k;
    try {
      const book = await this.prices();
      const pk = book.get(ADDR.KOIN), pt = book.get(l.start);
      return pk && pt ? BigInt(Math.floor(Number(k) * pk / pt)) : 0n; // no price: not traded while on trial
    } catch (e) { return 0n; }
  }
  // every token on the path runs the code it was pinned with (read now, once per block). Not: the loop is not sent
  // and the token stays out of loops for a while (10 min; 1 min if the code just could not be read)
  // contracts: the KoinDX router and pairs the loop's swaps run (their code runs inside the bot's signed transaction
  // too); pinned the same way, never on trial. AB-205/133: the KoinDX router, the VHP pair and our own pool contract
  // must run code fixed in code-check.js (fixedCode): never trusted on first use, and a pins file can't change it.
  fixedCode(id) {
    if (id === ADDR.PERIPHERY) return [ROUTER_CODE];
    if (id === ADDR.VHP_PAIR) return [PAIR_CODE];
    if (id === (this.cfg.ownPools || {}).contract) return POOL_BUILDS;
    return null;
  }
  // a contract's code fingerprint now; throws when it can't be read. One read per contract per block, also when several
  // loops are checked at the same time (2026-12-22): the others wait for the read already under way
  async codeNow(id) {
    const cache = this.pinCache = this.pinCache || new Map();
    const height = this.chain.lastHead && this.chain.lastHead.height;
    const c = cache.get(id);
    if (c && height != null && c.height === height) return c.h != null ? c.h : c.p;
    const p = (async () => {
      const h = String((await this.chain.codeHash(id)) || '');
      if (!h) throw new Error('no code');
      return h;
    })();
    if (height == null) return p;
    const entry = { p, height };
    cache.set(id, entry);
    // a failed read is never kept, and an answer is kept only while nothing newer asked again (claims clear the cache)
    try { const h = await p; if (cache.get(id) === entry) cache.set(id, { h, height }); return h; } catch (e) { if (cache.get(id) === entry) cache.delete(id); throw e; }
  }
  // B-04 (2026-12-30): `pairs` are the KoinDX pairs a trade swaps through (Bot.pairContracts). Each must run the KoinDX
  // pair code, like the VHP pair: never trusted on first use (all 174 KoinDX pairs ran it, read on chain 2026-12-30)
  async codePinsOk(ids, contracts = [], pairs = []) {
    if (!this.chain || typeof this.chain.codeHash !== 'function') return true;
    const pins = this.pinsLoad();
    if (!pins) return false;
    const blocked = this.pinBlocked = this.pinBlocked || new Map();
    const toks = this.pinTokens(ids);
    const isContract = new Set(this.pinTokens(contracts).filter(c => !toks.includes(c)));
    const all = [...toks, ...isContract];
    const read = await Promise.all(all.map(async t => {
      try { return await this.codeNow(t); }
      catch (e) { return { err: String(e && e.message || e) }; }
    }));
    const bad = all.filter((t, i) => typeof read[i] !== 'string');
    if (bad.length) {
      for (const t of bad) blocked.set(t, Date.now() + PIN_UNREAD_MS);
      const e = read[all.indexOf(bad[0])].err;
      this.logEvery('pin-read:' + bad[0], 600e3, `skipped: the contract code of ${bad.map(symOf).join(', ')} could not be read just now (${e.slice(0, 100)}); trades, claims and fee swaps through it wait a minute`);
      return false;
    }
    let changed = false, added = [];
    const accept = this.cfg.loops.codePins || {};
    const kdx = new Set(pairs);
    all.forEach((t, i) => {
      const pair = !this.fixedCode(t) && isContract.has(t) && kdx.has(t);
      const h = read[i], pin = pins.tokens[t], fixed = this.fixedCode(t) || (pair ? [PAIR_CODE] : null);
      if (fixed) {
        if (fixed.includes(h) || accept[t] === h) { if (blocked.has(t)) { blocked.delete(t); this.log(`code pin: ${Bot.contractName(t, this.cfg)} runs checked code again; it is used again`); } return; }
        changed = true;
        blocked.set(t, Date.now() + PIN_BLOCK_MS);
        this.cycles = null;
        this.logEvery('pin-changed:' + t, 3600e3, `CODE CHANGED: ${Bot.contractName(t, this.cfg)} (${t}) runs code ${h.slice(0, 12)}…, which this version of the bot does not know. The bot sends nothing into it (no swaps, fee claims or deposits). ${pair ? `It should run the KoinDX pair code. If KoinDX really changed its pair code and you checked it is safe, put "${t}": "${h}" under loops.codePins in config.json` : 'If this is an upgrade you made yourself, update the bot; if not, treat it as an attack'}`);
        this.record({ kind: 'token-code-changed', token: t, pinned: fixed.join(','), now: h });
        if (this.live && this.notifier) this.notifier.send('alert', 'token-code', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
        return;
      }
      if (!pin) {
        pins.tokens[t] = isContract.has(t) ? { hash: h, at: new Date().toISOString(), kind: 'contract' } : { hash: h, at: new Date().toISOString(), clean: 0, trial: this.isNewToken(t) };
        added.push(t);
        return;
      }
      if (pin.hash === h) { if (blocked.has(t)) { blocked.delete(t); this.log(`code pin: ${symOf(t)} runs its pinned code again; its loops are back`); } return; }
      if (accept[t] === h) {
        this.log(`code pin: ${symOf(t)}'s new code ${h.slice(0, 12)}… was accepted in config (loops.codePins); pinned`);
        // new code starts a new trial (it has not traded cleanly yet)
        pins.tokens[t] = { ...pin, hash: h, at: new Date().toISOString(), was: pin.hash, ...(pin.kind === 'contract' ? {} : { clean: 0, trial: true }) };
        added.push(t);
        return;
      }
      changed = true;
      blocked.set(t, Date.now() + PIN_BLOCK_MS);
      this.cycles = null;
      this.logEvery('pin-changed:' + t, 3600e3, `CODE CHANGED: ${symOf(t)} (${t}) no longer runs the code the bot pinned (${pin.hash.slice(0, 12)}… now ${h.slice(0, 12)}…). The bot does not trade through it (no loops, fee claims, fee swaps or reinvesting with it). If the new code is checked and safe, put "${t}": "${h}" under loops.codePins in config.json`);
      this.record({ kind: 'token-code-changed', token: t, pinned: pin.hash, now: h });
      if (this.live && this.notifier) this.notifier.send('alert', 'token-code', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
    });
    if (added.length) {
      this.pinsSave();
      this.log(`code pin: recorded the contract code of ${added.map(symOf).join(', ')}${this.trialLoops() > 0 && added.some(t => pins.tokens[t].trial) ? ' (new: loops through it stay small until it has traded cleanly)' : ''}; checked again before every trade`);
    }
    return !changed;
  }
  // a landed loop counts once for every token on its path (trial ends after loops.trialLoops of them)
  pinClean(ids) {
    const pins = this.pinsLoad();
    if (!pins) return;
    let any = false;
    for (const t of this.pinTokens(ids)) {
      const pin = pins.tokens[t];
      if (!pin || pin.kind === 'contract') continue;
      pin.clean = (pin.clean || 0) + 1; any = true;
      if (pin.trial && pin.clean === this.trialLoops()) this.log(`code pin: ${symOf(t)} has traded cleanly ${pin.clean} times; its loops are sized normally once it has been pinned ${this.cfg.loops.trialHours ?? 24} h`);
    }
    if (any) this.pinsSave();
  }
  pinBlockedPath(l) {
    const b = this.pinBlocked;
    if (!b || !b.size) return false;
    const now = Date.now();
    const run = Bot.pinContracts(l.edges.map(e => ({ venue: e.p && e.p.venue, pool: (e.p && e.p.id) || '-' })));
    return [l.start, ...l.edges.map(e => e.to), ...run].some(t => t && (b.get(t) || 0) > now);
  }
  // the contracts a loop's swaps run, besides its tokens: the KoinDX router (if any KoinDX swap), each KoinDX pair, and
  // our own pool contract (if any swap in our pools; AB-205)
  // B-04: the KoinDX pairs among them (every swap that is not in our own pools)
  static pairContracts(hops) { return hops.filter(h => h.venue !== 'own' && h.pool && !isOwn(h.pool)).map(h => h.pool); }
  // 2026-12-30 (Carl: "why isn't the stable coin pool balancing?"): the watched loops of one start token: `n` of them
  // by price gap (edge, sorted best first) as before, plus up to n/6 more that pay the most by the list's reserves.
  // The gap alone ignores depth: thin 4-5 pool loops with a slightly bigger gap filled every slot, and the deep one-pool
  // vUSDT -> vUSDC trade (+0.097 vUSDT, 91st by gap) was never priced. Only the next n by gap and the 1-2 pool loops
  // are sized here (a few dozen microseconds each), so building the list stays fast.
  // 2026-12-30 (speed): a loop's best size depends only on its hops (pools, reserves, fees, direction) and the amount it
  // may use, so a loop whose pools did not move since it was last sized gets the same answer back without the search.
  // Most blocks move a few pools, so most loops are not searched again. The key holds every input bestSize reads.
  static bestSize(hops, cap) {
    const key = hops.map(h => `${h.pool}|${h.venue}|${h.from}|${h.to}|${h.rin}|${h.rout}|${h.feeBps}|${h.ownerShareBps}`).join('>') + '#' + cap;
    let r = SIZE_MEMO.get(key);
    if (!r) {
      r = LoopCore.bestSize(hops, cap);
      if (SIZE_MEMO.size >= SIZE_MEMO_MAX) SIZE_MEMO.clear();
      SIZE_MEMO.set(key, r);
    }
    return { amountIn: r.amountIn, amountOut: r.amountOut, profit: r.profit };
  }
  static sizeMemoSize() { return SIZE_MEMO.size; }

  // how many pool reads may be open at once in a block pass: 64 on your own node (a local address, first in config rpc,
  // the same test as the background sweep), 16 on any other, also after a fail-over to one
  static readBatch(node, rpc) {
    const own = Array.isArray(rpc) && typeof rpc[0] === 'string' ? rpc[0] : null;
    return own && node === own && nodeKind(own) === 'local node' ? 64 : 16;
  }

  static watchPick(sorted, n) {
    const top = sorted.slice(0, n);
    const extra = Math.ceil(n / 6);
    if (sorted.length <= n || extra <= 0) return top;
    // 2027-01-02: also every loop further down whose rates already pay (edge over 1), up to 300 (each is a size search, and the list is rebuilt when pools move): with small pools in
    // the list, the first n by gap can be dust that pays nothing, and the loop that pays the most must still be watched
    let paying = 0;
    const pool = sorted.slice(n).filter((l, i) => i < n || l.edges.length <= 2 || (l.edge > 1 && paying++ < 300));
    const sized = [];
    for (const l of pool) { try { const p = LoopCore.estimate(l).profit; if (p > 0n) sized.push({ l, p }); } catch (e) {} }
    sized.sort((a, b) => (b.p > a.p ? 1 : b.p < a.p ? -1 : 0));
    return [...top, ...sized.slice(0, extra).map(x => x.l)];
  }
  static pinContracts(hops) {
    const k = hops.filter(h => h.venue !== 'own' && h.pool);
    const own = [...new Set(hops.filter(h => h.venue === 'own' && isOwn(h.pool)).map(h => ownParts(h.pool).c))];
    return [...(k.length ? [ADDR.PERIPHERY, ...k.map(h => h.pool)] : []), ...own];
  }
  static contractName(id, cfg = {}) { return id === ADDR.PERIPHERY ? 'the KoinDX router' : id === ADDR.VHP_PAIR ? 'the KoinDX KOIN/VHP pair' : id === (cfg.ownPools || {}).contract ? 'our own pool contract' : symOf(id); }
  // does this token run exactly code we checked (KNOWN_CODE), read from the chain right now? Any error: no.
  async codeOkNow(id) {
    if ((this.cfg.loops || {}).codeTokens === false || !this.chain || typeof this.chain.codeHash !== 'function') return false;
    if (this.live && !this.guardOn) return false;
    try { return await this.tokenCodeOk(id); } catch (e) { return false; }
  }
  // one code check: the checked KoinCity template, or a locked zero-tax Koinos Tools launch token (read on chain now).
  // A failed read throws (the caller decides: retry later, or no trade).
  async tokenCodeOk(id) {
    // one metadata read (plus the settings read for launch-template code only)
    const info = typeof this.chain.launchInfo === 'function' ? await this.chain.launchInfo(id) : { hash: await this.chain.codeHash(id) };
    const h = String((info && info.hash) || '');
    if (KNOWN_CODE.includes(h) || LAUNCH.verifiedCode(id, h)) return true;
    return LAUNCH.TEMPLATE_CODE.includes(h) && LAUNCH.botOk(info);
  }
  // the code scan, at each loop scan: every token in a usable pool that is not otherwise known (listed, your own
  // pools' tokens, allowTokens) is read before it can join; a passed token is read again every CODE_RECHECK_MS.
  // A failed read is retried at the next scan. Returns the tokens that may join now.
  // Live, only with the Bot Guard on: the token's own code runs inside the bot's signed transaction, and its admin could
  // upload new code between our last read and the block; the Guard stops any contract but the router and our pool
  // from moving the bot's funds (the same rule as loops.includeUnlisted).
  // extraIds: tokens of your own pools found on chain (launched pairs), scanned the same way
  async codeTokensOk(koindx, isKnown, extraIds = []) {
    const ok = new Set();
    if ((this.cfg.loops || {}).codeTokens === false) return ok;
    if (this.live && !this.guardOn) { this.logEvery('codeguard', 3600e3, 'code scan: code-checked tokens (KoinCity template, launch template) stay out of live loops until the Bot Guard is on'); return ok; }
    const seen = this.codeSeen = this.codeSeen || new Map(); // id -> { ok, at }
    const minUsd = (this.cfg.loops || {}).minPoolUsd ?? 0;
    // your own pools' tokens first, so many unknown KoinDX tokens can't push them past CODE_SCAN_MAX
    const ids = [...new Set([...(extraIds || []), ...(koindx || []).filter(p => this.poolBig(p, minUsd)).flatMap(p => [p.t0, p.t1])])].filter(id => id && !isKnown(id));
    const due = ids.filter(id => { const s = seen.get(id); return !s || Date.now() - s.at >= CODE_RECHECK_MS; }).slice(0, CODE_SCAN_MAX);
    const joined = [];
    for (let i = 0; i < due.length; i += 4) {
      await Promise.all(due.slice(i, i + 4).map(async id => {
        let good = false, read = true;
        try { good = await this.tokenCodeOk(id); } catch (e) { read = false; }
        const was = seen.get(id);
        // a failed read is tried again in 5 minutes (not every scan, so a struggling node isn't flooded)
        seen.set(id, read ? { ok: good, at: Date.now() } : { ok: false, at: Date.now() - CODE_RECHECK_MS + 5 * 60e3 });
        if (good && !(was && was.ok)) joined.push(id);
        if (!good && was && was.ok) this.log(`code scan: ${symOf(id)} (${id}) ${read ? 'no longer runs the checked code' : 'could not be read'}; left out of loops`);
      }));
    }
    // one line for all the tokens that joined (at start: every template token at once), not one line each
    if (joined.length) {
      const names = joined.map(symOf), shown = names.slice(0, 8).join(', ');
      this.log(`code scan: ${joined.length} token${joined.length > 1 ? 's' : ''} run${joined.length > 1 ? '' : 's'} the checked token template and may join loops (${shown}${names.length > 8 ? ` and ${names.length - 8} more` : ''})`);
    }
    for (const id of ids) { const s = seen.get(id); if (s && s.ok) ok.add(id); }
    return ok;
  }
  loopStarts() {
    const c = this.cfg.loops;
    return [...new Set([...(c.starts || ['koin']), ...(c.alsoStart ?? [VETH, VUSDT, VUSDC])])];
  }
  loopEquiv() {
    const m = new Map();
    (this.cfg.loops.pegged ?? [[VUSDT, VUSDC]]).forEach((g, i) => g.forEach(t => m.set(t, i)));
    return m;
  }
  // The 1:1 groups that hold right now: a group counts only while the pools' prices for all its tokens are known
  // and within loops.pegBandPct (default 10%, Carl's choice 2026-12-03: loops keep closing gaps in a normal depeg and stop only when one coin falls far enough that its bridge may be broken) of each other. If one stablecoin loses its peg (or a price is missing),
  // loops must end in the token they started from, so the bot never keeps buying the weaker one as if it were equal.
  // Prices come from pool reserves on KoinDX AND our own pools (src/fairprice.js: liquidity-weighted median, pools
  // under $100 ignored, outliers dropped), never from KoinDX's reserveUSD (Carl 2026-12-10: a drained KoinDX pool
  // made that read 11% apart while the pools agreed). Any error = no group holds (fail closed) until the next scan.
  // Peg protector. ON (the default since AB-069): the 10% band above. OFF (peg-protector-off.bat): the pegged coins always
  // count 1:1, however far apart, so loops keep swapping them back toward 1:1; every loop still has to pay by real reserves.
  // existsSync answers false on any error, so a switch file that cannot be checked counts as ON (the safe side).
  pegProtectorOn() {
    const on = !fs.existsSync(this.pegProtectorOffFile);
    if (on !== this._pegMode) {
      this._pegMode = on;
      this.log(on ? 'peg protector: ON - vUSDT/vUSDC count 1:1 only while they are within the band (run peg-protector-off.bat to turn it off)'
        : 'peg protector: OFF - vUSDT/vUSDC always count 1:1, however far apart (run peg-protector-on.bat to turn the band check on)');
    }
    return on;
  }
  pegEquiv(pairs, own = [], ownOk = true) {
    if (!this.pegProtectorOn()) return this.loopEquiv();
    const band = Number(this.cfg.loops.pegBandPct ?? PEG_BAND_PCT) / 100;
    const all = this.loopEquiv(), m = new Map(), broken = [];
    let rate = () => null, rates = null;
    try {
      const pools = [...(pairs || []), ...fairOwn(pairs, own)];
      const ku = Fair.koinUsd(pools), kp = ku ? ku.price : 0;
      rates = Fair.koinRates(pools, kp);
      rate = (x, y) => Fair.pairRate(x, y, rates);
    } catch (e) { this.logEvery('peg-error', 3600e3, 'peg check could not read prices: ' + e.message); }
    const groups = new Map(); for (const [t, i] of all) groups.set(i, [...(groups.get(i) || []), t]);
    for (const [i, g] of groups) {
      // every token against the first one: how far apart the farthest two are
      const has1 = t => Fair.id(t) === 'koin' || (rates && rates.has(Fair.id(t)));
      const ps = g.map((t, j) => { if (j === 0) return has1(t) ? 1 : 0; try { const r = rate(t, g[0]); return r ? r.price : 0; } catch (e) { return 0; } });
      const known = ps.every(x => x > 0 && Number.isFinite(x));
      const apart = known ? Math.max(...ps) / Math.min(...ps) - 1 : NaN;
      const ok = Number.isFinite(band) && band >= 0 && known && apart <= band;
      if (ok) g.forEach(t => m.set(t, i)); else broken.push(g.map(symOf).join('/') + (known ? ` ${(apart * 100).toFixed(2)}% apart` : ' (no price)'));
    }
    if (broken.length) this.logEvery('peg-broken', 3600e3, `peg check: ${broken.join(', ')} is outside the ${(band * 100).toFixed(2)}% band in the ${ownOk && own.length ? 'KoinDX and A Few Pools pools' : ownOk ? 'KoinDX pools' : 'KoinDX pools (ours could not be read this time)'}; those loops must end in the token they start from`);
    return m;
  }
  // AB-069: the 1:1 band read ON CHAIN right now: each token's KOIN price from its deepest KoinDX KOIN pool (picked
  // from the scan, reserves read from the chain), never from the API numbers. null = could not read (no trade).
  async pegOnChain(a, b) {
    const isKoin = t => t === 'koin' || t === ADDR.KOIN;
    const priceOf = async (t, again = false) => {
      const p = ((this.scan && this.scan.koindx) || []).filter(q => (q.t0 === t && isKoin(q.t1)) || (q.t1 === t && isKoin(q.t0))).sort((x, y) => (y.usd || 0) - (x.usd || 0))[0];
      if (!p) return null;
      // AB-133: a pair's word counts only when it runs the KoinDX pair code (its own code could answer anything)
      if (typeof this.chain.codeHash === 'function' && (await this.codeNow(p.id)) !== PAIR_CODE) return null;
      // KOIN, vUSDT and vUSDC all have 8 decimals (read on chain 2026-12-10): raw reserves compare directly, and the
      // API's decimals are never trusted. The pool must really be this coin and KOIN (token0 read on chain).
      // AB-093: from the first rpc node only (no failover) when the chain can do that
      const [r, t0, t1] = this.chain.primaryPool ? await this.chain.primaryPool(p.id).then(x => [x, x.token0, x.token1])
        : await Promise.all([this.chain.reserves(p.id), this.chain.token0(p.id), this.chain.token1 ? this.chain.token1(p.id) : null]);
      // AB-134: the pair must be exactly this coin and KOIN, both tokens read on chain (a KOIN donation can't stand
      // in for the second token)
      if (!((t0 === t && t1 === ADDR.KOIN) || (t0 === ADDR.KOIN && t1 === t))) return null;
      const tRes = t0 === t ? r.a : r.b, kRes = t0 === t ? r.b : r.a;
      if (!(tRes > 0n) || !(kRes > 0n)) return null;
      // AB-103: token0 names only one side. Both sides are checked: the pair really holds at least its reserve of
      // this coin AND of KOIN (read from the two token contracts), so a pair of KOIN and a look-alike never counts
      const bal = (this.chain.primaryBalance || this.chain.balance).bind(this.chain); // AB-133: first node only
      const [hasT, hasK] = await Promise.all([bal(t, p.id), bal('koin', p.id)]);
      // AB-134: the pair code (checked above) keeps its reserves true, and only the reserves are used here. More than its
      // reserves is let through on purpose: anyone can send a pair a few coins, and that must not switch the check off.
      // Less can only be a trade that landed between these reads: read once more
      const holds = (has, res) => typeof has === 'bigint' && has >= res;
      if (!holds(hasT, tRes) || !holds(hasK, kRes)) return again ? null : priceOf(t, true);
      return Number(kRes) / Number(tRes);
    };
    try {
      const [pa, pb] = await Promise.all([priceOf(a), priceOf(b)]);
      if (!(pa > 0) || !(pb > 0)) return null;
      return Math.max(pa, pb) / Math.min(pa, pb) - 1;
    } catch (e) { return null; }
  }
  // our pools' live reserves ([] when no pool contract is set, or while it is paused: a paused pool's price can't be
  // traded back into line, so it is no price source either)
  async ownPoolsNow() { return this.ownPoolsLive(); }
  // the price book with our own pools in it (an unreadable pool contract = KoinDX's pools alone)
  async prices() {
    if (this._prices) return this._prices();
    // our pools from the last scan when they are under 10 minutes old (no extra node reads before a trade)
    return priceBook(async () => (this.ownSeen && Date.now() - this.ownSeen.at < 600e3 ? this.ownSeen.pools : this.ownPoolsNow()), fetchPairs, this.scan && this.scan.koindx);
  }
  // 2026-12-21: the nodes a taken transaction is also handed to (loops.spreadRpc; [] = off). Default: the other nodes
  // in rpc and verifyRpc plus the two public nodes, so it reaches more block producers sooner
  static spreadUrls(cfg) {
    const s = cfg && cfg.loops && cfg.loops.spreadRpc;
    if (Array.isArray(s)) return s;
    return [...((cfg && cfg.rpc) || []).slice(1), ...((cfg && cfg.verifyRpc) || []), 'https://api.koinos.io', 'https://api.koinosblocks.com'];
  }
  static pegHolds(equiv, l) { return !l.end || l.end === l.start || (equiv && equiv.has(l.start) && equiv.get(l.start) === equiv.get(l.end)); }
  // a token amount's worth in KOIN (raw units), from the price book; 0 if unknown
  async koinValue(token, amt) {
    if (token === 'koin') return amt;
    try { const b = await this.prices(); const pk = b.get(ADDR.KOIN), pt = b.get(token); return pk && pt ? BigInt(Math.floor(Number(amt) * pt / pk)) : 0n; } catch (e) { return 0n; }
  }

  // ---- strategy 1: buy VHP below burn ----
  async vhpCheck() { const p = await this.vhpPlan(); if (p) await this.vhpBuy(p); }

  // the best VHP buy right now, without trading: { amountIn, out, gain (extra VHP vs burning), ... } or null
  async vhpPlan() {
    const c = this.cfg.vhp;
    if (!c.enabled) return null;
    const real = await this.chain.reserves(ADDR.VHP_PAIR);
    const r = await this.reserves(ADDR.VHP_PAIR); // a = VHP, b = KOIN
    const edgePct = (Number(r.a) * 0.9975 / Number(r.b) - 1) * 100;
    this.lastEdge = edgePct;
    this.vhpEdgeRearm(edgePct);
    if (edgePct < c.minEdgePct) return null;
    const w = await this.wallet();
    const float = this.loopFloat(edgePct);
    const keep = this.vhpKeep(edgePct);
    const capAll = this.spendable(w);
    const cap = capAll > keep ? capAll - keep : 0n;
    const hop = [{ rin: r.b, rout: r.a }];
    let best = LoopCore.bestSize(hop, r.b);
    // vhp.stopEdgePct (0 = off, buy all the way down to the 1:1 burn as before): buy only down to this gap, so
    // each KOIN goes in at a better price, and the rest of the gap is left for the next opening (it often grows
    // back as people keep selling). The trigger is still vhp.minEdgePct.
    const stop = this.vhpStopFor(w);
    this.lastStop = stop; // shown on the watching line (it changes when the bot is flush)
    if (stop > 0 && best.amountIn > 0n) best = { ...best, amountIn: Bot.vhpStopSize(hop, r, best.amountIn, stop) };
    // the gap is at or just above the stop: nothing worth buying yet (this is waiting by choice, not a lack of KOIN)
    if (stop > 0 && best.amountIn < fromK(c.minTradeKoin)) return null;
    const amountIn = best.amountIn < cap ? best.amountIn : cap;
    const extra = best.amountIn > cap ? (LoopCore.simulate(hop, best.amountIn) - best.amountIn) - (LoopCore.simulate(hop, cap) - cap) : 0n;
    // a gap at the alert level that the bot can't fill: one email (vhpEdgeAlert), which also carries the top-up
    // numbers, so the separate top-up email below stays for smaller gaps only (never two emails for one gap)
    const edgeAlertOn = this.vhpEdgeAlert(edgePct, best, cap, extra);
    // only email about a shortfall when topping up would actually be worth it
    if (this.live && !edgeAlertOn && !this.vhpAlertRecent() && best.amountIn > cap + E8 && extra >= fromK(c.alertExtraVhp ?? 10)) {
      const short = best.amountIn - cap;
      // the email is a public GitHub issue: no gap, buy size or extra VHP in it (Carl 2026-12-04); the window has them
      this.logEvery('vhp-topup', 2 * 3600e3, `VHP top-up email: best buy ${toK(best.amountIn).toFixed(2)} KOIN at +${edgePct.toFixed(2)}%, bot can spend ${toK(cap).toFixed(2)}, short ${toK(short).toFixed(2)} KOIN (+${toK(extra).toFixed(2)} VHP)`);
      this.notifier.send('alert', 'shortfall', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 2 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
    }
    // Buy down to the best size: the pool's own price after the buy ends just above the 1:1 burn, so every
    // bit of extra VHP is taken. Skip only dust (gain smaller than minGainVhp).
    const gain = amountIn > 0n ? LoopCore.simulate(hop, amountIn) - amountIn : 0n;
    if (amountIn >= fromK(c.minTradeKoin) && gain < fromK(c.minGainVhp ?? 0.5)) return null;
    if (amountIn < fromK(c.minTradeKoin)) {
      // which limit bit (only the count and the log, never the trade): spendable() takes the smaller of KOIN above
      // the reserve and usable mana, then the loop money (keep) comes off. No KOIN left after keep: a KOIN limit,
      // however much mana there is; otherwise mana is the limit when it is the smaller one.
      const byKoin = w.koin - fromK(this.cfg.reserveKoin);
      const byMana = w.mana - fromK(this.cfg.manaReserveKoin ?? 5) - fromK(LOOP_TX_MANA_KOIN + 10);
      const noMana = byKoin - keep > 0n && byMana < byKoin;
      this.skip(noMana ? 'vhpNoMana' : 'vhpNoKoin');
      if (!this.live && this.cfg.paper.autoRefill) {
        // paper test: pretend the owner topped the bot up, so a 2-day test measures every opportunity
        const target = fromK(this.cfg.paper.startKoin);
        const added = target - this.paper.koin;
        this.paper.koin = target;
        this.stats.refills = (this.stats.refills || 0) + 1;
        this.stats.refilledKoin = (this.stats.refilledKoin || 0n) + added;
        this.record({ kind: 'paper-refill', koinAdded: toK(added), edgePct: +edgePct.toFixed(3) });
        this.log(`(paper) top-up needed: refilled ${toK(added).toFixed(2)} KOIN back to ${this.cfg.paper.startKoin} (refill #${this.stats.refills})`);
        return null;
      }
      this.logEvery('topup', 600e3, `VHP edge ${edgePct.toFixed(2)}% but only ${toK(cap).toFixed(2)} KOIN spendable (reserve ${this.cfg.reserveKoin} KOIN${float > 0n ? ` + ${toK(float).toFixed(0)} kept for loops` : ''}${noMana ? `; limit is mana: ${toK(byMana > 0n ? byMana : 0n).toFixed(0)} usable of ${toK(w.mana).toFixed(0)} mana, it refills by itself` : ''}). Top up the bot.`);
      return null;
    }
    const out = LoopCore.simulate(hop, amountIn);
    if (out <= amountIn) return null;
    return { c, r, real, w, edgePct, amountIn, out, gain: out - amountIn };
  }

  // the gap a VHP buy stops at (vhp.stopEdgePct; 0 = all the way to 1:1). When the bot is flush, KOIN is not
  // scarce, so it buys deeper: mana above vhp.richManaPct % of the KOIN balance AND KOIN above vhp.richKoin ->
  // vhp.richStopEdgePct (Carl, 2026-12-02: mana over 70% and KOIN over 20,000 -> down to 0.001%). Unset = off.
  vhpStopFor(w) {
    const c = this.cfg.vhp || {};
    const stop = +(c.stopEdgePct || 0);
    const rich = c.richStopEdgePct;
    if (rich == null || rich === '' || !(+rich >= 0) || !w || !(w.koin > 0n)) return stop;
    const manaPct = Number(w.mana * 1000000n / w.koin) / 10000;
    const rk = +(c.richKoin ?? 20000), rm = +(c.richManaPct ?? 70);
    if (!Number.isFinite(rk) || rk < 0 || !Number.isFinite(rm)) return stop; // a typo in config.json never stalls the bot
    if (manaPct > rm && w.koin > fromK(rk)) return +rich;
    return stop;
  }

  // the biggest buy (up to `max`) that leaves the pool's VHP price at least `stopPct`% under burn (r.a VHP, r.b KOIN)
  static vhpStopSize(hop, r, max, stopPct) {
    const edgeAfter = m => (Number(r.a - LoopCore.simulate(hop, m)) * 0.9975 / Number(r.b + m) - 1) * 100;
    if (edgeAfter(max) >= stopPct) return max;
    let lo = 0n, hi = max; // edgeAfter falls as the buy grows: find the last size still at or above stopPct
    while (hi - lo > 1n) { const m = (lo + hi) / 2n; if (edgeAfter(m) >= stopPct) lo = m; else hi = m; }
    return lo;
  }

  // VHP-below-burn email from the live bot, from its own node, seconds after the gap opens (the GitHub alert can be
  // hours late). Quiet by design (Carl, 2026-12-02: fast, but never annoying):
  //  - only when the gap reaches vhp.alertEdgePct (default 5%; 0 = off) AND the bot can't fill the best buy itself
  //    (when it can, it just buys: nothing for Carl to do, the daily summary reports it);
  //  - one email per opening: quiet until the gap falls under 80% of the level;
  //  - at most one per vhp.alertEveryMin (default 60), also across restarts (the notifier keeps the time on disk);
  //  - live mode only; this email replaces the top-up email for gaps at the level, and no top-up email follows
  //    within the same hour (one email, not two).
  // Returns true when the gap is at the alert level and the bot is short, so the caller skips the top-up email.
  vhpEdgeRearm(edgePct) {
    const level = (this.cfg.vhp || {}).alertEdgePct ?? 5;
    if (this.vhpAlertOpen && !(edgePct >= level * 0.8)) this.vhpAlertOpen = false; // closed: the next opening may email
  }
  // true within vhp.alertEveryMin of the last VHP edge email (also across restarts: the notifier keeps the time on disk)
  vhpAlertRecent() {
    const every = ((this.cfg.vhp || {}).alertEveryMin ?? 60) * 60e3;
    // a top-up email in the last hour counts too, so a gap that widens from 3% to 5% does not send a second email
    const st = this.notifier.state || {};
    const last = Math.max(this.vhpAlertAt || 0, st['k:vhp-edge'] || 0, st['k:shortfall'] || 0);
    return !!every && Date.now() - last < every;
  }
  vhpEdgeAlert(edgePct, best, cap, extra) {
    const c = this.cfg.vhp || {};
    const level = c.alertEdgePct ?? 5;
    if (!this.live || !(level > 0) || !(edgePct >= level)) return false;
    const short = best.amountIn > cap + E8 && extra >= fromK(c.alertExtraVhp ?? 10) ? best.amountIn - cap : 0n;
    if (!short) return false; // the bot takes it (nearly) all itself: nothing worth a top-up
    if (this.vhpAlertOpen) return true;
    const every = (c.alertEveryMin ?? 60) * 60e3;
    if (this.vhpAlertRecent()) return true; // too soon: the latch is not set, so a gap still open after the hour emails then
    this.vhpAlertOpen = true;
    this.vhpAlertAt = Date.now();
    // same neutral title and body as every other money note: the public issue says nothing about KOIN, gaps or buys (audit AB-081)
    this.notifier.send('alert', 'vhp-edge', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), every, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
    this.log(`VHP edge alert: +${edgePct.toFixed(2)}% (level ${level}%), bot short by ${toK(short).toFixed(2)} KOIN; ${cap > 0n ? 'it takes the part it can pay for now (unless a paying loop goes first)' : 'it has no KOIN to spend on it right now (reserve, loop money or mana)'}. Top up ${this.address} or take it yourself: https://afewpools.com/vhp.html#buy`);
    return true;
  }

  // KOIN a VHP buy at this gap leaves alone for loops (vhpPlan and the VHP mana hold both use this, so they agree).
  vhpKeep(edgePct) {
    // Moving KOIN uses the same amount of mana, and mana takes ~5 days to refill. Loops make KOIN, VHP buys spend it,
    // so VHP buys leave loopManaKoin of mana untouched for loops (unless the gap is big, vhp.bigEdgePct+).
    const keep = edgePct >= ((this.cfg.vhp || {}).bigEdgePct ?? 3) ? 0n : fromK((this.cfg.loops || {}).loopManaKoin ?? 0);
    // Loop float: KOIN a VHP buy never spends, so loops always have capital for the next gap (loops give their
    // KOIN back; a buy turns it into VHP for good). Only a very big VHP gap (loops.floatOverrideEdgePct+) uses it.
    const float = this.loopFloat(edgePct);
    return float > keep ? float : keep;
  }

  loopFloat(edgePct) {
    const l = this.cfg.loops || {};
    if (!l.enabled) return 0n;
    // standing bankroll: always left for loops, so the bot can act the moment a gap opens (VHP buys never use it)
    const bankroll = fromK(l.bankrollKoin ?? 500);
    if (edgePct >= (l.floatOverrideEdgePct ?? 15)) return bankroll;
    // the bigger float is only held while loops are actually paying (a KOIN loop worth loopsFirstMinKoin+ in the
    // last floatHoldMin minutes); when loops are quiet, idle KOIN above the bankroll goes to VHP below burn
    if (Date.now() - (this.lastGoodLoopAt || 0) > (l.floatHoldMin ?? 30) * 60e3) return bankroll;
    const float = fromK(l.floatKoin ?? 1000);
    return float > bankroll ? float : bankroll;
  }

  async vhpBuy({ c, r, real, w, edgePct, amountIn, out }) {
    const slip = BigInt(Math.round(c.slippagePct * 100));
    let minOut = out * (10000n - slip) / 10000n;
    if (minOut <= amountIn) minOut = amountIn + 1n; // never accept less than burning would give
    const info = { edgePct: +edgePct.toFixed(3), koinIn: toK(amountIn), vhpOut: toK(out), extraVhp: toK(out - amountIn), minOut: toK(minOut) };
    if (!(await this.verified([ADDR.VHP_PAIR], [real], 'VHP buy'))) return;
    // AB-131: the router and the VHP pair run inside the transaction the bot signs: pinned like a loop's (loopReady)
    if (!(await this.codePinsOk([], [ADDR.PERIPHERY, ADDR.VHP_PAIR]))) {
      this.logEvery('vhp-pin', 3600e3, 'VHP buy waits: the KoinDX router or the VHP pair no longer runs its pinned code (or it could not be read just now)');
      return;
    }
    if (this.live) {
      const ops = [];
      ops.push(await this.spendOp('koin', ADDR.PERIPHERY, ADDR.VHP_PAIR, amountIn));
      ops.push(await this.chain.swapOp(this.address, amountIn, minOut, ['koin', 'vhp']));
      // same transaction: send the guaranteed minimum straight to the producer (the few VHP above it follow next block)
      ops.push(await this.chain.transferOp('vhp', this.address, this.cfg.producerAddress, minOut + w.vhp));
      const tx = await this.sign(ops);
      info.tx = tx.id;
      if (tx.receipt && tx.receipt.rc_used) info.manaUsed = toK(BigInt(tx.receipt.rc_used));
    } else {
      this.paper.koin -= amountIn; this.paper.vhp += out;
      this.shadowTrade(ADDR.VHP_PAIR, real, { a: r.a - out, b: r.b + amountIn });
    }
    this.stats.buys++; this.stats.koinSpent += amountIn; this.stats.vhpGot += out;
    this.log(`BUY VHP: ${info.koinIn.toFixed(4)} KOIN -> ${info.vhpOut.toFixed(4)} VHP (+${info.extraVhp.toFixed(4)} vs burning, edge ${info.edgePct}%)`, info.tx ? { tx: info.tx } : undefined);
    this.record({ kind: 'vhp-buy', ...info });
    try { await this.sweepVhp(); } catch (e) { this.log('VHP send to producer will retry next block: ' + e.message); }
  }

  // send all VHP to the producer address
  async sweepVhp() {
    const w = await this.wallet();
    if (w.vhp < fromK(this.cfg.vhp.sweepMinVhp)) return;
    const to = this.cfg.producerAddress;
    if (this.live) {
      // a plain transfer needs very little mana: keep its reservation small
      const tx = await this.sign([await this.chain.transferOp('vhp', this.address, to, w.vhp)], 300000000n);
      this.log(`SENT ${toK(w.vhp).toFixed(4)} VHP to producer ${to}`, { tx: tx.id });
      this.record({ kind: 'vhp-sweep', vhp: toK(w.vhp), to, tx: tx.id });
    } else {
      this.paper.sentVhp += w.vhp; this.paper.vhp = 0n;
      this.log(`(paper) would send ${toK(w.vhp).toFixed(4)} VHP to producer ${to}`);
      this.record({ kind: 'vhp-sweep', vhp: toK(w.vhp), to });
    }
  }

  // ---- strategy 2: loss-proof loops (KoinDX pairs and our own pools) ----
  // Biggest margin first, then trade the next one down, until no loop pays: one scan runs up to
  // maxRounds loops back to back, each re-reading the live (or paper-shadow) reserves.
  // Per-block mode (default when your own node is first in "rpc"): every minute the KoinDX API gives the map of
  // ~60 loops closest to paying; EVERY BLOCK those are re-priced from your node and any that pays is taken.
  // how often tick() asks for the head (W1): own node 500 ms (loops.headPollMs, at least 200), public nodes pollMs
  tickEveryMs() {
    const n = Number(this.cfg.loops && this.cfg.loops.headPollMs);
    return this.fastLoops() ? Math.max(200, Number.isFinite(n) && n > 0 ? n : 500) : this.cfg.pollMs;
  }
  fastLoops() {
    const c = this.cfg.loops;
    if (c.everyBlock === false || c.everyBlock === 'off') return false;
    return c.everyBlock === true || /^https?:\/\/(127\.0\.0\.1|localhost)/.test(String((this.cfg.rpc || [])[0] || ''));
  }

  async loopCheck(round = 0, found = null) {
    const f = found || await this.loopFind(round);
    if (!f) return;
    if (f.fastLane) return this.loopTradeFast(f, round);
    return this.loopTrade(f, round);
  }

  // 2026-12-31 fast lane (loops.fastLaneKoin, default 100 KOIN, 0 = off): on block 42391189 a 25,000 KOIN sale had opened a +24,107 KOIN
  // loop; the bot first rebuilt its whole loop list and priced all ~420 loops (and their extras) before sending, and the
  // other bot's trade landed ahead of ours in that block. Now, when pools moved this block, the short KOIN loops through
  // those pools are priced first (the same pricing and the same rules as every loop); one that pays fastLaneKoin+ goes
  // out at once, alone, after the same checks as always (code pins, Guard list, nodes agreeing on the reserves). The
  // full pass then runs as before, and its extra loops go in a second transaction right behind it (loops.chainExtras),
  // or in the next round when that is off.
  // the lower loop minimum while mana is plentiful (raw KOIN units), or null: normal minimum
  manaRichFloor(w, c) {
    const at = Number(c.manaRichKoin ?? 50000), min = Number(c.manaRichMinKoin ?? 0.0001);
    if (!(at > 0) || !(min > 0) || !(min < Number(c.minProfitKoin)) || !w || typeof w.mana !== 'bigint') return null;
    return w.mana > fromK(at) ? fromK(min) : null;
  }
  // how long until a transaction of small loops alone may go again (0 = now); loops.manaRichEverySec, 0 = no spacing
  tinyWaitMs(c) {
    const n = Number((c || {}).manaRichEverySec ?? 60);
    const ms = Number.isFinite(n) && n > 0 ? n * 1000 : 0;
    const left = (this.lastTinySendAt || 0) + ms - Date.now();
    return left > 0 ? left : 0;
  }
  fastLaneOn(c) {
    // Carl 2026-12-31: on at 100 KOIN (config loops.fastLaneKoin; 0 = off)
    const n = Number((c || {}).fastLaneKoin ?? 100);
    // only while KOIN loops are on at all (loops.starts): the fast lane never trades a loop the full pass would not
    return Number.isFinite(n) && n > 0 && this.fastLoops() && this.loopStarts().includes('koin');
  }
  // the KOIN loops of 2 or 3 pools that go through a pool that moved this block, best by the list's numbers first
  fastLaneLoops(moved, pools, allow, c) {
    const isK = t => t === 'koin' || t === ADDR.KOIN;
    const mv = pools.filter(p => moved.has(p.id));
    if (!mv.length) return [];
    const toks = new Set(mv.flatMap(p => [p.t0, p.t1]));
    const sub = pools.filter(p => moved.has(p.id) || ((isK(p.t0) || isK(p.t1)) && (toks.has(p.t0) || toks.has(p.t1))));
    const found = LoopCore.findLoops(sub, ['koin'], { equiv: this.scan.peg || new Map(), maxHops: Math.min(3, c.maxHops ?? 5), revisit: c.revisitTokens !== false, minEdge: c.nearEdge ?? 0.995, minUsd: 0, allowToken: allow });
    return found.filter(l => l.start === 'koin' && l.edges.some(e => moved.has(e.p.id))).sort((x, y) => y.edge - x.edge).slice(0, 16);
  }
  // the fast-lane loop goes alone; the block's other loops are priced once it is with the node and follow it in a
  // second transaction (the same rules as loopTradeChained: one KOIN balance check over both, booked together)
  async loopTradeFast({ best, known, c }, round) {
    if (!this.chainOn(c)) return this.loopTrade({ best: { ...best, extra: [] }, known, c }, round);
    let release;
    const sub = new Promise(r => { release = r; });
    const landed = [];
    const t0 = Date.now();
    const before = this.koinForCheck();
    const p1 = this.loopTrade({ best: { ...best, extra: [] }, known, c, ch: { onSubmitted: s => release(s), noContinue: true, landed } }, round)
      .then(v => { release(null); return v; }, e => { release(null); throw e; });
    const h0 = this.chain.lastHead && this.chain.lastHead.height;
    const first = await sub; // the node took the fast-lane transaction (or it ended without being taken)
    let p2 = Promise.resolve(null), late = null;
    if (first) {
      try {
        const full = await this.loopFind(0, false, { noFast: true });
        // the full pass prices the fast-lane loop again: its extras ride behind it only when that is the very loop sent
        // (same block, same reserves, same amounts), so extras priced behind its swaps are priced behind the real ones;
        // otherwise they wait for the next round
        const same = (a, b) => a.plan.amountIn === b.plan.amountIn && a.plan.amountOut === b.plan.amountOut && a.hops.length === b.hops.length && a.hops.every((h, i) => h.pool === b.hops[i].pool && h.rin === b.hops[i].rin && h.rout === b.hops[i].rout);
        const sameBlock = h0 != null && this.chain.lastHead && this.chain.lastHead.height === h0;
        const twin = sameBlock && full && full.best && Bot.loopKey(full.best.l) === Bot.loopKey(best.l) && same(full.best, best) ? full.best : null;
        const extras = (twin && twin.extra) || [];
        if (extras.length) {
          const FAILED = Symbol('failed');
          const checked = await Promise.all(extras.map(it => Promise.resolve().then(() => this.loopReady(it, full.known, c)).catch(e => ({ [FAILED]: e }))));
          const ready = [];
          let dropped = false;
          for (let i = 0; i < extras.length; i++) {
            const it = extras[i], r = checked[i];
            if (dropped && it.regrouped) continue; // priced behind a loop that was left out: left out too (as loopTrade)
            if (r && r[FAILED]) throw r[FAILED];
            if (r) ready.push(r); else dropped = true;
          }
          if (ready.length) p2 = this.loopTrade({ best, known: full.known, c, ready, ch: { after: first, noContinue: true, landed } }, round);
        }
      } catch (e) { late = e; } // the fast-lane send is seen through first, then this is raised (as a failed check would be)
    }
    const [r1, r2] = await Promise.allSettled([p1, p2]);
    const koinLanded = landed.filter(g => g.l.start === 'koin');
    // a transaction of this pair still not seen in a block may land between the two balance reads and is booked later
    // from its own receipt: then the landed loops are checked against their receipts, never the balance
    if (koinLanded.length) await this.loopReconcile(koinLanded, this.unsettledSince(t0) ? null : await before);
    for (const g of landed) await this.loopBook(g, round);
    if (r1.status === 'fulfilled' && r1.value === 'landed' && r2.status === 'fulfilled' && r2.value === 'sent') {
      this.chainOffUntil = Date.now() + 6 * 3600e3;
      this.log('the second transaction (sent right behind the best loop) was not in a block in time; for 6 h the extra loops ride in one transaction with the best loop again');
    }
    for (const r of [r1, r2]) if (r.status === 'rejected') throw r.reason;
    if (late) throw late;
    if ((r1.value === 'landed' || r2.value === 'landed') && round + 1 < (c.maxRounds ?? 10)) return this.loopCheck(round + 1);
  }

  // W3: pools that moved since the last look (one read of the new blocks' receipts): their reserves in the scan's
  // pool list are updated and the loop list is rebuilt from them, so a loop that started paying this block is watched
  // now, not at the next minute's scan. Our own pools are read live every pass: a change there rebuilds the list too.
  // A failed read changes nothing (the list stays as it was; the next block or scan catches up) and is logged.
  async applyPoolMoves() {
    const h = this.chain.lastHead; // the head the bot saw this block (chain.head() keeps it)
    if (!this.scan || !h || typeof this.chain.poolMoves !== 'function') return;
    if (this.movesFrom == null) this.movesFrom = h.height;
    if (this.movesFrom > h.height) return;
    let moves;
    try { moves = await this.chain.poolMoves(this.movesFrom, h); } catch (e) { this.logEvery('poolmoves', 600e3, 'reading the new blocks for pool moves failed, the loop list waits for the next scan: ' + (e && e.message ? e.message : e)); return; }
    const from = this.movesFrom;
    this.movesFrom = h.height + 1;
    this.noteMovesRes(moves, from, h);
    if (moves) { try { this.gapBook().noteMovers(moves.movers, undefined, moves.gains); this.gapBook().noteGains(moves.gains); } catch (e) {} } // the gap book only notes
    if (!moves || !moves.size) return;
    let changed = 0;
    // a move smaller than this share of a reserve (default 0.1%) can't open a loop outside the list's band: no rebuild,
    // so dust trades can't make the bot rebuild its list every block
    const minMove = Number(this.cfg.loops.rebuildMovePct ?? 0.1) / 100;
    for (const p of this.scan.koindx || []) {
      const m = moves.get(p.id);
      if (!m) continue;
      // only pools whose decimals KoinDX really gave (never assume 8): the API's reserves are scaled by them
      if (!(p.k0 > 0 && p.k1 > 0)) continue;
      const r0 = Number(m.a) / 10 ** p.k0, r1 = Number(m.b) / 10 ** p.k1;
      const rel = (x, y) => (y > 0 ? Math.abs(x - y) / y : x > 0 ? 1 : 0);
      if (rel(r0, p.r0) < minMove && rel(r1, p.r1) < minMove) continue;
      // the pool's size in dollars moves with its reserves (a pool emptied out drops below loops.minPoolUsd)
      if (p.r0 > 0 && p.r1 > 0 && p.usd > 0) p.usd = p.usd * (r0 / p.r0 + r1 / p.r1) / 2;
      p.r0 = r0; p.r1 = r1; changed++;
      (this.fastMoved = this.fastMoved || new Set()).add(p.id); // fast lane: pools that moved this block
    }
    if (changed) { this.cycles = null; this.stats.poolMoves = (this.stats.poolMoves || 0) + changed; this.koinVal = Bot.poolKoinValues(this.scan.koindx, this.minPoolKoin()); }
  }

  // ---- 2026-12-28 (Carl: "the other bot just kicks our butt"): on Dec 27 a KOIN>WINK>DRUGS>KOIN gap worth 88 KOIN sat
  // open for hours in two small pools and the bot never tried it. Two causes are closed here:
  // (1) a pool KoinDX values at under loops.minPoolUsd (or at $0) was left out even when it holds hundreds of KOIN;
  //     now it also counts by its value in KOIN from its reserves (loops.minPoolKoin, default 200; 0 = off);
  // (2) the loop list is built from KoinDX's reserves, which can be stale for quiet pools; every loops.sweepMin
  //     minutes (default 10; 0 = off) the bot reads every usable KoinDX pool on its own node, in the background,
  //     and those exact reserves (kept fresh by each block's moves) replace KoinDX's at every scan.
  minPoolKoin() {
    const n = Number((this.cfg.loops || {}).minPoolKoin ?? 200);
    return Number.isFinite(n) && n > 0 ? n : Infinity;
  }
  poolBig(p, minUsd) {
    if (!(p.usd < minUsd)) return true;
    const v = this.koinVal && this.koinVal.get(p.id);
    return v >= this.minPoolKoin();
  }
  // each pool's value in KOIN: KOIN itself, or a token priced by its deepest KOIN pool (one that holds at least half
  // of minPoolKoin in KOIN, so a dust pool can't set a price). A pool counts twice its smaller side: one side
  // swollen by a big trade is not depth.
  static poolKoinValues(pools, minK) {
    const isK = t => t === ADDR.KOIN || t === 'koin';
    const px = new Map();
    for (const p of pools || []) {
      if (!(p.r0 > 0 && p.r1 > 0)) continue;
      const [kr, t, tr] = isK(p.t0) ? [p.r0, p.t1, p.r1] : isK(p.t1) ? [p.r1, p.t0, p.r0] : [];
      if (!t || isK(t) || !(kr >= minK / 2)) continue;
      const cur = px.get(t);
      if (!cur || kr > cur.depth) px.set(t, { px: kr / tr, depth: kr });
    }
    const out = new Map();
    for (const p of pools || []) {
      if (!(p.r0 > 0 && p.r1 > 0)) continue;
      // a token side counts at most its pricing pool's KOIN depth (a tiny KOIN pool can't make a huge one "worth"
      // thousands); a pool needs KOIN on one side or both sides priced, so a junk side never borrows a value
      const side = (t, r) => (isK(t) ? r : px.has(t) ? Math.min(r * px.get(t).px, px.get(t).depth) : null);
      const a = side(p.t0, p.r0), b = side(p.t1, p.r1);
      if (a == null && b == null) continue;
      if ((a == null && !isK(p.t1)) || (b == null && !isK(p.t0))) continue;
      out.set(p.id, 2 * (a == null ? b : b == null ? a : Math.min(a, b)));
    }
    return out;
  }
  // exact reserves read on chain: { r0, r1, h (block), at }; an older read never replaces a newer one
  noteChainRes(id, r0, r1, h) {
    const m = this.chainRes = this.chainRes || new Map();
    const cur = m.get(id);
    if (cur && h != null && cur.h != null && cur.h > h) return false;
    m.set(id, { r0, r1, h, at: Date.now() });
    return true;
  }
  // every block's moves keep the chain reserves exact: a moved pool takes its new reserves (or is forgotten when its
  // decimals are unknown); blocks the read could not cover (poolMoves reads the last 20 at most) forget them all
  noteMovesRes(moves, from, h) {
    if (!this.sweepMs()) return;
    this.chainRes = this.chainRes || new Map(); // also while the first sweep reads: a move it misses must win
    if (!moves || !h || !(from >= h.height - 19)) { this.chainRes.clear(); return; }
    const byId = new Map(((this.scan && this.scan.koindx) || []).map(p => [p.id, p]));
    for (const [id, m] of moves) {
      const p = byId.get(id);
      if (p && p.k0 > 0 && p.k1 > 0 && m && typeof m.a === 'bigint') this.noteChainRes(id, Number(m.a) / 10 ** p.k0, Number(m.b) / 10 ** p.k1, h.height);
      else this.chainRes.delete(id);
    }
  }
  sweepMs() {
    const n = Number((this.cfg.loops || {}).sweepMin ?? 10);
    return Number.isFinite(n) && n > 0 ? Math.max(1, n) * 60e3 : 0;
  }
  // a new scan's KoinDX pools take the reserves the bot read itself (younger than one sweep), so stale figures can't
  // hide a gap; their dollar size moves with them as in applyPoolMoves
  overlayChainRes(koindx) {
    const ms = this.sweepMs();
    if (!ms || !this.chainRes) return 0;
    let n = 0;
    for (const p of koindx || []) {
      const e = this.chainRes.get(p.id);
      if (!e || Date.now() - e.at > ms || !(p.k0 > 0 && p.k1 > 0)) continue;
      if (e.r0 === p.r0 && e.r1 === p.r1) continue;
      if (p.r0 > 0 && p.r1 > 0 && p.usd > 0) p.usd = p.usd * (e.r0 / p.r0 + e.r1 / p.r1) / 2;
      p.r0 = e.r0; p.r1 = e.r1; n++;
    }
    for (const [id, e] of this.chainRes) if (Date.now() - e.at > ms) this.chainRes.delete(id);
    return n;
  }
  // the slow sweep: started from loopFind, never awaited there (the block's pricing never waits for it); one at a time
  sweepReserves() {
    const ms = this.sweepMs();
    if (!ms || this._sweeping || !this.scan || !this.fastLoops() || !this.chain.lastHead) return null;
    // own node only: never hundreds of reads on a public node (also after a fail-over to one)
    const own = (this.cfg.rpc || [])[0];
    if (!own || nodeKind(own) !== 'local node' || (this.chain.node && this.chain.node !== own)) return null;
    if (Date.now() - (this._sweptAt || 0) < ms) return null;
    this._sweeping = true; this._sweptAt = Date.now();
    const minUsd = (this.cfg.loops || {}).minPoolUsd ?? 0.5;
    const pools = (this.scan.koindx || []).filter(p => p.k0 > 0 && p.k1 > 0 && this.poolBig(p, minUsd)).slice(0, 2000);
    const h = this.chain.lastHead.height; // reads start at this block: a move seen later wins over them
    const scanAt = this.scan;
    const got = [];
    const run = (async () => {
      // 4 at a time: gentle on the node, so the block's own pricing reads are not held up
      for (let i = 0; i < pools.length; i += 4) {
        await Promise.all(pools.slice(i, i + 4).map(async p => {
          try { const r = await this.chain.reserves(p.id); if (r && typeof r.a === 'bigint') got.push([p, Number(r.a) / 10 ** p.k0, Number(r.b) / 10 ** p.k1]); } catch (e) {}
        }));
      }
      // a new scan came while reading: its KoinDX figures may be newer than these reads, so they are dropped
      if (this.scan !== scanAt) { this.lastSweep = { at: Date.now(), pools: pools.length, read: got.length, changed: 0, dropped: true }; return this.lastSweep; }
      const cur = new Map((this.scan && this.scan.koindx || []).map(p => [p.id, p]));
      const minMove = Number(this.cfg.loops.rebuildMovePct ?? 0.1) / 100;
      const rel = (x, y) => (y > 0 ? Math.abs(x - y) / y : x > 0 ? 1 : 0);
      let changed = 0;
      for (const [p0, r0, r1] of got) {
        if (!this.noteChainRes(p0.id, r0, r1, h)) continue;
        const p = cur.get(p0.id);
        if (!p || (rel(r0, p.r0) < minMove && rel(r1, p.r1) < minMove)) continue;
        if (p.r0 > 0 && p.r1 > 0 && p.usd > 0) p.usd = p.usd * (r0 / p.r0 + r1 / p.r1) / 2;
        p.r0 = r0; p.r1 = r1; changed++;
      }
      if (changed && this.scan) { this.cycles = null; this.koinVal = Bot.poolKoinValues(this.scan.koindx, this.minPoolKoin()); }
      this.lastSweep = { at: Date.now(), pools: pools.length, read: got.length, changed };
      return this.lastSweep;
    })().catch(e => { this.logEvery('sweep', 3600e3, 'pool sweep: ' + (e && e.message ? e.message : e)); return null; })
      .finally(() => { this._sweeping = false; });
    this._sweepRun = run;
    return run;
  }

  // the loop list's pools from KoinDX (or the copy saved on disk), the code scan and the peg check: this.scan
  async buildScan(c, fast, bg = false) {
    // W4: who moved pools in the blocks since the last look (the list below is rebuilt, so their reserves are
    // not needed, only the payers); a failed read only leaves those blocks out of the gap book
    if (fast && !bg) await this.readMovers(); // (in the background, every pass's own block read notes the movers)
    // KoinDX unreachable: no fresh peg check, so cross-peg loops stop until the next good scan (fail closed);
    // with the peg protector OFF there is no check to miss, so the 1:1 groups stay
    // 2026-12-30: KoinDX's API down (502 at Carl's restart) left a fresh bot with no loops at all. The last good list is
    // kept on disk; with no list in memory it is used (reserves then come from the chain: sweep, block moves, and every
    // loop is priced on chain before signing). Peg groups still fail closed, and every code and pin check still runs.
    const startHead = this.chain.lastHead ? this.chain.lastHead.height : null; // moves are watched from here on
    let got, saved = null;
    try { got = await Promise.all([(this._fetchPairs || fetchPairs)(), (this._fetchListed || fetchListed)()]); this.savePairs(got[0], got[1]); }
    catch (e) {
      const closed = this.pegProtectorOn() ? new Map() : this.loopEquiv();
      if (this.scan) { this.scan.peg = closed; throw e; }
      // no list saved yet (or too old): our own pools alone, read on chain like always (Carl 2026-12-30: "we have a DEX
      // of our own"); KoinDX's pools join as soon as its list can be read again (tried every scan, in the background)
      saved = this.loadPairs() || { pairs: [], listed: new Set(['koin', 'vhp']), ago: null };
      this.logEvery('pairs-saved', 3600e3, `KoinDX's pool list could not be read (${e && e.message ? e.message : e}); ${saved.ago ? `loops use the list saved ${saved.ago}, with reserves read from the chain` : 'loops go through our own pools only until it can be read again'}`);
      // which tokens count as KoinDX-listed: the saved file's own set is never trusted. These count: UP, vETH, vUSDT,
      // vUSDC (their code is fixed in this source), KoinDX's token list if that one can still be read, and pinned tokens
      // marked "listed" (KoinDX listed them at the last good scan; their code is re-read against the pin before every
      // trade). Every other token goes through the code scan, as an unlisted token does.
      let fresh = null; try { const s = await (this._fetchListed || fetchListed)(); if (Bot.realList(s)) fresh = s; } catch (e2) {}
      const pins = this.pinsLoad();
      const pinnedListed = Object.entries((pins && pins.tokens) || {}).filter(([, v]) => v && v.listed === true && v.kind !== 'contract').map(([t]) => t);
      saved.listed = new Set(['koin', 'vhp', ...Object.keys(GUARD_OFF_CODE), ...pinnedListed, ...(fresh || [])]);
      got = [saved.pairs, saved.listed];
    }
    const [koindx, listed] = got;
    if (!saved) this.pinsMarkListed(listed);
    // 2026-12-28: KoinDX's own figures can be stale or say $0 for a small pool; the reserves the bot read on chain
    // (sweep + every block's moves) replace them, and each pool also gets a value in KOIN (see poolBig)
    this.overlayChainRes(koindx);
    let koinVal = Bot.poolKoinValues(koindx, this.minPoolKoin());
    const ownT = new Set((this.cfg.ownPools && this.cfg.ownPools.pairs || []).flat().flatMap(t => (t === 'koin' || t === ADDR.KOIN ? ['koin', ADDR.KOIN] : [t])));
    // tokens of pools found on chain (pairs the owner created, launched pairs too) get the same code scan
    let found = []; try { found = (await this.ownPairs()).flat().filter(t => t !== 'koin' && t !== ADDR.KOIN); } catch (e) {}
    // start tokens (e.g. MK, Carl 2026-12-15) are scanned first too, so many unknown tokens can't crowd them out
    const startIds = this.loopStarts().filter(t => t !== 'koin' && t !== 'vhp');
    const codeOk = await this.codeTokensOk(koindx, id => listed.has(id) || ownT.has(id) || (c.allowTokens || []).includes(id) || id === 'koin' || id === ADDR.KOIN, [...startIds, ...found]);
    // our own pools count in the peg check too; unreadable = KoinDX's pools alone (both are reserves, not reserveUSD)
    // (the pools read by the last loop pass are reused when under a minute old: no extra node reads)
    let ownNow = null; try { ownNow = this.ownSeen && Date.now() - this.ownSeen.at < 60e3 ? this.ownSeen.pools : await this.ownPoolsNow(); this.ownSeen = this.ownSeen && this.ownSeen.pools === ownNow ? this.ownSeen : { at: Date.now(), pools: ownNow }; } catch (e) {}
    if (bg) { this.overlayChainRes(koindx); koinVal = Bot.poolKoinValues(koindx, this.minPoolKoin()); } // moves seen while this refresh ran
    // the new list, its pool values, the loops and the block to watch from all change together
    this.koinVal = koinVal;
    this.scan = { koindx, listed, peg: saved ? (this.pegProtectorOn() ? new Map() : this.loopEquiv()) : this.pegEquiv(koindx, ownNow || [], !!ownNow), codeOk, saved: !!saved };
    this.cycles = null;
    // the list is as of when this build started (a background build can take seconds): watch moves from there, so a
    // block that came in meanwhile is not skipped (moves re-applied on a fresh list only re-read reserves)
    this.movesFrom = startHead == null ? null : bg && this.movesFrom != null ? Math.min(this.movesFrom, startHead + 1) : startHead + 1;
  }
  // a good KoinDX scan marks which pinned tokens KoinDX lists (and unmarks delisted ones): with KoinDX down at a
  // fresh start, only these (and the fixed-code tokens) count as listed
  // KoinDX's token list really answered (a failed read gives just koin and vhp)
  static realList(s) { return !!s && typeof s.has === 'function' && [...s].some(t => t !== 'koin' && t !== 'vhp'); }
  pinsMarkListed(listed) {
    const pins = this.pins || (fs.existsSync(path.join(this.dataDir, 'code-pins.json')) ? this.pinsLoad() : null);
    if (!pins || !pins.tokens || !Bot.realList(listed)) return;
    let changed = false;
    for (const [t, v] of Object.entries(pins.tokens)) {
      if (!v || v.kind === 'contract') continue;
      const want = listed.has(t);
      if (want && v.listed !== true) { v.listed = true; changed = true; }
      else if (!want && v.listed) { delete v.listed; changed = true; }
    }
    if (changed) this.pinsSave();
  }
  refreshScanBg(c, fast) {
    if (this._scanBg) return this._scanBg;
    // the peg check is due again: until the new list lands, 1:1 groups fail closed (peg protector ON), as before the
    // background refresh, when a KoinDX outage stopped them at once (with the protector OFF nothing changes)
    if (this.scan) this.scan.peg = this.pegProtectorOn() ? new Map() : this.loopEquiv();
    this._scanBg = this.buildScan(c, fast, true)
      .catch(e => { this.logEvery('scan-bg', 600e3, 'loop list refresh failed, the current list stays (tried again next minute): ' + (e && e.message ? e.message : e)); })
      .finally(() => { this._scanBg = null; });
    return this._scanBg;
  }
  // the last good KoinDX list, saved at most every 10 minutes (data/koindx-pairs.json; read only when KoinDX is down)
  savePairs(pairs, listed) {
    if (!Array.isArray(pairs) || !pairs.length || Date.now() - (this._pairsSavedAt || 0) < 600e3) return;
    this._pairsSavedAt = Date.now();
    try {
      const f = path.join(this.dataDir, 'koindx-pairs.json');
      fs.writeFileSync(f + '.tmp', JSON.stringify({ at: new Date().toISOString(), pairs, listed: [...(listed || [])] }));
      fs.renameSync(f + '.tmp', f);
    } catch (e) {}
  }
  loadPairs(maxDays = 7) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'koindx-pairs.json'), 'utf8'));
      const at = Date.parse(j.at), age = Date.now() - at;
      if (!Array.isArray(j.pairs) || !j.pairs.length || !(age >= 0 && age < maxDays * 864e5)) return null;
      const ok = p => p && typeof p.id === 'string' && typeof p.t0 === 'string' && typeof p.t1 === 'string' && [p.r0, p.r1, p.usd].every(Number.isFinite);
      const pairs = j.pairs.filter(ok);
      if (!pairs.length) return null;
      // the saved "listed by KoinDX" set is NOT trusted (a token may have been delisted since, and a file can be
      // changed): buildScan decides which tokens count as listed (pinned tokens, or KoinDX's token list if it answers)
      return { pairs, listed: new Set(['koin', 'vhp']), ago: `${Math.round(age / 60e3)} min ago` };
    } catch (e) { return null; }
  }

  // the best paying loop right now, without trading: { best, known, c } (best may be null), or null
  // compare: price loops now even between scans (for the VHP-vs-loop choice), reusing the last pool list
  // opts.only: price just these loops (the fast lane), on the own pools / balances already being read (opts.own, opts.pre)
  async loopFind(round = 0, compare = false, opts = {}) {
    const c = this.cfg.loops;
    if (!c.enabled) return null;
    if ((this.manaShortUntil || 0) > Date.now()) return null; // the node just said the bot's mana is busy
    const fast = this.fastLoops() || (compare && !!this.scan);
    const only = opts.only || null;
    if (only) { /* the pass that called this has read the blocks already */ } else if (round === 0) {
      this.fastMoved = null;
      const due = !this.scan || Date.now() - this.lastLoopScan >= c.scanEverySec * 1000;
      if (!due && !fast) return null;
      if (due) {
        this.lastLoopScan = Date.now();
        // 2026-12-30 (Carl's log: one 5.4 s pricing pass): the minute's KoinDX download ran inside the block's pass. With
        // a list already in memory it now runs in the background, and this pass prices the current list right away
        if (this.scan && fast) this.refreshScanBg(c, fast);
        else await this.buildScan(c, fast);
      }
      // W3 (spec A3): between scans, a pool someone traded must not wait up to a minute to be looked at again. Every
      // block, the pools that moved are read from the block itself and the loop list is rebuilt from their new reserves
      if (fast && (!due || this._scanBg)) await this.applyPoolMoves();
      if (fast) this.sweepReserves(); // background: the next pass uses what it found
    } else if (fast) {
      // 2026-12-31 (Carl's log, 2:07 AM: one pass ran 60+ s clearing small loops one send after another): a further round
      // of the same pass comes after the bot's own loop landed, a block or more later. It now reads the new blocks first,
      // as a new pass would: pools someone else moved meanwhile join the loop list, so a fresh, bigger gap is ranked
      // against the small loops left (the loop worth the most goes first, as always). A failed read changes nothing.
      try {
        const h = await this.chain.head();
        if (h && h.height > ((this.sawHead && this.sawHead.height) || 0)) {
          this.sawHead = { height: h.height, at: Date.now() }; // speed log: this round counts from the block it saw
          await this.applyPoolMoves();
        }
      } catch (e) { this.logEvery('round-head', 600e3, 'reading the new blocks between two sends failed, this round prices the list it has: ' + (e && e.message ? e.message : e)); }
    }
    if (!only) this.passAt = Date.now(); // W1 timing: when this pricing pass started
    this.blockRes = new Map(); // fresh on-chain reserves for this pass (pools shared by many loops are read once)
    // 2026-12-31 (speed): the bot's balances are read now, alongside its own pools (they waited for the loop list and
    // every pool read before; nothing they hold depends on those). The same reads, the same block, as before
    const pre = opts.pre || { w: Promise.resolve().then(() => this.wallet()), toks: new Map() };
    pre.w.catch(() => {});
    if (!opts.pre) for (const t of this.loopStarts()) if (t !== 'koin' && t !== 'vhp') { const v = Promise.resolve().then(() => this.tokenBalance(t)); v.catch(() => {}); pre.toks.set(t, v); }
    this.token0s = this.token0s || new Map();
    const realRes = id => { if (!this.blockRes.has(id)) this.blockRes.set(id, this.chain.reserves(id)); return this.blockRes.get(id); };
    const tok0 = id => { if (!this.token0s.has(id)) this.token0s.set(id, this.chain.token0(id).catch(e => { this.token0s.delete(id); throw e; })); return this.token0s.get(id); }; // a failed read is retried later, never kept
    const { koindx, listed } = this.scan;
    const own = opts.own || await this.ownPoolsLive();
    const ownMoved = new Set();
    if (!only) {
      // our own pools moved since the loop list was built: rebuild it from their new reserves (W3)
      const ownSig = own.map(p => `${p.id}:${p.r0}:${p.r1}`).join('|');
      if (this.cycles && this.ownSig !== ownSig) this.cycles = null;
      this.noteOwnSig(ownSig);
      const was = new Map(((this.ownSeen && this.ownSeen.pools) || []).map(p => [p.id, p]));
      for (const p of own) { const o = was.get(p.id); if (o && (o.r0 !== p.r0 || o.r1 !== p.r1)) ownMoved.add(p.id); }
      this.ownSeen = { at: Date.now(), pools: own }; // the next scan's peg check and the price book reuse this read
    }
    const ownOff = !!(this._ownPause && this._ownPause.paused);
    // tokens of the pools YOU listed in config.json (not every pool found on chain) count as known
    const ownTokens = new Set((this.cfg.ownPools && this.cfg.ownPools.pairs || []).flat().flatMap(t => (t === 'koin' || t === ADDR.KOIN ? ['koin', ADDR.KOIN] : [t])));
    // Unlisted tokens run their own code inside our signed transaction. Live trading only allows them
    // once the Bot Guard is on the bot's address (it blocks any contract but the router/our pool from moving funds).
    const unlistedOk = this.unlistedAllowed();
    const codeOk = this.scan.codeOk || new Set();
    const known = id => listed.has(id) || ownTokens.has(id) || (c.allowTokens || []).includes(id) || codeOk.has(id);
    // AB-068: live with the Guard off, only KOIN and the pinned core tokens (their code is re-read before signing)
    const guardOff = this.live && !this.guardOn;
    if (guardOff) this.logEvery('guard-off-loops', 3600e3, 'Bot Guard is OFF: loops only go through KOIN, VHP, UP, vETH, vUSDT and vUSDC (each code checked right before signing). Run install-guard.bat to allow the other listed tokens (the bot notices within 10 minutes).');
    const allow = id => (guardOff ? this.guardOffToken(id) : unlistedOk || known(id));
    // the fast lane (see loopTradeFast): first the KOIN loops through the pools that moved this block
    if (!only && !opts.noFast && round === 0 && !compare && this.fastLaneOn(c)) {
      const moved = new Set([...(this.fastMoved || []), ...ownMoved]);
      if (moved.size) {
        try {
          const fl = this.fastLaneLoops(moved, [...koindx.filter(p => this.poolBig(p, c.minPoolUsd ?? 0.5)), ...own], allow, c);
          // (its reads, this block's, stay in this.blockRes: the full pass below reuses them instead of reading again)
          const f = fl.length ? await this.loopFind(0, false, { only: fl, own, pre }) : null;
          if (f && f.best && f.best.l.start === 'koin' && f.best.plan.profit >= fromK(c.fastLaneKoin ?? 100)) {
            this.lastGoodLoopAt = Date.now(); // (as the full pass does for a paying KOIN loop: the loop float stays kept)
            return { ...f, bestKoin: f.best, fastLane: true };
          }
        } catch (e) {
          const msg = String(e && e.message ? e.message : e);
          if (TRANSPORT.test(msg) || e instanceof TypeError || e instanceof RangeError) throw e;
          this.logEvery('fastlane', 600e3, 'the fast lane could not price the moved pools, the full pass goes on: ' + msg.slice(0, 160));
        }
      }
    }
    if (only) { /* the fast lane's loops, as given */ } else if (!this.cycles) {
      // fast: loops within 0.5% of paying by the (slightly stale) API numbers; slow: only ones that pay now
      const t0 = Date.now();
      // pools too small by KoinDX's dollars may still join by their value in KOIN (poolBig); the filter is done here
      const minUsdL = c.minPoolUsd ?? 0.5;
      const found = LoopCore.findLoops([...koindx.filter(p => this.poolBig(p, minUsdL)), ...own], this.loopStarts(), { equiv: this.scan.peg || new Map(), maxHops: c.maxHops ?? 5, revisit: c.revisitTokens !== false, minEdge: fast ? (c.nearEdge ?? 0.995) : (c.minCandidateEdge ?? 1.0001), minUsd: 0, allowToken: allow });
      // the best loops for EACH starting token: KOIN loops used to fill every slot, so UP loops were never watched
      const per = fast ? (c.watchLoops ?? 60) : 12;
      const byStart = {};
      for (const l of found.sort((x, y) => y.edge - x.edge)) (byStart[l.start] = byStart[l.start] || []).push(l);
      this.cycles = [...Bot.watchPick(byStart.koin || [], per), ...Object.entries(byStart).filter(([k]) => k !== 'koin').flatMap(([, v]) => Bot.watchPick(v, fast ? (c.watchLoopsOther ?? per) : per))];
      // the list is now rebuilt whenever a pool moves (W3): say so if that ever gets slow enough to cost a block
      const took = Date.now() - t0;
      if (took > 1000) this.logEvery('findslow', 3600e3, `building the loop list took ${(took / 1000).toFixed(1)} s (${found.length} loops); loops.maxHops or loops.minPoolUsd can make it faster`);
    }
    // (kept in a local: a background list refresh may land during this pass's awaits and reset this.cycles)
    const cycles = only || this.cycles;
    // (2026-12-30 speed: each loop's rough estimate from the API numbers was worked out here every block and never used)
    const cands = cycles.map(l => ({ l }));
    if (!only) {
      this.lastLoopBest = 0; this.lastLoopCount = 0; this.lastOtherCount = 0; this.lastOtherPriced = 0;
      this.lastWatchedOther = cycles.filter(l => l.start !== 'koin').length;
    }
    if (!cands.length) {
      if (only) return null;
      // no loop near paying: every gap the bot was following has closed (W4)
      if (round === 0 && !compare) { try { await this.trackGaps([], new Map()); } catch (e) { this.logEvery('gaps', 3600e3, 'gap book: ' + (e && e.message ? e.message : e)); } }
      return null;
    }
    // W1: every pool the watched loops go through is read at once (in parallel, 16 at a time), not one after another
    // as each loop is priced; the answers are shared by all loops this pass. A read that fails here is left for the
    // loop that needs it (it skips that pool for a few minutes, as before).
    // other start tokens' balances once per pass (in parallel), and only loops the bot can start are read
    const heldTok = new Map();
    await Promise.all([...new Set(cycles.map(l => l.start))].filter(t => t !== 'koin' && t !== 'vhp').map(t => (pre.toks.get(t) || this.tokenBalance(t)).then(v => heldTok.set(t, v), () => {})));
    const canStart = l => l.start === 'koin' || l.start === 'vhp' || (heldTok.get(l.start) || 0n) > 0n;
    const poolIds = [...new Set(cycles.filter(canStart).flatMap(l => l.edges.map(e => e.p.id)))].filter(id => !((this.badPools && this.badPools.get(id)) > Date.now()));
    // (token0 is read once per pool and kept, so it is not part of this)
    // 2026-12-31 (speed): on your own node up to 64 pool reads are open at once (16 at a time took 5 rounds, each a full
    // wait on the node); a public node still gets 16
    // (the width is looked at again before each read starts, so after a fail-over a public node never gets more than 16)
    await new Promise(done => {
      let next = 0, open = 0;
      const pump = () => {
        while (next < poolIds.length && open < Bot.readBatch(this.chain.node, this.cfg.rpc)) {
          const id = poolIds[next++]; open++;
          Promise.resolve().then(() => realRes(id)).catch(() => {}).then(() => { open--; pump(); });
        }
        if (next >= poolIds.length && open === 0) done();
      };
      pump();
    });
    const w = await pre.w;
    // while mana is held for VHP, loops don't trade, but KOIN loops are still priced so a big missed one is reported
    const held = this.manaHeld(w, 'KOIN loops');
    let missed = null; // the KOIN loop that would pay the most more with more KOIN/mana in the bot
    const short = new Map(); // W4: KOIN loops the bot can't (fully) take for lack of KOIN, at their full size
    // each loop costs ~3.5-6 KOIN of mana (measured), which refills by itself; the minimum is yours (loops.minProfitKoin)
    const floorK = fromK(c.minProfitKoin);
    // Carl 2027-01-01: with plenty of mana (more than loops.manaRichKoin, default 50,000) loops down to
    // loops.manaRichMinKoin (default 0.0001 KOIN) are taken too; at or below it, loops.minProfitKoin again, block by block.
    // They ride only next to a loop that pays the normal minimum (loops.manaRichAlone true lets them go on their own).
    const tinyK = this.manaRichFloor(w, c);
    const loopFloor = tinyK != null ? tinyK : floorK;
    if (!only) this.lastTinyFloor = tinyK != null ? toK(tinyK) : null;
    let best = null, bestKoin = null; // the loop worth the most; the best KOIN loop (for the VHP-buy choice)
    const pays = []; // every loop that pays now (for sending several in one transaction)
    this.badLoops = this.badLoops || new Map();
    this.badPools = this.badPools || new Map();
    for (const { l } of cands) {
      // a loop the chain just refused is parked for a while, so the next-best loop gets its turn
      if ((this.badLoops.get(Bot.loopKey(l)) || 0) > Date.now()) continue;
      // our pool contract is paused: loops through our pools wait (nothing is sent, nothing parked)
      if (ownOff && l.edges.some(e => e.p.venue === 'own')) continue;
      // a loop that ends in its pegged partner runs only while that peg holds (checked with every scan)
      if (!Bot.pegHolds(this.scan.peg, l)) continue;
      // a pool the node could not read a moment ago is skipped for a few minutes (every loop through it)
      if (l.edges.some(e => (this.badPools.get(e.p.id) || 0) > Date.now())) continue;
      // a token whose code no longer matches its pin (or could not be read a moment ago): its loops wait
      if (this.pinBlockedPath(l)) continue;
      const hops = [], reals = [];
      let at = null;
      try {
        for (const e of l.edges) {
          at = e.p.id;
          const real = await realRes(e.p.id);
          const r = this.live ? real : this.shadowOf(e.p.id, real);
          const fwd = (await tok0(e.p.id)) === (e.from === 'koin' ? ADDR.KOIN : e.from === 'vhp' ? ADDR.VHP : e.from);
          const hop = { rin: fwd ? r.a : r.b, rout: fwd ? r.b : r.a, fwd, pool: e.p.id, venue: e.p.venue, feeBps: e.p.feeBps, from: e.from, to: e.to };
          // our pool, read with its fee settings now: carried exactly through a group (only when the fee read now is
          // the fee the loop was priced with)
          if (e.p.venue === 'own' && Number.isInteger(r.ownerShareBps) && Number(r.feeBps) === Number(e.p.feeBps)) hop.ownerShareBps = r.ownerShareBps;
          hops.push(hop);
          reals.push(real);
        }
      } catch (e) {
        // the node is down, or a bug in this code: stop the whole check (as before), so it shows as an error
        const msg = String(e && e.message ? e.message : e);
        if (TRANSPORT.test(msg) || e instanceof TypeError || e instanceof RangeError) throw e;
        // one pool the node answers for but cannot read (a broken or odd contract) must not stop every other
        // loop and the VHP buy: skip that pool for a few minutes and go on with the rest
        const mins = c.unreadablePoolMin ?? 5;
        this.badPools.set(at, Date.now() + mins * 60e3);
        this.logEvery('unreadable:' + at, 3600e3, `pool ${at} could not be read, loops through it skipped for ${mins} min (${msg.slice(0, 160)})`);
        continue;
      }
      // loops can start from KOIN, or from another token the bot holds (e.g. UP); profit stays in that token
      if (l.start !== 'koin' && w.mana < fromK((this.cfg.manaReserveKoin ?? 5) + LOOP_TX_MANA_KOIN)) continue;
      const cap = held && l.start === 'koin' ? 0n : l.start === 'koin' ? this.loopSpendable(w) : l.start === 'vhp' ? w.vhp : (heldTok.has(l.start) ? heldTok.get(l.start) : await this.tokenBalance(l.start));
      if (l.start === 'koin') {
        // what this loop would pay at its best size if the bot had the KOIN (and mana) for it
        const full = Bot.bestSize(hops, hops[0].rin);
        if (full.amountIn > cap && full.profit > 0n) {
          const now = cap > 0n ? Bot.bestSize(hops, cap).profit : 0n;
          const more = full.profit - (now > 0n ? now : 0n);
          if (!missed || more > missed.more) missed = { more, need: full.amountIn - cap, size: full.amountIn, profit: full.profit, path: [l.start, ...l.edges.map(e => e.to)] };
          if (full.profit >= floorK) short.set(Bot.loopKey(l), { value: toK(full.profit), path: [l.start, ...l.edges.map(e => e.to)], pools: l.edges.map(e => e.p.id), why: held ? 'held' : 'koin' });
        }
      }
      let capT = cap;
      const trial = await this.trialCap(l);
      if (trial != null && trial < capT) capT = trial;
      if (capT <= 0n) continue;
      if (l.start !== 'koin') this.lastOtherPriced++; // the bot holds this start token, so the loop was really priced
      const b = Bot.bestSize(hops, hops[0].rin < capT ? hops[0].rin : capT);
      // per-token minimum (in KOIN value), e.g. loops.minProfitByToken[UP] = 0.00001; otherwise loops.minProfitKoin
      const perTok = l.start !== 'koin' && c.minProfitByToken && c.minProfitByToken[l.start];
      const minProfit = l.start === 'koin' ? loopFloor : await this.inToken(l.start, perTok ? fromK(perTok) : loopFloor);
      if (b.profit < minProfit) { if (l.start === 'koin' && b.profit > 0n && toK(b.profit) > this.lastLoopBest) this.lastLoopBest = toK(b.profit); continue; }
      const plan = this.planSegments(hops, b.amountIn);
      // "best" in the log is what the loop really pays as it would be sent (after splitting into swaps)
      if (l.start === 'koin' && plan && plan.profit > 0n && toK(plan.profit) > this.lastLoopBest) this.lastLoopBest = toK(plan.profit);
      if (!plan || plan.profit < minProfit) continue;
      this.lastLoopCount++; if (l.start !== 'koin') this.lastOtherCount++;
      // the loop worth the most goes first, whatever token it starts from (Carl 2026-12-15: never miss a big gap
      // because of small loops). Profits are in different tokens, so they are compared by KOIN value, never raw
      // amounts; a tie goes to KOIN. (Before, any KOIN loop, however small, went ahead of every other-token loop.)
      const value = l.start === 'koin' ? plan.profit : await this.koinValue(l.start, plan.profit);
      const trialToks = trial != null ? this.pinTokens([l.start, ...l.edges.map(e => e.to)]).filter(t => this.onTrial(t)) : undefined;
      // a loop below the normal minimum (only taken while mana is plentiful) never leads a transaction by default
      const tiny = tinyK != null && !perTok && value < floorK;
      const it = { l, hops, reals, b, plan, value, minProfit, trialToks, cap: capT, tiny };
      pays.push(it);
      // alone (loops.manaRichAlone), a transaction of small loops only goes every loops.manaRichEverySec (default 60 s):
      // each send keeps the bot busy until its block, and a big gap must not wait behind dust more often than that
      if (tiny && (c.manaRichAlone !== true || this.tinyWaitMs(c) > 0)) continue;
      if (l.start === 'koin' && (!bestKoin || plan.profit > bestKoin.plan.profit)) bestKoin = it;
      if (!best || value > best.value || (value === best.value && l.start === 'koin' && best.l.start !== 'koin')) best = it;
    }
    if (only) return { best: bestKoin, bestKoin, known, c }; // the fast lane: KOIN loops alone, no extras, nothing noted
    await this.noteMoves();
    // W2: each lead loop gets the group that rides with it (any start token, pools shared or not). Each loop's KOIN value counts in full for a KOIN loop and at 80% for an other-token loop (its price is a guess
    // from a pool). An other-token loop leads only when its group scores at least as much as the best KOIN loop's
    // group AND it alone is worth 25%+ more than the best KOIN loop (a tie goes to KOIN), so a price taken from one
    // thin pool can't push a KOIN group back by a hair.
    const score = g => [g, ...(g.extra || [])].reduce((t, x) => t + x.value * (x.l.start === 'koin' ? 5n : 4n), 0n);
    if (bestKoin) bestKoin.extra = this.batchExtras(bestKoin, pays, w);
    if (best && best !== bestKoin) {
      best.extra = this.batchExtras(best, pays, w);
      if (bestKoin) {
        const sb = score(best), sk = score(bestKoin);
        if (sb < sk || best.value * 4n <= bestKoin.value * 5n) best = bestKoin;
      }
    }
    if (bestKoin && bestKoin.plan.profit >= fromK(c.loopsFirstMinKoin ?? 1)) this.lastGoodLoopAt = Date.now();
    this.reportMissedLoop(missed);
    if (round === 0 && !compare) { try { await this.trackGaps(pays.filter(x => !x.tiny), short); } catch (e) { this.logEvery('gaps', 3600e3, 'gap book: ' + (e && e.message ? e.message : e)); } }
    return { best, bestKoin, known, c };
  }

  // W4/W6: the gap book (made once the bot's address is known; paper mode tracks too, with nobody's payer = ours)
  gapBook() {
    if (!this._gapBook) this._gapBook = new GapBook({ self: this.address, watch: this.cfg.loops.watchBots ?? OTHER_LOOP_BOT });
    return this._gapBook;
  }
  // the gap book only notes; it can never stop a send or a booking
  markGaps(group, outcome) { try { this.gapBook().markSent(group.map(g => Bot.loopKey(g.l)), outcome); } catch (e) {} }
  async readMovers() {
    const h = this.chain.lastHead;
    if (!h || this.movesFrom == null || this.movesFrom > h.height || typeof this.chain.poolMoves !== 'function') return;
    try { const m = await this.chain.poolMoves(this.movesFrom, h); this.noteMovesRes(m, this.movesFrom, h); this.gapBook().noteMovers(m && m.movers, undefined, m && m.gains); this.gapBook().noteGains(m && m.gains); }
    catch (e) { if (this.chainRes) this.chainRes.clear(); this.logEvery('poolmoves', 600e3, 'reading the new blocks for pool moves failed, the loop list waits for the next scan: ' + (e && e.message ? e.message : e)); }
  }
  // Every loop that pays now (and every KOIN loop it lacks the KOIN for) is a gap. Gaps that closed since the last
  // pass are told: who took them, and why a lost one was not ours. Window only, plus one neutral email for a big loss.
  async trackGaps(pays, short) {
    const h = this.chain.lastHead;
    if (!h) return;
    const seen = new Map(short);
    for (const it of pays) {
      const k = Bot.loopKey(it.l), was = it.l.start === 'koin' ? seen.get(k) : null;
      const v = it.l.start === 'koin' ? toK(it.plan.profit) : toK(it.value);
      seen.set(k, { value: was ? Math.max(was.value, v) : v, path: [it.l.start, ...it.l.edges.map(e => e.to)], pools: it.l.edges.map(e => e.p.id), why: was ? was.why : null });
    }
    const book = this.gapBook(), c = this.cfg.loops;
    const closed = book.update(h.height, seen);
    const logMin = Number(c.gapLogKoin ?? 1), alertMin = Number(c.gapAlertKoin ?? 10);
    // one per other bot's transaction (its biggest gap): one trade closes many overlapping loops, one chance in all
    const lost0 = closed.filter(g => g.lost && g.txBest);
    // 2026-12-21: what the closing trade really netted (its token transfers, valued in KOIN by the price book). The
    // gap's own value is what the bot had priced it at (at its best size, its peak), which can be many times more
    // than what was taken. The netted amount is what is told and counted when it is known.
    for (const g of lost0) {
      const gains = book.gainsOf(g.closer && g.closer.tx);
      if (!gains || !gains.length) continue;
      let k = 0n; for (const x of gains) { try { k += await this.koinValue(x.token === ADDR.KOIN ? 'koin' : x.token, BigInt(x.raw)); } catch (e) {} }
      if (k > 0n) { g.priced = g.value; g.netted = toK(k); } // a take in tokens with no price: the bot's own price stays
    }
    const shown = g => (g.netted != null ? g.netted : g.value);
    const lost = lost0.filter(g => shown(g) >= logMin).sort((a, b) => shown(b) - shown(a));
    for (const g of lost0) if (g.netted != null) book.stats.lostKoin += g.netted - g.value; // the running total counts what was netted
    if (lost.length) {
      const total = lost.reduce((t, g) => t + shown(g), 0), top = lost[0];
      const who = p => (book.watch.has(p) ? `the other loop bot (${p.slice(0, 6)}…)` : p.startsWith('via:') ? `a trader whose mana ${p.slice(4, 10)}… paid` : p.slice(0, 6) + '…');
      const by = [...new Set(lost.map(g => g.closer.payer))].map(who).join(', ');
      const how = top.netted != null ? ` (it netted that; we had priced the gap at up to +${amt(top.priced)} KOIN)` : ' (as we priced it; its real take was not readable)';
      this.log(`GAP LOST: ${lost.length} trade${lost.length > 1 ? 's' : ''} by ${by} took gaps worth about +${amt(total)} KOIN; biggest ${top.path.map(symOf).join('>')} +${amt(shown(top))} KOIN${how}, ${top.blocks} block${top.blocks === 1 ? '' : 's'} after it opened. Why not ours: ${GapBook.whyLost(top)}`);
      for (const g of lost) this.record({ kind: 'gap-lost', path: g.path, value: +shown(g).toFixed(8), priced: +g.value.toFixed(8), netted: g.netted != null, by: g.closer.payer, tx: g.closer.tx, blocks: g.blocks, why: g.sent || g.why || 'not-sent' });
      // the email says only that there is a note (levels and paths stay in the window: audit AB-081)
      if (this.live && shown(top) >= alertMin) this.notifier.send('alert', 'gap-lost', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 2 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
    }
    // W6: the other loop bot has not traded for hours while the pools move: probably offline
    const q = book.otherQuiet(Number(c.otherBotQuietHours ?? 6), this.lastMoveAt);
    if (q) {
      const hrs = Math.floor((Date.now() - q.since) / 3600e3);
      this.logEvery('other-quiet', 3600e3, `the other loop bot has not traded for ${hrs} h${q.seen ? '' : ' (not since the bot started)'} while the pools are moving: it is probably offline, so more gaps are ours`);
      if (this.live && !this.otherQuietSent) { this.otherQuietSent = Date.now(); this.notifier.send('alert', 'other-bot-quiet', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {}); }
    } else if (this.otherQuietSent && book.otherSeenAt > this.otherQuietSent) { this.otherQuietSent = 0; this.log('the other loop bot is trading again'); }
  }

  // " | gaps since start: ours N (+X KOIN), lost M (+Y KOIN)" for the watching line (window only)
  gapLine() {
    const s = this._gapBook && this._gapBook.stats;
    if (!s || !(s.ours + s.lost)) return '';
    // ours = loops the bot landed (their real profit is in the summary); lost = other bots' trades that took a gap
    // we saw, each valued at the biggest loop it closed (an estimate: the KOIN value we priced it at)
    return ` | since start: our loops ${s.ours}, gaps other bots took ${s.lost} (about +${amt(s.lostKoin)} KOIN)`;
  }

  // A loop the bot can only take part of (or none of) for lack of KOIN or mana: log it, and email when topping
  // up would make loops.alertExtraKoin+ more KOIN (at most every 2 hours)
  reportMissedLoop(m) {
    this.lastMissed = m;
    const min = fromK(this.cfg.loops.alertExtraKoin ?? 10);
    if (!m || m.more < min) return;
    const name = t => (t === 'koin' ? 'KOIN' : t.slice(0, 6) + '…');
    const line = `Loop ${m.path.map(name).join('>')} would make +${toK(m.more).toFixed(2)} KOIN more with ${Math.ceil(toK(m.need)).toLocaleString('en-US')} more KOIN in the bot (best size ${toK(m.size).toFixed(0)} KOIN, +${toK(m.profit).toFixed(2)} KOIN)`;
    this.logEvery('missedloop', 300e3, 'MISSED: ' + line + '. Send KOIN to ' + this.address + ' (KOIN also brings the mana to move it).');
    // public GitHub issue: no path, profit or size (Carl 2026-12-04); the MISSED line in the window has them
    if (this.live) this.notifier.send('alert', 'loop-shortfall', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 2 * 3600e3, Bot.PUBLIC_NOTE_OPTS).catch(() => {});
  }

  // Body of a top-up email. Alert emails become comments on a PUBLIC GitHub issue (A-Few-Pools-status), so they
  // carry only what you need to act: how much KOIN and where to send it. Never the bot's trade levels, the gaps or
  // loop paths it sees, or trade sizes (Carl 2026-12-04: don't give away the thresholds); the bot window has those.
  // The alert emails are issues in a PUBLIC repo. Their title and body used to say "Bot needs N more KOIN for a
  // loop / a VHP buy": anyone watching learned when the bot was short and could take the gap first (audit AB-081).
  // Every money note now has one neutral title and body; the numbers stay in the bot window and bot/data on the PC.
  static PUBLIC_NOTE_TITLE = 'A Few Pools bot: a note for you';
  static PUBLIC_NOTE_OPTS = Object.freeze({ publicKey: 'note' }); // the status repo sees one key for all of them
  static publicNoteBody() {
    return 'The bot has a note for you. Open the bot window on your PC for the details: they are kept off this public page on purpose.';
  }

  static loopKey(l) { return l.start + '>' + l.edges.map(e => e.p.id + '>' + e.to).join('|'); }

  // When did any pool the bot watches last change? No change = nobody traded = no gap can open, so a long quiet
  // stretch is the market, not the bot (Carl, 2026-12-07: "no activity at all for a couple days"). Uses only the
  // reserves this pass already read; never throws.
  async noteMoves(now = Date.now()) {
    this.lastRes = this.lastRes || new Map();
    if (!this.movesSince) this.movesSince = now;
    for (const [id, pr] of this.blockRes || []) {
      let r; try { r = await pr; } catch (e) { continue; }
      if (!r) continue;
      const k = String(r.a) + '/' + String(r.b), old = this.lastRes.get(id);
      if (old !== undefined && old !== k && Bot.traded(old.split('/'), [r.a, r.b])) this.lastMoveAt = now;
      this.lastRes.set(id, k);
    }
  }
  // our own pools are read in full every block (ownPoolsLive): one that changed is a move too, also when no loop was
  // priced through it yet (2026-12-22: Carl's swap in our KOIN/vUSDC pool showed as "nobody has traded")
  // (a pause, unpause or newly found pair changes the list too and counts once as a move: harmless, at worst it ends a
  // quiet stretch early; lastMoveAt also feeds the "other bot quiet" check, where a real swap in our pools is market activity)
  // 2026-12-28: only a TRADE counts (one reserve up, the other down). A deposit or withdrawal moves both the same way;
  // the bot's own fee deposits counted as "the pools are moving" and set off a false "other bot offline" email.
  noteOwnSig(sig, now = Date.now()) {
    if (this.ownSig !== undefined && this.ownSig !== sig) {
      const parse = t => new Map(String(t || '').split('|').filter(Boolean).map(x => { const f = x.split(':'); return [f.slice(0, -2).join(':'), f.slice(-2)]; }));
      const was = parse(this.ownSig);
      for (const [id, r] of parse(sig)) { const o = was.get(id); if (o && Bot.traded(o, r)) { this.lastMoveAt = now; break; } }
    }
    this.ownSig = sig;
  }
  static traded(o, n) {
    try { // exact for raw BigInt reserves (18-decimal tokens pass 2^53); the own-pool signature has decimals: Number
      const [x0, y0, x1, y1] = [o[0], o[1], n[0], n[1]].map(v => BigInt(v));
      return (x1 > x0 && y1 < y0) || (x1 < x0 && y1 > y0);
    } catch (e) {}
    const a0 = Number(o[0]), b0 = Number(o[1]), a1 = Number(n[0]), b1 = Number(n[1]);
    if (![a0, b0, a1, b1].every(Number.isFinite)) return true; // unreadable: count it, as before
    return (a1 > a0 && b1 < b0) || (a1 < a0 && b1 > b0);
  }
  // " | quiet market: ..." for the watching line once the watched pools have not moved for 30+ minutes
  quietLine(now = Date.now()) {
    const since = this.lastMoveAt || this.movesSince;
    if (!since || now - since < 30 * 60e3) return '';
    const m = Math.floor((now - since) / 60e3), ago = m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
    return ` | quiet market: no watched pool has moved for ${ago}${this.lastMoveAt ? '' : ' (since the bot started)'}; nobody has traded, so no gap can open`;
  }

  // Other loops that pay right now and ride in the SAME transaction as `best`: after someone's trade, dozens of loops
  // often open at once. One per transaction meant one per block, so a burst took up to an hour and others took part of
  // it (Dec 13: the other bot sent 5 loops per transaction and made ~4x our KOIN). W2 (2026-12-15):
  //  - loops from ANY start token ride together (each spends only the token it starts from and gets it back first);
  //  - loops that share a pool ride too: each is priced on the pools as the loops before it in the group leave them
  //    (LoopCore carries the reserves), and sized again on those reserves, so its minimum return is right if the
  //    earlier loops go as planned; if anything moves first, the whole transaction cancels and the best loop is
  //    sent alone (as before). loops.batchSharedPools false turns this part off;
  //  - the worth-most loops are added first, up to loops.batchMax (default 8; was 5) and the mana room, and up to
  //    loops.batchMaxHops swaps in all (default 20): a Koinos block holds 287.5M compute and one swap hop with its
  //    approve measured ~3-6M, up to ~8M through our pool v5 (it reads the token balance before and after), so 20 hops
  //    stay near half a block at worst (a transaction that big may wait for room). It was 30 before pool v5.
  //    Bigger groups close more of a burst in one block; they do not raise what each loop pays, and one moved pool
  //    cancels the whole group (then the best loop goes alone at once, as before).
  // Only with your own node's exact reserves (every-block mode).
  batchExtras(best, pays, w) {
    const c = this.cfg.loops;
    const max = Math.floor(Number(c.batchMax ?? 8));
    const maxHops = Math.floor(Number(c.batchMaxHops ?? 20));
    let hopsUsed = best.hops.length;
    if (!(max > 1) || !this.fastLoops() || (this.batchOffUntil || 0) > Date.now()) return [];
    // the node never lets one transaction reserve more than half the mana (chain.send), so count against that too
    let room = w.mana - this.vhpManaReserve(w) - fromK(this.cfg.manaReserveKoin ?? 5);
    if (w.mana / 2n < room) room = w.mana / 2n;
    const ceil = fromK(LOOP_TX_MANA_KOIN);
    const fit = room > 0n ? Number(room / ceil) : 0;
    const n = Math.min(max, fit);
    // each KOIN loop was sized holding back ONE loop's mana ceiling; a group's ceiling is bigger, so the biggest KOIN
    // loop in it must leave room for the extra ceilings too (loops run one after another and each gets its KOIN back)
    const spend = this.loopSpendable(w);
    let maxIn = best.l.start === 'koin' ? best.plan.amountIn : 0n;
    const st = new Map(); // the pools as the group so far leaves them
    const used = new Set(); // every pool the group so far goes through
    const exact = hops => hops.every(h => h.pool && h.from != null && h.to != null && typeof h.rin === 'bigint' && typeof h.rout === 'bigint');
    // 2026-12-22: our own pools are carried exactly when their owner share was read with the reserves (LoopCore.step);
    // only then can a loop through one of them be priced again behind an earlier loop
    const carriable = h => h.venue !== 'own' || Number.isInteger(h.ownerShareBps);
    // what each start token's earlier loops in the group spend and don't give back (a 1:1 stablecoin loop starts in
    // one coin and ends in the other). A later loop from that coin is sized on what is left (2026-12-22: before, it
    // was left out, so a burst of vUSDT>vUSDC loops went one per block, ~10 s apart)
    const spent = new Map();
    // with the second transaction on (chainOn) the extras go in their own transaction, which the node test-runs on
    // the pools of its last block, WITHOUT the best loop's transaction still waiting (Carl's first log: 5 extras
    // refused, "KOINDX: INSUFFICIENT_OUTPUT_AMOUNT"). stPre: the pools as the extras alone leave them. An extra that
    // goes through a pool of the best loop must pass with and without the best loop's swaps before it.
    const chained = this.chainOn(c);
    const stPre = new Map();
    const bestPools = new Set(best.hops.map(h => h.pool));
    const runPlan = (it, state) => { if (it.plan.segs) for (const sg of it.plan.segs) LoopCore.simulate(sg.hops, sg.amountIn, state); else LoopCore.simulate(it.hops, it.plan.amountIn, state); };
    // pre: the pools without the best loop after this extra (from passesWithoutBest, built from the reserves as read,
    // never from reserves that already hold the best loop's swaps)
    const carry = (it, pre) => {
      it.hops.forEach(h => used.add(h.pool));
      if (it.l.end && it.l.end !== it.l.start) spent.set(it.l.start, (spent.get(it.l.start) || 0n) + it.plan.amountIn);
      if (!exact(it.hops)) return;
      runPlan(it, st);
      if (pre) { stPre.clear(); for (const [k, v] of pre) stPre.set(k, v); }
    };
    // every swap of `it` (its planned amounts) still gives at least what the transaction asks of it on the pools
    // without the best loop's swaps (the node's test run of the second transaction)
    // (returns the pools as they would be after it, without the best loop, or null)
    const passesWithoutBest = it => {
      const pre = new Map([...stPre].map(([k, v]) => [k, { ...v }]));
      const read = it.origHops || it.hops; // the reserves as read this block (hop by hop, same order as the swaps)
      let i = 0;
      for (const sg of (it.plan.segs || [{ hops: it.hops, amountIn: it.plan.amountIn, minOut: it.plan.amountOut }])) {
        const hs = sg.hops.map(h => { const o = read[i++]; return { ...h, rin: o.rin, rout: o.rout }; });
        if (LoopCore.simulate(hs, sg.amountIn, pre) < sg.minOut) return null;
      }
      return pre;
    };
    const trialUsed = new Set(best.trialToks || []);
    carry(best);
    const shared = c.batchSharedPools !== false;
    const out = [];
    for (const p of [...pays].sort((x, y) => (y.value > x.value ? 1 : y.value < x.value ? -1 : 0))) {
      if (out.length + 1 >= n) break;
      if (p === best) continue;
      // a loop under the normal minimum (taken only while mana is plentiful) never shares a transaction with a loop
      // worth more: one moved pool under it would sink the whole transaction. It rides only in the second transaction
      // (loops.chainExtras), and only with loops like itself (the bigger ones come first in this list)
      if (p.tiny && (!chained || out.some(x => !x.tiny))) continue;
      // a token on trial: one loop through it per transaction (its trial size is per transaction, not per loop)
      if (p.trialToks && p.trialToks.some(t => trialUsed.has(t))) continue;
      // the whole transaction must stay small enough for a block (compute), whatever the mana
      if (Number.isFinite(maxHops) && maxHops > 0 && hopsUsed + p.hops.length > maxHops) continue;
      // its start token was partly spent by a 1:1 stablecoin loop earlier in the group: what is left must still be
      // known (the balance it was sized on) and enough
      const gone = spent.get(p.l.start) || 0n;
      let room = null;
      if (gone > 0n) {
        if (typeof p.cap !== 'bigint') continue;
        room = p.cap - gone;
        if (room <= 0n) continue;
      }
      let it = p;
      const isShared = p.hops.some(h => used.has(h.pool));
      if (isShared || (room != null && p.plan.amountIn > room)) {
        // no exact reserves for a shared pool (or no exact loop to carry them): it can't be priced again, so it waits
        const sharedHops = p.hops.filter(h => used.has(h.pool));
        if (isShared && (!shared || !exact(p.hops) || sharedHops.some(h => !st.has(h.pool) || !carriable(h)))) continue;
        // price and size it again on the pools as the earlier loops leave them (and on the coin left); it must still
        // pay its minimum
        const hops = p.hops.map(h => { const r = st.get(h.pool); return r ? { ...h, rin: r[h.from], rout: r[h.to] } : h; });
        if (hops.some(h => !(h.rin > 0n && h.rout > 0n))) continue;
        let cap = p.b.amountIn; // never bigger than it could afford on its own
        if (room != null && room < cap) cap = room;
        const b = LoopCore.bestSize(hops, cap);
        if (!(b.profit >= (p.minProfit ?? 1n)) || b.amountIn <= 0n) continue;
        const plan = this.planSegments(hops, b.amountIn);
        if (!plan || !(plan.profit >= (p.minProfit ?? 1n))) continue;
        // its value in KOIN, scaled from the first pricing (same token, same price)
        const value = p.plan.profit > 0n ? p.value * plan.profit / p.plan.profit : 0n;
        it = { ...p, hops, b, plan, value, regrouped: true, origHops: p.hops };
      }
      // second transaction: every extra must also pass on the pools without the best loop's swaps (the node's test run;
      // an extra can depend on the best loop directly, through one of its pools, or through an earlier extra)
      let pre = null;
      if (chained) {
        if (exact(p.hops)) { pre = passesWithoutBest(it); if (!pre) continue; }
        else if (it.hops.some(h => bestPools.has(h.pool))) continue; // can't be checked: only away from the best loop
      }
      if (it.l.start === 'koin') {
        const big = it.plan.amountIn > maxIn ? it.plan.amountIn : maxIn;
        if (big + ceil * BigInt(out.length + 1) > spend) continue;
        maxIn = big;
      }
      carry(it, pre);
      hopsUsed += it.hops.length;
      (it.trialToks || []).forEach(t => trialUsed.add(t));
      out.push(it);
    }
    // 2026-12-21: a loop worth most of the group goes ALONE. One transaction is all-or-nothing, so a small extra loop
    // whose pool someone moved a block earlier sank a +95 KOIN loop twice (the other bot took it). When the extras add
    // under loops.soloSharePct (default 80: the best loop is 80%+ of the group's value) they wait for the next round.
    // (when the extras go as their own transaction right behind the best loop, chainOn, the best loop is alone anyway)
    const soloPct = Number(c.soloSharePct ?? 80);
    if (out.length && !this.chainOn(c) && Number.isFinite(soloPct) && soloPct > 0 && soloPct <= 100 && typeof best.value === 'bigint' && best.value > 0n) {
      const total = out.reduce((s, x) => s + (typeof x.value === 'bigint' && x.value > 0n ? x.value : 0n), best.value);
      if (best.value * 10000n >= BigInt(Math.round(soloPct * 100)) * total) return [];
    }
    return out;
  }

  // Checks before sending one loop: code of scanned tokens re-read, pools cross-checked with the other nodes.
  // Returns what loopTrade needs, or null (the loop is not sent).
  async loopReady(it, known, c) {
    const { l, hops, reals, plan } = it;
    const pathIds = [l.start, ...l.edges.map(e => e.to)];
    const keep = BigInt(Math.round(c.keepProfitPct * 100));
    let minOut = plan.amountIn + plan.profit * keep / 10000n;
    if (minOut <= plan.amountIn) minOut = plan.amountIn + 1n;
    const unlisted = pathIds.filter(t => !known(t));
    const info = { unlisted: unlisted.length ? [...new Set(unlisted)] : undefined, path: pathIds, venues: plan.segs.map(sg => sg.venue), amountIn: toK(plan.amountIn), amountOut: toK(plan.amountOut), profit: toK(plan.profit), minOut: toK(minOut) };
    // a token that is in this loop only because of the code scan: read its code again right before trading; changed
    // or unreadable means no trade, and it is left out of loops until a later scan finds the checked code again
    const byCode = (this.scan && this.scan.codeOk) || new Set();
    for (const t of new Set(pathIds)) {
      if (byCode.has(t) && !(await this.codeOkNow(t))) {
        byCode.delete(t); if (this.codeSeen) this.codeSeen.delete(t);
        this.cycles = null;
        this.log(`loop skipped: ${symOf(t)}'s code changed or could not be read just now; it stays out of loops until it matches again`);
        return null;
      }
    }
    // AB-068: Guard off (live): every token on the path is KOIN or a pinned core token running its pinned code NOW
    if (this.live && !this.guardOn) {
      for (const t of new Set(pathIds)) {
        if (!(await this.guardOffCodeNow(t))) {
          this.cycles = null;
          this.logEvery('guard-off-skip:' + t, 3600e3, `loop skipped: the Bot Guard is off and ${symOf(t)} is not on its list, or its code changed or could not be read just now`);
          return null;
        }
      }
    }
    // code pins: every token on the path runs the code it was pinned with, read now (Guard on or off)
    if (!(await this.codePinsOk(pathIds, Bot.pinContracts(hops), Bot.pairContracts(hops)))) return null;
    // AB-069: a loop that starts in one stablecoin and ends in the other relies on the 1:1 rule: check it on chain now
    // (the scan's band came from the KoinDX API, up to loops.scanEverySec old). Outside the band or unreadable: no trade.
    if (l.end && l.end !== l.start && this.pegProtectorOn()) {
      const band = Number(c.pegBandPct ?? this.cfg.loops.pegBandPct ?? PEG_BAND_PCT) / 100;
      const gap = await this.pegOnChain(l.start, l.end);
      if (gap == null || !Number.isFinite(band) || gap > band) {
        // drop the pair from this scan's 1:1 groups, so the next pass doesn't pick the same loop again and stall every
        // other loop (a new scan puts it back once the API band holds; this check then runs again)
        if (this.scan && this.scan.peg instanceof Map) { this.scan.peg.delete(l.start); this.scan.peg.delete(l.end); }
        this.cycles = null;
        this.logEvery('peg-chain:' + l.start + l.end, 3600e3, `loop skipped: ${symOf(l.start)} and ${symOf(l.end)} are ${gap == null ? 'not readable on chain just now' : (gap * 100).toFixed(2) + '% apart on chain'} (the 1:1 band is ${(band * 100).toFixed(2)}%)`);
        return null;
      }
    }
    if (!(await this.verified(hops.map(h => h.pool), reals, 'loop ' + pathIds.join('>')))) return null;
    return { ...it, pathIds, minOut, info };
  }

  // 2026-12-22: several loops ready at once go as TWO transactions: the best loop alone, and the rest right behind it
  // with the next nonce, sent without waiting for the first one's block. The best loop is never sunk by a small loop
  // whose pool moved, and the small ones lose no block. On with loops.chainExtras: true (off by default until it has
  // been seen working on mainnet); a node that refuses the second one (an older node that only counts nonces in
  // blocks) turns it off for 6 hours (the loops then ride together in one transaction, as before).
  chainOn(c) { return !!(this.live && (c || {}).chainExtras === true && !(this.chainOffUntil > Date.now())); }
  async loopTradeChained(group, { best, known, c }, round) {
    let release;
    const sub = new Promise(r => { release = r; });
    // AB-098 with two transactions in flight: one KOIN balance before both and one after both, so a shortfall in one
    // can't hide behind the other's gain; the loops that landed are booked together after that check
    const landed = [];
    const t0 = Date.now();
    const before = group.some(g => g.l.start === 'koin') ? this.koinForCheck() : null;
    const p1 = this.loopTrade({ best, known, c, ready: [group[0]], ch: { onSubmitted: s => release(s), noContinue: true, landed } }, round)
      .then(v => { release(null); return v; }, e => { release(null); throw e; });
    const first = await sub; // the node took the best loop's transaction (or it ended without being taken)
    const p2 = first ? this.loopTrade({ best, known, c, ready: group.slice(1), ch: { after: first, noContinue: true, landed } }, round) : Promise.resolve(null);
    const [r1, r2] = await Promise.allSettled([p1, p2]);
    const koinLanded = landed.filter(g => g.l.start === 'koin');
    // as in loopTradeFast: a transaction still not in a block is booked later from its receipt, so the balance is not used
    if (koinLanded.length && before) await this.loopReconcile(koinLanded, this.unsettledSince(t0) ? null : await before);
    for (const g of landed) await this.loopBook(g, round);
    // the best loop landed but the second transaction was not in a block within the wait: it may be stuck between
    // nodes (a producer that heard of it before the first refuses its nonce). Back to one transaction for 6 hours
    if (r1.status === 'fulfilled' && r1.value === 'landed' && r2.status === 'fulfilled' && r2.value === 'sent') {
      this.chainOffUntil = Date.now() + 6 * 3600e3;
      this.log('the second transaction (sent right behind the best loop) was not in a block in time; for 6 h the extra loops ride in one transaction with the best loop again');
    }
    for (const r of [r1, r2]) if (r.status === 'rejected') throw r.reason;
    if ((r1.value === 'landed' || r2.value === 'landed') && round + 1 < (c.maxRounds ?? 10)) return this.loopCheck(round + 1);
  }

  async loopTrade({ best, known, c, ready, ch }, round = 0) {
    if (!best) return;
    const group = [];
    let dropped = false;
    // the last group reverted in its block: the next transaction sent carries the best loop alone (2026-12-21). Read
    // here, where loops are really sent, so pricing passes that send nothing (VHP compare, a failed check) don't use it up
    const soloNow = !ch && !!this.soloNext;
    if (ready) group.push(...ready); // two transactions (loopTradeChained): the loops were checked already
    else {
      // 2026-12-22 (speed): every loop's checks (code pins, Guard list, nodes agreeing on the reserves) run at the same
      // time instead of one loop after another: each is node reads, so a group of 8 waited 8 round trips. Every loop
      // that goes still passed all of its own checks; the rules below are applied in the same order as before.
      const items = soloNow ? [best] : [best, ...(best.extra || [])];
      const FAILED = Symbol('failed');
      const checked = await Promise.all(items.map(it => Promise.resolve().then(() => this.loopReady(it, known, c)).catch(e => ({ [FAILED]: e }))));
      for (let i = 0; i < items.length; i++) {
        const it = items[i], r = checked[i];
        // a loop priced on the pools as the loops before it leave them (W2) is only right if all of those go: once one
        // is left out, later re-priced loops are left out too (their minimum return could be wrong)
        if (dropped && it.regrouped) continue;
        if (r && r[FAILED]) throw r[FAILED]; // as before: a check that threw stops the pass (reached in loop order)
        if (r) group.push(r); else if (it === best) return; // the best loop failed its checks: as before, nothing is sent
        else dropped = true;
      }
    }
    if (!ch && group.length > 1 && this.chainOn(c)) return this.loopTradeChained(group, { best, known, c }, round);
    if (this.live) {
      const tSend = Date.now(), passAt = this.passAt; // (kept: the fast lane prices the rest while this one waits for its block)
      const ops = [];
      for (const { plan, minOut } of group) {
        plan.segs.forEach((sg, i) => { sg.minOut = i === plan.segs.length - 1 ? minOut : sg.minOut; });
        for (const sg of plan.segs) {
          const spender = sg.venue === 'own' ? ownParts(sg.pool).c : ADDR.PERIPHERY;
          ops.push(await this.spendOp(sg.tokens[0], spender, sg.venue === 'own' ? spender : sg.hops[0].pool, sg.amountIn));
          ops.push(sg.venue === 'own'
            ? await this.chain.ownSwapOp(spender, this.address, sg.tokens[0], sg.tokens[1], sg.amountIn, sg.minOut)
            : await this.chain.swapOp(this.address, sg.amountIn, sg.minOut, sg.tokens));
        }
      }
      let tx;
      // AB-098: the bot's KOIN balance as the transaction goes out, read alongside the send (no added wait), so the
      // KOIN profit booked can never be more than the balance really rose
      const koinLoops = group.filter(g => g.l.start === 'koin');
      const koinBefore = koinLoops.length && !(ch && ch.landed) ? this.koinForCheck() : null;
      // several loops: each keeps its own mana ceiling (LOOP_TX_MANA_KOIN), so the ceiling is that many times one loop's
      // a send that timed out but lands later is booked then (settlePending), with the same rows as below. AB-098: the
      // late path books from the block receipt (reverted = never booked). The balance at send time is gone by then, so
      // the KOIN loops book what the receipt's own KOIN transfers show the bot gained, never more than planned
      const onLate = async late => { Bot.markSent(group, late); if (koinLoops.length) await this.loopReconcile(koinLoops, null); this.markGaps(group, 'landed'); this.pinClean(group.flatMap(g => g.pathIds)); for (const g of group) await this.loopBook(g, round); };
      if (soloNow) this.soloNext = false; // used up by this send, whatever its outcome
      if (group.every(g => g.tiny)) this.lastTinySendAt = Date.now(); // small loops alone: the next such send waits (tinyWaitMs)
      const sendOpts = ch ? { after: ch.after, onSubmitted: ch.onSubmitted } : undefined;
      try { tx = await (group.length > 1 ? this.sign(ops, fromK(LOOP_TX_MANA_KOIN) * BigInt(group.length), onLate, sendOpts) : this.sign(ops, undefined, onLate, sendOpts)); }
      catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (TRANSPORT.test(msg)) throw e;
        // paused while this pass was running: nothing was signed and nothing is wrong with the loops
        if (/^paused: nothing was signed/.test(msg)) return;
        // the second of two transactions refused for its nonce: this node only counts nonces of transactions already in
        // a block. Nothing was sent and nothing is wrong with the loops: they ride together again for 6 hours
        if (ch && ch.after && /nonce/i.test(msg)) {
          this.chainOffUntil = Date.now() + 6 * 3600e3;
          this.log(`the node did not take a second transaction before the first one's block (${msg.slice(0, 120)}); for 6 h the extra loops ride in one transaction with the best loop again`);
          return 'stop';
        }
        // a clash with another of the bot's own transactions, not a problem with the loop: try again next block
        if (/nonce/i.test(msg)) { this.log('loop waits a block (another bot transaction was still pending)'); return; }
        // a group's bigger mana ceiling did not fit next to a pending transaction: the best loop alone may still fit
        // (the extras of two transactions just wait: the best loop has its own transaction already)
        if (MANA_SHORT.test(msg) && group.length > 1 && ch) { this.logEvery('manashort2', 300e3, `the extra loops wait for mana (the best loop's transaction holds it): ${msg.slice(0, 120)}`); return 'stop'; }
        if (MANA_SHORT.test(msg) && group.length > 1) return this.loopTrade({ best: { ...best, extra: [] }, known, c }, round);
        // out of mana for now (the node counts the mana every pending transaction of the bot may use): nothing is
        // wrong with the loop, so don't park it, and don't try every other loop this block either; retry next block
        if (MANA_SHORT.test(msg)) { this.manaShortUntil = Date.now() + 15e3; this.logEvery('manashort', 300e3, `loops wait for mana: the node says the bot's mana is busy (${msg.slice(0, 120)}). Retrying every block.`); return; }
        // our pool contract was paused a moment ago: leave our pools out from now on, park nothing
        if (POOL_PAUSED.test(msg) && group.some(g => g.info.venues.includes('own'))) { this.noteOwnPaused(true); return; }
        const mins = c.failCooldownMin ?? 30;
        // AB-098: it went into a block and reverted there (another trade got there first): the mana is spent, nothing
        // traded, nothing booked. Not a group refusal (no longer group pause); a single loop is parked so a contested
        // loop doesn't keep burning mana; a group waits for the next block
        if (e && e.revertedInBlock) {
          const lat = this.speedNote(group, e.timing, tSend, 'reverted', e.block, passAt);
          this.record({ kind: 'loop-reverted-in-block', n: group.length, tx: e.txId, error: msg.slice(0, 300), round, lat });
          if (group.length === 1) {
            // 2026-12-21: a lost race is not a broken loop. The first revert parks nothing: the loop is priced again
            // from the pools as the winning trade left them, and goes again only if it still pays. Reverts of the
            // same loop in a row (within 10 min) park it: 2 min, then loops.failCooldownMin (a loop the chain keeps
            // refusing must not keep burning mana). A loop that lands starts the count again.
            const key = Bot.loopKey(group[0].l), runs = this.revertRuns = this.revertRuns || new Map();
            // the count is kept past the long park, so a loop that keeps reverting stays parked the long way
            const keepMs = Math.max(10, (Number(mins) || 30) + 10) * 60e3;
            const was = runs.get(key), n = was && Date.now() - was.at < keepMs ? was.n + 1 : 1;
            runs.set(key, { n, at: Date.now() });
            if (runs.size > 500) for (const [k, v] of runs) if (Date.now() - v.at >= keepMs) runs.delete(k);
            const waitMin = n === 1 ? 0 : n === 2 ? 2 : mins;
            if (waitMin) (this.badLoops = this.badLoops || new Map()).set(key, Date.now() + waitMin * 60e3);
            const path = group[0].pathIds.map(symOf).join('>');
            this.log(n === 1
              ? `LOOP reverted in its block (another trade got there first; mana used, nothing traded): priced again from the new pools next block: ${path}`
              : `LOOP reverted in its block ${n} times in a row (mana used, nothing traded), parked ${waitMin} min: ${path}`);
          } else if (ch) {
            this.log(`LOOP extra loops (${group.length}, sent right behind the best loop) reverted in their block (mana used, nothing traded)`);
          } else {
            // 2026-12-21: the next send is the best loop ALONE (priced again): one moved pool in a small extra loop
            // must not sink the big one a second time
            this.soloNext = true;
            this.log(`LOOP group of ${group.length} reverted in its block (mana used, nothing traded); next block the best loop goes alone`);
          }
          return;
        }
        // several loops refused together: no single loop is to blame yet, so none is parked. Sending several at
        // once stops for a while and the best loop is sent again on its own right away (the old way)
        this.markGaps(group, 'refused');
        if (group.length > 1) {
          // groups never switch off for good (Carl 2026-12-08: the bot must keep going unattended, no restart): one
          // loop per block always runs, and groups are tried again after a pause that doubles with each refusal in
          // a row (loops.groupPauseMin, else loops.failCooldownMin, 30 by default; then twice that, 4x ... at most
          // loops.batchMaxPauseHours, 24 by default); one group that goes through starts the count again.
          // (2026-12-22: loops.groupPauseMin; a refused second transaction waits 1 min when it is not set. A refusal
          // costs no mana, while every minute without groups made each loop wait ~10 s for the one before it.)
          this.batchRefusals = (this.batchRefusals || 0) + 1;
          // odd settings (0, negative, not a number) fall back to the defaults, so a pause always happens
          const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
          const capMin = pos(c.batchMaxPauseHours, 24) * 60;
          const pauseMin = Math.min(capMin, pos(c.groupPauseMin, ch ? 1 : pos(mins, 30)) * 2 ** Math.min(this.batchRefusals - 1, 20));
          this.batchOffUntil = Date.now() + pauseMin * 60e3;
          const pauseTxt = pauseMin >= 60 ? `${+(pauseMin / 60).toFixed(1)} h` : `${+pauseMin.toFixed(2)} min`;
          this.record({ kind: 'loop-batch-refused', n: group.length, error: msg.slice(0, 300), round, second: !!ch });
          if (ch) {
            // the extras of two transactions: the best loop went in its own transaction already
            this.log(`LOOP second transaction (${group.length} extra loops) refused (${msg.slice(0, 200)}); the best loop went alone in its own transaction; groups again in ${pauseTxt}`);
            return 'stop';
          }
          this.log(`LOOP group of ${group.length} refused (${msg.slice(0, 200)}); sending the best loop alone now, one loop per transaction for ${pauseTxt}, then groups are tried again by themselves`);
          return this.loopTrade({ best: { ...best, extra: [] }, known, c }, round);
        }
        // the second transaction with one extra loop in it: refused on the pools before the best loop's trade, not
        // shown to be broken, so nothing is parked; the next round prices it again
        if (ch && ch.after) {
          this.log(`LOOP second transaction (1 extra loop) refused (${msg.slice(0, 200)}); the best loop went alone in its own transaction; the extra is priced again next round`);
          this.record({ kind: 'loop-batch-refused', n: 1, error: msg.slice(0, 300), round, second: true });
          return 'stop';
        }
        // the chain refused it (nothing was sent, no mana used): park this loop and try the next one
        const { l, hops, pathIds, info } = group[0];
        (this.badLoops = this.badLoops || new Map()).set(Bot.loopKey(l), Date.now() + mins * 60e3);
        this.log(`LOOP refused, parked ${mins} min: ${pathIds.map(symOf).join('>')} [${info.venues.join('+')}] pools ${hops.map(h => h.pool).join(',')}: ${msg.slice(0, 300)}`);
        this.record({ kind: 'loop-refused', ...info, pools: hops.map(h => h.pool), error: msg.slice(0, 300), round });
        // AB-098 (RUN 6): a refusal ends this pass; the next block prices every loop again from fresh pools (no burst
        // of up to maxRounds more sends after a refusal)
        return;
      }
      if (group.length > 1) this.batchRefusals = 0;
      if (this.revertRuns && tx && tx.included !== false) for (const g of group) this.revertRuns.delete(Bot.loopKey(g.l)); // landed: its revert count starts again
      // AB-098: sent, but not seen in a block yet: nothing is booked now. The late check (settlePending) books it from
      // its block receipt once it is there (onLate), or drops it when it reverted or never landed.
      if (this.live && tx && tx.included === false && tx.id) {
        (this.unsettled = this.unsettled || new Map()).set(tx.id, { at: Date.now(), onLate });
        this.record({ kind: 'send-unknown', tx: tx.id });
        this.log(`loop transaction ${tx.id} is not in a block yet: booked only once its block receipt shows it went through`);
        return 'sent';
      }
      Bot.markSent(group, tx);
      if (koinBefore) await this.loopReconcile(koinLoops, await koinBefore);
      if (tx && tx.included !== false) this.markGaps(group, 'landed');
      // a landed transaction counts once for each token in it (trial sizes end after loops.trialLoops of them)
      if (tx && tx.included !== false) this.pinClean(group.flatMap(g => g.pathIds));
      // W1 timing, on the first loop of the transaction (spec 6.2): how old the block was when the bot started
      // sending, how long pricing took, and how long from send to the block holding it. Measured, never guessed.
      const head = this.chain.lastHead;
      group[0].info.lat = { blockAgeMs: head && head.time ? tSend - head.time : undefined, priceMs: this.passAt ? tSend - this.passAt : undefined, toBlockMs: Date.now() - tSend, included: tx.included !== false,
        ...this.speedNote(group, tx.timing, tSend, tx.included !== false ? 'landed' : 'sent', tx.block, passAt) };
    }
    if (!this.live) this.markGaps(group, 'landed');
    // one of two transactions: checked against the balance and booked by loopTradeChained, once both are done
    if (ch && ch.landed) { ch.landed.push(...group); return 'landed'; }
    for (const g of group) await this.loopBook(g, round);
    if (ch && ch.noContinue) return 'landed'; // one of two transactions: loopTradeChained goes on once both are done
    if (round + 1 < (c.maxRounds ?? 10)) return this.loopCheck(round + 1);
  }

  // 2026-12-22 speed log: where the time went between the bot seeing a block and its loop transaction landing (or
  // reverting), for a loop worth loops.gapLogKoin+ (window), and on every send in the ledger (lat). Measured on the
  // bot's own clock only (block timestamps come from the producers' clocks and can be seconds off).
  speedNote(group, timing, tSend, outcome, block, passAt = this.passAt) {
    const seen = this.sawHead, t = timing || {};
    const lat = {
      sinceSeenMs: seen && seen.at ? tSend - seen.at : undefined, seenHeight: seen ? seen.height : undefined,
      priceMs: passAt ? tSend - passAt : undefined, queueMs: t.queueMs, submitMs: t.submitMs, nodeToBlockMs: t.toBlockMs,
    };
    try {
      const worth = group.reduce((s, g) => s + (typeof g.value === 'bigint' ? toK(g.value) : g.l && g.l.start === 'koin' && g.plan ? toK(g.plan.profit) : 0), 0);
      const min = Number((this.cfg.loops || {}).gapLogKoin ?? 1);
      if (worth >= min) {
        const ms = v => (Number.isFinite(v) ? `${Math.round(v)} ms` : '?');
        this.log(`speed: ${group.length > 1 ? group.length + ' loops' : 'loop'} worth ~+${amt(worth)} KOIN ${outcome}${block ? ' in block ' + block : ''}: sent ${ms(lat.sinceSeenMs)} after the bot saw block ${lat.seenHeight ?? '?'} (pricing and checks ${ms(lat.priceMs)}, waiting behind an earlier send ${ms(lat.queueMs)}), node took it in ${ms(lat.submitMs)}, then ${ms(lat.nodeToBlockMs)} to its block`);
      }
    } catch (e) { /* a log line never stops a trade */ }
    return lat;
  }

  // the transaction id on each loop of a sent group (and its size), and its mana once
  static markSent(group, tx) {
    group.forEach((g, i) => {
      g.info.tx = tx.id;
      if (tx.late) g.info.late = true;
      if (group.length > 1) g.info.batch = group.length;
      // the mana is for the whole transaction: count it once (on the first loop), so totals stay right
      if (i === 0 && tx.receipt && tx.receipt.rc_used) g.info.manaUsed = toK(BigInt(tx.receipt.rc_used));
      // AB-098: the receipt is kept (not written to the ledger) for the profit check when the balance can't be read
      Object.defineProperty(g, 'txReceipt', { value: tx.receipt || null, writable: true, configurable: true, enumerable: false });
    });
  }

  // book one loop that went through (live) or move the shadow pools (paper): stats, log line, record
  async loopBook({ l, hops, reals, plan, pathIds, info, realProfit }, round) {
    if (!this.live) {
      // move each pool in the shadow book
      const st = new Map();
      LoopCore.simulate(hops, plan.amountIn, st);
      const done = new Set();
      hops.forEach((h, i) => {
        if (done.has(h.pool)) return; done.add(h.pool);
        const r = st.get(h.pool), [ta, tb] = h.fwd ? [h.from, h.to] : [h.to, h.from];
        this.shadowTrade(h.pool, reals[i], { a: r[ta], b: r[tb] });
      });
      if (l.start === 'koin') this.paper.koin += plan.profit;
      else if (l.start === 'vhp') this.paper.vhp += plan.profit;
      else if (!l.end || l.end === l.start) this.paper.tokens[l.start] = (this.paper.tokens[l.start] || 0n) + plan.profit;
      else { this.paper.tokens[l.start] = (this.paper.tokens[l.start] || 0n) - plan.amountIn; this.paper.tokens[l.end] = (this.paper.tokens[l.end] || 0n) + plan.amountOut; }
    }
    this.stats.loops++;
    // AB-098: a KOIN loop books what its block really paid (loopReconcile), never more than planned
    const profit = l.start === 'koin' && typeof realProfit === 'bigint' && realProfit < plan.profit ? realProfit : plan.profit;
    if (l.start === 'koin') this.stats.loopProfit += profit;
    else { this.stats.loopProfitOther = this.stats.loopProfitOther || {}; this.stats.loopProfitOther[l.start] = toK(plan.profit) + (this.stats.loopProfitOther[l.start] || 0); }
    // Carl 2026-12-18: only fees earned go back into the pools. Loop profit stays in the bot (he moves it out himself),
    // so it is never booked as earned KOIN for the KOIN side of a reinvest
    // say what the numbers are in: KOIN, or the start token with its rough KOIN value
    let unit = 'KOIN';
    if (l.start !== 'koin') {
      const sym = l.end && l.end !== l.start ? `${symOf(l.start)}→${symOf(l.end)} (1:1)` : symOf(l.start);
      let worth = '';
      try { const book = await this.prices(); const pk = book.get(ADDR.KOIN), pt = book.get(l.start); if (pk && pt) worth = `, ≈ ${(info.profit * pt / pk).toFixed(6)} KOIN`; } catch (e) {}
      unit = sym + worth;
      info.profitKoinValue = worth ? +(info.profit * (await this.prices()).get(l.start) / (await this.prices()).get(ADDR.KOIN)).toFixed(8) : undefined;
    }
    this.log(`LOOP ${pathIds.map(symOf).join('>')} [${info.venues.join('+')}]: ${amt(info.amountIn)} -> ${amt(info.amountOut)} (+${amt(info.profit)} ${unit})`, info.tx ? { tx: info.tx } : undefined);
    this.record({ kind: 'loop', ...info, round });
  }

  // AB-098: after a loop transaction landed, compare the KOIN it was meant to earn with how much the bot's KOIN balance
  // really rose. Less (or an unreadable balance): each KOIN loop of the transaction books its share of the real rise
  // (realProfit on the loop, 0 when unknown; info.bookedProfit in the record), and the difference is logged and recorded. Never books more than planned.
  // AB-098 (RUN 8): both balances come from the first node only (chain.primaryBalance: a fail-over node can't raise
  // what is booked), each with a short deadline so a node that doesn't answer never holds the bot up. When either
  // balance is missing (that node down, or a late landing with no balance from send time), the check uses the KOIN
  // transfers in the loops' own block receipts instead; with neither, 0 is booked and the log says why.
  async loopReconcile(koinLoops, before) {
    const planned = koinLoops.reduce((a, g) => a + g.plan.profit, 0n);
    if (planned <= 0n) return;
    let rose = null, how = 'balance';
    if (typeof before === 'bigint') { const after = await this.koinForCheck(); if (typeof after === 'bigint') rose = after - before; }
    if (rose == null) { rose = this.receiptKoinGain(koinLoops); how = 'receipt'; }
    if (rose != null && rose >= planned) return;
    const real = rose == null || rose < 0n ? 0n : rose;
    for (const g of koinLoops) { g.realProfit = g.plan.profit * real / planned; g.info.bookedProfit = toK(g.realProfit); }
    const said = rose == null ? 'the balance could not be read and no receipt showed the KOIN (booked 0)'
      : (how === 'balance' ? 'the balance rose ' : 'its block receipt shows the bot gained ') + amt(toK(rose < 0n ? 0n : rose)) + ' KOIN';
    this.log(`loop profit check: planned +${amt(toK(planned))} KOIN, ${said}: booked only that`);
    this.record({ kind: 'loop-reconciled', planned: toK(planned), rose: rose == null ? null : toK(rose), booked: toK(real), from: rose == null ? null : how });
  }
  // a send since t0 that is still not seen in a block (it may land at any time, and is booked from its receipt then)
  unsettledSince(t0) { return !!this.unsettled && [...this.unsettled.values()].some(u => u && u.at >= t0); }
  // the bot's KOIN balance for the profit check: first node only, null if it doesn't answer within loops.checkReadMs
  koinForCheck() {
    const ms = Number((this.cfg.loops || {}).checkReadMs ?? 5000);
    const read = Promise.resolve().then(() => (this.chain.primaryBalance || this.chain.balance).call(this.chain, 'koin', this.address)).catch(() => null);
    let timer;
    const stop = new Promise(r => { timer = setTimeout(() => r(null), ms); }); // kept referenced: the check always ends
    return Promise.race([read, stop]).then(v => { clearTimeout(timer); return typeof v === 'bigint' ? v : null; });
  }
  // what the KOIN loops' transactions really paid the bot, from each one's block receipt (each transaction once); null
  // if any of them has no readable receipt
  receiptKoinGain(koinLoops) {
    const seen = new Map();
    for (const g of koinLoops) {
      const r = g.txReceipt, id = g.info && g.info.tx;
      if (!r || !id) return null;
      if (!seen.has(id)) seen.set(id, r);
    }
    let sum = 0n;
    for (const r of seen.values()) { const n = netTransfer(r.events, this.address, 'koin'); if (n == null) return null; sum += n; }
    return sum;
  }

  // Split a loop into one swap per venue run: consecutive KoinDX hops go through the router in one call,
  // each of our pools is its own swap. Every segment but the last passes on only its guaranteed minimum,
  // so the next swap never asks for more than we are sure to have. All in one transaction: if any part
  // returns less than its minimum, the whole thing reverts and nothing is traded.
  planSegments(hops, amountIn) {
    // Between two swaps of one loop (KoinDX -> our pool) the next swap may only spend what the first one
    // guarantees. Reading the exact reserves from our own node every block, that guarantee can be the exact
    // amount: if another trade moves a pool first, the whole transaction simply cancels (nothing traded).
    // With only API prices (public node) keep a 0.3% cushion. The old fixed 0.3% cost more than most loops paid.
    const c = this.cfg.loops;
    const pct = this.fastLoops() ? (c.segmentSlippageFastPct ?? 0) : (c.segmentSlippagePct ?? 0.3);
    const slip = BigInt(Math.round(pct * 100));
    const segs = [];
    for (const h of hops) {
      const venue = h.venue === 'own' ? 'own' : 'koindx';
      const last = segs[segs.length - 1];
      if (venue === 'koindx' && last && last.venue === 'koindx' && !last.hops.some(x => x.pool === h.pool)) { last.hops.push(h); last.tokens.push(h.to); }
      else segs.push({ venue, pool: h.pool, hops: [h], tokens: [h.from, h.to] });
    }
    let x = amountIn;
    const st = new Map(); // one pool can appear twice in a loop (in, then back out): carry its reserves across swaps
    segs.forEach((sg, i) => {
      sg.amountIn = x;
      sg.expected = LoopCore.simulate(sg.hops, x, st);
      sg.minOut = i === segs.length - 1 ? sg.expected : sg.expected * (10000n - slip) / 10000n;
      x = sg.minOut;
    });
    if (segs.length === 1) return { segs, amountIn, amountOut: segs[0].expected, profit: segs[0].expected - amountIn };
    const out = segs[segs.length - 1].expected;
    return { segs, amountIn, amountOut: out, profit: out - amountIn };
  }

  async lowBalanceCheck() {
    const w = await this.wallet();
    const low = fromK(this.cfg.lowBalanceKoin);
    // 300 KOIN (Carl 2026-12-15 proposal; was 50): a 5-loop group may need up to 100 KOIN of mana, so warn well before
    const lowMana = w.mana < fromK(this.cfg.lowManaKoin ?? 300);
    if (lowMana && w.koin >= low && Date.now() - (this.manaWarned || 0) > 6 * 3600e3) {
      this.manaWarned = Date.now();
      // mana refills by itself over ~5 days; adding KOIN adds mana right away, so treat it like a top-up
      this.log(`LOW MANA: ${toK(w.mana).toFixed(2)} of ${toK(w.koin).toFixed(2)} KOIN is spendable mana. It refills over about 5 days, or send KOIN to ${this.address}.`);
      await this.notifier.send('alert', 'mana', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS);
    }
    if (w.koin < low && Date.now() - this.lowWarned > 6 * 3600e3) {
      this.lowWarned = Date.now();
      this.log(`LOW BALANCE: ${toK(w.koin).toFixed(2)} KOIN (warn below ${this.cfg.lowBalanceKoin}). Top up the bot address ${this.address}.`);
      this.record({ kind: 'topup-needed', koin: toK(w.koin) });
      await this.notifier.send('alert', 'low', Bot.PUBLIC_NOTE_TITLE, Bot.publicNoteBody(), 24 * 3600e3, Bot.PUBLIC_NOTE_OPTS);
    }
  }

  summary() {
    const s = this.stats;
    return {
      since: s.startedAt, buys: s.buys, koinSpent: toK(s.koinSpent), vhpGot: toK(s.vhpGot), extraVhpVsBurn: toK(s.vhpGot - s.koinSpent),
      loops: s.loops, loopProfitKoin: toK(s.loopProfit), skipped: s.skipped, skippedWhy: { ...(s.skipWhy || {}) }, errors: s.errors, refills: s.refills || 0, refilledKoin: toK(s.refilledKoin || 0n),
      ...(this.live ? {} : { paperKoin: toK(this.paper.koin), paperVhpSent: toK(this.paper.sentVhp) }),
    };
  }

  async tick() {
    if (this.busy) {
      // a pass that runs long says so (2026-12-30: a pass waited minutes on KoinDX and the window stayed silent)
      const took = Date.now() - (this.tickAt || Date.now());
      if (took > 60e3) this.logEvery('pass-long', 300e3, `the block pass started ${Math.round(took / 1000)} s ago is still running (slow node or price reads); new blocks wait for it`);
      return;
    }
    this.busy = true;
    this.tickAt = Date.now();
    let newBlock = false;
    try {
      // paused: nothing is signed, but sends that timed out before the pause are still looked up (read-only)
      if (await this.isPaused()) { try { await this.settlePending(); } catch (e) {} return; }
      // the 500 ms head poll is for your own node only: after a fail-over to a public node, ask it every pollMs
      if (this.tickEveryMs() < this.cfg.pollMs && this.chain.node && this.chain.node !== (this.cfg.rpc || [])[0] && Date.now() - (this.lastHeadAsk || 0) < this.cfg.pollMs) return;
      this.lastHeadAsk = Date.now();
      const h = await this.chain.head();
      if (h.height === this.lastHeight) return;
      this.lastHeight = h.height;
      this.sawHead = { height: h.height, at: Date.now() }; // speed log: when the bot first saw this block
      newBlock = true;
      // sends that timed out earlier: book any that went into a block since (W9a)
      try { await this.settlePending(); } catch (e) { this.logEvery('settle', 300e3, 'checking a timed-out send will retry: ' + (e && e.message ? e.message : e)); }
      // W1 (speed): on your own node the loops are priced FIRST each block, before the VHP pool is read or VHP is
      // swept, and that one pricing is reused for the trade (before: VHP plan, then loops priced, then priced again).
      // A KOIN loop paying loops.loopsFirstMinKoin+ goes out without reading the VHP side at all.
      const firstMin = fromK(this.cfg.loops.loopsFirstMinKoin ?? 1);
      const manaShort = (this.manaShortUntil || 0) > Date.now();
      let early = null, priced = false;
      if (this.fastLoops() && this.cfg.loops.enabled && !manaShort) {
        try { early = await this.loopFind(0); priced = true; } catch (e) { this.logEvery('loopfirst', 300e3, 'loop check failed, VHP buy goes ahead: ' + (e && e.message ? e.message : e)); }
      }
      const earlyKoin = early && early.bestKoin ? early.bestKoin.plan.profit : 0n;
      // VHP buy and loops compete for the same KOIN. Loops give their KOIN back (and can run again), a buy turns it
      // into VHP for good, so: while the best KOIN loop pays loops.loopsFirstMinKoin+, loops go first and the buy
      // waits a few seconds for them to dry up. Below that, extra VHP vs burning and extra KOIN count 1:1.
      const loopsAhead = earlyKoin > 0n && earlyKoin >= firstMin && this.cfg.compareVhpAndLoops !== false;
      const vp = manaShort || loopsAhead ? null : await this.vhpPlan();
      let loopFirst = null;
      if (loopsAhead) {
        // no VHP buy this block, so nothing competes for the KOIN: the loop worth the most goes (it may start from
        // another token and be worth clearly more than the KOIN loops); the KOIN loops follow in the next rounds
        loopFirst = early;
        if (this.lastChoice !== 'loop') this.log(`loop first: +${toK(earlyKoin).toFixed(4)} KOIN loop is paying (${toK(firstMin)}+ KOIN), so VHP buys wait for loops to dry up`);
        this.lastChoice = 'loop';
      } else if (vp && this.cfg.loops.enabled && this.cfg.compareVhpAndLoops !== false) {
        // a failed loop check must not hold back the VHP buy: no loop found counts as no loop
        let lf = priced ? early : null;
        if (!priced) try { lf = await this.loopFind(0, true); } catch (e) { this.logEvery('loopcompare', 300e3, 'loop check failed, VHP buy goes ahead: ' + (e && e.message ? e.message : e)); }
        // a VHP buy only competes with KOIN loops for the bot's KOIN: compare it with the best KOIN loop
        const lg = lf && lf.bestKoin ? lf.bestKoin.plan.profit : 0n;
        if (lg > 0n && (lg >= firstMin || lg > vp.gain)) {
          // the VHP buy waits for KOIN loops, so the KOIN loops are what go out now (not an other-token loop)
          loopFirst = { ...lf, best: lf.bestKoin };
          if (this.lastChoice !== 'loop') this.log(lg >= firstMin
            ? `loop first: +${toK(lg).toFixed(4)} KOIN loop is still paying (${toK(firstMin)}+ KOIN), so the VHP buy (+${toK(vp.gain).toFixed(4)} VHP) waits for loops to dry up`
            : `loop first: +${toK(lg).toFixed(4)} KOIN beats a VHP buy's +${toK(vp.gain).toFixed(4)} VHP (counted 1:1); the buy is re-checked next block`);
          if (this.lastChoice !== 'loop') this.record({ kind: 'choice', took: 'loop', loopGainKoin: toK(lg), vhpGain: toK(vp.gain) });
          this.lastChoice = 'loop';
        } else if (lg > 0n) {
          if (this.lastChoice !== 'vhp') this.log(`VHP buy first: +${toK(vp.gain).toFixed(4)} VHP beats the best loop's +${toK(lg).toFixed(4)} KOIN (counted 1:1)`);
          if (this.lastChoice !== 'vhp') this.record({ kind: 'choice', took: 'vhp', loopGainKoin: toK(lg), vhpGain: toK(vp.gain) });
          this.lastChoice = 'vhp';
        } else this.lastChoice = null;
      } else this.lastChoice = null;
      let bought = false;
      if (vp && !loopFirst) { await this.vhpBuy(vp); bought = true; }
      // nothing bought: the loops priced at the start of this block are still current, so they go out as priced
      // (after a VHP buy the KOIN and VHP pool changed: loops are priced again)
      if (!loopFirst && priced && !bought) loopFirst = early;
      // a quiet bot is a working bot: say what it's watching every 5 minutes
      this.logEvery('watching', 300e3, `watching: block ${h.height} via ${this.chain.node || '?'} | VHP edge ${this.lastEdge == null ? '?' : this.lastEdge.toFixed(2) + '%'} (buys at ${this.cfg.vhp.minEdgePct}%+${(this.lastStop ?? +(this.cfg.vhp.stopEdgePct || 0)) > 0 ? `, down to ${this.lastStop ?? this.cfg.vhp.stopEdgePct}%` : this.lastStop != null && this.cfg.vhp.stopEdgePct > 0 ? ', down to 1:1 (flush)' : ''}) | loops worth taking: ${this.lastLoopCount ?? '…'} (best +${this.lastLoopBest == null ? '?' : amt(this.lastLoopBest)} KOIN, min ${this.cfg.loops.minProfitKoin}${this.lastTinyFloor ? `, ${this.lastTinyFloor.toFixed(8).replace(/0+$/, '')} ${this.cfg.loops.manaRichAlone === true ? 'for small loops' : 'riding along'} while mana is over ${Number(this.cfg.loops.manaRichKoin ?? 50000).toLocaleString('en-US')}${this.cfg.loops.manaRichAlone === true && this.tinyWaitMs(this.cfg.loops) > 0 ? ' (small loops alone: at most one send every ${Number(this.cfg.loops.manaRichEverySec ?? 60)} s)' : ''}` : ''}${this.fastLoops() ? ', every block' : ''})${this.loopStarts().some(x => x !== 'koin') ? ` | other-token loops watched ${this.lastWatchedOther ?? '…'}, paying ${this.lastOtherCount ?? '…'}${this.lastWatchedOther > 0 && this.lastOtherPriced === 0 ? ' (none priced: the bot holds none of their start tokens, mana is low, or they are parked after a refusal)' : ''}` : ''}${this.lastMissed && this.lastMissed.more >= fromK(this.cfg.loops.minProfitKoin) ? ` | missed for lack of KOIN: +${toK(this.lastMissed.more).toFixed(2)} KOIN (needs ${Math.ceil(toK(this.lastMissed.need))} more)` : ''}${this.quietLine()}${this.gapLine()}${this.live ? '' : ' | paper mode'}`);
      if (loopFirst || !priced || bought) await this.loopCheck(0, loopFirst);
      this.noteScan();
    } catch (e) {
      this.stats.errors++;
      this.watchWin().errors++;
      this.logEvery('err:' + String(e && e.message ? e.message : e).slice(0, 60), 300e3, 'error: ' + (e && e.message ? e.message : e));
    } finally {
      // any VHP in the bot goes to the producer (also retries a send that failed earlier): after the loops, so a
      // loop never waits behind it, and also when the loop check failed
      if (newBlock) { try { await this.sweepVhp(); } catch (e) { this.logEvery('sweep', 120e3, 'VHP send to producer will retry: ' + e.message); } }
      this.busy = false;
    }
  }

  async run() {
    this.log(`started. address=${this.address} producer=${this.cfg.producerAddress} reserve=${this.cfg.reserveKoin} KOIN minEdge=${this.cfg.vhp.minEdgePct}%`);
    const stopAt = +(this.cfg.vhp.stopEdgePct || 0);
    const richAt = this.cfg.vhp.richStopEdgePct;
    if (richAt != null && richAt !== '' && +richAt >= this.cfg.vhp.minEdgePct) this.log(`WARNING: vhp.richStopEdgePct (${richAt}%) is not below vhp.minEdgePct (${this.cfg.vhp.minEdgePct}%): while the bot is flush it only buys above ${richAt}%. Set it lower than minEdgePct.`);
    if (stopAt > 0 && stopAt >= this.cfg.vhp.minEdgePct) this.log(`WARNING: vhp.stopEdgePct (${stopAt}%) is not below vhp.minEdgePct (${this.cfg.vhp.minEdgePct}%): VHP buys only happen above ${stopAt}%. Set stopEdgePct lower than minEdgePct.`);
    if (this.live) {
      // 2026-12-21: right after a PC restart the node (or the network) may not answer yet. A failed read is NOT "off":
      // the bot trades as if it were off (fail closed) and reads it again every 30 s until it gets an answer
      this.guardOn = false; this.guardKnown = false;
      try { this.guardOn = await this.chain.guardActive(this.address, { strict: true }) === true; this.guardKnown = true; } catch (e) {}
      this.guardReadAt = Date.now();
      this.log(!this.guardKnown ? 'Bot Guard: could not be read yet (the node may still be starting). Until it can be read, the bot trades as if it were off; it asks again every 30 seconds.'
        : this.guardOn ? 'Bot Guard is ON: only the exact amounts the bot approves per trade can leave this address.'
          : 'Bot Guard is OFF: trading listed tokens only. Run install-guard.bat to turn it on.');
      try { await this.lowBalanceCheck(); } catch (e) { this.log('balance check will retry in 10 minutes: ' + (e && e.message ? e.message : e)); }
    }
    this.watchWin();
    // W1: on your own node the head is asked for every loops.headPollMs (default 500 ms), so a new block is seen within
    // half a second instead of up to 3 s (pollMs). A tick that finds the same block does nothing else. Public nodes: pollMs.
    setInterval(() => this.tick(), this.tickEveryMs());
    setInterval(() => { this.log('summary', this.summary()); this.writeSummary(); }, 3600e3);
    if (this.live) setInterval(() => this.lowBalanceCheck().catch(() => {}), 600e3);
    // AB-068: the Guard can be installed (or removed) while the bot runs: read it again every 10 minutes, and every
    // 30 seconds while it has not been read yet (2026-12-21: a read that failed at start left it off for 20+ minutes)
    // one read at a time (a node that hangs can't pile them up); while unknown, a failing read is logged once an hour
    if (this.live) setInterval(() => {
      if (this._guardReading || (this.guardKnown && Date.now() - (this.guardReadAt || 0) < 600e3)) return;
      this._guardReading = true;
      this.guardRecheck().catch(e => { if (!this.guardKnown) this.logEvery('guard-unread', 3600e3, 'Bot Guard still could not be read (trading as if it were off): ' + (e && e.message ? e.message : e)); })
        .finally(() => { this._guardReading = false; });
    }, 30e3);
    setInterval(() => this.dailyCheck().catch(e => this.log('daily summary failed: ' + e.message)), 60e3);
    if (this.live) setInterval(() => this.feeRound(), 5 * 60e3);
    // the pool upgrade watch runs even while the bot is paused (it only reads)
    this.upgradeOkAt = Date.now();
    const uw = () => this.upgradeTick();
    setTimeout(uw, 20e3);
    setInterval(uw, Math.max(1, Number((this.cfg.upgradeWatch || {}).everyMin ?? 5)) * 60e3);
    const beat = () => this.heartbeat().catch(e => this.log('heartbeat failed: ' + e.message));
    setTimeout(beat, 15e3);
    setInterval(beat, (this.cfg.heartbeatMin ?? 30) * 60e3);
    const stop = () => { this.writeSummary(); process.exit(0); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    this.tick();
  }

  // ---- #1 auto-claim and compound the owner's 10% ----
  // Needs set_fee_settings(fee_to = bot, collector = bot) on the pool contract (done once from the owner panel).
  // your pools: the pairs in config plus every pool the owner has created since (found on chain every 10 min)
  // AFP's own pool contract can be paused by the owner (one switch for all its pools: swaps and deposits stop,
  // withdrawals and owner-fee claims still work). While it is paused the bot leaves our pools out of loops, fee
  // conversion routes and reinvesting, so it never sends what the chain would refuse (no refusals, nothing parked).
  // Read from the bot's node at most every 10 s. A node that is down throws (the caller handles it like any other
  // read); any other failed read counts as paused (fail closed) until a read works.
  async ownPaused() {
    const op = this.cfg.ownPools || {};
    if (!op.contract || !this.chain.poolPaused) return false;
    const o = this._ownPause;
    if (o && o.contract === op.contract && Date.now() - o.at < 10e3) return o.paused;
    // the first node just did not answer: not asked again for 10 s, so a node that is down can't slow every round
    const f = this._ownPauseErr;
    if (f && f.contract === op.contract && Date.now() - f.at < 10e3) throw f.e;
    let paused;
    try { paused = await this.chain.poolPaused(op.contract); this._ownPauseErr = null; }
    catch (e) {
      const msg = String(e && e.message ? e.message : e);
      if (TRANSPORT.test(msg)) { this._ownPauseErr = { contract: op.contract, at: Date.now(), e }; throw e; }
      this.logEvery('own-paused-read', 3600e3, `could not read whether your pool contract is paused (${msg.slice(0, 120)}): your pools are left out of loops and reinvesting until it reads`);
      this.noteOwnPaused(true, op.contract, true);
      return true;
    }
    this.noteOwnPaused(paused, op.contract);
    return paused;
  }
  // unread: the state could not be read (counted as paused; the log says only that it could not be read)
  noteOwnPaused(paused, contract = (this.cfg.ownPools || {}).contract, unread = false) {
    const prev = this._ownPause && this._ownPause.contract === contract ? this._ownPause : null;
    // the loop list, the last read of our pools and the price book are built again, with or without our pools
    if (!prev || prev.paused !== paused) { this.cycles = null; this.ownSeen = null; priceCache = { at: 0, map: priceCache.map }; }
    let told = !!(prev && prev.told); // the PAUSED line was logged and no unpause line since
    if (paused && !unread && !told) { told = true; this.log('your pool contract is PAUSED (swaps and deposits stopped): loops, fee swaps and reinvesting leave your pools out until it is unpaused. Owner fees are still claimed.'); }
    if (!paused && told) { told = false; this.log('your pool contract is unpaused: loops through your pools are back on.'); }
    this._ownPause = { contract, paused, at: Date.now(), told };
  }
  // our pools with their live state, or none while the pool contract is paused
  async ownPoolsLive() {
    const op = this.cfg.ownPools || {};
    if (!op.contract || await this.ownPaused()) return [];
    return this.chain.ownPools(op.contract, await this.ownPairs());
  }

  async ownPairs() {
    const op = this.cfg.ownPools || {};
    const base = op.pairs || [];
    if (!op.contract || op.discover === false || !this.chain.discoverOwnPairs) return base;
    if (!this._ownPairs || Date.now() - this._ownPairsAt > 600e3) {
      try {
        // where the forward read of the owner's history got to, and the pools found so far (kept across restarts)
        const sf = path.join(this.dataDir, 'own-pools.json');
        // (a damaged or old file is simply ignored: the finder checks it and starts over)
        if (!this._disc) { let f = null; try { f = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch (e) {} this._disc = f && typeof f === 'object' && !Array.isArray(f) ? f : {}; }
        if (this._disc.contract !== op.contract || !this._disc.state || typeof this._disc.state !== 'object' || Array.isArray(this._disc.state)) this._disc = { contract: op.contract, state: {} };
        const found = await this.chain.discoverOwnPairs(op.contract, undefined, this._disc.state);
        try { fs.writeFileSync(sf, JSON.stringify(this._disc)); } catch (e) {}
        const key = ([a, b]) => [a === 'koin' ? ADDR.KOIN : a, b === 'koin' ? ADDR.KOIN : b].sort().join('/');
        const all = [...base]; const seen = new Set(base.map(key));
        for (const p of found) if (!seen.has(key(p))) { seen.add(key(p)); all.push(p); }
        // only announce pools that are new since the last check (not every 10 minutes)
        const before = new Set((this._ownPairs || []).map(key));
        const added = all.filter(p => !before.has(key(p)));
        if (added.length && this._ownPairs) this.log(`found ${added.length} new pool(s) of yours: ${added.map(p => p.map(t => t.slice(0, 6)).join('/')).join(', ')}`);
        this._ownPairs = all; this._ownPairsAt = Date.now();
      } catch (e) { if (!this._ownPairs) { this._ownPairs = base; this._ownPairsAt = Date.now() - 540e3; } }
    }
    return this._ownPairs;
  }

  async feeCheck(usdOf) {
    const f = this.cfg.fees || {};
    const op = this.cfg.ownPools || {};
    if (!this.live || f.enabled === false || !op.contract) return null;
    if (await this.isPaused()) return null;
    // B-01: a claim sent but not seen in a block yet is booked only once its receipt shows it (settlePending); until
    // then no new claim is made, so the same fees can't be claimed and booked a second time
    if (this.claimWait && this.unsettled && [...this.claimWait].some(id => this.unsettled.has(id))) {
      this.logEvery('fee-claim-wait', 3600e3, 'fee claims wait: the last claim is not in a block yet');
      return null;
    }
    this.claimWait = null;
    if (Date.now() - (this.lastFeeCheck || 0) < (f.checkEveryMin ?? 60) * 60e3) return null;
    this.lastFeeCheck = Date.now();
    const fw = await this.wallet();
    if (this.vhpManaReserve(fw) > 0n && this.manaHeld(fw, 'Fee claims')) { this.lastFeeCheck = 0; return null; }
    const settings = await this.chain.feeSettings(op.contract);
    if (settings.collector !== this.address || settings.fee_to !== this.address) {
      this.logEvery('fees-setup', 24 * 3600e3, 'Auto-claim is off: in the owner panel, set the fee collector and fee destination to the bot address.');
      return null;
    }
    // AB-050: a pool whose claim the chain refused on its own (e.g. a token froze the pool contract) is parked for a
    // day, so it cannot block the claims of every other pool
    const pk = p => p.tokenA + '/' + p.tokenB;
    this.feeParked = this.feeParked || {};
    const ownPairs = await this.ownPairs();
    // AB-068: with the Guard off, only pools whose two tokens are pinned and run their pinned code now (read each time)
    const readFees = async () => {
      const out = [];
      for (const p of (await this.chain.ownFees(op.contract, ownPairs)).filter(p => (p.feesA > 0n || p.feesB > 0n) && !(this.feeParked[pk(p)] > Date.now()))) if (await this.guardOffPoolOk(p)) out.push(p);
      return out;
    };
    let pools = await readFees();
    // AB-103/205: a claim runs our pool contract's code and both tokens' transfer code inside a transaction the bot
    // signs: only while the pool contract runs a reviewed build, and only pools whose tokens still run their pinned code (a changed token's fees wait; the alert about it already went out)
    const pinned = async list => { const ok = []; for (const p of list) if (await this.codePinsOk([p.tokenA, p.tokenB], [op.contract])) ok.push(p); return ok; };
    pools = await pinned(pools);
    if (!pools.length) return null;
    let usd = pools.reduce((a, p) => a + usdOf(p.tokenA, p.feesA) + usdOf(p.tokenB, p.feesB), 0);
    // the weekly claim counts from the last claim, or from the first time the bot saw auto-claim on
    // (not from 1970, which made the very first check claim a few cents)
    if (!this.lastClaim) {
      const fp = path.join(this.dataDir, 'fees.json');
      try { this.lastClaim = JSON.parse(fs.readFileSync(fp, 'utf8')).lastClaim; } catch (e) {}
      if (!this.lastClaim) { this.lastClaim = Date.now(); try { fs.writeFileSync(fp, JSON.stringify({ lastClaim: this.lastClaim })); } catch (e) {} }
    }
    const weekly = Date.now() - this.lastClaim > 7 * 864e5;
    if (usd < (f.claimUsd ?? 1) && !weekly) return null;
    const ops = [];
    for (const p of pools) ops.push(await this.chain.claimOp(op.contract, p.tokenA, p.tokenB, this.address));
    // B-01: claims sent but not in a block yet are watched at once (settlePending books them once their receipt is
    // there, with book below), so nothing sent is left unwatched if a later step of this check throws
    const usdIn = list => list.reduce((a, p) => a + usdOf(p.tokenA, p.feesA) + usdOf(p.tokenB, p.feesB), 0);
    const book = (list, txIds, after) => {
      const u = usdIn(list);
      this.lastClaim = Date.now();
      try { fs.writeFileSync(path.join(this.dataDir, 'fees.json'), JSON.stringify({ lastClaim: this.lastClaim })); } catch (e) {}
      this.record({ kind: 'fee-claim', usd: +u.toFixed(2), pools: list.length, tx: txIds[0], ...(txIds.length > 1 ? { txs: txIds } : {}) });
      for (const p of list) {
        this.addEarned((p.tokenA === ADDR.KOIN ? p.feesA : 0n) + (p.tokenB === ADDR.KOIN ? p.feesB : 0n), 'fees');
        // the other fee tokens are remembered per token: only these amounts are ever reinvested
        if (p.tokenA !== ADDR.KOIN) this.addClaimed(p.tokenA, p.feesA);
        if (p.tokenB !== ADDR.KOIN) this.addClaimed(p.tokenB, p.feesB);
      }
      this.log(`CLAIMED owner fees from ${list.length} pools (~$${u.toFixed(2)})`, { tx: txIds[0] });
      if (after) after();
    };
    const late = [];
    const watchLate = w => {
      late.push(w);
      const u0 = (this.unsettled = this.unsettled || new Map()).get(w.id);
      this.unsettled.set(w.id, { at: u0 ? u0.at : Date.now(), onLate: () => book(w.list, [w.id], w.after) });
      (this.claimWait = this.claimWait || new Set()).add(w.id);
      if (!u0) this.record({ kind: 'send-unknown', tx: w.id });
      this.log(`fee claim ${w.id} is not in a block yet: booked only once its block receipt shows it went through`);
    };
    let tx;
    try { tx = await this.sign(ops, BIG_TX_MANA); }
    catch (e) {
      // AB-132: a single pool goes through the split too, so a frozen token can be held back (claimHolding)
      if (/^paused/.test(e.message)) throw e;
      // B-01: the node timed out and the batch may still land: booked if it does (settlePending), never split now
      if (e && e.maybeSent && e.txId && this.unsettled && this.unsettled.has(e.txId)) { watchLate({ list: pools, id: e.txId }); pools = []; } else {
      // one batch refused: claim pool by pool. Fees are read again first, so nothing is booked twice if the
      // batch did go through after all.
      this.log(`fee claim batch refused (${String(e.message).slice(0, 120)}); claiming pool by pool`);
      const done = [], ids = [], refused = [];
      for (const p of await pinned(await readFees())) {
        // the split sends extra transactions: stop when the mana kept back for VHP would be touched
        if (done.length + refused.length + late.length && this.vhpManaReserve(await this.wallet()) > 0n && this.manaHeld(await this.wallet(), 'Fee claims')) break;
        // each claim is its own transaction, blocks apart: the code is read again right before every one (AB-205)
        if (this.pinCache) this.pinCache.clear();
        if (!(await pinned([p])).length) continue;
        try {
          const t = await this.sign([await this.chain.claimOp(op.contract, p.tokenA, p.tokenB, this.address)], BIG_TX_MANA);
          if (t && t.included === false && t.id) { watchLate({ list: [p], id: t.id }); continue; }
          done.push(p); ids.push(t.id);
        } catch (e1) {
          if (/^paused/.test(e1.message)) break;
          // B-01: this pool's claim may still land: booked if it does, and no second claim of it now
          if (e1 && e1.maybeSent && e1.txId && this.unsettled && this.unsettled.has(e1.txId)) { watchLate({ list: [p], id: e1.txId }); continue; }
          // AB-050 (v5 pools): one token of the pool may refuse to move (frozen). Claim the other token alone; the
          // held token's fees stay owed in the pool and the pool is parked for a day like a refused one
          if (this.pinCache) this.pinCache.clear();
          if (!(await pinned([p])).length) continue;
          const held = await this.claimHolding(op.contract, p);
          if (held === 'paused') break;
          if (held && held.late) { watchLate({ list: [held.p], id: held.id, after: () => { this.feeParked[pk(p)] = Date.now() + 24 * 3600e3; } }); continue; }
          if (held) {
            done.push(held.p); ids.push(held.id);
            this.feeParked[pk(p)] = Date.now() + 24 * 3600e3;
            this.log(`pool ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)}: claimed ${held.paid.slice(0, 6)} only, ${held.hold.slice(0, 6)} fees stay owed; pool skipped for 24 hours`);
            await this.notifier.send('alert', 'fee-claim-held:' + pk(p), 'Owner fees of one pool: one token held back',
              `The chain refused the full owner-fee claim of pool ${p.tokenA} / ${p.tokenB}, so the bot claimed ${held.paid} alone. The fees of ${held.hold} stay owed in the pool (often that token has frozen or blocked transfers) and are claimed later. The bot skips that pool for 24 hours.`, 24 * 3600e3).catch(() => {});
            continue;
          }
          refused.push(p);
          this.log(`fee claim refused for pool ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)} (${String(e1.message).slice(0, 120)})`);
        }
      }
      // a pool is parked only when another pool's claim went through in the same split: then the node works and
      // the refusal is that pool's own (a node or network problem refuses every claim, and parks nothing)
      if (done.length) {
        for (const p of refused) {
          this.feeParked[pk(p)] = Date.now() + 24 * 3600e3;
          this.log(`pool ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)}: fee claim skipped for 24 hours`);
          // the error text is not emailed: a token can choose its own revert text, and alerts may be published
          await this.notifier.send('alert', 'fee-claim-parked:' + pk(p), 'Owner fees of one pool could not be claimed',
            `The chain refused the owner-fee claim of pool ${p.tokenA} / ${p.tokenB}, while the other pools' claims went through. Often a token in that pool has frozen or blocked transfers (the bot log has the error). The bot skips that pool for 24 hours and keeps claiming the others.`, 24 * 3600e3).catch(() => {});
        }
      }
      if (!done.length && !late.length) throw e;
      pools = done;
      usd = pools.reduce((a, p) => a + usdOf(p.tokenA, p.feesA) + usdOf(p.tokenB, p.feesB), 0);
      tx = { id: ids[0], txs: ids };
      }
    }
    if (tx && tx.included === false && tx.id) { watchLate({ list: pools, id: tx.id }); pools = []; }
    if (!pools.length) return null;
    book(pools, tx.txs && tx.txs.length ? tx.txs : [tx.id]);
    if (f.compound !== false) await this.compound(op, pools).catch(e => this.log('compound skipped: ' + e.message));
    return { usd, pools: pools.length };
  }

  // ---- Upgrade watch (AB-005; AB-047: also Baskets, every code change, never off for lack of config) ----
  // Every few minutes (also while paused, and in paper mode: it only reads) the bot checks the pool contract and the
  // Baskets contract for anything that could change their code: a new or closed upgrade announcement (get_upgrade),
  // an upgrade event in the contract's history (catches an announce and cancel that both happen between two checks),
  // an upload in its history, and a new code hash or permission flags. Each change emails the owner once; a change
  // back to code seen before is a new change and emails again (AB-047: keyed by old -> new and the time it was seen).
  // The very first check of each contract emails "upgrade watch is on" with its current hash, so the owner sees it works.
  upgradeFile(t) { return path.join(this.dataDir, t && t.file ? t.file : t && t.kind !== 'pool' ? `upgrade-watch-${t.kind}.json` : 'upgrade-watch.json'); }
  // what is watched: the pool (config, else the live pool), the live pool as well when config names another one
  // (AB-067), and the live Baskets, Roadmap votes and liquidity lock contracts. Read-only, so a default address can't
  // move money; the watch is never off because config.json lacks an address or names another pool (AB-047, AB-067)
  upgradeTargets() {
    const own = (this.cfg.ownPools || {}).contract || LIVE_POOL;
    return [{ kind: 'pool', name: 'pool', Name: 'Pool', contract: own },
      ...(own !== LIVE_POOL ? [{ kind: 'pool', name: 'live pool', Name: 'Live pool', contract: LIVE_POOL, file: 'upgrade-watch-live-pool.json' }] : []),
      { kind: 'baskets', name: 'Baskets', Name: 'Baskets', contract: LIVE_BASKETS },
      { kind: 'votes', name: 'Roadmap votes', Name: 'Roadmap votes', contract: LIVE_VOTES },
      { kind: 'sharelock', name: 'liquidity lock', Name: 'Liquidity lock', contract: LIVE_SHARELOCK },
      ...(LIVE_ESCROW ? [{ kind: 'escrow', name: 'escrow', Name: 'Escrow', contract: LIVE_ESCROW }] : [])];
  }
  // one timed run: never two at once; a watch that can't check (or can't email) for an hour says so by email
  // AB-084: every target's check has a deadline, and a run that is still busy never silences the hourly "NOT working"
  // email: a node that accepts the connection and then trickles bytes can't freeze the watch for good.
  async upgradeTick() {
    if (this.upgradeOkAt == null) this.upgradeOkAt = Date.now();
    if (this.upgradeBusy) {
      // a run is still going. If it has been stuck far past every deadline, forget it so the next tick starts fresh
      if (Date.now() - (this.upgradeBusyAt || 0) > Bot.UPGRADE_STUCK_MS) { this.upgradeBusy = false; this.log('upgrade watch: a check was stuck for over 30 minutes; starting a new one'); }
      else {
        if (Date.now() - this.upgradeOkAt > 3600e3) await this.upgradeBroken(this.upgradeTargets().slice(0, 1)).catch(() => {});
        return;
      }
    }
    this.upgradeBusy = true;
    const run = this.upgradeBusyAt = Date.now();
    try {
      const errs = [];
      // AB-067: the watch can't be switched off (it only reads); a config that tries says so in the log every day
      if ((this.cfg.upgradeWatch || {}).enabled === false) this.logEvery('upgrade-off-ignored', 24 * 3600e3, 'upgradeWatch.enabled is false in config.json: ignored, the upgrade watch always runs (it only reads)');
      // AB-067: no way to email = the watch is blind; say so loudly every hour (the live bot refuses to start without one)
      if (this.notifier instanceof Notifier && !this.notifier.canEmail) this.logEvery('upgrade-no-channel', 3600e3, 'WARNING: no email route in config.json: upgrade ALERTS CANNOT BE EMAILED. Set up "alerts" (see README, Alert emails).');
      const failed = [];
      for (const t of this.upgradeTargets()) {
        let timer;
        try {
          await Promise.race([this.upgradeWatch(t, run), new Promise((_, no) => { timer = setTimeout(() => no(new Error('check took over ' + Bot.UPGRADE_TARGET_MS / 60e3 + ' minutes')), Bot.UPGRADE_TARGET_MS); if (timer.unref) timer.unref(); })]);
        } catch (e) { errs.push(`${t.Name}: ${e.message}`); failed.push(t); } finally { clearTimeout(timer); }
      }
      this.upgradeStatus = { okAt: failed.length ? (this.upgradeStatus || {}).okAt || null : Date.now(), failing: failed.map(t => t.Name) };
      if (errs.length) { const err = new Error(errs.join('\n')); err.failed = failed; throw err; }
      this.upgradeOkAt = Date.now();
    } catch (e) {
      this.logEvery('upgrade-watch', 3600e3, 'upgrade watch check failed (will retry): ' + e.message);
      if (Date.now() - this.upgradeOkAt > 3600e3) await this.upgradeBroken(e.failed && e.failed.length ? e.failed : this.upgradeTargets().slice(0, 1)).catch(() => {});
    } finally { if (this.upgradeBusyAt === run) this.upgradeBusy = false; }
  }
  async upgradeBroken(targets) {
    const names = targets.map(t => t.Name), which = names[0], list = names.join(', ');
    await this.notifier.send('alert', 'upgrade-watch-broken', which + ' upgrade watch is NOT working', `The bot could not check ${names.length > 1 ? 'these contracts: ' + list + ',' : 'the ' + which + ' contract'} for upgrades, or could not email you about one, for over an hour. The error itself is only in the bot window and bot.log (never in this email: alert emails can become public, and a node error can carry the node's address or key). Check the bot window and its internet connection.`, 6 * 3600e3);
  }
  // run: the upgradeTick run this check belongs to. A check that ran past its deadline finds a newer run started and
  // never saves its older view over the newer one
  async upgradeWatch(t = this.upgradeTargets()[0], run = null) {
    const c = this.cfg.upgradeWatch || {};
    const { contract, name: n, Name: N } = t;
    if (!this.chain.upgradeState) return;
    if (t.kind === 'pool' && !(this.cfg.ownPools || {}).contract) this.logEvery('upgrade-nocontract', 24 * 3600e3, `ownPools.contract is empty in config.json: the upgrade watch checks the live pool ${contract}`);
    let s = null; try { s = JSON.parse(fs.readFileSync(this.upgradeFile(t), 'utf8')); } catch (e) {}
    if (!s || typeof s !== 'object' || s.contract !== contract) s = { contract };
// a time anyone can write into an event: one no clock can show must not stop the whole check
    const when = ms => { const n = Number(ms); return !(n > 0) ? '-' : n > 8.64e15 ? `an impossible time (${String(ms).slice(0, 30)})` : new Date(n).toLocaleString('en-US', { timeZone: c.timeZone || 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ` (${new Date(n).toISOString()})`; };
    // when the contract's state (or owner) can't be read, its history still is: an upload or a pause is told all the same,
    // and the failed read is reported at the end
    let st, readErr = null;
    try { st = await this.chain.upgradeState(contract, undefined, t.kind); }
    catch (e) { if (!s.started) throw e; readErr = e; st = { announcedAt: s.announcedAt, allowedFrom: '0', allowedUntil: '0', hash: s.hash, flags: s.flags }; }
    const alerts = [];
    const panel = 'https://afewpools.com/#pools';
    if (!s.started) {
      alerts.push({ key: 'start', title: `${N} upgrade watch is ON`,
        body: `The bot now checks ${n} contract \`${contract}\` every ${c.everyMin ?? 5} minutes and emails you about any upgrade announcement, cancellation, or code change.\n\n` +
          `Code hash now: \`${st.hash || 'unknown'}\`\nPermissions: ${st.flags || 'unknown'}\n` +
          (st.announcedAt !== '0' ? `\n**An upgrade is announced right now** (at ${when(st.announcedAt)}; upload allowed ${when(st.allowedFrom)} to ${when(st.allowedUntil)}). If that wasn't you, cancel it in the Owner panel: ${panel}` : 'No upgrade is announced.') });
    } else {
      if (st.announcedAt !== s.announcedAt) {
        if (st.announcedAt !== '0') alerts.push({ key: 'ann:' + st.announcedAt, title: `ALERT: ${n} upgrade ANNOUNCED`,
          body: `An upgrade of ${n} contract \`${contract}\` was announced at ${when(st.announcedAt)}. New code can be uploaded from ${when(st.allowedFrom)} until ${when(st.allowedUntil)}.${st.named ? ` It names new code \`${st.named}\`: check that it is the build Claude gave you.` : ''}\n\n**If you did not do this, cancel it now** in the Owner panel (${panel}) and keep the contract key offline.` });
        else alerts.push({ key: 'cancel:' + s.announcedAt, title: t.kind !== 'pool' ? `${N} upgrade window closed` : `${N} upgrade announcement cancelled`,
          body: t.kind !== 'pool' ? `The upgrade window of ${n} contract \`${contract}\` (announced ${when(s.announcedAt)}) is now closed: cancelled, used by an upload, or the owner role moved. Any upload shows as a code change.`
            : `The upgrade announcement of ${n} contract \`${contract}\` (made ${when(s.announcedAt)}) is now cancelled.` });
      }
      // keyed by old -> new and the time: a change back to code seen before (A -> B -> A -> B) emails every time (AB-047)
      if (st.hash && s.hash && st.hash !== s.hash) alerts.push({ key: `hash:${s.hash}>${st.hash}@${Date.now()}.${s.changes = (s.changes || 0) + 1}`, title: `ALERT: ${n} contract CODE CHANGED`,
        body: `The code of ${n} contract \`${contract}\` changed.\n\nOld hash: \`${s.hash}\`\nNew hash: \`${st.hash}\`\nPermissions: ${st.flags}\n\n**If you did not upload this, stop using the ${n} and check it now.**` });
      else if (st.flags && s.flags && st.flags !== s.flags) alerts.push({ key: `flags:${s.flags}>${st.flags}@${Date.now()}.${s.changes = (s.changes || 0) + 1}`, title: `ALERT: ${n} contract permissions changed`,
        body: `The permission flags of ${n} contract \`${contract}\` changed.\n\nBefore: ${s.flags}\nNow: ${st.flags}` });
    }
    // events in the contract's history since the last check
    const h = await this.chain.upgradeEvents(contract, s.seq ?? null);
    // AB-067: and in its OWNER's history. The owner pays every upload, so an upload (and the announce before it) is
    // listed there even when the contract's own history has nothing (old pool code names nobody in its upgrade
    // events): upload B, drain, upload A again between two checks still emails. A new owner starts at their history's end.
    let ho = { events: [], next: null }, hOld = { events: [] }, owner = null;
    const ownerAlerts = []; let ownerHistMissing = false;
    if (this.chain.getOwner && t.kind !== 'sharelock') {
      try { owner = await this.chain.getOwner(contract, t.kind); } catch (e) { if (!s.owner) throw e; readErr = readErr || e; owner = s.owner; }
      if (owner && owner !== contract) {
        const fresh = s.owner !== owner || s.ownerSeq == null;
        ho = await this.chain.upgradeEvents(owner, fresh ? null : s.ownerSeq, undefined, { contract });
        // an owner always has history: no answer for where it ends counts as a failed check (never a silent skip)
        if (fresh && ho.next == null) ownerHistMissing = true; // failed check, thrown after the alerts are saved and sent
      }
      // a handover is itself an alert, and the OLD owner's history is read up to now in the same check, so an
      // announce + upload paid by the old owner (or the handover event, which names the old owner) is never skipped
      if (s.owner && owner !== s.owner) {
        ownerAlerts.push({ key: `owner:${s.owner}>${owner}@${Date.now()}.${s.changes = (s.changes || 0) + 1}`, title: `ALERT: ${n} contract OWNER CHANGED`,
          body: `The owner of ${n} contract \`${contract}\` changed.\n\nBefore: \`${s.owner}\`\nNow: \`${owner}\`\n\n**If you did not do this, stop using the ${n} and check it now.**` });
        if (s.ownerSeq != null && s.owner !== contract) hOld = await this.chain.upgradeEvents(s.owner, s.ownerSeq, undefined, { contract });
      }
    }
    s.seen = Array.isArray(s.seen) ? s.seen.slice(-1000) : [];
    alerts.push(...ownerAlerts);
    // AB-207: one transaction can hold the same event more than once (pause, then resume): each one counts. The same
    // event listed in both histories has the same place in its transaction, so it is still one.
    // one transaction may pause several tokens: each gets its own key (and note)
    const evKey = e => `ev:${e.tx}:${e.name}` + (e.name === 'pool.token_paused_event' && (e.args || {}).token ? ':' + e.args.token : '');
    const nth = list => { const c = new Map(); return list.map(e => { const k = evKey(e), n = c.get(k) || 0; c.set(k, n + 1); return { ...e, nth: n }; }); };
    // AB-207: a pause or resume of the whole contract, and settings changes, are gathered over this check and sent as
    // ONE full alert each with the state they ended in: always emailed, and a burst of them in one check costs one email
    const flips = [], settings = [], rules = [];
    // the money fields of a Baskets settings event (Votes has none), compared with the last ones seen
    const money = a => ['fee_to', 'pay_token', 'price_per_week', 'request_fee', 'max_active'].map(k => a[k] || '').join('|');
    const noteSettings = (e, handover = false) => {
      const a = e.args || {}, now = a.decodeFailed ? null : money(a);
      // (a handover event is a settings alert too when the payment values changed, or were never seen before)
      if (!handover || (t.kind === 'baskets' && now != null && now !== s.settings)) settings.push({ e, before: s.settings });
      if (now != null) s.settings = now;
    };
    for (const e of [...nth(h.events), ...nth(hOld.events), ...nth(ho.events)]) {
      const a = e.args || {};
      const key = evKey(e) + (e.nth ? '#' + e.nth : '');
      if (s.seen.includes(key)) continue;
      s.seen.push(key);
      if (e.name === 'upload_contract') alerts.push({ key, title: `ALERT: new code UPLOADED to the ${n} contract`, body: `Transaction ${e.tx} uploaded new code to ${n} contract \`${contract}\`.\n\n**If you did not do this, stop using the ${n} and check it now.**` });
      // AB-171: escrow role, pause, settings and upgrade events (any of them is worth a look)
      else if (e.name === 'escrow.pause_event' && !a.decodeFailed && a.token) alerts.push({ key, low: true, title: a.paused ? `${n}: a token was PAUSED` : `${n}: a token was resumed`, body: `Transaction ${e.tx} ${a.paused ? 'paused' : 'resumed'} token \`${a.token}\` in ${n} contract \`${contract}\` (by \`${a.by || '?'}\`).\n\nIf you did not do this, check the Owner panel (${panel}).` });
      else if (e.name === 'escrow.pause_event' && typeof a.paused === 'boolean') { flips.push({ e, key, paused: a.paused }); s.paused = a.paused; }
      // AB-265: an upgrade announcement names the code it is for; a decode that failed still sends the plain alert below
      else if (e.name === 'escrow.upgrade_event' && (a.applied || a.cancelled || Number(a.announced_at || 0) > 0)) {
        const did = a.applied ? 'APPLIED' : a.cancelled ? 'cancelled' : 'ANNOUNCED';
        const code = a.code ? `\n\nCode sha256: \`${a.code}\`\nPermissions: ${a.flags}` : '';
        alerts.push({ key, title: a.cancelled && !a.applied ? `${N} upgrade announcement cancelled` : `ALERT: ${n} upgrade ${did}`, body: `Transaction ${e.tx} on ${n} contract \`${contract}\`: ` +
          (a.applied ? 'the announced upgrade was applied (its new code is in place).' : a.cancelled ? `the upgrade announcement${Number(a.announced_at) ? ' of ' + when(a.announced_at) : ''} was cancelled.` : `an upgrade was announced at ${when(a.announced_at)}; new code can be uploaded from ${when(a.allowed_from)} until ${when(a.allowed_until)}.`) +
          code + `\n\n**If you did not do this, ${a.cancelled && !a.applied ? 'check the Owner panel' : a.applied ? 'stop using the escrow and check it' : 'cancel it in the Owner panel'} (${panel}) now.**${a.code ? ' Check that the code is the build Claude gave you.' : ''}` });
      }
      else if (e.name === 'escrow.parked_event' && !a.decodeFailed) {
        const shown = a.deals.slice(0, 50);
        alerts.push({ key, title: `ALERT: ${n} deals set aside for an upgrade`, body: `Transaction ${e.tx} set aside ${a.deals.length} deal${a.deals.length === 1 ? '' : 's'} in ${n} contract \`${contract}\`, because their token is frozen, so that the upgrade announced at ${when(a.announced_at)} can go in (by \`${a.by || '?'}\`).\n\nDeal numbers: ${shown.join(', ') || 'none'}${a.deals.length > shown.length ? ` ... and ${a.deals.length - shown.length} more` : ''}\n\n**If you did not do this, check the escrow and cancel the upgrade in the Owner panel (${panel}) now.**` });
      }
      else if (/^escrow\./.test(e.name)) {
        const what = { 'escrow.upgrade_event': 'an upgrade was announced, cancelled or applied', 'escrow.owner_event': 'an owner handover was proposed or completed', 'escrow.guardian_event': 'the guardian changed (it can pause, and 7 days from now it can set deals aside for an upgrade; an unexpected change is the first warning sign of an attack)', 'escrow.settings_event': 'fee settings were announced or changed', 'escrow.pause_event': 'a pause or resume', 'escrow.parked_event': 'deals in a frozen token were set aside so an upgrade can go in' }[e.name] || e.name;
        alerts.push({ key, title: e.name === 'escrow.pause_event' ? `ALERT: ${n}: paused or resumed` : `ALERT: ${n} ${e.name.slice(7).replace('_event', '')} change`, body: `Transaction ${e.tx} on ${n} contract \`${contract}\`: ${what}.\n\n**If you did not do this, check the escrow on its page and in the Owner panel (${panel}) now.** Makers can cancel their deals at any time.` });
      }
      // a handover proposed or accepted (pool.owner_event; Baskets and Votes settings events that name a new or
      // proposed owner): the next owner could pay for an upload whose history the watch has not read yet
      // (AB-207: a handover that also changes where payments go, or a price, is a settings alert too)
      else if (e.name === 'pool.owner_event' || (/^(baskets|votes)\.settings_event$/.test(e.name) && ((a.pending_owner && a.pending_owner !== owner) || (a.owner && s.owner && a.owner !== s.owner)))) {
        if (e.name !== 'pool.owner_event') noteSettings(e, true);
        alerts.push({ key, title: `ALERT: ${n} contract owner handover`, body: `Transaction ${e.tx} proposed or completed a new owner for ${n} contract \`${contract}\` (owner ${a.owner || '?'}${a.pending_owner || a.pending ? ', proposed ' + (a.pending_owner || a.pending) : ''}).\n\n**If you did not do this, check it now.**` });
      }
      // AB-122: where the fees go, and how high they are, are owner switches a stolen key would use: always emailed
      // pool v5 (AB-211): a new fee wallet is only announced; the owner can switch it on 24 h later. Empty = the waiting
      // one was dropped. Arguments that could not be read are never reported as calm.
      else if (e.name === 'pool.fee_settings_announce_event') {
        const calm = !a.decodeFailed && !a.fee_to && !a.collector;
        alerts.push({ key, low: calm, title: calm ? `${n} waiting fee wallet change dropped` : `ALERT: ${n} fee wallet change announced`, body: calm ? `Transaction ${e.tx} dropped the waiting fee wallet change of ${n} contract \`${contract}\`. The fee wallet in use stays.` : `Transaction ${e.tx} named the next fee settings of ${n} contract \`${contract}\`: ${a.decodeFailed ? 'I could not read which wallets it names' : `fee wallet ${a.fee_to ? '`' + a.fee_to + '`' : 'none'}, collector ${a.collector ? '`' + a.collector + '`' : 'none'}`}${this.address ? ` (this bot is \`${this.address}\`)` : ''}. The owner can switch it on after ${a.allowed_from ? when(a.allowed_from) : 'the 24 h wait'}.\n\n**If you did not do this, cancel it in the Owner panel (${panel}) now, and treat the owner key as stolen.**` });
      }
      else if (e.name === 'pool.fee_settings_event') alerts.push({ key, title: `ALERT: ${n} fee wallet settings changed`, body: `Transaction ${e.tx} set where ${n} contract \`${contract}\` sends its owner fees: fee wallet ${a.fee_to ? '`' + a.fee_to + '`' : 'none'}, collector ${a.collector ? '`' + a.collector + '`' : 'none'}${this.address ? ` (this bot is \`${this.address}\`)` : ''}.\n\n**If you did not do this, set them back in the Owner panel (${panel}) now.**` });
      else if (e.name === 'pool.pool_fees_event') {
        // an event that could not be read counts as a raise (full alert), never as a quiet note
        const up = a.new_fee_bps == null || Number(a.new_fee_bps || 0) > Number(a.old_fee_bps || 0) || Number(a.new_owner_share_bps || 0) > Number(a.old_owner_share_bps || 0);
        const pct = v => (Number(v || 0) / 100) + '%';
        alerts.push({ key, low: !up, title: up ? `ALERT: ${n} swap fees RAISED` : `${n} swap fees changed`, body: `Transaction ${e.tx} changed the fees of pool ${a.token_a || '?'} / ${a.token_b || '?'} in ${n} contract \`${contract}\`: swap fee ${pct(a.old_fee_bps)} -> ${pct(a.new_fee_bps)}, owner share ${pct(a.old_owner_share_bps)} -> ${pct(a.new_owner_share_bps)}.\n\n${up ? '**If you did not do this, set them back in the Owner panel (' + panel + ') now.**' : 'If you did not do this, check the Owner panel (' + panel + ').'}` });
      }
      else if (/settings_event$/.test(e.name)) noteSettings(e);
      else if (e.name === 'votes.rule_event') rules.push(e);
      // a Share lock event whose arguments could not be read is never reported as calm (it may name a hostile contract)
      else if (/^pool\.share_lock(_announce)?_event$/.test(e.name) && a.decodeFailed) alerts.push({ key, title: `ALERT: ${n} Share lock changed (could not read the new value)`, body: `Transaction ${e.tx} changed or announced the Share lock contract of ${n} contract \`${contract}\`, but I could not read which contract it names. Check the Owner panel (${panel}) now.\n\n**If you did not do this, set the Share lock to none there.**` });
      // pool v5 (AB-065): the one contract allowed to move liquidity providers' shares to itself changed (no delay)
      else if (e.name === 'pool.share_lock_event') alerts.push({ key, title: `ALERT: ${n} Share lock contract changed`, body: `Transaction ${e.tx} set the Share lock contract of ${n} contract \`${contract}\` to ${a.value ? '`' + a.value + '`' : 'none (switched off)'}. That contract may move shares of anyone who signs a call to it.\n\n**If you did not do this, set it back (or to none) in the Owner panel (${panel}) now.**` });
      // pool v5 (AB-115): with the upgrade delay on, a new Share lock is only announced; it can be accepted 24 h later.
      // An empty value means a waiting Share lock was dropped by an owner handover.
      else if (e.name === 'pool.share_lock_announce_event') alerts.push({ key, title: a.value ? `ALERT: ${n} Share lock change announced` : `${n} waiting Share lock change dropped`, body: a.value ? `Transaction ${e.tx} announced \`${a.value}\` as the next Share lock contract of ${n} contract \`${contract}\`. It can be switched on after ${a.allowed_from ? when(a.allowed_from) : 'the 24 h wait'}. That contract could then move shares of anyone who signs a call to it.\n\n**If you did not do this, announce none (or the old one) in the Owner panel (${panel}) now; liquidity providers can take their shares out before it takes effect.**` : `Transaction ${e.tx} dropped the waiting Share lock change of ${n} contract \`${contract}\`. Nothing moves.` });
      else if (e.name === 'pool.upgrade_delay_event') alerts.push({ key, title: 'Pool upgrade delay switched ON', body: `The one-way upgrade delay of pool contract \`${contract}\` is now on (transaction ${e.tx}): 48 hours up to pool v4, 24 hours from v5.` });
      // pool v5 safety switches (Carl 2026-12-15): every change emails, so a stolen owner or guardian key shows at once.
      // Alerts only: the bot never pauses or resumes anything itself.
      else if (e.name === 'pool.guardian_event') alerts.push({ key, title: `ALERT: ${n} guardian changed`, body: `Transaction ${e.tx} set the pause-only guardian of ${n} contract \`${contract}\` to ${a.value ? '`' + a.value + '`' : 'none (removed)'}.\n\n**If you did not do this, change it back in the Owner panel (${panel}) now.**` });
      else if (e.name === 'pool.limits_event') alerts.push({ key, low: true, title: `${n} safety limits changed`, body: `Transaction ${e.tx} set the safety limits of ${n} contract \`${contract}\`: outflow ${Number(a.outflow_bps || 0) ? Number(a.outflow_bps) / 100 + '%' : 'off'}, price move ${Number(a.price_bps || 0) ? Number(a.price_bps) / 100 + '%' : 'off'}, window ${Number(a.window_s || 0) ? Number(a.window_s) / 60 + ' min' : '60 min'}.\n\nIf you did not do this, check the Owner panel (${panel}).` });
      // AB-101: a pause or resume that changes nothing (the same state again) is no email: a flood of no-op pauses
      // must not crowd out a later code-change alert. The last state seen is kept per contract (and per token).
      else if (e.name === 'pool.paused_event' && !a.decodeFailed && s.paused === !!a.paused) continue;
      else if (e.name === 'pool.token_paused_event' && a.decodeFailed) alerts.push({ key, title: `ALERT: ${n}: a token was paused or resumed (could not read which)`, body: `Transaction ${e.tx} paused or resumed a token in ${n} contract \`${contract}\`, but the event could not be read.\n\n**If you did not do this, check the Owner panel (${panel}) now.**` });
      else if (e.name === 'pool.token_paused_event' && (s.tokenPaused || {})[a.token || '?'] === !!a.value) continue;
      else if (e.name === 'pool.paused_event') { s.paused = a.decodeFailed ? null : !!a.paused; flips.push({ e, key, paused: s.paused }); }
      else if (e.name === 'pool.token_paused_event' && ((s.tokenPaused = { ...(s.tokenPaused || {}), [a.token || '?']: !!a.value }), true)) alerts.push({ key, low: true, title: a.value ? `${n}: a token was PAUSED` : `${n}: a token was resumed`, body: `Transaction ${e.tx} ${a.value ? 'paused' : 'resumed'} token \`${a.token || '?'}\` in ${n} contract \`${contract}\` (by \`${a.by || '?'}\`). Withdrawals always work.\n\nIf you did not do this, check the Owner panel (${panel}).` });
      // Baskets: an upgrade event with announced_at 0 closes the window (cancel, an upload used it up, or a handover)
      else if (a.cancelled || (/^(baskets|votes)\.upgrade_event$/.test(e.name) && !Number(a.announced_at || 0))) {
        // the same cancel seen in get_upgrade this check already has its email (one cancel = one email). The
        // contract's cancel event carries no announced_at (always 0), so it is keyed by its transaction.
        if (alerts.some(x => String(x.key).startsWith('cancel:'))) continue;
        alerts.push({ key, title: t.kind !== 'pool' ? `${N} upgrade window closed (on chain)` : `${N} upgrade announcement cancelled (on chain)`, body: t.kind !== 'pool' ? `Transaction ${e.tx} closed the upgrade window of ${n} contract \`${contract}\`.` : `Transaction ${e.tx} cancelled the upgrade announcement of ${n} contract \`${contract}\`.` });
      } else alerts.push({ key: a.announced_at ? 'ann:' + String(a.announced_at) : key, title: `ALERT: ${n} upgrade ANNOUNCED (on chain)`, body: `Transaction ${e.tx} announced an upgrade of ${n} contract \`${contract}\` at ${when(a.announced_at)}; upload allowed ${when(a.allowed_from || a.announced_at)} to ${when(a.allowed_until)}.${a.code_sha256 ? ` It names new code \`${Buffer.from(String(a.code_sha256), 'base64url').toString('hex')}\`: check that it is the build Claude gave you.` : ''}\n\n**If you did not do this, cancel it now** in the Owner panel (${panel}).` });
    }
    s.pending = Array.isArray(s.pending) ? s.pending : [];
    const tail = `\n\n**If you did not do this, check the Owner panel (${panel}) now.**`;
    const txs = list => { const t = [...new Set(list.map(x => x.e.tx))]; return `Transaction${t.length === 1 ? '' : 's'} ${t.slice(-5).join(', ')}${t.length > 5 ? ` (the last 5 of ${t.length})` : ''}`; };
    if (flips.length) {
      // the last event says how it ended. The contract is asked too: a node can answer from a block earlier or later than
      // the history it gave, so when the two differ the email says so and claims neither. The event's word is what is
      // remembered, so the next event is compared with the right state
      const last = flips[flips.length - 1].paused;
      let live = null; if (t.kind === 'pool' && this.chain.poolPaused) try { live = !!(await this.chain.poolPaused(contract)); } catch (e) { /* the event's word */ }
      const now = last == null ? live : live == null || live === last ? last : null;
      const odd = now == null && last != null ? ` The last switch ${last ? 'PAUSED' : 'resumed'} it, but the contract answered that it is ${live ? 'PAUSED' : 'running'} right now: look at the Owner panel to see which it is.` : '';
      // an alert about earlier switches that is still waiting is replaced by this one, which counts them too
      const count = flips.length + s.pending.filter(p => p.pause).reduce((x, p) => x + (p.count || 1), 0);
      const times = count > 1 ? ` It was switched ${count} times since the last email about it.` : '';
      alerts.push({ key: 'pause:' + flips[flips.length - 1].key, pause: true, count, title: now == null ? `ALERT: ${n} contract paused or resumed` : now ? `ALERT: ${n} contract PAUSED` : `ALERT: ${n} contract resumed`,
        body: `${txs(flips)} ${now == null ? 'paused or resumed' + (odd ? '' : ' (the event could not be read)') : now ? 'paused' : 'resumed'} ${t.kind === 'pool' ? 'swaps and deposits in every pool' : 'new deals'} of ${n} contract \`${contract}\`.${times}${odd} Withdrawals${t.kind === 'pool' ? '' : ' and cancels'} always work.${tail}` });
    }
    if (settings.length) {
      const before = settings[0].before, e = settings[settings.length - 1].e, a = e.args || {};
      const num = v => `${Number(v || 0) / 1e8} (${v || 0} units)`;
      const lines = a.decodeFailed ? ['The new values could not be read.'] : t.kind === 'baskets'
        ? [`Payments go to: ${a.fee_to ? '`' + a.fee_to + '`' : 'nobody'}${a.fee_to && a.fee_to === this.address ? ' (this bot)' : ''}`, `Paid in token: ${a.pay_token ? '`' + a.pay_token + '`' : 'none'}`, `Price per week: ${num(a.price_per_week)}`, `Request fee: ${num(a.request_fee)}`, `Most baskets at once: ${a.max_active || 0}`]
        : [`Owner: ${a.owner || '?'}`, `Next owner waiting: ${a.pending_owner || 'none'}`];
      if (before == null && !a.decodeFailed) lines.push('(The bot had not seen the values before this change.)');
      else if (!a.decodeFailed && t.kind === 'baskets' && before === money(a)) lines.push('(The same payment values as before.)');
      alerts.push({ key: `settings:${e.tx}:${e.nth}`, title: `ALERT: ${n} settings changed`, body: `${txs(settings)} changed the settings of ${n} contract \`${contract}\`. They are now:\n\n${lines.map(l => '- ' + l).join('\n')}${tail}` });
    }
    if (rules.length) {
      const shown = rules.slice(-40).map(e => { const a = e.args || {}; return a.decodeFailed ? `- (could not be read, transaction ${e.tx})` : `- ${JSON.stringify(String(a.item || '').slice(0, 80))}: ${Number(a.mode || 0) === 1 ? `a vote counts the wallet's balance of token \`${a.token || '?'}\`` : 'one wallet, one vote'}`; });
      alerts.push({ key: `rules:${rules[rules.length - 1].tx}:${rules[rules.length - 1].nth}`, title: `ALERT: ${n} voting rules changed`, body: `${txs(rules.map(e => ({ e })))} opened items for votes or changed how their votes count in ${n} contract \`${contract}\`:\n\n${shown.join('\n')}${rules.length > shown.length ? `\n- ... and ${rules.length - shown.length} earlier ones` : ''}${tail}` });
    }
    // every alert waits in `pending` (saved) until its email is really sent, so a GitHub hiccup never loses one;
    // the same announcement seen both ways (state and event) has one key, so it is one email
    // a pause alert that is still waiting is replaced by the newer one: only the state it is in now matters
    if (alerts.some(al => al.pause)) s.pending = s.pending.filter(p => !p.pause);
    for (const al of alerts) {
      if (s.pending.some(p => p.key === al.key) || s.seen.includes('sent:' + al.key)) continue;
      s.pending.push(al);
      this.log(`UPGRADE WATCH: ${al.title}`);
      this.record({ kind: 'upgrade-watch', title: al.title, contract });
    }
    // AB-101: pause, resume and limits notes (low: true) go out after every other waiting alert, so they never hold
    // back a code change, upload, announcement or owner alert (stable order otherwise). AB-207: what the
    // contract itself shows (code, permissions, owner) and uploads first, then paused or resumed, then the announcement
    // that stands now, then settings and voting rules, then everything else: a burst of announcements (they cost the
    // owner key nothing) or of other owner switches can't hold those back
    const rank = al => (al.low ? 5 : /^(start|hash:|flags:|owner:|cancel:)/.test(al.key) || /:upload_contract/.test(al.key) ? 0 : al.pause ? 1
      : st.announcedAt !== '0' && al.key === 'ann:' + st.announcedAt ? 2 : /^(settings|rules):/.test(al.key) ? 3 : 4);
    s.pending = s.pending.map((al, i) => [al, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map(x => x[0]);
    const ownerSeq = owner && owner !== contract ? (ho.next ?? (s.owner === owner ? s.ownerSeq : null) ?? null) : null;
    Object.assign(s, { started: true, announcedAt: st.announcedAt, hash: st.hash || s.hash || '', flags: st.flags || s.flags || '', seq: h.next ?? s.seq ?? null, owner, ownerSeq, checkedAt: Date.now() });
    const save = () => { if (run != null && this.upgradeBusyAt !== run) throw new Error('check ran past its deadline; a newer check owns the state'); fs.writeFileSync(this.upgradeFile(t), JSON.stringify(s)); }; // a failed save is an error (never a silent resend loop)
    save();
    const left = [];
    // AB-121: each code, permission, owner or upload alert is its own email (kind "upgrade"), sent at once. Everything an
    // owner or guardian key can do again and again for almost nothing (announce, switch, set) is limited per contract,
    // so a flood of it on one contract can't use up the worker's allowance (30 an hour, 300 a day) and hold back a code
    // change on another: pauses have 6 emails, then one per half hour, and so do all the others together. When more
    // wait than may go out now, they go out as ONE email that lists them (the announcement that stands now on its own while there is room for
    // both, else first in the list); when none may go out, they wait (at most half an hour; one that waits longer than
    // an hour counts as a failed check). All waiting low notes (token pauses and resumes, limits, lowered fees) of this contract go out as ONE
    // summary email of the signed kind "notes" with an allowance of its own at the worker (AB-207), so whoever has only
    // the alerts secret can't use it up. After a failed send the rest waits for the next check (no resend storm).
    let failed = false, held = 0;
    const slots = k => { const b = s.budget = s.budget && typeof s.budget === 'object' ? s.budget : {}, now = Date.now(), c = b[k]; const left_ = c && Number.isFinite(c.n) && c.at <= now ? Math.min(6, c.n + (now - c.at) / 18e5) : 6; b[k] = { n: left_, at: now }; return Math.floor(left_); };
    const post = async al => {
      let ok = false;
      if (!failed) { try { ok = await this.notifier.send('alert', 'upgrade:' + al.key, al.title, al.body, 0); } catch (e) { this.log('upgrade alert email failed: ' + e.message); } }
      if (ok) s.seen.push('sent:' + al.key); else { left.push(al); failed = true; }
      return ok;
    };
    const full = s.pending.filter(a => !a.low), must = full.filter(a => /^(start|hash:|flags:|owner:)/.test(a.key) || /:upload_contract/.test(a.key));
    const standing = full.filter(a => st.announcedAt !== '0' && a.key === 'ann:' + st.announcedAt);
    let rest = full.filter(a => !must.includes(a) && !a.pause && !standing.includes(a));
    const line = al => al.lines || [{ title: al.title, text: String(al.body).replace(/\*\*[\s\S]*?\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 350) }];
    // at most 40 lines: the newest of every kind of change always, then the newest ones that move money or rights, then
    // the newest others. The rest is written to the bot log, so nothing is only a number
    const merge = list => {
      const all = list.flatMap(line), count = list.reduce((x, al) => x + (al.lines ? al.count : 1), 0), newest = [...all.keys()].reverse(), pick = new Set(), kinds = new Set();
      for (const i of newest) if (!kinds.has(all[i].title)) { kinds.add(all[i].title); pick.add(i); }
      for (const i of [...newest.filter(i => /settings|fee|Share lock|handover|rules/i.test(all[i].title)), ...newest]) if (pick.size < 40) pick.add(i);
      const shown = all.filter((x, i) => pick.has(i));
      all.forEach((x, i) => { if (!pick.has(i)) this.log(`UPGRADE WATCH (not listed in the email): ${x.title}: ${x.text}`); });
      return { key: 'many:' + list[list.length - 1].key.replace(/^many:/, ''), count, lines: shown, heldAt: Math.min(...list.map(al => al.heldAt || Infinity), Date.now()), title: `ALERT: ${count} owner changes to the ${n} contract`,
        body: `${count} changes to ${n} contract \`${contract}\` came close together, so they are in one email${count > shown.length ? ` (${shown.length} are listed, the bot log has the others)` : ''}:\n\n${shown.map(x => `- ${x.title}: ${x.text}`).join('\n')}${tail}` };
    };
    const free = slots('rest'), alone = free >= standing.length + (rest.length ? 1 : 0);
    if (!alone) { rest = [...standing, ...rest]; standing.length = 0; }
    const many = rest.length > Math.max(1, free - standing.length);
    if (many) rest = [merge(rest)];
    // `full` is already in order of importance; a merged email goes last
    const queue = many ? [...full.filter(a => must.includes(a) || a.pause || standing.includes(a)), ...rest] : full;
    for (const al of queue) {
      const k = must.includes(al) ? null : al.pause ? 'pause' : 'rest';
      if (k && slots(k) < 1) { al.heldAt = Math.min(al.heldAt || Infinity, Date.now()); left.push(al); if (Date.now() - al.heldAt < 3600e3) held++; continue; }
      if (await post(al) && k) s.budget[k].n -= 1;
    }
    if (held) this.logEvery('upgrade-held:' + contract, 1800e3, `UPGRADE WATCH: ${held} alert email(s) about the ${n} contract wait up to half an hour (many changes close together)`);
    const lows = s.pending.filter(a => a.low);
    if (lows.length) {
      let ok = false;
      if (!failed) {
        const shown = lows.slice(0, 40);
        const body = `${lows.length} change${lows.length === 1 ? '' : 's'} to ${n} contract \`${contract}\` (pauses, resumes, limits or lowered fees):\n\n` + shown.map(a => `- ${a.title}: ${String(a.body).split('\n')[0]}`).join('\n') + (lows.length > shown.length ? `\n- ... and ${lows.length - shown.length} more (the bot log lists them all)` : '') + `\n\nIf you did not do these, check the Owner panel.`;
        try { ok = await this.notifier.send('notes', `watch-notes:${t.kind}:${contract}:${lows[0].key}`, lows.length === 1 ? lows[0].title : `${N}: ${lows.length} pause or settings notes`, body, 0); } catch (e) { this.log('watch notes email failed: ' + e.message); }
      }
      if (ok) for (const a of lows) s.seen.push('sent:' + a.key); else left.push(...lows);
    }
    s.pending = left; s.seen = s.seen.slice(-1000);
    save();
    if (left.length > held) throw new Error(`${left.length - held} upgrade alert email(s) not sent yet; retrying every check`);
    if (readErr) throw readErr;
    if (!st.hash) throw new Error(`could not read the ${n} contract code hash from any node`);
    if (ownerHistMissing) throw new Error(`could not read the ${n} contract owner's history`);
    return alerts.length;
  }

  // ---- Aggregator fees ----
  // Swaps on the website that don't use A Few Pools send 0.1% of what the trader pays to this bot, inside the
  // trader's own transaction (a plain transfer, so it can't make their swap fail). KOIN counts as earned right
  // away. Any other token is owed: converted to KOIN by the best route (up to 3 hops, KoinDX and our pools) once
  // its waiting fees are worth at least aggFees.minConvertKoin (default 1, Carl 2026-12-04), all such tokens in one
  // transaction; if the chain refuses, it tries again later. A small pile keeps waiting for more fees (it is only let
  // go to make room in a full list, or after aggFees.dropAfterHours if the owner sets it). Fees in a token the owner
  // keeps (aggFees.keepTokens; UP, vETH, vUSDT, vUSDC always) are never sold: they wait in `kept` and go into your pools
  // once one of them holds that token. Only the fee amounts are ever converted, never the bot's own tokens (e.g. its UP).
  aggFile() { return path.join(this.dataDir, 'agg-fees.json'); }
  get agg() {
    if (!this._agg) { try { this._agg = JSON.parse(fs.readFileSync(this.aggFile(), 'utf8')); } catch (e) { this._agg = {}; } }
    const a = this._agg; a.seq = a.seq ?? 0; a.owed = a.owed || {}; a.parked = a.parked || {}; a.koin = a.koin || '0'; a.converted = a.converted || {};
    a.small = a.small || {}; // token -> when its waiting amount was first seen worth less than the conversion minimum
    a.unpriced = a.unpriced || {}; // token -> since when it has had no price (no route, or none left in the wallet)
    a.kept = a.kept || {}; // token -> fees in a kept token (aggFees.keepTokens): never sold
    // AB-089: token -> earlier main-node prices [{ at, rate }]. AB-204: readings saved before refV 2 can hold prices the
    // bot had refused, so they are dropped once
    a.ref = a.refV === 2 && a.ref && typeof a.ref === 'object' ? a.ref : {}; a.refV = 2;
    a.booked = Array.isArray(a.booked) ? a.booked : []; // ids of the last fee transactions booked (AB-046: never twice)
    return a;
  }
  saveAgg() { try { fs.writeFileSync(this.aggFile(), JSON.stringify(this._agg)); } catch (e) {} }
  // A token the bot trusts enough to hold and convert: KOIN, VHP, a token on KoinDX's list, or one the owner
  // put in loops.allowTokens. Anything else is never booked and never converted (its code would run inside a
  // transaction the bot signs).
  aggTrusted(id, listed) {
    return id === ADDR.KOIN || id === ADDR.VHP || listed.has(id) || (this.cfg.loops.allowTokens || []).includes(id);
  }
  // tokens whose fees are kept as they are, never sold. UP, vETH, vUSDT, vUSDC are ALWAYS kept (owner rule: never sell UP, AB-048), whatever
  // keepTokens says; a known symbol (UP, vETH, RLE...) is read as its address; anything else is ignored with a log line
  aggKeep() {
    // Carl 2026-12-18: KOIN, UP, vETH, vUSDT and vUSDC are always kept (KOIN fees are KOIN already)
    // B-05 (2026-12-30): DRUGS, KOINDX and MK too (Carl 2026-12-18: never sold), so a new or restored config.json
    // without them in keepTokens can't make the bot sell them
    const k = (this.cfg.aggFees || {}).keepTokens, out = new Set([ADDR_UP, VETH, VUSDT, VUSDC, ...ALWAYS_KEEP]);
    for (const x of Array.isArray(k) ? k : []) {
      const s = String(x || '').trim();
      const id = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s) ? s : Object.keys(SYMS).find(a => /^1/.test(a) && SYMS[a].toLowerCase() === s.toLowerCase());
      if (id) out.add(id);
      else this.logEvery('keep-bad', 24 * 3600e3, 'aggFees.keepTokens has an entry that is not a token address or a known symbol, so it is ignored (UP, vETH, vUSDT, vUSDC, DRUGS, KOINDX, MK are always kept)');
    }
    return out;
  }
  // Piles let go under the old rule (worth under the minimum for a day) are booked again ONCE so they are sold when
  // worth the minimum. Only amounts the ledger says were such fees, each capped at what the wallet holds now. A token
  // already rebooked (an `agg-rebook` ledger line) is never booked again, even if agg-fees.json is lost; a pile that
  // doesn't fit in a full list is tried again next check, and only when every pile is in is the rebook marked done.
  async aggRebook(keep, poolTokens) {
    const a = this.agg; if (a.rebooked) return;
    const back = new Map(), done = new Set();
    let lines = []; try { lines = fs.readFileSync(path.join(this.dataDir, 'ledger.jsonl'), 'utf8').split('\n'); } catch (e) {}
    for (const l of lines) {
      let r; try { r = l && JSON.parse(l); } catch (e) { continue; }
      if (!r || typeof r.token !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{25,40}$/.test(r.token)) continue;
      if (r.kind === 'agg-rebook') { done.add(r.token); continue; }
      if (r.kind !== 'agg-drop' || typeof r.why !== 'string' || !/ for a day$/.test(r.why) || !/^\d{1,40}$/.test(String(r.amount || ''))) continue;
      if (r.token === ADDR.KOIN || r.token === ADDR.VHP || keep.has(r.token) || poolTokens.has(r.token) || (this.cfg.loops.allowTokens || []).includes(r.token)) continue;
      back.set(r.token, (back.get(r.token) || 0n) + BigInt(r.amount));
    }
    let all = true;
    for (const [token, sum] of back) {
      if (done.has(token)) continue;
      // only with room in the list: rebooking never pushes out another pile
      if (!a.owed[token] && Object.keys(a.owed).length >= AGG_MAX_TOKENS) { all = false; continue; }
      const free = await this.chain.balance(token, this.address) - BigInt(a.owed[token] || 0); // not counted twice
      const v = sum < free ? sum : free;
      if (v <= 0n) { this.record({ kind: 'agg-rebook', token, amount: '0' }); continue; }
      if (!this.aggOwe(token, v)) { all = false; continue; }
      this.saveAgg(); // owed saved before the ledger line: a crash in between can't book it twice (it is in owed already)
      this.record({ kind: 'agg-rebook', token, amount: v.toString() });
    }
    if (all) { a.rebooked = true; this.saveAgg(); }
  }
  // smallest KOIN value of one token's waiting fees worth converting (a conversion costs mana; dust never is)
  aggFloor() { const c = this.cfg.aggFees || {}; const k = Number(c.minConvertKoin ?? AGG_MIN_CONVERT_KOIN); return fromK(Number.isFinite(k) && k >= 0 ? k : AGG_MIN_CONVERT_KOIN); }
  // The one fee in a transaction someone else paid for, or null. It counts only when ALL of these hold:
  //  - the transaction calls the KoinDX router or our pool (that is what the website builds);
  //  - it has a token.transfer OPERATION of a trusted token whose arguments decode with the token ABI AND
  //    re-encode to exactly the same bytes (no unknown fields, no over-long numbers, no repeated fields), from the
  //    payer to the bot;
  //  - that token's OWN token.transfer_event (source = the token, so no other contract can fake it) says the same
  //    from, to and amount: the amount booked is what the token itself reports it moved.
  // At most one fee per token per transaction, and at most AGG_FEES_PER_TX tokens (the website sends one transfer per
  // fee token: a rebalance or dust sweep can pay in a few, e.g. UP before the swaps and KOIN after them).
  async aggFeesOf(t, me, swapIds, listed) {
    if (!t || !t.receipt || !t.transaction || t.receipt.reverted) return [];
    const payer = t.transaction.header && t.transaction.header.payer;
    if (!payer || payer === me || t.receipt.payer !== payer) return [];
    const ops = (t.transaction.operations || []).map(o => o.call_contract).filter(Boolean);
    if (!ops.some(c => swapIds.has(c.contract_id))) return [];
    const events = (t.receipt.events || []).filter(e => e && e.name === 'token.transfer_event');
    const out = [], seen = new Set();
    for (const c of ops) {
      if (out.length >= AGG_FEES_PER_TX) break;
      if (Number(c.entry_point) !== TRANSFER_EP) continue;
      const token = c.contract_id;
      if (seen.has(token) || !this.aggTrusted(token, listed)) continue;
      const arg = await strictToken(c.args, 'transfer_arguments');
      if (!arg || arg.from !== payer || arg.to !== me) continue;
      const value = BigInt(arg.value || 0); if (value <= 0n) continue;
      for (const e of events) {
        if (e.source !== token) continue;
        const ev = await strictToken(e.data, 'transfer_event');
        if (ev && ev.from === payer && ev.to === me && BigInt(ev.value || 0) === value) { out.push({ token, value, tx: t.transaction.id }); seen.add(token); break; }
      }
    }
    return out;
  }
  async aggFeeOf(t, me, swapIds, listed) { return (await this.aggFeesOf(t, me, swapIds, listed))[0] || null; }
  // a non-KOIN fee waits in `owed` until it is converted. When the list is full, the oldest entry already found to
  // be worth less than the conversion minimum makes room, or else the one longest without any price, so dust or
  // unpriceable tokens can never lock out a real fee.
  aggOwe(token, value) {
    const a = this.agg;
    if (!a.owed[token] && Object.keys(a.owed).length >= AGG_MAX_TOKENS) {
      const oldest = m => Object.keys(a.owed).filter(x => m[x]).sort((x, y) => m[x] - m[y])[0];
      const small = oldest(a.small) || oldest(a.unpriced);
      if (!small) { this.logEvery('agg-cap', 3600e3, `aggregator fee: ${AGG_MAX_TOKENS} different tokens already waiting; ${token} not booked`); return false; }
      // AB-059: a pile pushed out to make room is remembered, so dust in many tokens can't make a real pile vanish:
      // it comes back when the list has room again (aggEvictedBack), never more than the wallet holds
      const amt = a.owed[small];
      this.aggDrop(small, 'made room for a new fee token');
      a.evicted = a.evicted || {};
      a.evicted[small] = (BigInt(a.evicted[small] || 0) + BigInt(amt || 0)).toString();
      const ks = Object.keys(a.evicted); if (ks.length > 200) delete a.evicted[ks[0]];
    }
    a.owed[token] = (BigInt(a.owed[token] || 0) + value).toString();
    return true;
  }
  // AB-059: piles pushed out earlier come back while the list has room: only tokens that are still converted (not
  // KOIN, VHP, kept, pool or loop tokens), and never more than the wallet holds beyond what is already booked
  async aggEvictedBack(keep = this.aggKeep(), poolTokens = new Set()) {
    const a = this.agg;
    for (const token of Object.keys(a.evicted || {})) {
      const skip = token === ADDR.KOIN || token === ADDR.VHP || keep.has(token) || poolTokens.has(token) || (this.cfg.loops.allowTokens || []).includes(token);
      if (skip) { delete a.evicted[token]; this.saveAgg(); continue; }
      if (!a.owed[token] && Object.keys(a.owed).length >= AGG_MAX_TOKENS) break;
      let bal; try { bal = await this.chain.balance(token, this.address); } catch (e) { continue; }
      const free = bal - BigInt(a.owed[token] || 0) - BigInt(a.kept[token] || 0) - this.claimedOf(token);
      const sum = BigInt(a.evicted[token]); delete a.evicted[token];
      const v = sum < free ? sum : free;
      if (v > 0n) a.owed[token] = (BigInt(a.owed[token] || 0) + v).toString();
      this.saveAgg(); // saved before the ledger line (a crash in between can't book it twice)
      if (v > 0n) this.record({ kind: 'agg-evicted-back', token, amount: v.toString() });
    }
  }
  aggDrop(token, why) {
    const a = this.agg;
    this.record({ kind: 'agg-drop', token, amount: a.owed[token], why });
    this.log(`aggregator fee: stopped tracking ${symOf(token)} (${why}); those tokens stay in the wallet`);
    delete a.owed[token]; delete a.small[token]; delete a.unpriced[token]; delete a.parked[token];
  }
  // find fee payments in the bot's history (irreversible blocks only, so a fork can't book a fee twice or one that
  // vanished). One ledger line per token per page of history, however many fees: the ledger can't be flooded.
  async aggScan() {
    const a = this.agg, me = this.address, swapIds = new Set([ADDR.PERIPHERY, (this.cfg.ownPools || {}).contract].filter(Boolean));
    // AB-046: fees are booked in chain order, so a fee from a block below the last booked one is old and is never
    // booked again (a lying history node can't replay one). First run with this rule: the start is the newest block
    // of the fee transactions the ledger already lists as booked (read from your own node); none: 0. A node that
    // can't answer stops the scan (the caller logs it) and it is tried again next time.
    if (a.bookedHeight == null) {
      let h = 0;
      if (typeof this.chain.confirmedTx === 'function') {
        let lines = []; try { lines = fs.readFileSync(path.join(this.dataDir, 'ledger.jsonl'), 'utf8').split('\n'); } catch (e) {}
        const ids = [];
        for (let i = lines.length - 1; i >= 0 && ids.length < 40; i--) {
          let r = null; try { r = JSON.parse(lines[i]); } catch (e) {}
          if (r && r.kind === 'agg-fee' && r.mode === this.cfg.mode) for (const t of [r.tx, ...(r.txs || [])]) if (t && !ids.includes(t)) ids.push(t);
        }
        for (const id of ids) {
          const c = await this.chain.confirmedTx(id);
          const n = c && c.state === 'ok' ? Number(c.height) : 0;
          if (c && c.state === 'ok' && !(Number.isSafeInteger(n) && n > 0)) throw new Error('your node gave no block height');
          if (n > h) h = n;
          if (!a.booked.includes(id)) a.booked.push(id);
        }
      }
      a.bookedHeight = h; this.saveAgg();
    }
    const listed = await this.aggListed();
    // tokens that one of your pools holds (besides KOIN): their fees go into the pools as they are, not into KOIN
    const poolTokens = await this.ownPoolTokens();
    // fees booked for conversion before this rule (or before that pool existed) move to the reinvest pile
    // (taken out of `owed` and saved FIRST: a restart in between can only leave those tokens unbooked in the wallet,
    // never count them twice, so trading stock can never be mistaken for fees)
    const moved = [], keep = this.aggKeep();
    for (const token of Object.keys(a.kept)) if (poolTokens.has(token)) { moved.push([token, a.kept[token]]); delete a.kept[token]; }
    for (const token of Object.keys(a.owed)) if (!poolTokens.has(token) && keep.has(token)) {
      a.kept[token] = (BigInt(a.kept[token] || 0) + BigInt(a.owed[token])).toString();
      this.record({ kind: 'agg-kept', token, amount: a.owed[token] });
      delete a.owed[token]; delete a.small[token]; delete a.unpriced[token]; delete a.parked[token];
    }
    for (const token of Object.keys(a.owed)) if (poolTokens.has(token)) {
      moved.push([token, a.owed[token]]);
      delete a.owed[token]; delete a.small[token]; delete a.unpriced[token]; delete a.parked[token];
    }
    this.saveAgg();
    if (moved.length) {
      for (const [token, amount] of moved) { this.addClaimed(token, BigInt(amount)); this.record({ kind: 'agg-to-pools', token, amount }); }
    }
    for (let page = 0; page < 20; page++) {
      const vals = await this.chain.accountHistory(me, a.seq, 500);
      const got = new Map();
      let wait = false;
      for (const v of vals) {
        const sq = Number((v && v.seq_num) ?? 0); // position 0 can come without the field (protobuf default)
        // history positions come one after another: anything else (a jump, a step back, not a number) is not taken
        if (!Number.isSafeInteger(sq) || sq !== a.seq) { this.logEvery('agg-seq', 3600e3, 'aggregator fees: the history node sent a bad position; will try again'); a.stuckSince = a.stuckSince || Date.now(); await this.aggStuckAlert(); wait = true; break; }
        // AB-046: the history comes from public nodes. A transaction that looks like a fee there is read again
        // from the bot's own node, and only what that copy shows is booked. Not there: skipped (never booked).
        // Not final yet, or the node can't answer: the scan stops here and tries again next time.
        let trx = v.trx;
        if ((await this.aggFeesOf(trx, me, swapIds, listed)).length) {
          const id = trx.transaction.id;
          let c = null;
          if (a.booked.includes(id)) c = { state: 'dup' };
          else {
            try { c = typeof this.chain.confirmedTx === 'function' ? await this.chain.confirmedTx(id) : null; } catch (e) { c = { state: 'later', err: e.message }; }
            if (c && c.state === 'ok' && !(c.trx && c.trx.transaction && c.trx.transaction.id === id)) c = { state: 'missing' };
            // older than the last booked fee (fees are booked in chain order): a replay, never booked again
            if (c && c.state === 'ok' && c.height != null && Number(c.height) < a.bookedHeight) c = { state: 'dup' };
          }
          // the wait is timed per history position (not per transaction id), so a history node that sends a new
          // transaction each time can't keep the clock at zero. A transaction your node lacks may only mean the
          // node is catching up: it waits 6 hours. Anything not confirmed after 3 days is skipped (never booked).
          const w = a.wait && a.wait.seq === sq ? a.wait : { seq: sq, since: Date.now() };
          const age = Date.now() - w.since;
          if (c && c.state === 'dup') { trx = null; a.wait = null; a.stuckSince = 0; }
          else if (c && c.state === 'ok') { trx = c.trx; a.wait = null; a.stuckSince = 0; }
          else if ((!c || c.state === 'missing') ? age > 6 * 3600e3 : age > 3 * 864e5) {
            this.log(`aggregator fee: transaction ${id} could not be confirmed by your node, so it is not booked`);
            this.record({ kind: 'agg-unconfirmed', tx: id });
            trx = null; a.wait = null; a.stuckSince = 0;
          } else {
            a.wait = w; a.stuckSince = a.stuckSince || w.since;
            this.logEvery('agg-wait', 3600e3, `aggregator fees: waiting for your node to confirm transaction ${id}${c && c.err ? ' (' + String(c.err).slice(0, 80) + ')' : ''}; will try again`);
            await this.aggStuckAlert();
            wait = true; break;
          }
          if (trx) {
            a.booked.push(id); if (a.booked.length > 5000) a.booked = a.booked.slice(-5000);
            if (c.height != null && Number(c.height) > a.bookedHeight) a.bookedHeight = Number(c.height);
          }
        }
        a.seq = sq + 1;
        for (const fee of await this.aggFeesOf(trx, me, swapIds, listed)) {
          const g = got.get(fee.token) || { amount: 0n, n: 0, txs: [] };
          g.amount += fee.value; g.n++; if (g.txs.length < 5) g.txs.push(fee.tx);
          got.set(fee.token, g);
        }
      }
      for (const [token, g] of got) {
        const toPool = token !== ADDR.KOIN && token !== ADDR.VHP && poolTokens.has(token);
        const kept = token !== ADDR.KOIN && token !== ADDR.VHP && !toPool && keep.has(token);
        if (kept) a.kept[token] = (BigInt(a.kept[token] || 0) + g.amount).toString();
        else if (token !== ADDR.KOIN && token !== ADDR.VHP && !toPool && !this.aggOwe(token, g.amount)) continue;
        this.record({ kind: 'agg-fee', token, amount: g.amount.toString(), fees: g.n, tx: g.txs[0], ...(g.n > 1 ? { txs: g.txs } : {}), ...(toPool ? { to: 'pools' } : kept ? { to: 'kept' } : {}) });
        if (token === ADDR.KOIN) { a.koin = (BigInt(a.koin) + g.amount).toString(); this.addEarned(g.amount, 'aggregator fee'); }
        // a token one of your pools holds waits with the claimed owner fees and is reinvested with them
        if (toPool) this.addClaimed(token, g.amount);
        // VHP goes to the producer with the next sweep, like all VHP
      }
      this.saveAgg();
      if (!wait) a.stuckSince = 0;
      if (wait || vals.length < 500) break;
    }
    await this.aggRebook(keep, poolTokens);
    await this.aggEvictedBack(keep, poolTokens);
  }
  // the email counts the whole time no fee could be booked (across positions), once a day
  async aggStuckAlert() {
    const a = this.agg;
    if (a.stuckSince && Date.now() - a.stuckSince > 24 * 3600e3) await this.notifier.send('alert', 'agg-wait', 'Website swap fees are not being booked',
      'For over a day website swap fees could not be booked: your own node (the first "rpc" node in config.json) could not confirm the fee transactions, or the public history nodes sent bad data. Check that your node is running and synced; the block store every Koinos node runs is all this needs. A transaction that cannot be confirmed is skipped after 6 hours (missing) or 3 days (its tokens stay in the wallet, unbooked).', 24 * 3600e3).catch(() => {});
  }
  // every token (other than KOIN) that one of your pools holds
  async ownPoolTokens() {
    const out = new Set();
    for (const pr of await this.ownPairs()) for (const t of pr || []) { const id = t === 'koin' ? ADDR.KOIN : t === 'vhp' ? ADDR.VHP : t; if (id !== ADDR.KOIN && id !== ADDR.VHP) out.add(id); }
    return out;
  }
  // the KoinDX token list and pair list, read once per aggregator check (not once per token)
  async aggListed() { if (!this._aggRun || !this._aggRun.listed) { this._aggRun = this._aggRun || {}; this._aggRun.listed = await (this._fetchListed || fetchListed)(); } return this._aggRun.listed; }
  async aggPairs() { if (!this._aggRun || !this._aggRun.pairs) { this._aggRun = this._aggRun || {}; this._aggRun.pairs = await (this._fetchPairs || fetchPairs)(); } return this._aggRun.pairs; }
  // Converts every owed fee token worth at least the minimum to KOIN, all together in ONE transaction (so the
  // cost is one transaction's mana however many tokens are waiting). If the chain refuses the batch, each token
  // is tried on its own so one bad token can't hold up the rest; a refused token waits 30 minutes.
  async aggConvert() {
    const a = this.agg, c = this.cfg.aggFees || {};
    const listed = await this.aggListed();
    // entries booked before this check existed (or no longer listed) are dropped, never converted
    const keep = this.aggKeep();
    // AB-204: a sold token's readings stay until they are a day old, so nobody can make the bot learn the price afresh
    // (from his own pushed price) right after a sale
    for (const t of Object.keys(a.ref)) if (!Object.prototype.hasOwnProperty.call(a.owed, t) && !(Array.isArray(a.ref[t]) && a.ref[t].some(r => r && Date.now() - r.at <= 864e5))) delete a.ref[t];
    for (const token of Object.keys(a.owed)) if (!this.aggTrusted(token, listed)) { this.record({ kind: 'agg-drop', token, amount: a.owed[token] }); this.log(`aggregator fee: dropped ${token} (not a trusted token)`); delete a.owed[token]; }
    this.saveAgg();
    if (!Object.keys(a.owed).length) return;
    // value every waiting token first (reads only): below the minimum it waits for more fees, and after a day
    // below it, it stops being tracked, so dust never makes the bot sign anything and never fills the list
    const dropH = Number(c.dropAfterHours ?? 0); // unset or 0: a small pile keeps waiting (Carl 2026-12-04)
    const floor = this.aggFloor(), dropMs = Number.isFinite(dropH) && dropH > 0 ? dropH * 3600e3 : Infinity;
    const items = [];
    for (const [token, owedS] of Object.entries(a.owed)) {
      const owed = BigInt(owedS); if (owed <= 0n) { delete a.owed[token]; delete a.small[token]; delete a.unpriced[token]; continue; }
      if ((a.parked[token] || 0) > Date.now()) continue;
      if (keep.has(token)) continue; // a kept token is never sold (moved to `kept` by the next scan)
      // B-02: its last sale is not in a block yet: it waits until that one is booked or known lost
      const waitId = this.aggWait && this.aggWait.get(token);
      if (waitId) { if (this.unsettled && this.unsettled.has(waitId)) continue; this.aggWait.delete(token); }
      const have = await this.chain.balance(token, this.address);
      const amt = owed < have ? owed : have;
      let route = amt > 0n ? await this.aggRoute(token, amt) : null;
      // no price right now (API down, no route, or the wallet no longer holds it): value unknown, so it just waits;
      // only an amount actually priced under the minimum counts toward the one-day drop
      if (!route) {
        a.unpriced[token] = a.unpriced[token] || Date.now();
        if (Date.now() - a.unpriced[token] >= AGG_UNPRICED_DAYS * 864e5) { this.aggDrop(token, `no price for ${AGG_UNPRICED_DAYS} days`); continue; }
        this.logEvery('agg-noroute:' + token, 3600e3, `aggregator fee: no route to KOIN for ${symOf(token)} right now; it waits`); continue;
      }
      delete a.unpriced[token];
      // AB-079: the minimum must not come from a fallback node: re-price the route on the primary node
      const sure = await this.aggPrimaryRoute(route, amt);
      if (!sure) { this.logEvery('agg-primary:' + token, 3600e3, `aggregator fee: ${symOf(token)} waits: its price could not be read on the main node right now`); continue; }
      route = sure;
      const out = route.plan.amountOut;
      // AB-089: the minimum also comes from a price that does not depend on this moment: the median of this token's
      // earlier main-node prices (over at least aggFees.refMinutes, readings 15+ minutes apart). Selling waits
      // while it has too few readings, or while the price now is more than aggFees.maxBelowRefPct below that median
      // (someone may have pushed it down just now). This price joins the readings only when it is not refused (AB-204).
      // the price is read for a small probe amount (1% of the pile), so a growing pile's own price impact never looks
      // like a price drop; the minimum then scales this trade's quote by reference / now
      // (AB-204: a probe that fetches under 10,000 units is too coarse to be a price, rounding alone could halve it: then
      // the whole pile is the probe, and dust too small even for that teaches the bot nothing)
      let probe = amt / 100n > 0n ? amt / 100n : 1n, pp = this.planSegments(route.hops, probe);
      if (!pp || pp.amountOut < 10000n) { probe = amt; pp = this.planSegments(route.hops, probe); }
      if (!pp || pp.amountOut < 10000n) { this.logEvery('agg-dust:' + token, 3600e3, `aggregator fee: ${symOf(token)} waits: too little of it yet to read its price`); if (!(a.ref[token] || []).length) this.aggSmall(token, floor, dropMs); continue; }
      const ref = this.aggRef(token, pp.amountOut > 0n ? Number(pp.amountOut) / Number(probe) : 0, out);
      if (!ref.ok) { this.logEvery('agg-ref:' + token, 3600e3, `aggregator fee: ${symOf(token)} waits: ${ref.why}`); continue; }
      if (out < floor) {
        if (this.aggSmall(token, floor, dropMs)) continue;
        this.logEvery('agg-small:' + token, 3600e3, `aggregator fee: ${symOf(token)} waits until it is worth ${toK(floor)} KOIN (now ~${toK(out).toFixed(6)})`);
        continue;
      }
      delete a.small[token];
      let minOut = out * BigInt(10000 - Math.round((c.slippagePct ?? 1) * 100)) / 10000n;
      if (ref.minOut > minOut) minOut = ref.minOut < out ? ref.minOut : out;
      if (minOut <= 0n) continue;
      // AB-103: the swap runs the fee token's code, the router's and each pair's inside a transaction the bot signs:
      // every one of them must still run the code it was pinned with (the same check as loops; a changed one waits)
      if (!(await this.codePinsOk([route.hops[0].from, ...route.hops.map(h => h.to)], Bot.pinContracts(route.hops), Bot.pairContracts(route.hops)))) { this.logEvery('agg-pin:' + token, 3600e3, `aggregator fee: ${symOf(token)} waits: a contract on its route no longer runs its pinned code`); continue; }
      route.plan.segs[route.plan.segs.length - 1].minOut = minOut;
      items.push({ token, amt, owed, minOut, ...route });
    }
    this.saveAgg();
    if (!items.length) return;
    // converting means calling that token's code from a transaction the bot signs: only with the Bot Guard on
    if (!this.guardOn) { this.logEvery('agg-guard', 3600e3, 'aggregator fee tokens wait: the Bot Guard is off'); return; }
    const w = await this.wallet(); if (this.manaHeld(w, 'Fee conversion')) return;
    const opsFor = async it => {
      const ops = [];
      for (const sg of it.plan.segs) {
        const spender = sg.venue === 'own' ? ownParts(sg.pool).c : ADDR.PERIPHERY;
        ops.push(await this.spendOp(sg.tokens[0], spender, sg.venue === 'own' ? spender : sg.hops[0].pool, sg.amountIn));
        ops.push(sg.venue === 'own' ? await this.chain.ownSwapOp(spender, this.address, sg.tokens[0], sg.tokens[1], sg.amountIn, sg.minOut)
          : await this.chain.swapOp(this.address, sg.amountIn, sg.minOut, sg.tokens));
      }
      return ops;
    };
    const done = (list, tx) => {
      // B-02: a sale sent but not seen in a block yet is booked only once its receipt shows it (settlePending); the
      // token is not sold again meanwhile (aggWait), and if the sale never lands its pile is simply still there
      if (tx && tx.included === false && tx.id) {
        const ids = list.map(it => it.token);
        const u0 = (this.unsettled = this.unsettled || new Map()).get(tx.id);
        this.unsettled.set(tx.id, { at: u0 ? u0.at : Date.now(), onLate: () => done(list, { id: tx.id }) });
        this.aggWait = this.aggWait || new Map();
        for (const t of ids) this.aggWait.set(t, tx.id);
        if (!u0) this.record({ kind: 'send-unknown', tx: tx.id });
        this.log(`aggregator fee sale ${tx.id} is not in a block yet: booked only once its block receipt shows it went through`);
        return;
      }
      for (const it of list) {
        if (this.aggWait && this.aggWait.get(it.token) === tx.id) this.aggWait.delete(it.token);
        // what is owed now (fees that came in since the sale was priced stay owed)
        const nowOwed = a.owed[it.token] != null ? BigInt(a.owed[it.token]) : 0n;
        const left = nowOwed - it.amt; if (left > 0n) a.owed[it.token] = left.toString(); else delete a.owed[it.token];
        a.koin = (BigInt(a.koin) + it.plan.amountOut).toString();
        a.converted[it.token] = (BigInt(a.converted[it.token] || 0) + it.amt).toString();
        this.addEarned(it.minOut, 'aggregator fee');
        this.record({ kind: 'agg-convert', token: it.token, amount: it.amt.toString(), koin: toK(it.plan.amountOut), path: [it.hops[0].from, ...it.hops.map(h => h.to)], tx: tx.id });
      }
      this.saveAgg();
      this.log(`aggregator fees converted: ${list.length} token(s) -> ~${toK(list.reduce((s2, it) => s2 + it.plan.amountOut, 0n)).toFixed(6)} KOIN`, { tx: tx.id });
    };
    const trySend = async list => {
      const ops = []; for (const it of list) ops.push(...await opsFor(it));
      try { return await this.sign(ops, BIG_TX_MANA); }
      catch (e) {
        // B-02: the node timed out and this sale may still land: watched like a sale not in a block yet (done), so it
        // is booked if it lands and its tokens are not sold again meanwhile (never split or parked now)
        if (e && e.maybeSent && e.txId && this.unsettled && this.unsettled.has(e.txId)) { done(list, { id: e.txId, included: false }); return { pending: true }; }
        const msg = String(e && e.message ? e.message : e); if (TRANSPORT.test(msg)) throw e; return { refused: msg };
      }
    };
    const tx = await trySend(items);
    if (tx.pending) return;
    if (!tx.refused) return done(items, tx);
    // our pool contract was paused a moment ago: the routes are found again without our pools next time, park nothing
    const ownPausedNow = r => POOL_PAUSED.test(r) && (this.noteOwnPaused(true), true);
    if (ownPausedNow(tx.refused)) return;
    if (items.length === 1) {
      a.parked[items[0].token] = Date.now() + 30 * 60e3; this.saveAgg();
      return this.log(`aggregator fee conversion refused (nothing moved), retry in 30 min: ${items[0].token} ${tx.refused.slice(0, 200)}`);
    }
    for (const it of items) {
      const t1 = await trySend([it]);
      if (t1.pending) continue;
      if (!t1.refused) done([it], t1);
      else if (ownPausedNow(t1.refused)) return;
      else { a.parked[it.token] = Date.now() + 30 * 60e3; this.saveAgg(); this.log(`aggregator fee conversion refused (nothing moved), retry in 30 min: ${it.token} ${t1.refused.slice(0, 200)}`); }
    }
  }
  // a pile worth less than the minimum: remembers since when, and lets it go after aggFees.dropAfterHours (true = let go)
  aggSmall(token, floor, dropMs) {
    const a = this.agg;
    a.small[token] = a.small[token] || Date.now();
    if (Date.now() - a.small[token] < dropMs) return false;
    this.aggDrop(token, `worth under ${toK(floor)} KOIN for ${Math.round(dropMs / 3600e3)} hours`);
    return true;
  }
  // AB-089/204: is this main-node price (KOIN per token unit, for a small probe amount) close enough to the token's own
  // earlier prices? Records it when it is. { ok, why } or { ok: true, minOut }: minOut = this trade's quote `out` scaled
  // to the reference price, less aggFees.maxBelowRefPct (default 5%), never above `out`.
  // AB-204: a price that is refused is NEVER recorded, so someone who pushes the price down and holds it there can't
  // turn his price into the reference. The reference needs readings over hours (aggFees.refMinutes, default 240), also
  // again after a pause that let the old readings (24 h) run out, and it can't sit more than 10% under the oldest
  // readings of the day (the median of the first five, so one pushed-up reading can't hold sales back), so small steps
  // down can't walk it away either. A token whose price really fell waits up to a day, then its price is learned again.
  aggRef(token, rate, out, now = Date.now()) {
    const c = this.cfg.aggFees || {};
    const a = this.agg;
    const gapPct = Number(c.maxBelowRefPct ?? 5), spanMin = Number(c.refMinutes ?? AGG_REF.minutes);
    const gap = Number.isFinite(gapPct) && gapPct >= 0 && gapPct <= 50 ? gapPct : 5;
    // an owner who checks rarely (aggFees.checkEveryMin) gets fewer readings a day: fewer are asked for, kept longer
    const every = Math.max(1, Number(c.checkEveryMin) || 1), life = Math.max(864e5, 3 * every * 60e3);
    // and never over more time than readings live (20 hours, less with rare checks), or it could never be collected
    const span = Math.min(1200, life / 60e3 - 2 * every, Number.isFinite(spanMin) && spanMin >= 0 ? spanMin : AGG_REF.minutes) * 60e3;
    const list = (Array.isArray(a.ref[token]) ? a.ref[token] : []).filter(r => r && Number.isFinite(r.rate) && r.rate > 0 && Number.isFinite(r.at) && now - r.at <= life && r.at <= now);
    const need = Math.max(2, Math.min(8, Math.floor(span / 30 / 60e3), Math.floor(1080 / every)));
    const median = l => { const x = l.map(r => r.rate).sort((p, q) => p - q), m = x.length >> 1; return !x.length ? 0 : x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; };
    // the readings older than that time have a say of their own: one or two honest ones left from yesterday can't lend
    // their age to a price that was pushed down only an hour ago
    const ref = Math.max(median(list), AGG_REF.dayFall * Math.max(median(list.slice(0, 5)), median(list.filter(r => now - r.at >= span))));
    const bad = !(rate > 0) || !Number.isFinite(rate);
    const low = bad || rate < ref * (1 - gap / 100);
    // while there are too few readings to judge by, every readable price is taken (a first reading that was pushed up
    // would otherwise refuse all the real ones after it)
    const take = !bad && (!low || list.length < need) && (!list.length || now - list[list.length - 1].at >= AGG_REF.apartMs);
    a.ref[token] = take ? [...list, { at: now, rate }].slice(-AGG_REF.keep) : list;
    if (span === 0) return { ok: true, minOut: 0n }; // aggFees.refMinutes 0: the owner turned this check off
    if (list.length < need || now - list[0].at < span) return { ok: false, why: `learning its price first (needs ${need}+ readings over ${Math.round(span / 60e3)} minutes)` };
    if (low) return { ok: false, why: `its price now is ${((1 - rate / ref) * 100).toFixed(1)}% below its usual price (limit ${gap}%)` };
    const m = BigInt(Math.floor(Number(out) * (ref / rate) * (1 - gap / 100)));
    return { ok: true, minOut: m < out ? m : out };
  }
  // AB-079: the route's pools read again on the primary node only (no failover): reserves, token order and, for our
  // own pools, the fee. If the primary node can't answer, the token waits (a fallback node never sets the minimum).
  async aggPrimaryRoute(route, amt) {
    if (!this.chain.primaryPool) return null;
    const hops = [];
    try {
      for (const h of route.hops) {
        const r = await this.chain.primaryPool(h.pool);
        const fwd = r.token0 === (h.from === 'koin' ? ADDR.KOIN : h.from === 'vhp' ? ADDR.VHP : h.from);
        const hop = { ...h, rin: fwd ? r.a : r.b, rout: fwd ? r.b : r.a, fwd };
        if (h.venue === 'own') {
          const fee = Number(r.feeBps);
          if (!Number.isInteger(fee) || fee < 0 || fee > 300) return null; // the pool contract caps its fee at 300
          hop.feeBps = fee;
        }
        hops.push(hop);
      }
    } catch (e) { return null; }
    const plan = this.planSegments(hops, amt);
    return plan && plan.amountOut > 0n ? { plan, hops } : null;
  }
  // best route from `token` to KOIN on live reserves: candidate paths from the API numbers, the top few re-priced
  async aggRoute(token, amt) {
    const listed = await this.aggListed();
    if (!this.aggTrusted(token, listed)) return null;
    const pools = [...await this.aggPairs(), ...await this.ownPoolsLive()]
      .filter(p => p.r0 > 0 && p.r1 > 0 && (p.usd ?? 0) >= 5);
    const known = id => id === 'koin' || listed.has(id) || (this.cfg.loops.allowTokens || []).includes(id);
    const adj = new Map();
    for (const p of pools) for (const [x, y, rate] of [[p.t0, p.t1, p.r1 / p.r0], [p.t1, p.t0, p.r0 / p.r1]]) { if (!adj.has(x)) adj.set(x, []); adj.get(x).push({ p, from: x, to: y, rate }); }
    const paths = [];
    const walk = (at, path, seen, rate) => {
      if (path.length >= 3) return;
      for (const e of adj.get(at) || []) {
        if (seen.has(e.to)) continue;
        const r = rate * e.rate * (1 - (e.p.feeBps ?? 25) / 10000);
        if (e.to === 'koin') { paths.push({ edges: [...path, e], r }); continue; }
        if (!(this.unlistedAllowed() || known(e.to))) continue; // middle tokens: listed only unless the Bot Guard is on
        walk(e.to, [...path, e], new Set([...seen, e.to]), r);
      }
    };
    walk(token, [], new Set([token]), 1);
    if (!paths.length) return null;
    paths.sort((x, y) => y.r - x.r);
    let best = null;
    for (const pth of paths.slice(0, 5)) {
      const hops = [];
      for (const e of pth.edges) {
        const r = await this.chain.reserves(e.p.id);
        const fwd = (await this.chain.token0(e.p.id)) === (e.from === 'koin' ? ADDR.KOIN : e.from === 'vhp' ? ADDR.VHP : e.from);
        hops.push({ rin: fwd ? r.a : r.b, rout: fwd ? r.b : r.a, fwd, pool: e.p.id, venue: e.p.venue, feeBps: e.p.feeBps ?? 25, from: e.from, to: e.to });
      }
      const plan = this.planSegments(hops, amt);
      if (plan && plan.amountOut > 0n && (!best || plan.amountOut > best.plan.amountOut)) best = { plan, hops };
    }
    return best;
  }
  // AB-089/093: the 5-minute fee round never overlaps itself: a round still busy (slow nodes) makes the next one skip,
  // so the same fee is never scanned, booked or sold by two rounds at once
  async feeRound() {
    if (this._feeRound) { this.logEvery('fee-round-busy', 3600e3, 'fee check: the previous round is still running; this one is skipped'); return; }
    this._feeRound = true;
    try {
      if (await this.isPaused()) return;
      // KoinDX's pool list down (an outage, not a bot fault): the fee checks wait, said once an hour in plain words
      const down = e => /api\.koindx\.com/.test(String(e && e.message));
      try { await this.feeCheck(usdOfWith(await this.prices())); } catch (e) { if (down(e)) this.logEvery('fee-wait', 3600e3, `fee check waits: KoinDX's price list can't be read just now (${e.message}); tried again every 5 minutes`); else this.log('fee check failed: ' + e.message); }
      try { await this.aggCheck(); } catch (e) { if (down(e)) this.logEvery('agg-wait', 3600e3, `aggregator fee check waits: KoinDX's pool list can't be read just now (${e.message}); tried again every 5 minutes`); else this.log('aggregator fee check failed: ' + e.message); }
      try { await this.reinvestCheck(); } catch (e) { this.log('reinvest check failed: ' + e.message); }
    } finally { this._feeRound = false; }
  }
  async aggCheck() {
    const c = this.cfg.aggFees || {};
    if (!this.live || c.enabled === false || !this.chain.accountHistory) return;
    if (this._aggBusy) return; // AB-089: one aggregator check at a time
    if (await this.isPaused()) return;
    if (Date.now() - (this.lastAgg || 0) < (c.checkEveryMin ?? 10) * 60e3) return;
    this.lastAgg = Date.now();
    this._aggRun = {}; // fresh token list and pair list for this check, read at most once each
    this._aggBusy = true;
    try { await this.aggScan(); await this.aggConvert(); } finally { this._aggRun = null; this._aggBusy = false; }
  }

  // KOIN the bot has EARNED AS FEES (KOIN owner fees claimed + KOIN website fees) and not yet put into the pools.
  // Only this KOIN is ever added as liquidity: the KOIN you deposit for the bot and loop profits are never used for
  // that (Carl 2026-12-18: "nothing but fees earned should be going back into the pools").
  earnedFile() { return path.join(this.dataDir, 'earned.json'); }
  get earned() {
    if (this._earned === undefined) {
      let j = null; try { j = JSON.parse(fs.readFileSync(this.earnedFile(), 'utf8')); } catch (e) {}
      let v = 0n; try { v = j ? BigInt(j.koin) : 0n; } catch (e) { v = 0n; }
      if (v < 0n) v = 0n;
      // an earned.json from before 2026-12-18 also counted loop profits: keep only the fee part (from the ledger)
      if (j && !j.feesOnly) { v = this.feeEarnedFromLedger(v); this.earned = v; }
      this._earned = v;
    }
    return this._earned;
  }
  set earned(v) { this._earned = v < 0n ? 0n : v; try { fs.writeFileSync(this.earnedFile(), JSON.stringify({ koin: this._earned.toString(), feesOnly: true, at: new Date().toISOString() })); } catch (e) {} }
  // KOIN fees booked in the ledger minus the KOIN every reinvest put into the pools, never more than the old total
  // (cap) and never below 0. An unreadable ledger gives 0: loop profit is never reinvested by mistake (fail closed).
  feeEarnedFromLedger(cap) {
    let rows = [];
    try { rows = fs.readFileSync(path.join(this.dataDir, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(r => r && r.mode === this.cfg.mode); } catch (e) { return 0n; }
    let fees = 0n, used = 0n;
    for (const r of rows) {
      try {
        if (r.kind === 'earned' && r.why !== 'loop') fees += fromK(Number(r.koin) || 0);
        else if (r.kind === 'compound') used += fromK(Number(r.tokenA === ADDR.KOIN ? r.a : r.tokenB === ADDR.KOIN ? r.b : 0) || 0);
      } catch (e) {}
    }
    const left = fees - used;
    return left <= 0n ? 0n : left < cap ? left : cap;
  }
  addEarned(v, why) { if (v > 0n) { this.earned = this.earned + v; this.record({ kind: 'earned', koin: toK(v), why, total: toK(this.earned) }); } }

  // Fee tokens (not KOIN) claimed from the pools and not yet reinvested, per token. Only these are ever put back
  // into the pools, never the rest of the bot's balance of that token.
  claimedFile() { return path.join(this.dataDir, 'claimed.json'); }
  get claimed() {
    if (!this._claimed) { try { this._claimed = JSON.parse(fs.readFileSync(this.claimedFile(), 'utf8')); } catch (e) { this._claimed = {}; } }
    return this._claimed;
  }
  claimedOf(token) { return BigInt(this.claimed[token] || 0); }
  setClaimed(token, v) { const c = this.claimed; if (v > 0n) c[token] = v.toString(); else delete c[token]; try { fs.writeFileSync(this.claimedFile(), JSON.stringify(c)); } catch (e) {} }
  // AB-050: claim one pool's owner fees holding back one token (v5 pools only). Returns { id, p (with the held
  // token's fees set to 0, so only what was paid is booked), paid, hold }, 'paused' (paused, or the mana kept for VHP
  // would be touched: the split stops), or null when nothing went through.
  async claimHolding(contract, p) {
    if (!this.chain.poolVersion || (await this.chain.poolVersion(contract)) < 5) return null;
    const held = hold => ({ ...p, feesA: hold === p.tokenA ? 0n : p.feesA, feesB: hold === p.tokenB ? 0n : p.feesB });
    for (const hold of [p.tokenA, p.tokenB]) {
      const paidFees = hold === p.tokenA ? p.feesB : p.feesA;
      if (!(paidFees > 0n)) continue; // nothing to claim on the other side
      // each try is one more transaction: stop when the mana kept back for VHP would be touched (as the split does)
      { const w = await this.wallet(); if (this.vhpManaReserve(w) > 0n && this.manaHeld(w, 'Fee claims')) return 'paused'; }
      try {
        const t = await this.sign([await this.chain.claimOp(contract, p.tokenA, p.tokenB, this.address, hold)], BIG_TX_MANA);
        // B-01: late = sent, not in a block yet (booked by feeCheck's late list once its receipt shows)
        return { id: t.id, paid: hold === p.tokenA ? p.tokenB : p.tokenA, hold, p: held(hold), ...(t && t.included === false ? { late: true } : {}) };
      } catch (e) {
        if (/^paused/.test(e.message)) return 'paused';
        if (e && e.maybeSent && e.txId && this.unsettled && this.unsettled.has(e.txId)) return { id: e.txId, paid: hold === p.tokenA ? p.tokenB : p.tokenA, hold, p: held(hold), late: true };
        this.log(`fee claim holding ${hold.slice(0, 6)} refused for pool ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)} (${String(e.message).slice(0, 120)})`);
      }
    }
    return null;
  }
  addClaimed(token, v) { if (v > 0n) this.setClaimed(token, this.claimedOf(token) + v); }

  // Puts the waiting fee tokens (claimed owner fees and website swap fees in your pools' tokens) into your pools
  // on its own schedule (fees.reinvestEveryMin, default 60), not only right after an owner-fee claim. One add is
  // sent only when it is worth at least fees.reinvestMinKoin (default 20 KOIN), so dust never costs mana.
  async reinvestCheck() {
    const f = this.cfg.fees || {}, op = this.cfg.ownPools || {};
    if (!this.live || f.enabled === false || f.compound === false || !op.contract) return null;
    if (await this.isPaused()) return null;
    const every = Number(f.reinvestEveryMin ?? 60);
    if (Date.now() - (this.lastReinvest || 0) < (Number.isFinite(every) && every >= 5 ? every : 60) * 60e3) return null;
    this.lastReinvest = Date.now();
    if (!Object.keys(this.claimed).length) return null;
    if (this.manaHeld(await this.wallet(), 'Fee reinvesting')) { this.lastReinvest = 0; return null; }
    const min = Number(f.reinvestMinKoin ?? REINVEST_MIN_KOIN);
    const pools = await this.chain.ownFees(op.contract, await this.ownPairs());
    return this.compound(op, pools, fromK(Number.isFinite(min) && min >= 0 ? min : REINVEST_MIN_KOIN));
  }

  // Reinvest the claimed fees as liquidity. The LP shares go to fees.liquidityWallet if set (a wallet of yours,
  // so you can remove them any time from the pools page), otherwise they stay with the bot.
  // Rules: never sell KOIN for this (KOIN is only ever sold into VHP above the burn rate), and only KOIN EARNED AS
  // FEES goes into the KOIN pools (never loop profits or deposits, Carl 2026-12-18), as much as is earned.
  // - vETH/vUSDT, vETH/vUSDC: both sides come from fees.
  // - KOIN pools: the fee token is matched with earned KOIN. Unmatched leftovers wait for the next claim.
  // minKoin: skip an add worth less than this (in KOIN, valued with your own KOIN pools; unvalued = skipped)
  // AB-070: is this pool's price now close to its own average price since the last reading (the pool's time-weighted
  // oracle, at least 5 minutes and at most a day back)? One swap that moves the price can't move that average much, so
  // the bot never adds liquidity at a price someone just pushed. No usable earlier reading (first run, too short, too
  // old, unreadable): this reading is kept for next time, and the answer is no (fail closed).
  async priceNearAverage(contract, p, maxPct = REINVEST_PRICE_BAND_PCT) {
    const key = contract + ':' + p.tokenA + '/' + p.tokenB;
    this.oracleSnaps = this.oracleSnaps || {};
    let now; try { now = await this.chain.poolOracle(contract, p.tokenA, p.tokenB); } catch (e) { return false; }
    if (!now || !(now.time > 0) || typeof now.cum !== 'bigint') return false;
    const prev = this.oracleSnaps[key];
    const dt = prev ? now.time - prev.time : 0;
    if (prev && dt > 0 && dt < 300) return false; // too short to mean anything: keep the older reading, try later
    this.oracleSnaps[key] = now;
    // the window may be as long as two reinvest intervals (at least a day), so a long fees.reinvestEveryMin still adds
    const maxDt = Math.max(86400, 2 * 60 * Number((this.cfg.fees || {}).reinvestEveryMin ?? 60) || 86400);
    if (!prev || dt <= 0 || dt > maxDt) return false;
    const avg = Number(((now.cum - prev.cum) & ((1n << 128n) - 1n)) / BigInt(dt)) / 2 ** 64; // token_a's price in token_b
    const spot = Number(p.reserveB) / Number(p.reserveA);
    const ok = avg > 0 && spot > 0 && Math.abs(spot / avg - 1) * 100 <= maxPct;
    if (!ok) this.logEvery('reinvest-skew:' + key, 3600e3, `reinvest skipped for ${symOf(p.tokenA)}/${symOf(p.tokenB)}: its price now is ${avg > 0 ? ((spot / avg - 1) * 100).toFixed(1) + '% off' : 'far from'} its average since the last check`);
    return ok;
  }

  async compound(op, pools, minKoin = 0n) {
    if (await this.isPaused()) return;
    // deposits are stopped while our pool contract is paused: the claimed fees wait (nothing is sent)
    if (await this.ownPaused()) return;
    // KOIN value of an amount of a token, from your own KOIN/token pool (null when there is none)
    const koinOf = (t, v) => {
      if (t === ADDR.KOIN) return v;
      const kp = pools.find(q => (q.tokenA === ADDR.KOIN && q.tokenB === t) || (q.tokenB === ADDR.KOIN && q.tokenA === t));
      if (!kp || kp.reserveA === 0n || kp.reserveB === 0n) return null;
      return kp.tokenA === ADDR.KOIN ? v * kp.reserveA / kp.reserveB : v * kp.reserveB / kp.reserveA;
    };
    const f = this.cfg.fees || {};
    const sharesTo = f.liquidityWallet || undefined;
    for (const p of pools) {
      if (p.totalShares === 0n || p.reserveA === 0n || p.reserveB === 0n) continue;
      if (!(await this.guardOffPoolOk(p))) continue; // AB-068: Guard off, a token that is not pinned or changed code
      if (!(await this.priceNearAverage(op.contract, p))) continue; // AB-070: never add at a price one swap just pushed
      const koinSide = p.tokenA === ADDR.KOIN ? 'a' : p.tokenB === ADDR.KOIN ? 'b' : null;
      let a, b;
      if (!koinSide) {
        const [balA, balB] = await Promise.all([this.chain.balance(p.tokenA, this.address), this.chain.balance(p.tokenB, this.address)]);
        const ha = balA < this.claimedOf(p.tokenA) ? balA : this.claimedOf(p.tokenA);
        const hb = balB < this.claimedOf(p.tokenB) ? balB : this.claimedOf(p.tokenB);
        a = ha; b = p.reserveA > 0n ? ha * p.reserveB / p.reserveA : 0n;
        if (b > hb) { b = hb; a = hb * p.reserveA / p.reserveB; }
      } else {
        const other = koinSide === 'a' ? p.tokenB : p.tokenA;
        const bal = await this.chain.balance(other, this.address);
        const held = bal < this.claimedOf(other) ? bal : this.claimedOf(other);
        const rK = koinSide === 'a' ? p.reserveA : p.reserveB, rX = koinSide === 'a' ? p.reserveB : p.reserveA;
        let x = held, k = x * rK / rX;
        const spendable = this.loopSpendable(await this.wallet());
        const capK = this.earned < spendable ? this.earned : spendable;
        if (k > capK) { k = capK; x = k * rX / rK; }
        if (k <= 0n || x <= 0n) continue;
        if (koinSide === 'a') { a = k; b = x; } else { a = x; b = k; }
      }
      if (!a || !b || a <= 0n || b <= 0n) continue;
      const pk = p.tokenA + '/' + p.tokenB;
      if (minKoin > 0n && (this._reinvestParked || {})[pk] > Date.now()) continue; // refused recently: wait
      if (minKoin > 0n) {
        const va = koinOf(p.tokenA, a), vb = koinOf(p.tokenB, b);
        if (va == null || vb == null || va + vb < minKoin) continue;
      }
      const sa = a * p.totalShares / p.reserveA, sb = b * p.totalShares / p.reserveB;
      const minShares = (sa < sb ? sa : sb) * 995n / 1000n;
      if (minShares <= 0n) continue;
      // AB-103: the deposit runs both tokens' code inside a transaction the bot signs: both must run their pinned code
      if (!(await this.codePinsOk([p.tokenA, p.tokenB], [op.contract]))) { this.logEvery('reinvest-pin:' + pk, 3600e3, `fee reinvest into ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)} waits: our pool contract or one of its tokens does not run its pinned code`); continue; }
      let tx;
      // only once the chain accepted it: lower what is left to reinvest (a refused deposit keeps it all). Also run for
      // a send that timed out and went into a block later (W9a), so the same KOIN is never reinvested twice
      const book = t => {
        for (const [tk, v] of [[p.tokenA, a], [p.tokenB, b]]) {
          if (tk === ADDR.KOIN) this.earned = this.earned - v;
          else this.setClaimed(tk, this.claimedOf(tk) - v);
        }
        this.record({ kind: 'compound', tokenA: p.tokenA, tokenB: p.tokenB, a: toK(a), b: toK(b), sharesTo, tx: t.id, ...(t.late ? { late: true } : {}) });
        this.log(`REINVESTED fees into ${p.tokenA.slice(0, 6)}/${p.tokenB.slice(0, 6)} (shares to ${(sharesTo || 'the bot').slice(0, 8)}…)`, { tx: t.id });
      };
      try {
        tx = await this.sign([
          await this.spendOp(p.tokenA, op.contract, op.contract, a),
          await this.spendOp(p.tokenB, op.contract, op.contract, b),
          await this.chain.addLiquidityOp(op.contract, this.address, p.tokenA, p.tokenB, a, b, minShares, sharesTo),
        ], BIG_TX_MANA, book);
      } catch (e) {
        // our pool contract was paused a moment ago: the fees wait for the unpause, nothing is parked
        if (POOL_PAUSED.test(String(e && e.message ? e.message : e))) { this.noteOwnPaused(true); return; }
        // on the schedule, a refused add waits 6 hours before that pool is tried again (no hourly mana burn)
        if (minKoin > 0n) { this._reinvestParked = this._reinvestParked || {}; this._reinvestParked[pk] = Date.now() + 6 * 3600e3; }
        throw e;
      }
      book(tx);
    }
  }

  // "I'm alive" numbers for the 30-minute status: how many price checks finished since the last report and when the
  // last one finished, so the bot page can tell "quiet" from "not checking at all". The trade levels and the gaps the
  // bot sees are never in the status (Carl 2026-12-04: the status is public; don't give away the thresholds).
  // The window starts when the bot starts (run()) and again at each report, so a bot stuck inside one check still
  // reports its minutes with 0 checks.
  watchWin() { return this.watch || (this.watch = { since: Date.now(), scans: 0, lastScanAt: null, errors: 0 }); }
  noteScan() { const w = this.watchWin(); w.scans++; w.lastScanAt = Date.now(); }
  watchReport() {
    const w = this.watchWin(); this.watch = null; this.watchWin(); // each report covers the time since the previous one
    return {
      minutes: Math.round((Date.now() - w.since) / 60e3), scans: w.scans, errors: w.errors,
      lastScanAt: w.lastScanAt ? new Date(w.lastScanAt).toISOString() : null,
    };
  }

  // Every 30 min: publish a small status (balances, today's results, node health) for the dashboard,
  // and so the alert job can email you if the bot goes quiet.
  async heartbeat() {
    let w = null, head = null;
    try { w = await this.wallet(); } catch (e) {}
    try { head = await this.chain.head(); } catch (e) {}
    const status = {
      at: new Date().toISOString(), mode: this.cfg.mode, address: this.address, producer: this.cfg.producerAddress,
      paused: !!(this.cfg.paused || fs.existsSync(this.stopFile) || (this.remotePause && this.remotePause.paused)),
      koin: w ? toK(w.koin) : null, vhp: w ? toK(w.vhp) : null, mana: w ? toK(w.mana) : null,
      // never publish node addresses (a remote node URL could hold a key); just say what kind of node it is
      node: head ? { height: head.height, lagSec: Math.round((Date.now() - head.time) / 1000), kind: nodeKind(head.node) } : null,
      today: this.todayTotals(), periods: this.periodTotals(), totals: this.summary(),
      version: this.installedVersion(), watch: this.watchReport(),
      // AB-067: is the upgrade watch working, and can it email? (names and times only, never an error text)
      upgradeWatch: { emails: !!this.notifier.canEmail, lastGoodCheck: this.upgradeOkAt && (this.upgradeStatus || {}).okAt ? new Date(this.upgradeStatus.okAt).toISOString() : null,
        failing: ((this.upgradeStatus || {}).failing || []).slice(), watching: this.upgradeTargets().map(t => t.Name) },
    };
    this.lastStatus = status;
    try { fs.writeFileSync(path.join(this.dataDir, 'status.json'), JSON.stringify(status, null, 2)); } catch (e) {}
    await this.notifier.send('heartbeat', 'hb', 'heartbeat', JSON.stringify(status), 0, { quiet: true });
  }

  // Which code this bot runs: the commit update-bot.bat last installed (data/installed.json), so the dashboard can
  // answer "is the bot up to date?". Only the commit id and install time are published (both public anyway).
  // null when the bot was installed some other way (e.g. a ZIP before update-bot.bat existed).
  installedVersion() {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'installed.json'), 'utf8'));
      if (!v || typeof v.commit !== 'string' || !/^[0-9a-f]{40}$/.test(v.commit)) return null;
      const at = typeof v.at === 'string' && !isNaN(Date.parse(v.at)) ? new Date(v.at).toISOString() : null;
      return { commit: v.commit, at };
    } catch (e) { return null; }
  }

  // Results over the last 24 h, 7 days, 30 days and since the first trade, from the ledger (this mode only).
  // Loop profits are kept per start token: KOIN loops in KOIN, UP loops in UP (never added together).
  // 2027-01-02: the ledger grows with every loop (thousands a day with the small-loop minimum), and the heartbeat asked
  // for these totals twice every 30 min, each time reading and parsing the whole file. Now the file is read once and
  // then only the bytes added since; only vhp-buy and loop rows of this mode are kept, in short form, and rows older
  // than 31 days are folded into one total for "all". A file that got shorter (replaced or restored) is read again.
  periodTotals() {
    const lt = this.ledgerTotalsRows();
    const now = Date.now();
    const blank = () => ({ buys: 0, koinOnVhp: 0, vhpGot: 0, extraVhp: 0, loops: 0, loopProfitKoin: 0, other: {} });
    const one = days => {
      const since = days ? now - days * 864e5 : 0;
      const o = blank();
      if (!days && lt.old) Bot.addTotals(o, lt.old);
      for (const r of lt.rows) if (r.t >= since) Bot.addRow(o, r);
      return o;
    };
    return { d1: one(1), d7: one(7), d30: one(30), all: one(0), since: lt.first };
  }
  static addRow(o, r) {
    if (r.kind === 'vhp-buy') { o.buys++; o.koinOnVhp += r.koinIn; o.vhpGot += r.vhpOut; o.extraVhp += r.extraVhp; }
    else if (r.start === 'koin') { o.loops++; o.loopProfitKoin += r.profit; } // what it really made (bookedProfit)
    else { const x = o.other[r.start] = o.other[r.start] || { loops: 0, profit: 0 }; x.loops++; x.profit += r.profit; }
  }
  static addTotals(o, a) {
    for (const k of ['buys', 'koinOnVhp', 'vhpGot', 'extraVhp', 'loops', 'loopProfitKoin']) o[k] += a[k];
    for (const [t, x] of Object.entries(a.other)) { const y = o.other[t] = o.other[t] || { loops: 0, profit: 0 }; y.loops += x.loops; y.profit += x.profit; }
  }
  ledgerTotalsRows() {
    const file = path.join(this.dataDir, 'ledger.jsonl');
    const fresh = () => ({ size: 0, rest: Buffer.alloc(0), rows: [], old: null, first: null, ino: null });
    let c = this._ledgerTotals || (this._ledgerTotals = fresh());
    let st; try { st = fs.statSync(file); } catch (e) { this._ledgerTotals = fresh(); return this._ledgerTotals; }
    // the first bytes tell a replaced file (a restore keeps the same name and inode) from a longer one
    const head = () => { try { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(Math.min(256, st.size)); fs.readSync(fd, b, 0, b.length, 0); return b; } finally { fs.closeSync(fd); } } catch (e) { return null; } };
    if (st.size < c.size || (c.ino != null && st.ino !== c.ino) || (c.head && c.size > 0 && !(head() || Buffer.alloc(0)).subarray(0, c.head.length).equals(c.head))) c = this._ledgerTotals = fresh();
    c.ino = st.ino;
    if (st.size > c.size) {
      let buf;
      try {
        const fd = fs.openSync(file, 'r');
        try { buf = Buffer.alloc(st.size - c.size); const got = fs.readSync(fd, buf, 0, buf.length, c.size); buf = buf.subarray(0, got); } finally { fs.closeSync(fd); }
      } catch (e) { return c; }
      if (!c.size) c.head = Buffer.from(buf.subarray(0, 256));
      c.size += buf.length;
      const all = c.rest.length ? Buffer.concat([c.rest, buf]) : buf;
      const cut = all.lastIndexOf(10); // up to the last full line; a line still being written waits for the next read
      c.rest = Buffer.from(cut < 0 ? all : all.subarray(cut + 1));
      if (cut >= 0) {
        for (const line of all.subarray(0, cut).toString('utf8').split('\n')) {
          if (!line) continue;
          let r; try { r = JSON.parse(line); } catch (e) { continue; }
          if (!r || r.mode !== this.cfg.mode || (r.kind !== 'vhp-buy' && r.kind !== 'loop')) continue;
          if (c.first == null) c.first = r.t;
          const t = new Date(r.t).getTime();
          if (!(t >= 0)) continue; // no usable time: counted in no period (as before)
          if (r.kind === 'vhp-buy') c.rows.push({ t, kind: r.kind, koinIn: +r.koinIn || 0, vhpOut: +r.vhpOut || 0, extraVhp: +r.extraVhp || 0 });
          else { const start = Array.isArray(r.path) ? r.path[0] : 'koin'; c.rows.push({ t, kind: r.kind, start, profit: start === 'koin' ? loopProfitOf(r) : (+r.profit || 0) }); }
        }
      }
    }
    // rows past 31 days count only in "all": folded into one total (ledger rows are written in time order)
    const edge = Date.now() - 31 * 864e5;
    let k = 0; while (k < c.rows.length && c.rows[k].t < edge) k++;
    if (k) { const o = c.old || { buys: 0, koinOnVhp: 0, vhpGot: 0, extraVhp: 0, loops: 0, loopProfitKoin: 0, other: {} }; for (const r of c.rows.slice(0, k)) Bot.addRow(o, r); c.old = o; c.rows = c.rows.slice(k); }
    return c;
  }

  todayTotals() {
    const d = this.periodTotals().d1;
    return { buys: d.buys, koinOnVhp: d.koinOnVhp, extraVhp: d.extraVhp, vhpSent: d.vhpGot, loops: d.loops, loopProfit: d.loopProfitKoin };
  }

  async dailyCheck() {
    const d = this.cfg.daily || {};
    if (d.enabled === false) return;
    const day = this.notifier.dailyDue(d.hour ?? 8, d.tz || 'America/New_York');
    if (!day) return;
    let balances;
    try { const w = await this.wallet(); balances = { koin: toK(w.koin), vhp: toK(w.vhp) }; } catch (e) {}
    const body = dailyReport(path.join(this.dataDir, 'ledger.jsonl'), this.summary(), { mode: this.cfg.mode, balances });
    await this.notifier.send('summary', 'daily-' + day, `Bot daily summary ${day}`, body);
    if (day.endsWith('-01')) {
      const d = new Date(day + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1);
      const month = d.toISOString().slice(0, 7);
      const rep = monthlyReport(path.join(this.dataDir, 'ledger.jsonl'), path.join(this.dataDir, 'reports'), month);
      await this.notifier.send('summary', 'month-' + month, `Bot proof report ${month}`, rep.md);
    }
  }

  writeSummary() {
    try { fs.writeFileSync(path.join(this.dataDir, 'summary.json'), JSON.stringify(this.summary(), null, 2)); } catch (e) {}
    if (!this.live) this.savePaperState();
  }

  // Paper runs are chained (6-hour runs on GitHub). Carry the pretend balances and the moved pools over,
  // so a new run doesn't "buy" the same gap again that an earlier run already took.
  savePaperState() {
    const big = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'bigint' ? 'n' + v.toString() : v));
    try { fs.writeFileSync(path.join(this.dataDir, 'paper-state.json'), JSON.stringify(big({ paper: this.paper, shadow: [...this.shadow], stats: this.stats, at: new Date().toISOString() }))); } catch (e) {}
  }
  loadPaperState() {
    const file = path.join(this.dataDir, 'paper-state.json');
    if (!fs.existsSync(file)) return;
    try {
      const un = JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => typeof v === 'string' && /^n-?\d+$/.test(v) ? BigInt(v.slice(1)) : v);
      this.paper = un.paper; this.shadow = new Map(un.shadow); Object.assign(this.stats || (this.stats = {}), un.stats);
      this.carried = un.at;
    } catch (e) {}
  }
}

function readKey(cfg) {
  const f = path.resolve(__dirname, '..', cfg.keyFile || 'bot.key');
  if (process.env.BOT_WIF) return process.env.BOT_WIF;
  if (!fs.existsSync(f)) throw new Error(`Live mode needs the bot key in ${f} (run "npm run keygen").`);
  return fs.readFileSync(f, 'utf8');
}

// protobuf fields of an event's data (base64), and base58 for address bytes
const TRANSFER_EP = 0x27f576ca; // token.transfer
const AGG_FEES_PER_TX = 6;       // most fee transfers (different tokens) booked from one transaction
const AGG_MAX_TOKENS = 20;        // most different fee tokens waiting at once
const AGG_UNPRICED_DAYS = 7;    // a fee token with no price at all for this long stops being tracked
const REINVEST_MIN_KOIN = 20; // default fees.reinvestMinKoin: one liquidity add must be worth this much (mana)
const PEG_BAND_PCT = 10; // default loops.pegBandPct
const AGG_MIN_CONVERT_KOIN = 1; // default aggFees.minConvertKoin (Carl 2026-12-04; was 20). All ready piles go in one
                                // transaction, and mana is not spent: it recharges
const ADDR_UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'; // UP: a loop token; its fees are kept, never sold
// token arguments and events, read with the token ABI (koilib) and accepted only when they re-encode to the very
// same bytes. A hand-rolled reader once disagreed with the token's own reader (unknown fields, 65-bit numbers), so
// the bot booked amounts the token never moved.
// (addresses are read as raw bytes and shown in base58 by the bot itself, so the check never depends on koilib's
// address validation)
const U64 = { type: 'uint64', options: { jstype: 'JS_STRING' } };
const tokenSer = new Serializer({ nested: { afp: { nested: {
  transfer_arguments: { fields: { from: { type: 'bytes', id: 1 }, to: { type: 'bytes', id: 2 }, value: { ...U64, id: 3 }, memo: { type: 'string', id: 4 } } },
  transfer_event: { fields: { from: { type: 'bytes', id: 1 }, to: { type: 'bytes', id: 2 }, value: { ...U64, id: 3 }, memo: { type: 'string', id: 4 } } },
} } } }, { bytesConversion: false });
async function strictToken(b64, type) {
  try {
    const bytes = Buffer.from(String(b64 || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (!bytes.length) return null;
    const d = await tokenSer.deserialize(bytes, 'afp.' + type);
    if (d.memo === '') delete d.memo; // koilib writes empty fields out; the token never does
    if (!Buffer.from(await tokenSer.serialize(d, 'afp.' + type)).equals(bytes)) return null;
    if (!d.from || !d.to || !d.from.length || !d.to.length) return null;
    return { from: utils.encodeBase58(new Uint8Array(d.from)), to: utils.encodeBase58(new Uint8Array(d.to)), value: String(d.value || '0') };
  } catch (e) { return null; }
}
const nodeKind = u => { try { const h = new URL(u).hostname; return /^(localhost|127\.|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ? 'local node' : 'public node'; } catch (e) { return 'node'; } };
let priceCache = { at: 0, map: new Map() };
const PRICE_RETRY_MS = 60e3, PRICE_STALE_MS = 6 * 3600e3;
// USD price of each token (by address), cached 10 min. ownFn() gives our own pools (may fail: KoinDX's alone then).
async function priceBook(ownFn, fetchFn = fetchPairs, chainPools = null) {
  if (Date.now() - priceCache.at < 600e3) return priceCache.map;
  // 2026-12-30 (KoinDX's pool list gave 502 for hours): a failed read was tried again, with its retries, for every
  // loop priced in a pass (about 7 s each), so one pass took many minutes and Carl's bot looked frozen. Now:
  // - one read at a time; with a last good book (up to 6 hours old) it is used at once and the read runs behind it;
  // - a failed read is not tried again for a minute;
  // - KoinDX never read since the start: the book comes from the pools on chain the loops use (the same fair-price
  //   rules: KOIN's dollar price from the KOIN/stablecoin pools, each token from its KOIN pools). With no such pools
  //   the error comes back at once and callers treat the token as unpriced (no other-token loop; never a guess), except vUSDT/vUSDC, which count as $1 when they have no deep KOIN pool (chainBook).
  const now = Date.now();
  const lastGood = () => (priceCache.map.size && Date.now() - priceCache.at < PRICE_STALE_MS ? priceCache.map : null);
  const read = () => priceCache.pending || (priceCache.pending = (async () => {
    const slot = priceCache;
    try {
      const pairs = await fetchFn();
      let own = []; try { own = ownFn ? (await ownFn()) || [] : []; } catch (e) {}
      const map = bookFrom(pairs, own);
      priceCache = { at: Date.now(), map };
      return map;
    } catch (e) { slot.failAt = Date.now(); slot.err = e; throw e; }
    finally { slot.pending = null; }
  })());
  const fromChain = async () => {
    if (!Array.isArray(chainPools) || !chainPools.length) return null;
    let own = []; try { own = ownFn ? (await ownFn()) || [] : []; } catch (e) {}
    const map = chainBook(chainPools, own);
    if (!map) return null;
    priceCache = { at: Date.now(), map, chain: true };
    return map;
  };
  const m = lastGood();
  if (priceCache.failAt && now - priceCache.failAt < PRICE_RETRY_MS) { if (m) return m; const c = await fromChain(); if (c) return c; throw priceCache.err; }
  if (m) { read().catch(() => {}); return m; }
  try { return await read(); }
  catch (e) { const c = await fromChain(); if (c) return c; throw e; }
}
// prices from pools alone (KoinDX's own dollar figures unknown): KOIN's fair dollar price, then every token with a
// KOIN pool deep enough (src/fairprice.js). null when KOIN's dollar price can't be had
function chainBook(pools, own = []) {
  const all = [...(pools || []), ...fairOwn(pools, own)];
  const ku = Fair.koinUsd(all);
  if (!ku || !(ku.price > 0)) return null;
  const addr = id => (id === 'koin' ? ADDR.KOIN : id === 'vhp' ? ADDR.VHP : id);
  const map = new Map([[ADDR.KOIN, ku.price]]);
  for (const [t, r] of Fair.koinRates(all, ku.price)) if (r.koin * ku.price > 0) map.set(addr(t), r.koin * ku.price);
  // 2026-12-30: vUSDT and vUSDC count as $1 in the KOIN price itself (fairprice.js). One with no KOIN pool deep enough
  // ($100+) for a rate of its own (vUSDT, 12-30) is valued at that $1 too: with no price at all, every loop starting
  // from it needed a million times its minimum profit and the vUSDT -> vUSDC trade in our pool was never taken
  for (const t of [VUSDT, VUSDC]) if (!(map.get(t) > 0)) map.set(t, 1);
  return map;
}
// The price book from pools (no network). Tokens with a KOIN pool holding $100+ (KoinDX or ours) get the fair price
// from pool reserves (src/fairprice.js, same rules as the site's KOIN price); any other token keeps KoinDX's old
// figure (its deepest pair's reserveUSD / 2 / its reserve), rescaled so its KOIN rate stays what KoinDX says.
// If the fair KOIN price can't be had, the whole book is KoinDX's old figures (as before 2026-12-10).
function bookFrom(pairs, own = []) {
  const best = new Map();
  for (const p of pairs || []) {
    for (const [id, r] of [[p.t0, p.r0], [p.t1, p.r1]]) {
      if (!(r > 0) || !(p.usd > 0)) continue;
      const cur = best.get(id);
      if (!cur || p.usd > cur.usd) best.set(id, { usd: p.usd, price: p.usd / 2 / r });
    }
  }
  const addr = id => (id === 'koin' ? ADDR.KOIN : id === 'vhp' ? ADDR.VHP : id);
  const map = new Map([...best].map(([id, v]) => [addr(id), v.price]));
  try {
    const pools = [...(pairs || []), ...fairOwn(pairs, own)];
    const ku = Fair.koinUsd(pools);
    if (!ku || !(ku.price > 0)) return map;
    const oldK = map.get(ADDR.KOIN);
    if (!(oldK > 0)) return map; // no KoinDX KOIN figure to rescale the others by: keep KoinDX's figures, never mixed
    const scale = ku.price / oldK;
    for (const [k, v] of map) map.set(k, v * scale);
    map.set(ADDR.KOIN, ku.price);
    for (const [t, r] of Fair.koinRates(pools, ku.price)) map.set(addr(t), r.koin * ku.price);
    for (const [k, v] of map) if (!(v > 0)) map.delete(k);
  } catch (e) { /* keep KoinDX's figures */ }
  return map;
}
// Our pools' reserves are read as 8-decimal numbers (chain.ownPools). Only pools whose tokens surely have 8 decimals
// count for prices: the bot's built-in tokens, or tokens KoinDX lists with 8 decimals. Others are left out.
const EIGHT_DEC = new Set(['koin', 'vhp', ADDR.KOIN, ADDR.VHP, VETH, VUSDT, VUSDC, '17t977jJZ7DYKPQsjqtStbpvmde1DditXW']);
function fairOwn(pairs, own) {
  const dec = new Map();
  // only decimals KoinDX really gave (k0/k1); a missing figure is not taken as 8
  for (const p of pairs || []) { if (p && p.t0) dec.set(p.t0, +p.k0); if (p && p.t1) dec.set(p.t1, +p.k1); }
  const eight = t => EIGHT_DEC.has(t) || dec.get(t) === 8;
  return (own || []).filter(p => p && eight(p.t0) && eight(p.t1));
}
const resetPriceCache = () => { priceCache = { at: 0, map: new Map() }; }; // tests
const resetListedCache = () => { listedCache = { at: 0, set: new Set(['koin', 'vhp']) }; }; // tests
const usdOfWith = book => (tokenAddr, raw) => (book.get(tokenAddr) || 0) * Number(raw) / 1e8;

const GET_JSON_MS = 20e3;
async function getJson(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      // a deadline: a server that takes the connection and never answers must not hold the bot (2026-12-30)
      const r = await fetch(url, { signal: AbortSignal.timeout(GET_JSON_MS) });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return await r.json();
    } catch (e) { last = String(e && e.message).includes(url) ? e : new Error(`${e && e.message ? e.message : e} ${url}`); await new Promise(res => setTimeout(res, 500 * 3 ** i)); }
  }
  throw last;
}
async function fetchPairs() {
  const out = [];
  for (let page = 1; page < 30; page++) { // (was 11 pages: pools past 1,100 were never seen)
    const j = await getJson(`https://api.koindx.com/v2/pairs?pageSize=100&page=${page}`);
    if (!j.result || !j.result.length) break;
    for (const p of j.result) { learnSym(p.token0 && p.token0.id, p.token0 && p.token0.symbol); learnSym(p.token1 && p.token1.id, p.token1 && p.token1.symbol); }
    out.push(...j.result.map(p => ({ id: p.id, t0: p.token0.id, t1: p.token1.id, d0: +p.token0.decimals || 8, d1: +p.token1.decimals || 8, k0: +p.token0.decimals, k1: +p.token1.decimals, r0: +p.reserve0, r1: +p.reserve1, usd: +p.reserveUSD || 0 })));
    if (j.result.length < 100) break;
  }
  return out;
}
let listedCache = { at: 0, set: new Set(['koin', 'vhp']) };
const LISTED_URLS = ['https://tokens.koindx.com/mainnet.json', 'https://raw.githubusercontent.com/koindx/token-list/main/src/tokens/mainnet.json'];
async function fetchListed() {
  if (Date.now() - listedCache.at < 3600e3) return listedCache.set;
  // KoinDX's token list; when its own server is down, the same list from KoinDX's public GitHub repository (2026-12-30:
  // its servers gave 502 for hours). A list with no tokens is not taken.
  for (const url of LISTED_URLS) {
    try {
      const toks = (await getJson(url)).tokens;
      if (!Array.isArray(toks) || !toks.some(t => t && typeof t.address === 'string' && t.address !== 'koin' && t.address !== 'vhp')) continue;
      listedCache = { at: Date.now(), set: new Set(toks.filter(t => t && typeof t.address === 'string').map(t => { learnSym(t.address, t.symbol); return t.address; })) };
      break;
    } catch (e) {}
  }
  return listedCache.set;
}

// AB-084: one target's upgrade check gives up after 5 minutes; a run still busy after 30 minutes (more than every
// target's deadline together) is forgotten
Bot.UPGRADE_TARGET_MS = 5 * 60e3;
Bot.UPGRADE_STUCK_MS = 30 * 60e3;
module.exports = { KNOWN_CODE, LAUNCH, Bot, priceBook, bookFrom, resetPriceCache, resetListedCache, fetchListed, usdOfWith, symOf, learnSym, amt, consoleLine, useColor };
