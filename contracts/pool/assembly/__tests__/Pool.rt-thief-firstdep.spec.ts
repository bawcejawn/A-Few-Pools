// RED-TEAM (THIEF), fix-check run 2026-12-05, Pool v3 (live) / v4 (HEAD): first deposit on an empty pool.
//
// Attacks in plain words:
//   1. Classic share-inflation: be first in an empty pool with a tiny deposit, then make each share very valuable
//      so the next depositor's shares round down to (almost) nothing. Donations can't inflate the reserves here
//      (reserves are books, not token balances), MINIMUM_SHARES = 1000 are locked (Pool.ts:685-689), and
//      min_shares protects the victim.
//   2. Skewed first deposit (1e12 : 1): the victim's deposit is limited by the 1-unit side. add_liquidity keeps
//      the full amount_a when b_optimal rounds down (Pool.ts:691-699, same as Uniswap v2), so the victim donates
//      up to ONE unit of token B at the pool price. The test asserts that bound holds (nothing worse).
// Asserts the SAFE behaviour: every test fails if the attack works beyond the stated bound.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-thief-firstdep.spec.ts
import { Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const VICTIM = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const ATTACKER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");   // token_a
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh"); // token_b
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
function emptyPool(): Pool {
  const p = new Pool();
  authorize(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 30));
  MockVM.commitTransaction();
  return p;
}
function info(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }

describe("rt-thief first deposit", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-thief-first-a: a first deposit whose sqrt is <= 1000 is refused", () => {
    emptyPool();
    expect(() => {
      const p2 = new Pool(); authorize(ATTACKER); okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, 1000, 1000, 0));
    }).toThrow("rt-thief-first-a: dust first deposit accepted");
  });

  it("rt-thief-first-b: the smallest first deposit gets 1 share and the 1000 locked shares belong to nobody", () => {
    const p = emptyPool();
    authorize(ATTACKER);
    okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, 1001, 1001, 0));
    expect(r.shares).toBe(1, "rt-thief-first-b: first depositor minted more than sqrt - 1000");
    expect(info(p).total_shares).toBe(1001, "rt-thief-first-b: locked shares missing");
    // the attacker can only take out its own 1/1001
    authorize(ATTACKER);
    okCalls(2);
    const o = p.remove_liquidity(new pool.remove_liquidity_arguments(ATTACKER, VETH, VUSDT, 1, 0, 0));
    expect(o.amount_a <= 1 && o.amount_b <= 1).toBe(true, "rt-thief-first-b: more than 1/1001 paid out");
  });

  it("rt-thief-first-c: after a tiny first deposit, a normal victim deposit loses at most rounding dust", () => {
    const p = emptyPool();
    authorize(ATTACKER);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, 1001, 1001 * 3000, 0));
    // the attacker trades to make shares look expensive (it pays the fees itself)
    authorize(ATTACKER);
    okCalls(2);
    p.swap(new pool.swap_arguments(ATTACKER, VETH, VUSDT, 500, 1, new Uint8Array(0)));
    authorize(VICTIM);
    okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(VICTIM, VETH, VUSDT, 10 * E8, 30000 * E8, 1));
    authorize(VICTIM);
    okCalls(2);
    const o = p.remove_liquidity(new pool.remove_liquidity_arguments(VICTIM, VETH, VUSDT, r.shares, 0, 0));
    const q = info(p);
    // victim's loss valued in vETH at the pool price after: (paidA - gotA) + (paidB - gotB) * ra / rb
    const lossA = r.amount_a - o.amount_a;
    const lossB = r.amount_b - o.amount_b;
    const lossInA = u128.add(u128.fromU64(lossA), u128.div(u128.mul(u128.fromU64(lossB), u128.fromU64(q.reserve_a)), u128.fromU64(q.reserve_b)));
    // bound: one unit of each token at pool price + one share's worth, times 2 for the two roundings
    const unitB = q.reserve_a / q.reserve_b + 1;
    const share = q.reserve_a / q.total_shares + 1;
    expect(lossInA <= u128.fromU64(2 * (1 + unitB + share))).toBe(true, "rt-thief-first-c: victim lost more than rounding dust");
  });

  it("rt-thief-first-e: front-running a victim's first deposit at another price makes the victim's exact min_shares fail", () => {
    // the site's first-deposit flow (js/pools.js:923-932) sends min_shares = sqrt(a*b) - 1000 exactly
    const p = emptyPool();
    authorize(ATTACKER);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, 1 * E8, 1000 * E8, 0)); // 1 vETH = 1000 vUSDT
    MockVM.commitTransaction();
    expect(() => {
      // victim meant to open at 1 vETH = 3000 vUSDT: sqrt(1e8 * 3e11) - 1000 = 5477225575 - 1000
      const p2 = new Pool(); authorize(VICTIM); okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(VICTIM, VETH, VUSDT, 1 * E8, 3000 * E8, 5477225575 - 1000));
    }).toThrow("rt-thief-first-e: victim's 'first deposit' filled at the attacker's price");
  });

  it("rt-thief-first-d: skewed first deposit: the victim donates at most one unit of the 1-unit side at pool price", () => {
    const p = emptyPool();
    authorize(ATTACKER);
    okCalls(2);
    p.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, 1000000000000, 1, 0));
    authorize(VICTIM);
    okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(VICTIM, VETH, VUSDT, 1900000000000, 1, 1));
    const q = info(p);
    // value of the victim's shares in vETH at pool price vs what it paid
    const shareA = u128.div(u128.mul(u128.fromU64(r.shares), u128.fromU64(q.reserve_a)), u128.fromU64(q.total_shares));
    const shareB = u128.div(u128.mul(u128.fromU64(r.shares), u128.fromU64(q.reserve_b)), u128.fromU64(q.total_shares));
    const price = u128.div(u128.fromU64(q.reserve_a), u128.fromU64(q.reserve_b));
    const worth = u128.add(shareA, u128.mul(shareB, price));
    const paid = u128.add(u128.fromU64(r.amount_a), u128.mul(u128.fromU64(r.amount_b), price));
    const loss = paid > worth ? u128.sub(paid, worth) : u128.Zero;
    // documented bound (same as Uniswap v2): one unit of token B at pool price, plus share rounding
    expect(loss <= u128.add(price, u128.fromU64(q.reserve_a / q.total_shares + 2))).toBe(true, "rt-thief-first-d: loss above one B unit");
  });
});
