// AB-265/171: the upgradeable escrow's events, read without its ABI (the bot carries none until the escrow is live).
// Only the three events whose content matters in an email are decoded; the field numbers are those of
// contracts/escrow/assembly/proto/escrow.proto. Anything that does not read cleanly gives { decodeFailed: true }: the
// watch then still sends its plain alert.
const { utils } = require('koilib');

// protobuf bytes -> Map(field -> [values]): varints as BigInt, length-delimited as Buffer. Throws on anything malformed.
function fields(buf) {
  const out = new Map();
  let i = 0;
  const varint = () => {
    let r = 0n;
    for (let s = 0n; s < 70n; s += 7n) {
      if (i >= buf.length) throw new Error('cut short');
      const b = buf[i++];
      r |= BigInt(b & 127) << s;
      if (!(b & 128)) return r;
    }
    throw new Error('number too long');
  };
  while (i < buf.length) {
    const k = Number(varint()), f = k >> 3, t = k & 7;
    let v;
    if (t === 0) v = varint();
    else if (t === 2) { const l = Number(varint()); if (i + l > buf.length) throw new Error('cut short'); v = buf.subarray(i, i + l); i += l; }
    else throw new Error('unknown field type');
    if (!out.has(f)) out.set(f, []);
    out.get(f).push(v);
  }
  return out;
}

function decodeEscrowEvent(name, data) {
  try {
    const m = fields(Buffer.from(String(data || ''), 'base64url'));
    const num = f => { const v = (m.get(f) || [0n]).at(-1); if (typeof v !== 'bigint') throw new Error('not a number'); return v; };
    const bytes = f => { const v = (m.get(f) || [Buffer.alloc(0)]).at(-1); if (typeof v === 'bigint') throw new Error('not bytes'); return v; };
    const addr = f => { const b = bytes(f); return b.length ? utils.encodeBase58(new Uint8Array(b)) : ''; };
    if (name === 'escrow.upgrade_event') {
      const code = bytes(5);
      if (code.length && code.length !== 32) throw new Error('not a sha256');
      return { announced_at: String(num(1)), allowed_from: String(num(2)), allowed_until: String(num(3)), cancelled: num(4) !== 0n, code: code.toString('hex'),
        flags: ['call_contract', 'transaction_application', 'upload_contract'].map((k, i) => `${k}=${num(6 + i) !== 0n}`).join(' '), applied: num(10) !== 0n };
    }
    if (name === 'escrow.pause_event') return { token: addr(1), paused: num(2) !== 0n, by: addr(3) };
    if (name === 'escrow.parked_event') {
      const deals = (m.get(1) || []).map(d => { if (typeof d === 'bigint') throw new Error('not a deal'); const id = (fields(d).get(1) || [0n]).at(-1); if (typeof id !== 'bigint') throw new Error('not a deal id'); return String(id); });
      return { deals, by: addr(2), announced_at: String(num(3)) };
    }
    return {};
  } catch (e) { return { decodeFailed: true }; }
}

module.exports = { decodeEscrowEvent };
