// Pool v2 additions approved by Carl on 2026-12-02: exact-output swaps and a price oracle (time-weighted totals).
// Both written from scratch; this file tests every new path and edge.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, Protobuf, authority, chain, system_calls, u128 } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000; // ms
let P: Pool | null = null; // closures in AssemblyScript can't capture locals

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function poolNow(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function oracleNow(p: Pool): pool.oracle_object { return p.get_oracle(new pool.pair_arguments(VETH, VUSDT)); }
function transferAt(i: i32): pool.token_transfer_arguments {
  const calls = MockVM.getCallContractArguments();
  return Protobuf.decode<pool.token_transfer_arguments>(calls[i].args, pool.token_transfer_arguments.decode);
}
function quote(p: Pool, tin: Uint8Array, tout: Uint8Array, amt: u64): u64 {
  return p.get_quote(new pool.quote_arguments(tin, tout, amt)).value;
}
function quoteIn(p: Pool, tin: Uint8Array, tout: Uint8Array, out: u64): u64 {
  return p.get_quote_in(new pool.quote_in_arguments(tin, tout, out)).value;
}
function exactOut(from: Uint8Array, tin: Uint8Array, tout: Uint8Array, out: u64, maxIn: u64): pool.swap_exact_out_arguments {
  return new pool.swap_exact_out_arguments(from, tin, tout, out, maxIn, null);
}
// Q64.64 price of a in b
function priceQ(ra: u64, rb: u64): u128 { return u128.div(new u128(0, rb), u128.fromU64(ra)); }
function total(hi: u64, lo: u64): u128 { return new u128(lo, hi); }

function fresh(fee: u32 = 100): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, fee));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  MockVM.clearCallContractArguments();
  return p;
}

describe("pool v2: exact-output swaps", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("pays out exactly amount_out, takes exactly the quoted amount in, and returns it", () => {
    const p = fresh();
    const want: u64 = 1000 * E8; // 1,000 vUSDT
    const need = quoteIn(p, VETH, VUSDT, want);
    const before = poolNow(p);
    auth(USER); okCalls(2);
    const paid = p.swap_exact_out(exactOut(USER, VETH, VUSDT, want, need)).value;
    expect(paid).toBe(need);
    const tin = transferAt(0), tout = transferAt(1);
    expect(tin.value).toBe(need, "pulled exactly the quoted input");
    expect(tout.value).toBe(want, "paid exactly amount_out");
    expect(tout.to![0]).toBe(USER[0]);
    const after = poolNow(p);
    expect(after.reserve_b).toBe(before.reserve_b - want);
  });

  it("the quoted input is the smallest that works (one unit less is not enough), across sizes and fees", () => {
    const fees: u32[] = [1, 30, 100, 299, 300];
    const outs: u64[] = [1, 7, 999, 123456789, 10 * E8, 2999 * E8, 29000 * E8];
    for (let f = 0; f < fees.length; f++) {
      MockVM.reset(); MockVM.setContractId(CONTRACT_ID); at(T0);
      MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); // a real chain always has caller data (AB-021 reads it)
      const p = fresh(fees[f]);
      for (let i = 0; i < outs.length; i++) {
        const need = quoteIn(p, VETH, VUSDT, outs[i]);
        expect(quote(p, VETH, VUSDT, need) >= outs[i]).toBe(true, "enough");
        expect(quote(p, VETH, VUSDT, need - 1) < outs[i]).toBe(true, "minimal");
        const needB = quoteIn(p, VUSDT, VETH, outs[i] / 3000 + 1);
        expect(quote(p, VUSDT, VETH, needB) >= outs[i] / 3000 + 1).toBe(true, "enough (other way)");
        expect(quote(p, VUSDT, VETH, needB - 1) < outs[i] / 3000 + 1).toBe(true, "minimal (other way)");
      }
    }
  });

  it("works in the other direction and sets aside the owner's cut like a normal swap", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000));
    const want: u64 = 1 * E8; // 1 vETH
    const need = quoteIn(p, VUSDT, VETH, want);
    const before = poolNow(p);
    auth(USER); okCalls(2);
    p.swap_exact_out(exactOut(USER, VUSDT, VETH, want, need));
    const after = poolNow(p);
    const fee: u64 = (need * 300 + 9999) / 10000;
    const owed: u64 = fee * 2000 / 10000;
    expect(after.owner_fees_b).toBe(before.owner_fees_b + owed);
    expect(after.reserve_b).toBe(before.reserve_b + need - owed);
    expect(after.reserve_a).toBe(before.reserve_a - want);
  });

  it("the pool never loses: reserve_a * reserve_b does not go down", () => {
    const p = fresh(1);
    const before = poolNow(p);
    const need = quoteIn(p, VETH, VUSDT, 7);
    auth(USER); okCalls(2);
    p.swap_exact_out(exactOut(USER, VETH, VUSDT, 7, need));
    const after = poolNow(p);
    expect(u128.mul(u128.fromU64(after.reserve_a), u128.fromU64(after.reserve_b)) >= u128.mul(u128.fromU64(before.reserve_a), u128.fromU64(before.reserve_b))).toBe(true);
  });

  it("sends the output to receiver when given", () => {
    const p = fresh();
    const need = quoteIn(p, VETH, VUSDT, 10 * E8);
    auth(USER); okCalls(2);
    p.swap_exact_out(new pool.swap_exact_out_arguments(USER, VETH, VUSDT, 10 * E8, need, OTHER));
    const tout = transferAt(1);
    let same = true;
    for (let i = 0; i < 25; i++) if (tout.to![i] != OTHER[i]) same = false;
    expect(same).toBe(true);
  });

  it("refused when the price needs more than max_in", () => {
    const p = fresh();
    const need = quoteIn(p, VETH, VUSDT, 1000 * E8);
    auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 1000 * E8, quoteIn(P!, VETH, VUSDT, 1000 * E8) - 1)); }).toThrow("max_in one unit short");
    expect(need > 0).toBe(true);
  });

  it("refused: amount_out 0", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 0, 100 * E8)); }).toThrow();
  });

  it("refused: amount_out equal to the whole reserve", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 30000 * E8, u64.MAX_VALUE)); }).toThrow();
  });

  it("refused: amount_out above the reserve", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 30001 * E8, u64.MAX_VALUE)); }).toThrow();
  });

  it("refused: the quote for nearly the whole reserve is too big to pay (overflow is caught)", () => {
    const p = fresh(); P = p;
    expect(() => { quoteIn(P!, VETH, VUSDT, 30000 * E8 - 1); }).toThrow();
  });

  it("refused while paused", () => {
    const p = fresh();
    auth(OWNER); p.set_paused(new pool.bool_value(true));
    auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 1 * E8, 100 * E8)); }).toThrow("paused");
  });

  it("refused: spending someone else's tokens (from not authorized)", () => {
    const p = fresh(); auth(OTHER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, VETH, VUSDT, 1 * E8, 100 * E8)); }).toThrow("not authorized");
  });

  it("refused: a 24-byte receiver", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(new pool.swap_exact_out_arguments(USER, VETH, VUSDT, 1 * E8, 100 * E8, new Uint8Array(24))); }).toThrow("bad receiver");
  });

  it("refused: a 24-byte token", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, new Uint8Array(24), VUSDT, 1 * E8, 100 * E8)); }).toThrow();
  });

  it("refused: no such pool", () => {
    const p = fresh(); auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, KOIN, VUSDT, 1 * E8, 100 * E8)); }).toThrow();
  });

  it("refused: an empty pool", () => {
    const p = fresh();
    auth(OWNER); p.create_pool(new pool.create_pool_arguments(KOIN, VUSDT, 100));
    auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap_exact_out(exactOut(USER, KOIN, VUSDT, 1, 100 * E8)); }).toThrow("no liquidity");
  });

  it("the normal swap still works exactly as before (same output as its quote)", () => {
    const p = fresh();
    const q = quote(p, VETH, VUSDT, 1 * E8);
    auth(USER); okCalls(2);
    expect(p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, q, null)).value).toBe(q);
    expect(transferAt(0).value).toBe(1 * E8);
    expect(transferAt(1).value).toBe(q);
  });
});

describe("pool v2: price oracle", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("a pool with no deposit or trade since v2 reports time 0", () => {
    const p = new Pool();
    auth(CONTRACT_ID); p.initialize(new pool.initialize_arguments(OWNER));
    auth(OWNER); p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    expect(oracleNow(p).time_s).toBe(0);
  });

  it("the first deposit starts the clock with zero totals", () => {
    const p = fresh();
    const o = oracleNow(p);
    expect(o.time_s).toBe(T0 / 1000);
    expect(o.price_a_hi).toBe(0); expect(o.price_a_lo).toBe(0);
    expect(o.price_b_hi).toBe(0); expect(o.price_b_lo).toBe(0);
  });

  it("totals grow by price x seconds; a read between trades includes the time since the last one", () => {
    const p = fresh();
    const r0 = poolNow(p);
    at(T0 + 10000);
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
    const o1 = oracleNow(p);
    expect(o1.time_s).toBe(T0 / 1000 + 10);
    const want1 = u128.mul(priceQ(r0.reserve_a, r0.reserve_b), u128.fromU64(10));
    expect(total(o1.price_a_hi, o1.price_a_lo) == want1).toBe(true, "10 s at the starting price (a in b)");
    const want1b = u128.mul(priceQ(r0.reserve_b, r0.reserve_a), u128.fromU64(10));
    expect(total(o1.price_b_hi, o1.price_b_lo) == want1b).toBe(true, "10 s at the starting price (b in a)");
    const r1 = poolNow(p);
    at(T0 + 30000);
    const o2 = oracleNow(p); // no trade: read includes 20 s at the new price
    expect(o2.time_s).toBe(T0 / 1000 + 30);
    const want2 = u128.add(want1, u128.mul(priceQ(r1.reserve_a, r1.reserve_b), u128.fromU64(20)));
    expect(total(o2.price_a_hi, o2.price_a_lo) == want2).toBe(true);
  });

  it("time-weighted average between two readings equals the weighted prices", () => {
    const p = fresh();
    const r0 = poolNow(p);
    const o0 = oracleNow(p);
    at(T0 + 60000);
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VUSDT, VETH, 3000 * E8, 1, null)); // price of vETH goes up
    const r1 = poolNow(p);
    at(T0 + 240000);
    const o1 = oracleNow(p);
    const avg = u128.div(u128.sub(total(o1.price_a_hi, o1.price_a_lo), total(o0.price_a_hi, o0.price_a_lo)), u128.fromU64(240));
    const want = u128.div(u128.add(u128.mul(priceQ(r0.reserve_a, r0.reserve_b), u128.fromU64(60)), u128.mul(priceQ(r1.reserve_a, r1.reserve_b), u128.fromU64(180))), u128.fromU64(240));
    expect(avg == want).toBe(true);
    // about 3,000 vUSDT per vETH for 1 minute, then higher for 3 minutes: average lies between
    const p0 = priceQ(r0.reserve_a, r0.reserve_b), p1 = priceQ(r1.reserve_a, r1.reserve_b);
    expect(avg > p0 && avg < p1).toBe(true);
  });

  it("two trades in the same second add nothing for that second", () => {
    const p = fresh();
    at(T0 + 5000);
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
    const o1 = oracleNow(p);
    at(T0 + 5900); // same second
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
    const o3 = oracleNow(p);
    expect(o3.time_s).toBe(o1.time_s);
    expect(total(o3.price_a_hi, o3.price_a_lo) == total(o1.price_a_hi, o1.price_a_lo)).toBe(true);
  });

  it("deposits, withdrawals and exact-output swaps all update it", () => {
    const p = fresh();
    at(T0 + 1000); auth(USER); okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 1 * E8, 3000 * E8, 0));
    expect(oracleNow(p).time_s).toBe(T0 / 1000 + 1);
    at(T0 + 2000); okCalls(2);
    p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, 1000, 0, 0));
    expect(p.oracle.get(concatKey())!.time_s).toBe(T0 / 1000 + 2);
    at(T0 + 3000); okCalls(2);
    p.swap_exact_out(exactOut(USER, VETH, VUSDT, 1 * E8, 100 * E8));
    expect(p.oracle.get(concatKey())!.time_s).toBe(T0 / 1000 + 3);
  });

  it("the totals wrap around at 2^128 instead of failing (readers subtract modulo 2^128)", () => {
    const p = fresh();
    const key = concatKey();
    const near = u128.sub(u128.Zero, u128.fromU64(5)); // 2^128 - 5
    p.oracle.put(key, new pool.oracle_object(near.hi, near.lo, near.hi, near.lo, T0 / 1000));
    const r0 = poolNow(p);
    at(T0 + 7000);
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
    const o = oracleNow(p);
    const diff = u128.sub(total(o.price_a_hi, o.price_a_lo), near); // modulo 2^128
    expect(diff == u128.mul(priceQ(r0.reserve_a, r0.reserve_b), u128.fromU64(7))).toBe(true);
  });

  it("after the LP withdraws everything (1,000 locked shares keep a tiny reserve), the oracle still reads", () => {
    const p = fresh();
    const s = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    at(T0 + 4000); auth(USER); okCalls(2);
    p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, s, 0, 0));
    const o1 = p.oracle.get(concatKey())!;
    at(T0 + 9000);
    const o2 = oracleNow(p);
    expect(o2.time_s).toBe(T0 / 1000 + 9);
    expect(o1.time_s).toBe(T0 / 1000 + 4);
  });

  it("refused: oracle for a missing pool or a bad token", () => {
    const p = fresh(); P = p;
    expect(() => { P!.get_oracle(new pool.pair_arguments(KOIN, VUSDT)); }).toThrow();
  });

  it("refused: oracle with a 24-byte token", () => {
    const p = fresh(); P = p;
    expect(() => { P!.get_oracle(new pool.pair_arguments(new Uint8Array(24), VUSDT)); }).toThrow();
  });
});

// the pool's storage key for VETH/VUSDT (sorted, concatenated), as Pool._key builds it
function concatKey(): Uint8Array {
  let aFirst = false;
  for (let i = 0; i < 25; i++) { if (VETH[i] != VUSDT[i]) { aFirst = VETH[i] < VUSDT[i]; break; } }
  const a = aFirst ? VETH : VUSDT, b = aFirst ? VUSDT : VETH;
  const out = new Uint8Array(50); out.set(a, 0); out.set(b, 25);
  return out;
}
