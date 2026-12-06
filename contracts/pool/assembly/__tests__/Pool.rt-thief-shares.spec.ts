// RED-TEAM (THIEF), fix-check run 2026-12-05, Pool v4 (repo HEAD): transfer_shares double-spend / mint attempts.
//
// Attacks in plain words:
//   1. Move shares to yourself: transfer_shares reads both balances, then writes from and to (Pool.ts:812-820). If
//      from == to the second write (to = old + n) would overwrite the first (from = old - n): n shares minted.
//      Blocked by Pool.ts:806 ("from and to are the same wallet").
//   2. Spend the same shares twice: move them, then withdraw / exit / move them again from the old wallet.
//   3. Ring of transfers A -> B -> C -> A: shares must stay conserved (sum of holders + 1000 locked = total_shares).
//   4. After a move, the new holder withdraws: the pool's REAL token balance (tracked from the transfer calls the
//      pool makes) must still equal reserves + owner fees + claimable.
// Asserts the SAFE behaviour: every test fails if the attack works.
// Setup helpers copied from the repo's own pool-v4-transfer-shares.spec.ts (same addresses, same mock style).
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const NEW_WALLET = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const STRANGER = Base58.decode("1MbsVfNw6yzQqA8499d8KQj8qdLyRs8CXW");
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

// the pool contract's REAL token balances, from the token transfers it makes (module globals: no closures)
let BAL_A: i64 = 0; // VETH
let BAL_B: i64 = 0; // VUSDT
function book(): void {
  const l = MockVM.getCallContractArguments();
  for (let i = 0; i < l.length; i++) {
    const t = Protobuf.decode<pool.token_transfer_arguments>(l[i].args, pool.token_transfer_arguments.decode);
    let d: i64 = 0;
    if (Arrays.equal(t.to!, CONTRACT_ID)) d += t.value as i64;
    if (Arrays.equal(t.from!, CONTRACT_ID)) d -= t.value as i64;
    if (Arrays.equal(l[i].contract_id, VETH)) BAL_A += d;
    else if (Arrays.equal(l[i].contract_id, VUSDT)) BAL_B += d;
  }
  MockVM.clearCallContractArguments();
}

let SHARES: u64 = 0;
function setup(): Pool {
  BAL_A = 0; BAL_B = 0;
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
  MockVM.commitTransaction(); // mock-vm rolls a refused call back to the last commit
  return p;
}
function sharesOf(p: Pool, a: Uint8Array): u64 {
  return p.get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value;
}
function move(from: Uint8Array, to: Uint8Array, shares: u64): pool.transfer_shares_arguments {
  return new pool.transfer_shares_arguments(from, to, VETH, VUSDT, shares);
}
function heldShares(p: Pool): u64 {
  return sharesOf(p, OWNER) + sharesOf(p, USER) + sharesOf(p, NEW_WALLET) + sharesOf(p, STRANGER);
}

describe("rt-thief transfer_shares double spend", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-thief-shares-a: moving shares to yourself is refused (no shares minted by overlapping writes)", () => {
    setup();
    expect(() => {
      const p2 = new Pool(); authorize(USER);
      p2.transfer_shares(move(USER, USER, SHARES));
    }).toThrow("rt-thief-shares-a: a self-transfer must be refused (Pool.ts:806)");
  });

  it("rt-thief-shares-b: the old wallet can't withdraw shares it already moved", () => {
    const p = setup();
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0));
    }).toThrow("rt-thief-shares-b: moved shares withdrawn by the old wallet");
  });

  it("rt-thief-shares-c: the old wallet can't exit_liquidity shares it already moved", () => {
    const p = setup();
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(1);
      p2.exit_liquidity(new pool.exit_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0, VUSDT));
    }).toThrow("rt-thief-shares-c: moved shares exited by the old wallet");
  });

  it("rt-thief-shares-d: the old wallet can't move the same shares a second time", () => {
    const p = setup();
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER);
      p2.transfer_shares(move(USER, STRANGER, 1));
    }).toThrow("rt-thief-shares-d: shares moved twice");
  });

  it("rt-thief-shares-e: a ring of moves A->B->C->A conserves every share", () => {
    const p = setup();
    const total = p.get_pool(new pool.pair_arguments(VETH, VUSDT)).total_shares;
    expect(heldShares(p) + 1000).toBe(total, "test setup: all shares but the locked 1000 belong to a wallet");
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES - 7));
    authorize(NEW_WALLET);
    p.transfer_shares(move(NEW_WALLET, STRANGER, SHARES - 9));
    authorize(STRANGER);
    p.transfer_shares(move(STRANGER, USER, SHARES - 11));
    authorize(NEW_WALLET);
    p.transfer_shares(move(NEW_WALLET, USER, 2));
    authorize(STRANGER);
    p.transfer_shares(move(STRANGER, USER, 2));
    // USER: SHARES -> 7 -> SHARES-4 -> SHARES-2 -> SHARES; NEW_WALLET and STRANGER end at 0
    expect(sharesOf(p, USER)).toBe(SHARES, "rt-thief-shares-e: USER's own count");
    expect(sharesOf(p, NEW_WALLET) + sharesOf(p, STRANGER)).toBe(0, "rt-thief-shares-e: leftovers");
    expect(heldShares(p) + 1000).toBe(total, "rt-thief-shares-e: shares created or lost by moving them around");
    expect(p.get_pool(new pool.pair_arguments(VETH, VUSDT)).total_shares).toBe(total, "rt-thief-shares-e: total_shares changed");
  });

  it("rt-thief-shares-f: after a move and a withdrawal, the pool's real balance equals its books", () => {
    const p = setup();
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    authorize(NEW_WALLET);
    okCalls(2);
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(NEW_WALLET, VETH, VUSDT, SHARES, 0, 0));
    book();
    expect(r.amount_a <= 10 * E8).toBe(true, "rt-thief-shares-f: moved shares paid out more vETH than USER deposited");
    expect(r.amount_b <= 30000 * E8).toBe(true, "rt-thief-shares-f: moved shares paid out more vUSDT than USER deposited");
    const q = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(BAL_A).toBe((q.reserve_a + q.owner_fees_a) as i64, "rt-thief-shares-f: vETH books != real balance");
    expect(BAL_B).toBe((q.reserve_b + q.owner_fees_b) as i64, "rt-thief-shares-f: vUSDT books != real balance");
    expect(sharesOf(p, USER) + sharesOf(p, NEW_WALLET)).toBe(0, "rt-thief-shares-f: shares left behind after a full withdrawal");
  });
});
