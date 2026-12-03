// AB-031: a frozen token must not trap the other side of its pools. exit_liquidity pays one token now and keeps the
// other (the one the provider names in hold_token) as a claimable balance, without calling the held token at all.
// (On a real Koinos chain a refused token transfer can't be caught safely; integration/exit.js shows why.)
import { Arrays, Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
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
// the token contracts called since the last okCalls
function calls(): i32 { return MockVM.getCallContractArguments().length; }
function called(token: Uint8Array): bool {
  const l = MockVM.getCallContractArguments();
  for (let i = 0; i < l.length; i++) if (Arrays.equal(l[i].contract_id, token)) return true;
  return false;
}

let SHARES: u64 = 0;
function setup(): Pool {
  const p = new Pool();
  authorize(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  authorize(OWNER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  authorize(USER);
  okCalls(2);
  SHARES = p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  MockVM.commitTransaction(); // save setup: mock-vm rolls a refused call back to the last commit
  return p;
}
function claimable(p: Pool, token: Uint8Array, a: Uint8Array): u64 {
  return p.get_claimable(new pool.claimable_arguments(token, a)).value;
}
function exitArgs(from: Uint8Array, shares: u64, hold: Uint8Array): pool.exit_liquidity_arguments {
  return new pool.exit_liquidity_arguments(from, VETH, VUSDT, shares, 0, 0, hold);
}

describe("AB-031 emergency single-sided exit", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("v3-exit-a: holding vUSDT pays only vETH, burns the shares and keeps the vUSDT claimable", () => {
    const p = setup();
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    authorize(USER);
    okCalls(2);
    const r = p.exit_liquidity(exitArgs(USER, SHARES, VUSDT));
    expect(calls()).toBe(1, "exactly one token call");
    expect(called(VETH) && !called(VUSDT)).toBe(true, "vETH paid; the held vUSDT is not called at all");
    expect(r.amount_a > 0 && r.amount_b > 0).toBe(true);
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(0, "shares burned");
    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.reserve_a).toBe(before.reserve_a - r.amount_a, "vETH left the reserves");
    expect(after.reserve_b).toBe(before.reserve_b - r.amount_b, "vUSDT left the reserves (now owed, not pooled)");
    expect(claimable(p, VUSDT, USER)).toBe(r.amount_b, "the held vUSDT is claimable by the provider");
    expect(claimable(p, VETH, USER)).toBe(0, "the paid side is not also credited");
    expect(claimable(p, VUSDT, OTHER)).toBe(0);
  });

  it("v3-exit-b: the same withdrawal through remove_liquidity and exit_liquidity owes the same amounts", () => {
    const p = setup();
    authorize(USER);
    okCalls(2);
    const r1 = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, SHARES / 2, 0, 0));
    MockVM.rollbackTransaction(); // back to the same starting state
    authorize(USER);
    okCalls(2);
    const r2 = p.exit_liquidity(exitArgs(USER, SHARES / 2, VETH));
    expect(calls() == 1 && called(VUSDT) && !called(VETH)).toBe(true, "only vUSDT was called");
    expect(r2.amount_a).toBe(r1.amount_a);
    expect(r2.amount_b).toBe(r1.amount_b);
    expect(claimable(p, VETH, USER)).toBe(r2.amount_a);
  });

  it("v3-exit-c: hold_token must be one of the pair; mins and authority still apply", () => {
    const p = setup();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.exit_liquidity(exitArgs(USER, SHARES, KOIN));
    }).toThrow("a token outside the pair must be refused");
    expect(() => {
      const p2 = new Pool(); authorize(OTHER); okCalls(2);
      p2.exit_liquidity(exitArgs(USER, SHARES, VUSDT));
    }).toThrow("OTHER must not exit USER's liquidity");
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.exit_liquidity(new pool.exit_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, u64.MAX_VALUE, VETH));
    }).toThrow("min_b still applies to the held side");
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.exit_liquidity(exitArgs(USER, SHARES + 1, VETH));
    }).toThrow("more shares than owned");
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(SHARES, "shares untouched");
  });

  it("v3-exit-d: only the provider can claim; it can send to any address; a second claim is refused", () => {
    const p = setup();
    authorize(USER);
    okCalls(1);
    const owed = p.exit_liquidity(exitArgs(USER, SHARES, VUSDT)).amount_b;
    MockVM.commitTransaction();

    expect(() => {
      const p2 = new Pool(); authorize(OTHER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, OTHER));
    }).toThrow("OTHER must not claim USER's balance");
    expect(claimable(p, VUSDT, USER)).toBe(owed, "still owed after the refused claim");

    authorize(USER);
    okCalls(1);
    expect(p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, OTHER)).value).toBe(owed, "paid out to the chosen address");
    expect(calls() == 1 && called(VUSDT)).toBe(true, "one vUSDT transfer");
    expect(claimable(p, VUSDT, USER)).toBe(0, "balance cleared");
    // the claim released the reentrancy lock: the pool still works afterwards
    authorize(OWNER);
    okCalls(2);
    p.remove_liquidity(new pool.remove_liquidity_arguments(OWNER, VETH, VUSDT, 1000, 0, 0));
    MockVM.commitTransaction();

    expect(() => {
      const p3 = new Pool(); authorize(USER); okCalls(1);
      p3.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER));
    }).toThrow("nothing left to claim");
  });

  it("v3-exit-e: a claim the token refuses is refused as a whole; the balance stays", () => {
    const p = setup();
    authorize(USER);
    okCalls(1);
    const owed = p.exit_liquidity(exitArgs(USER, SHARES, VUSDT)).amount_b;
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER);
      // empty message: mock-vm 1.3.0 hands the caller the message as raw text where the chain sends an encoded error
      MockVM.setCallContractResults([new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("")))]);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER));
    }).toThrow("still frozen: must revert");
    expect(claimable(p, VUSDT, USER)).toBe(owed);
  });

  it("v3-exit-f: exit and claim both work while the pool is paused", () => {
    const p = setup();
    authorize(OWNER);
    p.set_paused(new pool.bool_value(true));
    authorize(USER);
    okCalls(1);
    const owed = p.exit_liquidity(exitArgs(USER, SHARES, VUSDT)).amount_b;
    authorize(USER);
    okCalls(1);
    expect(p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, USER)).value).toBe(owed);
  });

  it("v3-exit-g: owed amounts add up across exits", () => {
    const p = setup();
    authorize(USER);
    okCalls(1);
    const r1 = p.exit_liquidity(exitArgs(USER, SHARES / 2, VUSDT)).amount_b;
    authorize(USER);
    okCalls(1);
    const r2 = p.exit_liquidity(exitArgs(USER, SHARES - SHARES / 2, VUSDT)).amount_b;
    expect(claimable(p, VUSDT, USER)).toBe(r1 + r2);
  });

  it("v3-exit-h: remove_liquidity is still all-or-nothing: a refused token refuses the whole withdrawal", () => {
    const p = setup();
    expect(() => {
      const p2 = new Pool(); authorize(USER);
      MockVM.setCallContractResults([OK, new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("")))]);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0));
    }).toThrow("a refused transfer must revert remove_liquidity");
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(SHARES);
    expect(claimable(p, VETH, USER) + claimable(p, VUSDT, USER)).toBe(0, "nothing credited");
  });
});
