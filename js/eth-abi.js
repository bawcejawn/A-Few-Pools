// Minimal Ethereum ABI encoder/decoder for the Ethereum swap tab: only the types our Uniswap calls use
// (address, uint/int, bool, bytes, arrays and tuples). No other code, no signing helpers, no network code.
// Verified byte-for-byte against ethers + Uniswap's official SDKs by integration/eth-abi.test.js.
(() => {
  const strip0x = h => (h.startsWith('0x') ? h.slice(2) : h);
  const pad = (hex, n = 64) => hex.padStart(n, '0');
  const word = v => pad(BigInt(v).toString(16));
  const intWord = v => { let x = BigInt(v); if (x < 0n) x = (1n << 256n) + x; return pad(x.toString(16)); };
  const isDyn = t => t === 'bytes' || t === 'string' || t.endsWith('[]') || (t.startsWith('(') && splitTuple(t).some(isDyn));
  function splitTuple(t) { // "(a,b,(c,d))" -> ["a","b","(c,d)"]
    const inner = t.slice(1, -1), out = []; let depth = 0, cur = '';
    for (const ch of inner) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { out.push(cur); cur = ''; } else cur += ch; }
    if (cur) out.push(cur);
    return out;
  }
  const staticSize = t => (t.startsWith('(') ? splitTuple(t).reduce((n, x) => n + staticSize(x), 0) : 32);
  function encOne(t, v) {
    if (t === 'address') { const a = strip0x(String(v)).toLowerCase(); if (!/^[0-9a-f]{40}$/.test(a)) throw new Error('bad address ' + v); return pad(a); }
    if (t === 'bool') return word(v ? 1 : 0);
    if (/^uint\d*$/.test(t)) { const x = BigInt(v); if (x < 0n) throw new Error('negative uint'); return word(x); }
    if (/^int\d*$/.test(t)) return intWord(v);
    if (t === 'bytes') { const h = strip0x(v); if (h.length % 2) throw new Error('odd bytes'); return word(h.length / 2) + (h.length ? h.padEnd(Math.ceil(h.length / 64) * 64, '0') : ''); }
    if (t.endsWith('[]')) { const et = t.slice(0, -2); return word(v.length) + encList(v.map(() => et), v); }
    if (t.startsWith('(')) return encList(splitTuple(t), Array.isArray(v) ? v : Object.values(v));
    throw new Error('type not supported: ' + t);
  }
  function encList(types, vals) {
    if (types.length !== vals.length) throw new Error('arity');
    const heads = [], tails = [];
    // where the dynamic parts start: every head slot is 32 bytes, except a fixed-size tuple sits inline at its full size
    let tailLen = types.reduce((n, t) => n + (isDyn(t) ? 32 : staticSize(t)), 0);
    types.forEach((t, i) => {
      if (isDyn(t)) { const e = encOne(t, vals[i]); heads.push(word(tailLen)); tails.push(e); tailLen += e.length / 2; }
      else heads.push(encOne(t, vals[i]));
    });
    return heads.join('') + tails.join('');
  }
  const encode = (types, vals) => '0x' + encList(types, vals);
  const call = (selector, types, vals) => selector + encList(types, vals);
  // packed: address (20 bytes) and uint24 (3 bytes) for Uniswap v3 paths
  const packedPath = (tokens, fees) => '0x' + tokens.map((a, i) => strip0x(a).toLowerCase() + (i < fees.length ? Number(fees[i]).toString(16).padStart(6, '0') : '')).join('');
  const readWord = (hex, i = 0) => BigInt('0x' + (strip0x(hex).slice(i * 64, i * 64 + 64) || '0'));
  // the revert data of a failed call: Error(string) message if there is one
  const reason = hex => { const h = strip0x(hex || ''); if (h.startsWith('08c379a0')) { try { const n = Number(readWord(h.slice(8), 1)); return decodeURIComponent(h.slice(8 + 128, 8 + 128 + n * 2).replace(/(..)/g, '%$1')); } catch (e) {} } return h ? '0x' + h.slice(0, 8) : ''; };
  const api = { encode, call, packedPath, readWord, reason };
  if (typeof window !== 'undefined') window.EthAbi = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
