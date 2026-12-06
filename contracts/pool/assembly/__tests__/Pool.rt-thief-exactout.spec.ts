// RED-TEAM (THIEF), fix-check run 2026-12-05, Pool v3 (live) / v4 (HEAD): swap_exact_out rounding.
//
// Attacks in plain words:
//   1. Buy EXACT amounts (1 unit, odd amounts, large amounts) with swap_exact_out, hoping _amountInFor
//      (Pool.ts:997-1009: two round-ups and a 3-step nudge) under-charges, so k shrinks and LPs pay.
//   2. Round trip: buy X exactly, sell X straight back with swap; repeat; end with more of the input token.
//   3. max_in one unit below the quoted price must be refused (Pool.ts:978).
//   Conservation: the pool's REAL token balance (from its transfer calls) equals reserves + owner fees.
// Asserts the SAFE behaviour: every test fails if the attack works.
// Setup helpers copied from the repo's own pool-v4-transfer-shares.spec.ts (same addresses, same mock style).
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls, u128 } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const ATTACKER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
// VETH sorts before VUSDT, so pool.token_a = VETH
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

const OK = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
function okCalls(n: i32): void {
  const l: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) l.push(OK);
  MockVM.setCallContractResults(l);
  MockVM.clearCallContractArguments();
}
function authorize(a: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]);
}

let BAL_A: i64 = 0; // pool's real vETH
let BAL_B: i64 = 0; // pool's real vUSDT
let LAST_OUT_TO_ATTACKER: u64 = 0;
function book(): void {
  LAST_OUT_TO_ATTACKER = 0;
  const l = MockVM.getCallContractArguments();
  for (let i = 0; i < l.length; i++) {
    const t = Protobuf.decode<pool.token_transfer_arguments>(l[i].args, pool.token_transfer_arguments.decode);
    let d: i64 = 0;
    if (Arrays.equal(t.to!, CONTRACT_ID)) d += t.value as i64;
    if (Arrays.equal(t.from!, CONTRACT_ID)) { d -= t.value as i64; if (Arrays.equal(t.to!, ATTACKER)) LAST_OUT_TO_ATTACKER = t.value; }
    if (Arrays.equal(l[i].contract_id, VETH)) BAL_A += d;
    else if (Arrays.equal(l[i].contract_id, VUSDT)) BAL_B += d;
  }
  MockVM.clearCallContractArguments();
}

// fee_bps 300 (the max) so fee rounding matters most; reserves odd on purpose
function setup(feeBps: u32): Pool {
  BAL_A = 0; BAL_B = 0;
  const p = new Pool();
  authorize(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, feeBps));
  authorize(OWNER);
  p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, feeBps, 2000)); // owner cut at its max
  authorize(OWNER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 3 * E8 + 7, 9001 * E8 + 13, 0));
  book();
  MockVM.commitTransaction();
  return p;
}
function k(p: Pool): u128 {
  const q = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
  return u128.mul(u128.fromU64(q.reserve_a), u128.fromU64(q.reserve_b));
}
function booksOk(p: Pool): bool {
  const q = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
  return BAL_A == (q.reserve_a + q.owner_fees_a) as i64 && BAL_B == (q.reserve_b + q.owner_fees_b) as i64;
}

const MAXIN: u64 = 1000000 * E8; // far from u64.MAX (mock-vm 1.3 crashes near it)
let QUOTED_D: u64 = 0;
const OUTS_B: u64[] =[1, 2, 3, 7, 99, 1001, 12345, 999999, E8 - 1, E8, 77 * E8 + 3, 1500 * E8];
const OUTS_A: u64[] = [1, 2, 3, 7, 99, 1001, 12345, 999999, E8 / 100 + 1, E8 / 3];

describe("rt-thief swap_exact_out rounding", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-thief-exactout-a: buying exact vUSDT amounts never shrinks k, pays exactly amount_out, books stay right", () => {
    const p = setup(300);
    for (let i = 0; i < OUTS_B.length; i++) {
      const kBefore = k(p);
      const quoted = p.get_quote_in(new pool.quote_in_arguments(VETH, VUSDT, OUTS_B[i])).value;
      authorize(ATTACKER);
      okCalls(2);
      const paid = p.swap_exact_out(new pool.swap_exact_out_arguments(ATTACKER, VETH, VUSDT, OUTS_B[i], MAXIN, new Uint8Array(0))).value;
      book();
      expect(paid).toBe(quoted, "rt-thief-exactout-a: paid differs from get_quote_in");
      expect(LAST_OUT_TO_ATTACKER).toBe(OUTS_B[i], "rt-thief-exactout-a: received != amount_out");
      expect(k(p) >= kBefore).toBe(true, "rt-thief-exactout-a: k shrank (LPs paid for rounding)");
      expect(booksOk(p)).toBe(true, "rt-thief-exactout-a: books != real balance");
    }
  });

  it("rt-thief-exactout-b: buying exact vETH amounts never shrinks k, pays exactly amount_out, books stay right", () => {
    const p = setup(1);
    for (let i = 0; i < OUTS_A.length; i++) {
      const kBefore = k(p);
      authorize(ATTACKER);
      okCalls(2);
      p.swap_exact_out(new pool.swap_exact_out_arguments(ATTACKER, VUSDT, VETH, OUTS_A[i], MAXIN, new Uint8Array(0)));
      book();
      expect(LAST_OUT_TO_ATTACKER).toBe(OUTS_A[i], "rt-thief-exactout-b: received != amount_out");
      expect(k(p) >= kBefore).toBe(true, "rt-thief-exactout-b: k shrank");
      expect(booksOk(p)).toBe(true, "rt-thief-exactout-b: books != real balance");
    }
  });

  it("rt-thief-exactout-c: buy exact then sell straight back never ends with more vETH", () => {
    const p = setup(1);
    let spent: u64 = 0, back: u64 = 0;
    for (let i = 0; i < 25; i++) {
      const x: u64 = 100000 + (i as u64) * 4099 * 1000 + (i as u64) * 7; // above the pool minimum (3 was refused: "amount too small")
      authorize(ATTACKER);
      okCalls(2);
      spent += p.swap_exact_out(new pool.swap_exact_out_arguments(ATTACKER, VETH, VUSDT, x, MAXIN, new Uint8Array(0))).value;
      book();
      authorize(ATTACKER);
      okCalls(2);
      back += p.swap(new pool.swap_arguments(ATTACKER, VUSDT, VETH, x, 0, new Uint8Array(0))).value;
      book();
    }
    expect(back <= spent).toBe(true, "rt-thief-exactout-c: round trips returned more vETH than they cost");
    expect(booksOk(p)).toBe(true, "rt-thief-exactout-c: books != real balance");
  });

  it("rt-thief-exactout-d: max_in one unit below the price is refused", () => {
    const p = setup(300);
    QUOTED_D = p.get_quote_in(new pool.quote_in_arguments(VETH, VUSDT, 12345 * 1000)).value; // global: no closures over locals
    expect(QUOTED_D > 1).toBe(true, "test setup: a real price");
    expect(() => {
      const p2 = new Pool(); authorize(ATTACKER); okCalls(2);
      p2.swap_exact_out(new pool.swap_exact_out_arguments(ATTACKER, VETH, VUSDT, 12345 * 1000, QUOTED_D - 1, new Uint8Array(0)));
    }).toThrow("rt-thief-exactout-d: paid less than the price");
  });
});
