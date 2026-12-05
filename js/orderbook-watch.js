// Trade Koinos order-book watch (read only). Trade Koinos is an on-chain order book (contract BOOK below) where people
// leave limit orders. We do not route swaps through it yet (Carl 2026-12-05: "worth a better look and monitoring").
// This file answers one question: does any market there hold resting orders at a fair price (near the pool price)
// and of a real size, so that routing through it would give our users a better price?
// Fair = within FAIR_PCT of the reference price (KOIN from js/koinprice.js, vUSDT/vUSDC $1, vETH via the vETH pools,
// other tokens from their deepest KoinDX pool with KOIN). Real size = at least MIN_USD left on the order.
// Prices on the book: quote_raw = base_raw * price / 1e8 (checked against the KOIN/vUSDT trade on chain, 2026-12-05).
// That was only seen with 8-decimal tokens, so markets whose tokens are not both 8 decimals are skipped, never guessed.
// KOIN, vUSDT, vUSDC and vETH answered decimals() = 8 on chain on 2026-12-05; other tokens take KoinDX's decimals and
// are skipped when KoinDX gives none.
// Order sizes (remaining) are in base units: the contract's trades report quantity in base and the quote amount apart
// (seen on chain). No resting bid existed on 2026-12-05, so bid sizes follow the same field and are not yet seen live.
// get_orderbook returns each side best priced first (the contract ABI's own description); we sort again anyway.
// Never signs or sends anything. Runs in the browser (window.OrderbookWatch) and in Node (globalThis.OrderbookWatch).
(function (g) {
  const BOOK = '1Bke72aGbpq4brDY3m1UQxRCGBB9GPTJQz';
  const EP = { markets: 0xaf7aee93, book: 0x453f3fab }; // get_markets, get_orderbook (contract ABI entry points)
  const PRICE_SCALE = 1e8;
  const FAIR_PCT = 2;      // an order this close to the reference price (or better for the taker) counts as fair
  const MIN_USD = 25;      // and needs at least this much left on it
  const MIN_REF_USD = 200; // a KoinDX pool needs this much money in it to set a token's reference price (page)
  const BOOK_DEPTH = 20;   // orders read per side
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG';
  const VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
  const VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';

  // ---------- protobuf (just what these two calls return) ----------
  function bytes(s) {
    const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    if (typeof atob === 'function') return Uint8Array.from(atob(t), c => c.charCodeAt(0));
    return Uint8Array.from(Buffer.from(t, 'base64'));
  }
  function b64(arr) {
    const t = typeof btoa === 'function' ? btoa(String.fromCharCode(...arr)) : Buffer.from(arr).toString('base64');
    return t.replace(/\+/g, '-').replace(/\//g, '_'); // padding kept: the node refuses unpadded args
  }
  // every field in order, repeated fields kept: [[field, value]], value = BigInt (varint) or Uint8Array (bytes)
  function fields(buf) {
    const out = []; let i = 0;
    const vr = () => { let r = 0n, s = 0n, b; do { if (i >= buf.length) throw new Error('bad protobuf'); b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
    while (i < buf.length) {
      const k = Number(vr()), f = k >> 3, t = k & 7;
      if (t === 0) out.push([f, vr()]);
      else if (t === 2) { const l = Number(vr()); if (i + l > buf.length) throw new Error('bad protobuf'); out.push([f, buf.slice(i, i + l)]); i += l; }
      else throw new Error('bad protobuf');
    }
    return out;
  }
  const varint = n => { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return o; };
  const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function base58(buf) {
    let n = 0n; for (const b of buf) n = n * 256n + BigInt(b);
    let s = ''; while (n > 0n) { s = ABC[Number(n % 58n)] + s; n /= 58n; }
    for (const b of buf) { if (b !== 0) break; s = '1' + s; }
    return s;
  }
  // market_config: 1 marketId, 2 baseToken, 3 quoteToken, 4 minBaseAmount, 5 lastPrice, 7 tradeCount
  function decodeMarkets(buf) {
    return fields(buf).filter(([f, v]) => f === 1 && v instanceof Uint8Array).map(([, m]) => {
      const o = {}; for (const [f, v] of fields(m)) o[f] = v;
      return { id: Number(o[1] || 0n), base: o[2] ? base58(o[2]) : '', quote: o[3] ? base58(o[3]) : '',
        lastPrice: o[5] || 0n, trades: Number(o[7] || 0n) };
    });
  }
  // order_object: 1 id, 2 marketId, 3 side, 4 price, 5 quantity, 6 remaining (base units). Result: 1 bids, 2 asks.
  function decodeBook(buf) {
    const res = { bids: [], asks: [] };
    for (const [f, v] of fields(buf)) {
      if (!(v instanceof Uint8Array) || (f !== 1 && f !== 2)) continue;
      const o = {}; for (const [k, x] of fields(v)) o[k] = x;
      (f === 1 ? res.bids : res.asks).push({ id: String(o[1] || 0n), price: o[4] || 0n, remaining: o[6] || 0n });
    }
    return res;
  }

  // ---------- reference prices ----------
  // kp = KoinPrice.read()/fromPools() result; pairs = KoinDX API pairs [{t0, t1, s0, s1, d0, d1, r0, r1, usd}]
  // (whole-token reserves; 'koin'/'vhp' ids allowed). Returns { [tokenId]: { usd, sym, dec, src } }.
  // opts.minRefUsd overrides MIN_REF_USD (the alert asks for more, so a small made-up pool can't set a price).
  const cleanSym = s => String(s || '').replace(/[^A-Za-z0-9.]/g, '').slice(0, 12) || '?';
  function refsFrom(kp, pairs, opts = {}) {
    const minRef = opts.minRefUsd ?? MIN_REF_USD;
    const ref = {};
    const koinUsd = kp && kp.price > 0 ? kp.price : 0;
    if (!koinUsd) return ref;
    const norm = id => (id === 'koin' ? KOIN : id === 'vhp' ? VHP : id);
    ref[KOIN] = { usd: koinUsd, sym: 'KOIN', dec: 8, src: kp.label || 'KOIN pools' };
    ref[VUSDT] = { usd: 1, sym: 'vUSDT', dec: 8, src: 'counted as $1' };
    ref[VUSDC] = { usd: 1, sym: 'vUSDC', dec: 8, src: 'counted as $1' };
    if (kp.ethUsd > 0) ref[VETH] = { usd: kp.ethUsd, sym: 'vETH', dec: 8, src: 'vETH pools' };
    const best = {};
    for (const p of pairs || []) {
      const a = norm(p.t0), b = norm(p.t1);
      if (a !== KOIN && b !== KOIN) continue;
      const tok = a === KOIN ? b : a, rk = +(a === KOIN ? p.r0 : p.r1), rt = +(a === KOIN ? p.r1 : p.r0);
      const usd = +p.usd || 2 * rk * koinUsd;
      const dec = a === KOIN ? p.d1 : p.d0;
      if (ref[tok] || !(rk > 0 && rt > 0) || usd < minRef || dec === undefined || dec === null || dec === '' || !Number.isFinite(+dec)) continue;
      if (best[tok] && best[tok].depth >= usd) continue;
      const sym = a === KOIN ? (p.t1 === 'vhp' ? 'VHP' : p.s1) : (p.t0 === 'vhp' ? 'VHP' : p.s0);
      best[tok] = { usd: rk / rt * koinUsd, sym: cleanSym(sym), dec: +dec, src: 'KoinDX pool', depth: usd };
    }
    for (const [t, r] of Object.entries(best)) ref[t] = { usd: r.usd, sym: r.sym, dec: r.dec, src: r.src };
    return ref;
  }

  // ---------- the check ----------
  // markets: decodeMarkets() rows; books: { [marketId]: decodeBook() }; ref: refsFrom() map.
  // Returns { markets, priced, withOrders, usable, failed, rows }: failed = priced books that could not be read; priced = markets whose two tokens have a reference price,
  // withOrders/usable count among those, rows = priced markets with orders (usable first).
  // ask = someone sells base for quote: good for a buyer when its price <= fair * (1 + pct). bid: >= fair * (1 - pct).
  function assess(markets, books, ref, opts = {}) {
    const pct = opts.fairPct ?? FAIR_PCT, minUsd = opts.minUsd ?? MIN_USD;
    const rows = []; let priced = 0, withOrders = 0, usable = 0, failed = 0;
    for (const m of markets || []) {
      const rb = ref[m.base], rq = ref[m.quote];
      const b = books && books[m.id];
      const n = b ? b.bids.length + b.asks.length : 0;
      if (!rb || !rq || !(rb.usd > 0) || !(rq.usd > 0)) continue;
      if (rb.dec !== 8 || rq.dec !== 8) continue; // price scale only confirmed for 8-decimal tokens
      priced++;
      if (b && b.failed) failed++;
      if (!n) continue;
      withOrders++;
      const fair = rb.usd / rq.usd; // quote per base
      const side = (list, isAsk) => list.map(o => {
        const price = Number(o.price) / PRICE_SCALE, left = Number(o.remaining) / 1e8, sizeUsd = left * rb.usd;
        const diffPct = fair > 0 ? (price / fair - 1) * 100 : Infinity;
        const fairOk = isAsk ? diffPct <= pct : diffPct >= -pct;
        return { id: o.id, price, left, sizeUsd, diffPct, ok: fairOk && sizeUsd >= minUsd && price > 0 };
      }).filter(o => o.price > 0 && o.left > 0);
      const asks = side(b.asks, true).sort((x, y) => x.price - y.price);
      const bids = side(b.bids, false).sort((x, y) => y.price - x.price);
      const good = [...asks, ...bids].filter(o => o.ok);
      if (good.length) usable++;
      rows.push({ id: m.id, base: m.base, quote: m.quote, pair: `${rb.sym}/${rq.sym}`, fair, trades: m.trades,
        bestAsk: asks[0] || null, bestBid: bids[0] || null, orders: asks.length + bids.length,
        usable: good.length, usableUsd: good.reduce((a, o) => a + o.sizeUsd, 0) });
    }
    rows.sort((x, y) => y.usable - x.usable || y.orders - x.orders || x.id - y.id);
    return { markets: (markets || []).length, priced, withOrders, usable, failed, rows, fairPct: pct, minUsd };
  }

  // What the alert should do with one assess() result. Usable orders seen = open (they were really there). Nothing
  // usable is only trusted (close) when the whole picture was read: every market listed, every priced book read and
  // KoinDX's prices loaded (else a usable VHP or other KoinDX-priced market could drop out unseen). Otherwise skip:
  // { act: 'skip', why } means neither open nor close this run.
  function alertDecision(a, { pairsOk = true } = {}) {
    if (a.usable > 0) return { act: 'open' };
    if (!a.markets) return { act: 'skip', why: 'the order book listed no markets' };
    if (a.failed) return { act: 'skip', why: `${a.failed} order book(s) could not be read` };
    if (!pairsOk) return { act: 'skip', why: 'KoinDX prices could not be read' };
    return { act: 'close' };
  }

  // Koinos JSON-RPC read for the browser (Node callers pass their own): 8 s per node, next node only on a node failure
  const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  async function rpc(method, params, fetchFn = (...x) => fetch(...x)) {
    let last;
    for (const node of NODES) {
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ac ? setTimeout(() => ac.abort(), 8000) : null;
      try {
        const r = await fetchFn(node, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: ac ? ac.signal : undefined });
        if (!r.ok) throw new Error('node answered ' + r.status);
        const j = await r.json();
        if (j && j.error) throw Object.assign(new Error(j.error.message || 'read failed'), { chain: true });
        if (!j || !('result' in j)) throw new Error('not a JSON-RPC answer');
        return j.result;
      } catch (e) {
        if (e.chain) throw e;
        last = e;
      } finally { if (t) clearTimeout(t); }
    }
    throw last || new Error('no node answered');
  }

  // Reads the book contract. call(method, params) = Koinos JSON-RPC (returns the result). All markets are listed, then
  // only the books of markets whose two tokens are in ref are read (fewer calls). One book failing leaves it empty.
  async function read(call, ref) {
    const rc = async (ep, args = '') => bytes((await call('chain.read_contract', { contract_id: BOOK, entry_point: ep, args })).result);
    const markets = decodeMarkets(await rc(EP.markets));
    const books = {};
    await Promise.all(markets.filter(m => ref[m.base] && ref[m.quote]).map(async m => {
      try { books[m.id] = decodeBook(await rc(EP.book, b64([0x08, ...varint(m.id), 0x10, ...varint(BOOK_DEPTH)]))); }
      catch (e) { books[m.id] = { bids: [], asks: [], failed: true }; }
    }));
    return { markets, books };
  }

  g.OrderbookWatch = { BOOK, EP, PRICE_SCALE, FAIR_PCT, MIN_USD, MIN_REF_USD, BOOK_DEPTH,
    fields, decodeMarkets, decodeBook, refsFrom, assess, alertDecision, cleanSym, read, rpc, NODES, base58, b64, varint };
})(typeof window !== 'undefined' ? window : globalThis);
