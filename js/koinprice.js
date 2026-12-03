// KOIN's USD price for display, from the DEEPEST KOIN/stablecoin pool on KoinDX (vUSDT and vUSDC counted at $1, the
// same 1:1 Carl chose for the bot on 2026-12-03; other vUSDC values on the site still use its own Koinos price).
// Why: on 2026-12-03 a provider pulled ~99% of the KoinDX KOIN/vUSDT pool (about $10,000 down to about $77), so a $4
// trade there moved KOIN's price 17%. Reading only that one pool made the whole site show a crash that wasn't real.
// Runs in the browser (window.KoinPrice) and in Node (globalThis.KoinPrice). Display and alerts only: no trade uses it.
(function (g) {
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const POOLS = [
    { id: '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', label: 'KoinDX KOIN/vUSDT' },
    { id: '19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL', label: 'KoinDX KOIN/vUSDC' },
  ];
  // a pool whose stablecoin side holds less than this many dollars is "shallow": a few dollars move its price a lot
  const SHALLOW_USD = 500;

  // rows: [{ id, label, koin, stable }] in whole tokens. The pool with the most stablecoin in it wins
  // (deepest = hardest to push around). Returns { price, id, label, depthUsd } or null when none is usable.
  function pick(rows) {
    let best = null;
    for (const r of rows || []) {
      if (!r) continue;
      const k = Number(r.koin), s = Number(r.stable);
      if (!(k > 0) || !(s > 0) || !Number.isFinite(k) || !Number.isFinite(s)) continue;
      if (!best || s > best.stable) best = { id: r.id, label: r.label, koin: k, stable: s };
    }
    return best ? { price: best.stable / best.koin, id: best.id, label: best.label, depthUsd: 2 * best.stable } : null;
  }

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

  // address bytes -> base58 text (used when the caller has no koilib, e.g. the GitHub alert script)
  const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function base58(buf) {
    let n = 0n; for (const b of buf) n = n * 256n + BigInt(b);
    let s = ''; while (n > 0n) { s = ABC[Number(n % 58n)] + s; n /= 58n; }
    for (const b of buf) { if (b !== 0) break; s = '1' + s; }
    return s;
  }

  // Reads every pool in POOLS and picks the deepest. call(method, params) is a Koinos JSON-RPC call (returns the
  // result). b58(bytes) turns token0's address bytes into an address (a built-in encoder is used when none is given),
  // so the KOIN side is always found, whichever token a pool lists first. One pool failing to read just leaves it out.
  async function read(call, b58 = base58) {
    const rows = await Promise.all(POOLS.map(async p => {
      try {
        const rd = async ep => pb(bytes((await call('chain.read_contract', { contract_id: p.id, entry_point: ep, args: '' })).result));
        const [r, t] = await Promise.all([rd(0x6d0c5abf), rd(0x7d5b5ed7)]);
        if (!t || !t[1] || !t[2]) return null; // token order unknown: never guess which side is KOIN
        const t0 = b58(t[1]), t1 = b58(t[2]);
        if (t0 !== KOIN && t1 !== KOIN) return null;
        const koinFirst = t0 === KOIN;
        const k = koinFirst ? r[2] : r[3], s = koinFirst ? r[3] : r[2];
        return { id: p.id, label: p.label, koin: Number(k || 0n) / 1e8, stable: Number(s || 0n) / 1e8 };
      } catch (e) { return null; }
    }));
    return pick(rows);
  }

  g.KoinPrice = { KOIN, POOLS, SHALLOW_USD, pick, read, base58 };
})(typeof window !== 'undefined' ? window : globalThis);
