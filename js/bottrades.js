// The bot's own recent trades, read straight from the chain (the bot's account history), so you can SEE what it did:
// on the bot page as a list, and on the pools page chart as markers. Read-only; nothing here signs or sends.
// Runs in the browser (window.BotTrades) and in Node (globalThis.BotTrades, for tests).
(function (g) {
  const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ'; // the A Few Pools bot (also the aggregator fee wallet)
  const SYM = {
    '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': 'KOIN', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq': 'VHP',
    '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC',
    '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP',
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

  // block time (unix seconds) for each item's transaction id, two batched lookups per 50 ids; sets item.t
  async function stamp(call, items) {
    const ids = [...new Set(items.map(r => r.id).filter(Boolean))], blockOf = {};
    for (let i = 0; i < ids.length; i += 50) {
      const r = await call('transaction_store.get_transactions_by_id', { transaction_ids: ids.slice(i, i + 50) });
      (r && r.transactions || []).forEach((t, k) => { blockOf[(t.transaction && t.transaction.id) || ids[i + k]] = (t.containing_blocks || [])[0]; });
    }
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))], tsOf = {};
    for (let i = 0; i < bids.length; i += 50) {
      const r = await call('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
      for (const b of (r && r.block_items) || []) tsOf[b.block_id] = Math.floor(Number((b.block && b.block.header && b.block.header.timestamp) || 0) / 1000);
    }
    for (const r of items) r.t = r.t || tsOf[blockOf[r.id]] || 0;
    return items;
  }

  // the bot's last `limit` history entries -> its recent trades with times. call(method, params) -> JSON-RPC result.
  async function recent(call, b58, limit = 200) {
    const r = await call('account_history.get_account_history', { address: BOT, limit, ascending: false, irreversible: false });
    return stamp(call, fromHistory((r && r.values) || [], b58));
  }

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

  g.BotTrades = { BOT, SYM, sym, fromHistory, describe, kind, stamp, recent, perCandle, markers, legendText };
})(typeof window !== 'undefined' ? window : globalThis);
