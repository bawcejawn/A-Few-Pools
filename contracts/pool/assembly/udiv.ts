import { u128 } from "@koinos/sdk-as";

const TOP: u64 = 0x8000000000000000; // 2^63

/**
 * n / d, rounded down. The big-number library (as-bignum 0.2.40) answers wrongly or never ends for d = 2^63, for a d of
 * 2^127 or more, and for an n whose upper half is exactly 2^63. Those three are worked out here; the library does the rest. Every division in Pool.ts goes through this.
 */
export function udiv(n: u128, d: u128): u128 {
  if (d.hi == 0 && d.lo == TOP) return new u128((n.lo >> 63) | (n.hi << 1), n.hi >> 63);
  if (d.hi >= TOP) return new u128(n >= d ? 1 : 0); // d fits in n at most once
  if (n.hi == TOP) {
    const half = u128.shr_u(n, 1), q = u128.div(half, d); // divide n / 2, then bring the last bit back
    const r = u128.sub(half, u128.mul(q, d)), rest = new u128((r.lo << 1) | (n.lo & 1), (r.hi << 1) | (r.lo >> 63));
    return u128.add(u128.shl(q, 1), new u128(rest >= d ? 1 : 0));
  }
  return u128.div(n, d);
}
