// Audit Bot red-team (SABOTEUR) attack test, A-Few-Pools commit 77b1bd6.
// Brought in with its fix (pool v5, audit 2026-12-09 AB-064).
//
// Attack: a WASM trap AFTER _enter() that any wallet can trigger with no tokens, only mana.
// swap() checks amount_in != 0 and then takes the GLOBAL reentrancy lock (Pool.ts:968-969). _swapCore ->
// _quote (Pool.ts:934-945) then computes
//     out = mulDiv(inAfterFee, rout, rin + inAfterFee)
// with a plain u64 addition. If amount_in is chosen so that inAfterFee == 2^64 - rin, the sum wraps to exactly 0 and
// mulDiv divides a u128 by zero (Pool.ts:105-109): as-bignum throws, which the release build ("use": ["abort="],
// asconfig.json) turns into `unreachable` = a WASM trap, not System.revert. The token transfer comes later
// (Pool.ts:1050), so the attacker needs no balance at all.
// Reachable when the in-side reserve rin >= ~2^64 * fee_bps / 10000 raw units (1% fee: 1.8e17 raw = 1.8e9 tokens at
// 8 decimals; 0.3%: 5.5e8 tokens; 0.01%: 1.8e7 tokens) -- typical for a launched meme token, and the attacker can
// raise rin cheaply by swapping a cheap token in first.
// The owner measured that a called contract that ENDS IN A FAILURE keeps its storage writes when its caller ignores
// the failure. An attacker contract calls pool.swap(from = itself, amount_in = the wrap value), ignores the code and
// finishes: the lock stays 1, so swap/add/remove/exit/transfer_shares/claim_balance/claim_owner_fees of EVERY pool
// fail with "reentrancy" forever, LPs can't withdraw, and every ShareLock.unlock (it calls transfer_shares) fails too.
// A plain re-upload does not help: the lock lives in storage space 3, so the new code must clear it on purpose.
//
// MockVM keeps writes after a throw (like the traplock spec), so this test shows the lock state after the bad call.
// Asserts the SAFE behaviour (AB-008 rule: every input-driven refusal happens BEFORE the lock): FAILS while the
// wrapped sum is computed after _enter(); PASSES once amount_in is bounded before the lock (e.g. refuse
// amount_in > u64.MAX - reserve_in, or quote before _enter) and _quote uses addChecked(rin, inAfterFee).
import { Arrays, Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
// (auditor: a module global, because AssemblyScript has no closures)
let AMT: u64 = 0;

// addresses copied unchanged from the repo's own test (assembly/__tests__/pool.spec.ts)
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // attacker (holds nothing)
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");  // plays the big-supply launch token
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function authorize(accounts: Uint8Array[]): void {
  const auths: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
  MockVM.setAuthorities(auths);
}
function setup(feeBps: u32, bigSide: u64, otherSide: u64): Pool {
  const p = new Pool();
  authorize([CONTRACT_ID]);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize([OWNER]);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, feeBps));
  authorize([OWNER]);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, bigSide, otherSide, 0));
  return p;
}
// the pool's fee, rounded up exactly like Pool.ts mulDivUp(amountIn, fee_bps, 10000)
function feeUp(a: u64, f: u64): u64 {
  return u128.div(u128.add(u128.mul(u128.fromU64(a), u128.fromU64(f)), u128.fromU64(9999)), u128.fromU64(10000)).toU64();
}
// the amount_in whose after-fee part makes reserve_in + inAfterFee wrap to exactly 0 (0 = none found)
function wrapAmount(rin: u64, f: u64): u64 {
  const T: u64 = (u64.MAX_VALUE - rin) + 1; // 2^64 - rin
  const a0 = u128.div(u128.mul(u128.fromU64(T), u128.fromU64(10000)), u128.fromU64(10000 - f)).toU64();
  for (let a: u64 = a0 - 40; a <= a0 + 40; a++) if (a - feeUp(a, f) == T) return a;
  return 0;
}
function reserveOf(p: Pool, token: Uint8Array): u64 {
  const o = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
  return Arrays.equal(token, o.token_a!) ? o.reserve_a : o.reserve_b;
}

describe("RT-SAB wraptrap: a swap whose quote wraps must not leave the global lock set", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-saboteur-wraptrap 1% pool, 2^62 raw of the launch token: lock stays 0", () => {
    const p = setup(100, 4611686018427387904, 300000 * E8);
    const rin = reserveOf(p, VETH);
    AMT = wrapAmount(rin, 100);
    expect(AMT).toBeGreaterThan(0, "precondition: an amount_in exists that wraps reserve_in + inAfterFee to 0");
    expect(new Pool().lock.get()!.value).toBe(0, "precondition: lock free after the seed deposit");

    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(OTHER, VETH, VUSDT, AMT, 0, new Uint8Array(0)));
    }).toThrow("the wrapping swap must be refused");

    expect(new Pool().lock.get()!.value).toBe(0,
      "RT-SAB-wraptrap: a swap with amount_in = 2^64 - reserve_in (+fee) trapped (u128 division by zero) AFTER _enter; with an attacker contract ignoring the failure the global lock stays 1 and every pool is frozen");
  });

  // AB-064, second half: the quote's own sum is checked. amount_in = u64.MAX wraps reserve_in + inAfterFee to a
  // NONZERO value here, so an unchecked sum would quietly answer a made-up quote instead of refusing.
  it("rt-saboteur-wraptrap: a quote whose sum would wrap is refused, never answered", () => {
    setup(100, 4611686018427387904, 300000 * E8);
    expect(() => {
      new Pool().get_quote(new pool.quote_arguments(VETH, VUSDT, u64.MAX_VALUE));
    }).toThrow("a quote whose reserve + amount wraps must be refused (addChecked)");
  });

  it("rt-saboteur-wraptrap 0.3% pool, 1e9 tokens (8 decimals) of reserve: lock stays 0", () => {
    const p = setup(30, 1000000000 * E8, 50000 * E8);
    const rin = reserveOf(p, VETH);
    AMT = wrapAmount(rin, 30);
    expect(AMT).toBeGreaterThan(0, "precondition: a 1e9-token reserve at 0.3% is enough to hit the wrap");

    expect(() => {
      const p2 = new Pool();
      authorize([OTHER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(OTHER, VETH, VUSDT, AMT, 0, new Uint8Array(0)));
    }).toThrow("the wrapping swap must be refused");

    expect(new Pool().lock.get()!.value).toBe(0,
      "RT-SAB-wraptrap: realistic launch-pool reserve; the wrap trap left the global reentrancy lock set");
  });
});
