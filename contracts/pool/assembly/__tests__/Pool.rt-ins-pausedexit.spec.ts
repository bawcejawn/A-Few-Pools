// Red-team INSIDER (A-Few-Pools, commit 89c4f22). Place at contracts/pool/assembly/__tests__/audit-bot/.
// Abuse tried: a hostile or compromised owner pauses the pools AND, while paused, raises the fee to 3% and its own
// cut to 20%, hoping to trap liquidity providers or skim their withdrawals; or pauses to block fee claims.
// Promises checked: Pool.ts header "The owner can pause swaps and deposits; remove_liquidity always works";
// README "withdrawals always work"; Terms 7 "pause trading and deposits (withdrawals always stay open)".
// Asserts the SAFE behaviour: while paused, after a max fee change, an LP's full withdrawal pays exactly its
// pro-rata share of the reserves (no fee on exit, owner fees untouched), and both the owner and the collector can
// still claim owner fees. Expected to PASS (regression guard for the promise).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const COLLECTOR = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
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
function mulDiv(a: u64, b: u64, c: u64): u64 {
  return u128.div(u128.mul(u128.fromU64(a), u128.fromU64(b)), u128.fromU64(c)).toU64();
}
function poolNow(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function freshWithFees(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  auth(USER);
  okCalls(2);
  p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 0, null)); // owner fees accrue
  return p;
}

describe("rt-ins pause cannot trap liquidity providers or fees", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("rt-ins-pausedexit-a: paused + max fee: an LP's full withdrawal is exactly pro-rata and owner fees are untouched", () => {
    const p = freshWithFees();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    auth(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VETH, VUSDT, 300, 2000));
    const before = poolNow(p);
    const shares = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    const expA = mulDiv(shares, before.reserve_a, before.total_shares);
    const expB = mulDiv(shares, before.reserve_b, before.total_shares);
    auth(USER);
    okCalls(2);
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, shares, 0, 0));
    expect(r.amount_a + r.amount_b).toBe(expA + expB, "rt-ins-pausedexit: withdrawal while paused after a fee change was not exactly pro-rata");
    const after = poolNow(p);
    expect(after.owner_fees_a).toBe(before.owner_fees_a, "rt-ins-pausedexit: withdrawal changed owner_fees_a");
    expect(after.owner_fees_b).toBe(before.owner_fees_b, "rt-ins-pausedexit: withdrawal changed owner_fees_b");
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(0);
  });

  it("rt-ins-pausedexit-b: paused: the owner can still claim owner fees", () => {
    const p = freshWithFees();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    const b = poolNow(p);
    expect(b.owner_fees_a + b.owner_fees_b > 0).toBe(true, "setup: owner fees accrued");
    auth(OWNER);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    const a = poolNow(p);
    expect(a.owner_fees_a + a.owner_fees_b).toBe(0, "rt-ins-pausedexit: owner fee claim did not work while paused");
  });

  it("rt-ins-pausedexit-c: paused: the collector can still claim owner fees into fee_to", () => {
    const p = freshWithFees();
    auth(OWNER);
    feesOn(p, new pool.fee_settings(COLLECTOR, COLLECTOR));
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    auth(COLLECTOR);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, USER)); // `to` is ignored for the collector
    const a = poolNow(p);
    expect(a.owner_fees_a + a.owner_fees_b).toBe(0, "rt-ins-pausedexit: collector fee claim did not work while paused");
  });
});
