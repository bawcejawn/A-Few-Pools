// RED-TEAM (THIEF), fix-check run 2026-12-05, Pool v3 (live) / v4 (HEAD): exit_liquidity + claim_balance.
//
// Attacks in plain words:
//   1. Claim a held-back balance twice (claim_balance removes the entry before paying, Pool.ts:855-857).
//   2. Claim someone else's held-back balance (claim_balance needs `account`'s authority, Pool.ts:850).
//   3. Name a third token as hold_token so nothing is paid and nothing is owed (Pool.ts:748).
//   4. Exit from two pools that share a token: the claimable balances add up per token + account
//      (Pool.ts:337-342); the sum must be paid once, never per pool.
//   5. Conservation: after exit + claim the pool's REAL token balance (from the transfers it makes) equals
//      reserves + owner fees + claimable. Nothing is double-counted or stranded.
// Asserts the SAFE behaviour: every test fails if the attack works.
// Setup helpers copied from the repo's own Pool.v3-single-sided-exit.spec.ts (same addresses, same mock style).
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const STRANGER = Base58.decode("1MbsVfNw6yzQqA8499d8KQj8qdLyRs8CXW");
// VETH sorts before VUSDT, so pool.token_a = VETH
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const KOIN = Base58.decode("15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL");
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

// the pool contract's REAL vETH / vUSDT balances, from the token transfers it makes (module globals: no closures)
let BAL_A: i64 = 0; // VETH
let BAL_B: i64 = 0; // VUSDT
let PAID_TO_USER_B: i64 = 0; // vUSDT the pool sent to USER
function book(): void {
  const l = MockVM.getCallContractArguments();
  for (let i = 0; i < l.length; i++) {
    const t = Protobuf.decode<pool.token_transfer_arguments>(l[i].args, pool.token_transfer_arguments.decode);
    let d: i64 = 0;
    if (Arrays.equal(t.to!, CONTRACT_ID)) d += t.value as i64;
    if (Arrays.equal(t.from!, CONTRACT_ID)) d -= t.value as i64;
    if (Arrays.equal(l[i].contract_id, VETH)) BAL_A += d;
    else if (Arrays.equal(l[i].contract_id, VUSDT)) {
      BAL_B += d;
      if (Arrays.equal(t.from!, CONTRACT_ID) && Arrays.equal(t.to!, USER)) PAID_TO_USER_B += t.value as i64;
    }
  }
  MockVM.clearCallContractArguments();
}

let SHARES: u64 = 0;
function setup(): Pool {
  BAL_A = 0; BAL_B = 0; PAID_TO_USER_B = 0;
  const p = new Pool();
  authorize(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  authorize(OWNER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  book();
  authorize(USER);
  okCalls(2);
  SHARES = p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  book();
  // some trading so owner fees exist too
  authorize(STRANGER);
  okCalls(2);
  p.swap(new pool.swap_arguments(STRANGER, VETH, VUSDT, E8, 1, new Uint8Array(0)));
  book();
  authorize(USER);
  okCalls(1);
  p.exit_liquidity(new pool.exit_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0, VUSDT));
  book();
  MockVM.commitTransaction(); // mock-vm rolls a refused call back to the last commit
  return p;
}
function claimable(p: Pool, token: Uint8Array, a: Uint8Array): u64 {
  return p.get_claimable(new pool.claimable_arguments(token, a)).value;
}

describe("rt-thief exit_liquidity and claim_balance", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-thief-claim-a: books equal the real balance after exit (claimable counted once)", () => {
    const p = setup();
    const q = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const owed = claimable(p, VUSDT, USER);
    expect(owed > 0).toBe(true, "test setup: something is held back");
    expect(BAL_A).toBe((q.reserve_a + q.owner_fees_a) as i64, "rt-thief-claim-a: vETH books != real balance");
    expect(BAL_B).toBe((q.reserve_b + q.owner_fees_b + owed) as i64, "rt-thief-claim-a: vUSDT books != real balance");
  });

  it("rt-thief-claim-b: a claim pays exactly the held amount and the books still add up", () => {
    const p = setup();
    const owed = claimable(p, VUSDT, USER);
    authorize(USER);
    okCalls(1);
    const got = p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER)).value;
    book();
    expect(got).toBe(owed, "rt-thief-claim-b: claim paid a different amount");
    expect(PAID_TO_USER_B).toBe(owed as i64, "rt-thief-claim-b: token transfer != claimable");
    expect(claimable(p, VUSDT, USER)).toBe(0, "rt-thief-claim-b: claimable not cleared");
    const q = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(BAL_B).toBe((q.reserve_b + q.owner_fees_b) as i64, "rt-thief-claim-b: vUSDT books != real balance after the claim");
  });

  it("rt-thief-claim-c: a second claim of the same balance is refused", () => {
    const p = setup();
    authorize(USER);
    okCalls(1);
    p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, STRANGER));
    }).toThrow("rt-thief-claim-c: claimed twice");
  });

  it("rt-thief-claim-d: a stranger can't claim USER's held-back balance to itself", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(STRANGER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, STRANGER));
    }).toThrow("rt-thief-claim-d: stranger claimed USER's balance");
  });

  it("rt-thief-claim-e: the pool owner can't claim USER's held-back balance either", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(OWNER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, OWNER));
    }).toThrow("rt-thief-claim-e: owner claimed USER's balance");
  });

  it("rt-thief-claim-f: a stranger claiming for itself has nothing to claim", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(STRANGER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, STRANGER, STRANGER));
    }).toThrow("rt-thief-claim-f: stranger got paid with no claimable balance");
  });

  it("rt-thief-claim-g: hold_token must be one of the pair (no exit that pays nothing and owes nothing)", () => {
    expect(() => {
      // fresh pool with OWNER's liquidity only; OWNER tries to burn shares holding a third token
      const p = new Pool();
      authorize(CONTRACT_ID);
      p.initialize(new pool.initialize_arguments(OWNER));
      authorize(OWNER);
      p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
      authorize(OWNER);
      okCalls(2);
      p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
      authorize(OWNER);
      okCalls(2);
      p.exit_liquidity(new pool.exit_liquidity_arguments(OWNER, VETH, VUSDT, 1000000, 0, 0, KOIN));
    }).toThrow("rt-thief-claim-g: a third token accepted as hold_token");
  });

  it("rt-thief-claim-h: claimable from two pools of the same token is paid once in total", () => {
    const p = setup();
    const first = claimable(p, VUSDT, USER);
    // second pool KOIN / vUSDT, USER provides and exits holding vUSDT again
    authorize(OWNER);
    p.create_pool(new pool.create_pool_arguments(KOIN, VUSDT, 100));
    authorize(USER);
    okCalls(2);
    const s2 = p.add_liquidity(new pool.add_liquidity_arguments(USER, KOIN, VUSDT, 1000 * E8, 200 * E8, 0)).shares;
    authorize(USER);
    okCalls(1);
    const r2 = p.exit_liquidity(new pool.exit_liquidity_arguments(USER, KOIN, VUSDT, s2, 0, 0, VUSDT));
    const total = claimable(p, VUSDT, USER);
    expect(total).toBe(first + r2.amount_b, "rt-thief-claim-h: claimable is not the sum of both exits");
    authorize(USER);
    okCalls(1);
    const got = p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER)).value;
    expect(got).toBe(total, "rt-thief-claim-h: one claim pays the whole sum");
    expect(claimable(p, VUSDT, USER)).toBe(0, "rt-thief-claim-h: something left to claim again");
  });
});
