// The big-number library divides wrongly by exactly 2^63 (as-bignum 0.2.40, through @koinos/sdk-as). In a pool with exactly
// 2^63 shares that would count one share as the whole pool. udiv.spec.ts compares every kind of division.
import { mulDiv } from "../Pool";

memory.grow(512);
const TOP: u64 = 1 << 63;

describe("pool division", () => {
  it("one share of 2^63 is one share, not the whole pool", () => {
    expect(mulDiv(1, 1000000000, TOP)).toBe(0);
    expect(mulDiv(TOP, 1000000000, TOP)).toBe(1000000000);
    expect(mulDiv(3, TOP, TOP)).toBe(3);
    expect(mulDiv(TOP - 1, 1000000000, TOP)).toBe(999999999);
    expect(mulDiv(u64.MAX_VALUE, u64.MAX_VALUE >> 1, TOP)).toBe(u64.MAX_VALUE - 2);
    // the product's upper half is exactly 2^63 (the library never ended there)
    expect(mulDiv(u64.MAX_VALUE, TOP + 1, TOP + 3)).toBe(u64.MAX_VALUE - 4);
  });
});
