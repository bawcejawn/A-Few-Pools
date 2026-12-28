// Every division in Pool.ts goes through udiv. The library's own answers wrongly (or never ends) around 2^63 (see
// udiv.ts); here udiv is compared with a plain bit-by-bit long division.
import { u128 } from "@koinos/sdk-as";
import { udiv } from "../udiv";

memory.grow(512);
const TOP: u64 = 1 << 63;

// the answer of slowDiv, in two halves (no objects, so many rounds fit in the test's memory)
let qLo: u64 = 0, qHi: u64 = 0;
function slowDiv(nLo: u64, nHi: u64, dLo: u64, dHi: u64): void { // dHi stays below 2^63, so the remainder never overflows
  let rLo: u64 = 0, rHi: u64 = 0; qLo = 0; qHi = 0;
  for (let i = 127; i >= 0; i--) {
    const bit: u64 = i >= 64 ? (nHi >> (i - 64)) & 1 : (nLo >> i) & 1;
    rHi = (rHi << 1) | (rLo >> 63); rLo = (rLo << 1) | bit;
    if (rHi > dHi || (rHi == dHi && rLo >= dLo)) {
      const borrow: u64 = rLo < dLo ? 1 : 0;
      rLo -= dLo; rHi = rHi - dHi - borrow;
      if (i >= 64) qHi |= (1 as u64) << (i - 64); else qLo |= (1 as u64) << i;
    }
  }
}
function differs(nLo: u64, nHi: u64, dLo: u64, dHi: u64): i32 {
  slowDiv(nLo, nHi, dLo, dHi);
  const q = udiv(new u128(nLo, nHi), new u128(dLo, dHi));
  return q.lo != qLo || q.hi != qHi ? 1 : 0;
}
let seed: u64 = 88172645463325252;
function rnd(): u64 { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return seed; }
function wide(): u64 { return rnd() >> (rnd() % 64); }

describe("udiv", () => {
  it("divides by exactly 2^63", () => {
    expect(udiv(new u128(1), new u128(TOP)).lo).toBe(0);
    expect(udiv(new u128(TOP - 1), new u128(TOP)).lo).toBe(0);
    expect(udiv(new u128(TOP), new u128(TOP)).lo).toBe(1);
    expect(udiv(new u128(u64.MAX_VALUE), new u128(TOP)).lo).toBe(1);
    expect(udiv(new u128(0, 1), new u128(TOP)).lo).toBe(2);
    expect(udiv(new u128(u64.MAX_VALUE, u64.MAX_VALUE), new u128(TOP)).hi).toBe(1);
    let bad = 0;
    for (let i = 0; i < 300; i++) bad += differs(rnd(), i % 2 ? 0 : wide(), TOP, 0) + differs(wide(), 0, TOP, 0);
    expect(bad).toBe(0);
  });
  it("divides a number whose upper half is exactly 2^63 (the library never ended there), and by one", () => {
    expect(udiv(new u128(5, TOP), new u128(2)).hi).toBe(TOP >> 1);
    expect(udiv(new u128(u64.MAX_VALUE, u64.MAX_VALUE), new u128(1, TOP)).lo).toBe(1);
    expect(udiv(new u128(0, TOP), new u128(1, TOP)).lo).toBe(0);
    expect(udiv(new u128(1, TOP), new u128(1, TOP)).lo).toBe(1);
    expect(udiv(new u128(0, u64.MAX_VALUE), new u128(7, TOP + 1)).lo).toBe(1); // and a divisor above 2^127
    expect(udiv(new u128(9, TOP + 1), new u128(0, TOP + 2)).lo).toBe(0);
    let bad = 0;
    for (let i = 0; i < 250; i++) bad += differs(rnd(), TOP, wide() | 1, 0) + differs(wide(), TOP, rnd() | TOP, 0) + differs(rnd(), TOP, rnd(), (wide() >> 1) | 1) + differs(wide(), TOP, (1 as u64) << (i % 64), 0);
    expect(bad).toBe(0);
  });
  it("every power of two, one less and one more", () => {
    let bad = 0;
    for (let b = 0; b < 64; b++) for (let k = 0; k < 9; k++) {
      const d = ((1 as u64) << b) + (k % 3) - (b > 0 ? 1 : 0), hi = k < 3 ? 0 : k < 6 ? u64.MAX_VALUE : wide();
      bad += differs(rnd(), hi, d == 0 ? 1 : d, 0);
    }
    expect(bad).toBe(0);
  });
  it("random numbers, also divisors from 2^63 and above 2^64 (the square root uses those)", () => {
    let bad = 0;
    for (let i = 0; i < 700; i++) bad += differs(rnd(), wide(), wide() | 1, 0) + differs(rnd(), wide(), rnd() | TOP, 0) + differs(rnd(), wide(), rnd(), (wide() >> 1) | 1);
    expect(bad).toBe(0);
  });
});
