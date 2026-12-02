// RED-TEAM (THIEF): rounding / dust extraction by add_liquidity -> remove_liquidity round trips and dust swaps.
//
// Attack in plain words:
//   Deposit odd amounts so share minting rounds in the depositor's favour, then withdraw at once and keep the
//   rounding gain; or swap dust amounts back and forth hoping the fee rounds to zero. Repeat to drain LPs.
//   Pool.ts floors minted shares (291-293), floors withdrawals (333-334) and rounds the swap fee UP (368),
//   so this is expected to be BLOCKED; this file is a regression guard.
//
// SAFE behaviour asserted: a round trip never returns more than was put in, and dust swaps never shrink k.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls, u128 } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const ATTACKER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");

const E8: u64 = 100000000;

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function authorizeOne(account: Uint8Array): void {
  const auths: MockVM.MockAuthority[] = [];
  auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(auths);
}
function freshPool(): Pool {
  const p = new Pool();
  authorizeOne(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorizeOne(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 30));
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 3 * E8 + 7, 9001 * E8 + 13, 0));
  return p;
}

describe("rt-thief rounding round trips", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("add then remove at once never returns more than was deposited", () => {
    const p = freshPool();
    let i: u64 = 0;
    let gainA = false;
    let gainB = false;
    while (i < 20) {
      const a: u64 = 1234567 + i * 7919;
      const b: u64 = 99999999 + i * 104729;
      authorizeOne(ATTACKER);
      okCalls(2);
      const r = p.add_liquidity(new pool.add_liquidity_arguments(ATTACKER, VETH, VUSDT, a, b, 0));
      authorizeOne(ATTACKER);
      okCalls(2);
      const o = p.remove_liquidity(new pool.remove_liquidity_arguments(ATTACKER, VETH, VUSDT, r.shares, 0, 0));
      if (o.amount_a > r.amount_a) gainA = true;
      if (o.amount_b > r.amount_b) gainB = true;
      i++;
    }
    expect(gainA || gainB).toBe(false, "ATTACK WORKS: add/remove round trip returned more than deposited (rounding extraction)");
  });

  it("dust swaps back and forth never shrink the constant product", () => {
    const p = freshPool();
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const kBefore = u128.mul(u128.fromU64(before.reserve_a), u128.fromU64(before.reserve_b));
    let i: i32 = 0;
    while (i < 20) {
      authorizeOne(ATTACKER);
      okCalls(2);
      p.swap(new pool.swap_arguments(ATTACKER, VUSDT, VETH, 400000 + (i as u64), 1, new Uint8Array(0)));
      authorizeOne(ATTACKER);
      okCalls(2);
      p.swap(new pool.swap_arguments(ATTACKER, VETH, VUSDT, 400 + (i as u64), 1, new Uint8Array(0)));
      i++;
    }
    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const kAfter = u128.mul(u128.fromU64(after.reserve_a), u128.fromU64(after.reserve_b));
    expect(kAfter >= kBefore).toBe(true, "ATTACK WORKS: dust swaps reduced k (fee rounding extraction)");
  });
});
