// W4 + W6 (Carl's loop-bot spec, 2026-12-15): every loop gap the bot sees is followed until it closes, and the bot
// learns WHO closed it from the blocks it already reads (W3 pool moves: each KoinDX pool move comes with the mana
// payer of its transaction). So the window can say "lost: taken by the other loop bot" or "ours", and why a lost one
// was not ours (we sent it but theirs landed first, not enough KOIN, or other loops went first).
// It also watches the other loop bot's payer address: when the market moves but it has not traded for hours, it is
// probably offline (more gaps for us). Read-only: nothing here signs, sends or changes a trade.
'use strict';

const MAX_GAPS = 2000; // a burst can open hundreds of tiny loops at once: the oldest are dropped past this

class GapBook {
  // self: the bot's address (its own transactions are paid by it). watch: payer addresses of other loop bots.
  constructor({ self, watch = [], now = () => Date.now() } = {}) {
    this.self = self;
    this.watch = new Set((Array.isArray(watch) ? watch : []).filter(a => typeof a === 'string' && a.length > 20));
    this.now = now;
    this.gaps = new Map(); // loop key -> { value, path, pools, opened, why, sent }
    this.lastMover = new Map(); // pool -> { payer, height, tx }
    this.otherSeenAt = 0; // last time a watched payer moved a pool
    this.readingSince = null; // first time the blocks were read (the other bot's quiet time counts from here)
    // ours: loops the bot itself landed. lost: other bots' transactions that closed gaps we saw (one per transaction,
    // valued at the biggest gap it closed: one trade closes many overlapping loops through the same pools, and they
    // are one chance, not many). Overlapping loops our own trade closed are not counted at all.
    this.stats = { seen: 0, ours: 0, lost: 0, faded: 0, lostKoin: 0 };
  }

  // movers: [{ pool, payer, height, tx }] from the blocks just read (chain.poolMoves(...).movers); gains: the same
  // read's tx id -> { address: { token: raw } } (chain.poolMoves(...).gains)
  noteMovers(movers, at = this.now(), gains = null) {
    if (this.readingSince == null) this.readingSince = at;
    for (const m of movers || []) {
      if (!m || typeof m.pool !== 'string' || typeof m.payer !== 'string') continue;
      const old = this.lastMover.get(m.pool);
      if (!old || !(old.height > m.height)) this.lastMover.set(m.pool, { payer: this.trader(m, gains), height: m.height, tx: m.tx });
      // (seen online: any transaction a watched address paid for, as before, so a loop of theirs that netted nothing
      // still counts and the "quiet for hours" note can't fire while they trade)
      if (this.watch.has(m.payer)) this.otherSeenAt = at;
    }
  }

  // 2026-12-31: a watched address can be a mana sponsor that also pays for other people's swaps (162GhJ… paid for a
  // 25,000 KOIN sale by another wallet). A loop bot's landed trade always nets a gain to its own address, so the
  // trade counts as a watched bot's only when a watched address gained in it (that address is named); a watched
  // payer with no watched gainer paid for someone else's trade: 'via:' + payer, which is not the other bot.
  trader(m, gains) {
    if (!this.watch.has(m.payer) || !(gains instanceof Map) || !m.tx) return m.payer;
    const g = gains.get(m.tx);
    const bot = g ? Object.keys(g).find(a => this.watch.has(a)) : null;
    return bot || 'via:' + m.payer;
  }

  // what each pool-moving transaction really netted (chain.poolMoves(...).gains: tx id -> { address: { token: raw } }),
  // so a lost gap is told at what the other bot got, not at what the bot had priced it at. The newest 500 are kept.
  noteGains(gains) {
    this.txGains = this.txGains || new Map();
    for (const [tx, g] of gains || []) { if (typeof tx === 'string' && g && typeof g === 'object') this.txGains.set(tx, g); }
    while (this.txGains.size > 500) this.txGains.delete(this.txGains.keys().next().value);
  }
  // the gains of a transaction for every address but the bot's own ([{ token, raw }]); null when not known
  gainsOf(tx) {
    const g = tx && this.txGains && this.txGains.get(tx);
    if (!g) return null;
    const out = [];
    for (const [a, m] of Object.entries(g)) if (a !== this.self) for (const [token, raw] of Object.entries(m)) out.push({ token, raw });
    return out;
  }

  // the loops the bot sent (key -> 'landed' | 'refused'), so a lost gap can say whether we tried
  markSent(keys, outcome) {
    for (const k of keys) { const g = this.gaps.get(k); if (g) g.sent = outcome; }
  }

  // One pricing pass at `height`. seen: Map loop key -> { value (KOIN value, a number), path, pools, why }
  // (why: 'koin' when the bot lacked the KOIN for it). Returns the gaps that closed since the last pass, each with
  // who closed it: { ...gap, closer, ours, lost }.
  update(height, seen) {
    for (const [k, s] of seen) {
      const g = this.gaps.get(k);
      if (g) { if (s.value > g.value) g.value = s.value; g.why = s.why || null; continue; }
      this.gaps.set(k, { key: k, value: s.value, path: s.path, pools: s.pools, opened: height, why: s.why || null, sent: null });
      this.stats.seen++;
      if (this.gaps.size > MAX_GAPS) this.gaps.delete(this.gaps.keys().next().value);
    }
    const closed = [];
    for (const [k, g] of this.gaps) {
      if (seen.has(k)) continue;
      this.gaps.delete(k);
      // the latest transaction that moved one of its pools AFTER the block it opened in closed it (a move in that
      // block is the trade that opened it)
      let mover = null;
      for (const p of g.pools) { const m = this.lastMover.get(p); if (m && m.height > g.opened && (!mover || m.height > mover.height)) mover = m; }
      const ours = g.sent === 'landed' || (!!mover && mover.payer === this.self);
      const lost = !ours && !!mover;
      if (g.sent === 'landed') this.stats.ours++;
      else if (!ours && !lost) this.stats.faded++; // no move seen (e.g. read between two scans): not counted either way
      closed.push({ ...g, closer: mover, ours, lost, blocks: mover ? Math.max(0, mover.height - g.opened) : null });
    }
    // lost gaps: one per closing transaction (its biggest gap carries txBest)
    const byTx = new Map();
    for (const g of closed) {
      if (!g.lost) continue;
      const t = g.closer.tx || g.closer.payer + '@' + g.closer.height, b = byTx.get(t);
      if (!b || g.value > b.value) byTx.set(t, g);
    }
    for (const g of byTx.values()) { g.txBest = true; this.stats.lost++; this.stats.lostKoin += g.value; }
    return closed;
  }

  // why a lost gap was not ours, in plain words (for the window)
  static whyLost(g) {
    if (g.sent === 'refused') return 'we sent it, but the chain refused it (often another transaction got there first)';
    if (g.sent === 'landed') return 'ours';
    if (g.why === 'koin') return 'the bot did not have the KOIN for it';
    if (g.why === 'held') return 'its KOIN was held back for a VHP buy';
    return 'it was not sent in time (better loops went first, or it closed within a block)';
  }

  // the other loop bot has not traded for `hours` while the market moved (lastMoveAt) and the blocks were read the
  // whole time: probably offline. null when not known or not quiet.
  otherQuiet(hours, lastMoveAt, at = this.now()) {
    if (!this.watch.size || this.readingSince == null || !(hours > 0)) return null;
    const ms = hours * 3600e3;
    if (at - this.readingSince < ms) return null;
    if (!lastMoveAt || at - lastMoveAt > 30 * 60e3) return null; // a quiet market: nobody trades, not a sign
    const since = this.otherSeenAt || this.readingSince;
    return at - since >= ms ? { since, seen: !!this.otherSeenAt } : null;
  }
}

module.exports = { GapBook, MAX_GAPS };
