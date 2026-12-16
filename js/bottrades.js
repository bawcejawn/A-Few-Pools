// The bot's own recent trades, read straight from the chain (the bot's account history), so you can SEE what it did:
// on the bot page as a list, and on the pools page chart as markers. Read-only; nothing here signs or sends.
// Runs in the browser (window.BotTrades) and in Node (globalThis.BotTrades, for tests).
(function (g) {
  const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'; // the A Few Pools bot (also the aggregator fee wallet)
  const SYM = {
    '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': 'KOIN', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP',
    '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
    '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP', '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ': 'RLE', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': 'KOINDX',
    '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG': 'DRUGS', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca': 'MK', // bot loop start tokens (2026-12-15)
  };
  const sym = id => SYM[id] || (String(id).slice(0, 6) + '…');

  function bytes(s) {
    const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    if (typeof atob === 'function') return Uint8Array.from(atob(t), c => c.charCodeAt(0));
    return Uint8Array.from(Buffer.from(t, 'base64'));
  }
  function pb(buf) {
    const o = {}; let i = 0;
    const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
    while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break; }
    return o;
  }

  // vals: account_history entries of the bot (any order). b58(bytes) -> address. Returns the bot's swap transactions,
  // newest first: { id, seq, pools: [pool ids it swapped in], pairs: [[tokenIn, tokenOut]] (our pools only),
  // net: { token: BigInt raw change for the bot } }. Transactions with no swap (refills, VHP sends) are left out.
  function fromHistory(vals, b58, bot = BOT) {
    const out = [];
    for (const v of vals || []) {
      const t = v && v.trx; if (!t || !t.receipt) continue;
      const evs = t.receipt.events || [];
      const pools = [], pairs = [], net = {};
      for (const e of evs) {
        if (e.name === 'core.swap_event' || e.name === 'pool.swap_event') {
          if (!pools.includes(e.source)) pools.push(e.source);
          if (e.name === 'pool.swap_event') { try { const d = pb(bytes(e.data)); pairs.push([b58(d[2]), b58(d[3])]); } catch (x) {} }
        } else if (e.name === 'token.transfer_event') {
          let d; try { d = pb(bytes(e.data)); } catch (x) { continue; }
          const from = d[1] ? b58(d[1]) : '', to = d[2] ? b58(d[2]) : '', val = BigInt(d[3] || 0n);
          if (from === bot) net[e.source] = (net[e.source] || 0n) - val;
          if (to === bot) net[e.source] = (net[e.source] || 0n) + val;
        }
      }
      if (!pools.length) continue;
      for (const k of Object.keys(net)) if (net[k] === 0n) delete net[k];
      out.push({ id: t.transaction && t.transaction.id, seq: +v.seq_num, pools, pairs, net });
    }
    return out.sort((x, y) => y.seq - x.seq);
  }

  // "+1.1422 KOIN" / "-42.8754 KOIN, +0.2757 vUSDC": the bot's net change in one trade (all these tokens use 8 decimals)
  function describe(net) {
    const parts = Object.entries(net || {}).map(([tok, raw]) => {
      const n = Number(raw) / 1e8, a = Math.abs(n);
      return `${n >= 0 ? '+' : '-'}${a.toLocaleString('en-US', { maximumFractionDigits: a < 1 ? 6 : 4 })} ${sym(tok)}`;
    });
    return parts.length ? parts.join(', ') : 'no change';
  }
  // a loop ends with at least as much of everything it started with; anything else is a buy/sell
  // (vUSDT and vUSDC count as one coin here, 1:1, the way the bot's loops treat them)
  const STABLE = ['12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'];
  const kind = net => {
    const m = {};
    for (const [k, x] of Object.entries(net || {})) { const key = STABLE.includes(k) ? 'usd' : k; m[key] = (m[key] || 0n) + x; }
    const v = Object.values(m);
    if (!v.length) return 'Trade';
    if (v.every(x => x >= 0n)) return 'Loop';
    if (net['12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq'] > 0n) return 'VHP buy';
    return 'Trade';
  };

  // Easy-to-read trade times (Carl 2026-12-05: "make the time and date a lot easier to read"). Days are the
  // reader's own calendar days, never UTC days, so a trade at 12:29 AM is listed under the right day (UTC would put
  // an evening trade in the US under the next day). opt: { now (ms), lang ('en' | 'es'), timeZone (tests only) }.
  // Returns { key: '2026-12-05', rel: 'Today' | 'Yesterday' | '', day: 'Sat, Dec 5', time: '12:29 AM' }.
  function when(t, opt = {}) {
    const tz = opt.timeZone, loc = opt.lang === 'es' ? 'es' : 'en-US';
    const d = new Date(t * 1000), now = new Date(opt.now != null ? opt.now : Date.now());
    const ymd = x => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(x);
    const key = ymd(d), today = ymd(now);
    const [y, m, dd] = today.split('-').map(Number);
    const yest = new Date(Date.UTC(y, m - 1, dd - 1)).toISOString().slice(0, 10);
    const sameYear = key.slice(0, 4) === today.slice(0, 4);
    const day = new Intl.DateTimeFormat(loc, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(d);
    const time = new Intl.DateTimeFormat(loc, { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d);
    return { key, rel: key === today ? 'Today' : key === yest ? 'Yesterday' : '', day, time };
  }
  // the tag shown next to each trade: a green "Loop", a purple "VHP buy", a plain grey "Other trade"
  const tag = k => (k === 'Loop' ? { cls: 'loop', text: 'Loop' } : k === 'VHP buy' ? { cls: 'vhp', text: 'VHP buy' } : { cls: 'other', text: 'Other trade' });

  // block time (unix seconds) for each item's transaction id, two batched lookups per 50 ids; sets item.t.
  // Items that already have a time are skipped, and the batches run side by side (not one after another).
  async function stamp(call, items) {
    const ids = [...new Set(items.filter(r => !r.t).map(r => r.id).filter(Boolean))], blockOf = {};
    const chunks = a => { const o = []; for (let i = 0; i < a.length; i += 50) o.push(a.slice(i, i + 50)); return o; };
    await Promise.all(chunks(ids).map(async part => {
      const r = await call('transaction_store.get_transactions_by_id', { transaction_ids: part });
      (r && r.transactions || []).forEach((t, k) => { blockOf[(t.transaction && t.transaction.id) || part[k]] = (t.containing_blocks || [])[0]; });
    }));
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))], tsOf = {};
    await Promise.all(chunks(bids).map(async part => {
      const r = await call('block_store.get_blocks_by_id', { block_ids: part, return_block: true, return_receipt: false });
      for (const b of (r && r.block_items) || []) tsOf[b.block_id] = Math.floor(Number((b.block && b.block.header && b.block.header.timestamp) || 0) / 1000);
    }));
    for (const r of items) r.t = r.t || tsOf[blockOf[r.id]] || 0;
    return items;
  }

  // Speed (2026-12-03): one history page of the bot is about 1.8 MB (each loop has dozens of events), and the chart
  // and the bot page asked for it again every minute. Now the trades already read are kept (in this page and in
  // this browser), and later reads ask only for the newest few history entries: usually a few KB.
  const STORE = 'afp-bot-trades-v1', KEEP = 300;
  // a catch-up read re-reads the last OVERLAP entries already seen (recent blocks can still be rolled back, so those
  // are replaced by what the node says now) and takes at most CATCH entries; a full page means a bigger gap
  const OVERLAP = 5, CATCH = 30;
  let MEM = null, BUSY = null;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{20,40}$/;
  const storage = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };
  // a saved copy is only data from this browser, but check its shape anyway: an odd item is dropped, an odd file ignored
  function restore() {
    try {
      const st = storage(), j = st && JSON.parse(st.getItem(STORE) || 'null');
      if (!j || j.bot !== BOT || !Number.isSafeInteger(j.seq) || !Array.isArray(j.items)) return null;
      const items = j.items.flatMap(x => {
        try {
          if (!x || typeof x.id !== 'string' || !x.id || !Number.isSafeInteger(x.seq) || !Number.isSafeInteger(x.t)) return [];
          if (!Array.isArray(x.pools) || !x.pools.every(a => ADDR.test(a))) return [];
          if (!Array.isArray(x.pairs) || !x.pairs.every(p => Array.isArray(p) && p.length === 2 && p.every(a => ADDR.test(a)))) return [];
          const net = {};
          for (const [k, v] of Object.entries(x.net || {})) { if (!ADDR.test(k) || !/^-?\d{1,40}$/.test(v)) return []; net[k] = BigInt(v); }
          return [{ id: x.id, seq: x.seq, t: x.t, pools: x.pools, pairs: x.pairs, net }];
        } catch (e) { return []; }
      });
      return { seq: j.seq, items };
    } catch (e) { return null; }
  }
  function save(c) {
    try {
      const st = storage(); if (!st) return;
      const items = c.items.filter(x => typeof x.id === 'string' && x.id && x.pools.every(a => typeof a === 'string'));
      st.setItem(STORE, JSON.stringify({ bot: BOT, seq: c.seq, items: items.map(({ tries, ...x }) => ({ ...x, net: Object.fromEntries(Object.entries(x.net).map(([k, v]) => [k, String(v)])) })) }));
    } catch (e) {}
  }
  const page = (call, q) => call('account_history.get_account_history', { address: BOT, irreversible: false, ...q }).then(r => (r && r.values) || []);
  // a trade whose time can't be found (a rolled-back block) is looked up again 3 times at most, not every minute forever
  const untimed = items => items.filter(x => !x.t && (x.tries = (x.tries || 0) + 1) <= 3);
  const seqOf = v => (Number.isSafeInteger(+v.seq_num) ? +v.seq_num : -1);
  async function update(call, b58, limit) {
    const c = MEM || restore();
    let vals = null, from = 0;
    if (c) {
      // the newest few entries only (oldest first). A full page means the gap is bigger than that, and a node
      // that refuses the read is no reason to stop: both start over from the newest `limit` entries.
      from = Math.max(0, c.seq - OVERLAP + 1);
      try { vals = await page(call, { seq_num: String(from), limit: CATCH, ascending: true }); } catch (e) { vals = null; }
      if (vals && vals.length >= CATCH) vals = null;
      // nothing at all, not even the entries already seen: a node that is behind, not a rollback. Keep what we have.
      if (vals && !vals.length) { await stamp(call, untimed(c.items)); MEM = c; return MEM; }
    }
    const fresh = !vals;
    if (fresh) vals = await page(call, { limit, ascending: false });
    let seq = fresh ? -1 : from - 1;
    for (const v of vals) seq = Math.max(seq, seqOf(v));
    const got = fromHistory(vals, b58);
    // entries from `from` on come from this read (a rolled-back one is gone); older ones are kept as they were
    const keep = fresh ? [] : c.items.filter(x => x.seq < from && !got.some(y => y.id === x.id));
    const items = [...got, ...keep].sort((x, y) => y.seq - x.seq).slice(0, KEEP);
    // times: kept items already have theirs; a re-read one takes it back from the kept copy (no new lookup)
    if (!fresh) for (const x of got) { const old = c.items.find(y => y.id === x.id); if (old) { x.t = old.t; x.tries = old.tries; } }
    await stamp(call, untimed(items));
    MEM = { seq, items };
    save(MEM);
    return MEM;
  }

  // the bot's recent trades with times, newest first (at most `limit` history entries are read per call).
  // call(method, params) -> JSON-RPC result. Two callers at once share one read (the first caller's limit; both
  // callers use 200 and never run on the same page).
  async function recent(call, b58, limit = 200) {
    if (!BUSY) BUSY = update(call, b58, limit).finally(() => { BUSY = null; });
    return (await BUSY).items.slice();
  }
  // tests only: drop the kept trades
  const forget = () => { MEM = null; BUSY = null; };

  // Chart markers: one per candle (tf seconds) that holds a bot trade in this pool. where = { pool } for a KoinDX pair,
  // or { pool: our contract, pair: [tokenA, tokenB] } for one of our pools (they all share one contract).
  // The bot's trades in this pool grouped per candle: [{ time, n, net }] (net = the bot's summed change in that candle)
  function perCandle(list, where, tf, first, last) {
    const per = new Map();
    for (const x of list || []) {
      if (!x.t || x.t < first || x.t >= last + tf) continue;
      if (!x.pools.includes(where.pool)) continue;
      if (where.pair && !x.pairs.some(([a, b]) => (a === where.pair[0] && b === where.pair[1]) || (a === where.pair[1] && b === where.pair[0]))) continue;
      const time = Math.floor(x.t / tf) * tf;
      const c = per.get(time) || { time, n: 0, net: {} };
      c.n++;
      for (const [k, v] of Object.entries(x.net || {})) { c.net[k] = (c.net[k] || 0n) + v; if (c.net[k] === 0n) delete c.net[k]; }
      per.set(time, c);
    }
    return [...per.values()].sort((a, b) => a.time - b.time);
  }
  // Chart marks: one small dot under each candle that holds bot trades. No text on the chart (labels piled up and
  // overlapped); the count and what the bot made show in the legend when you hover that candle.
  const markers = (list, where, tf, first, last) =>
    perCandle(list, where, tf, first, last).map(c => ({ time: c.time, position: 'belowBar', color: 'rgba(155,135,255,.9)', shape: 'circle', size: 0.5 }));
  // legend text for one candle: "Bot: 3 trades (+1.14 KOIN, +0.28 vUSDC)"
  const legendText = c => c ? `Bot: ${c.n} trade${c.n === 1 ? '' : 's'}${Object.keys(c.net).length ? ` (${describe(c.net)})` : ''}` : '';

  g.BotTrades = { BOT, SYM, sym, fromHistory, describe, kind, when, tag, stamp, recent, forget, STORE, perCandle, markers, legendText };
})(typeof window !== 'undefined' ? window : globalThis);
