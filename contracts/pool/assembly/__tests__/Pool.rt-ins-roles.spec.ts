// Red-team INSIDER: what the owner wallet and the fee collector can do to LPs.
// Place at contracts/pool/assembly/__tests__/audit-bot/Pool.rt-ins-roles.spec.ts
// Asserts the PROMISED behaviour ("No function lets anyone take other people's deposits",
// "fee fixed forever", "fees go to fee_to, which only the owner can set").
// Expected failures are each in their own `it` (a failed call inside toThrow leaves the reentrancy lock set).
import { Base58, MockVM, System, authority, chain, system_calls, value } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const COLLECTOR = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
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
function remaining(): i32 {
  const l = System.getObject<string, value.list_type>(MockVM.METADATA_SPACE, "call_contract_results", value.list_type.decode);
  return l ? l.values.length : 0;
}
// pool owned by OWNER, liquidity from USER (the LP victim), one trade by OTHER so owner fees exist
function setupWithLp(): Pool {
  const p = new Pool();
  authorize([CONTRACT_ID]);
  p.initialize(new pool.initialize_arguments(OWNER));
  authorize([OWNER]);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 300));
  authorize([USER]);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
  authorize([OTHER]);
  okCalls(2);
  p.swap(new pool.swap_arguments(OTHER, VUSDT, VETH, 3000 * E8, 0, new Uint8Array(0)));
  return p;
}

describe("Pool rt-ins roles", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("rt-ins owner powers leave the LP's shares and reserves untouched", () => {
    const p = setupWithLp();
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const lpShares = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    expect(lpShares > 0).toBe(true, "LP holds shares");
    // the owner uses every power it has: fee settings to itself, a claim (v5: only to the owner or fee_to), a new pool
    authorize([OWNER]);
    p.set_fee_settings(new pool.fee_settings(OWNER, OWNER));
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    p.create_pool(new pool.create_pool_arguments(VETH, OTHER, 1));
    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.reserve_a).toBe(before.reserve_a, "owner actions must not move reserve_a");
    expect(after.reserve_b).toBe(before.reserve_b, "owner actions must not move reserve_b");
    expect(after.total_shares).toBe(before.total_shares, "owner actions must not change total shares");
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(lpShares, "LP shares unchanged");
    expect(after.owner_fees_a + after.owner_fees_b).toBe(0, "owner can only take the set-aside owner fees");
    // the LP can still take everything out
    authorize([USER]);
    okCalls(2);
    p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, lpShares, 0, 0));
    expect(remaining()).toBe(0, "LP withdrawal paid both tokens");
    expect(p.get_pool(new pool.pair_arguments(VETH, VUSDT)).total_shares).toBe(1000, "only the locked shares remain");
  });

  it("rt-ins owner cannot remove liquidity for the LP", () => {
    const p = setupWithLp();
    const lpShares = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, 1, 0, 0));
    }).toThrow("owner must not burn the LP's shares");
    expect(p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value).toBe(lpShares, "LP shares unchanged");
  });

  it("rt-ins owner cannot swap with the LP as from", () => {
    setupWithLp();
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      okCalls(2);
      p2.swap(new pool.swap_arguments(USER, VUSDT, VETH, 10 * E8, 0, OWNER));
    }).toThrow("owner must not spend another account's tokens");
  });

  it("rt-ins fee and owner share stay fixed after every owner action", () => {
    const p = setupWithLp();
    authorize([OWNER]);
    p.set_fee_settings(new pool.fee_settings(COLLECTOR, COLLECTOR));
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VUSDT, VETH, OWNER));
    const info = p.get_pool(new pool.pair_arguments(VUSDT, VETH));
    expect(info.fee_bps).toBe(300, "fee fixed at creation");
    expect(info.owner_share_bps).toBe(1000, "owner share fixed at 10% of the fee");
  });

  it("rt-ins owner cannot re-create a pool to change its fee", () => {
    setupWithLp();
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([OWNER]);
      p2.create_pool(new pool.create_pool_arguments(VUSDT, VETH, 1));
    }).toThrow("an existing pool's fee must never change");
  });

  it("rt-ins collector cannot change fee_to", () => {
    const p = setupWithLp();
    authorize([OWNER]);
    p.set_fee_settings(new pool.fee_settings(OWNER, COLLECTOR)); // fee_to = OWNER, collector = COLLECTOR
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([COLLECTOR]);
      p2.set_fee_settings(new pool.fee_settings(COLLECTOR, COLLECTOR));
    }).toThrow("only the owner sets fee_to");
    const fs = p.get_fee_settings();
    expect(Base58.encode(fs.fee_to!)).toBe(Base58.encode(OWNER), "fee_to still the owner's choice");
  });

  it("rt-ins collector claim empties only owner fees", () => {
    const p = setupWithLp();
    authorize([OWNER]);
    p.set_fee_settings(new pool.fee_settings(OWNER, COLLECTOR));
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    authorize([COLLECTOR]);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, COLLECTOR));
    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.reserve_a).toBe(before.reserve_a, "collector claim must not touch reserve_a");
    expect(after.reserve_b).toBe(before.reserve_b, "collector claim must not touch reserve_b");
    expect(after.owner_fees_a + after.owner_fees_b).toBe(0, "owner fees paid out");
  });

  it("rt-ins collector cannot create pools", () => {
    const p = setupWithLp();
    authorize([OWNER]);
    p.set_fee_settings(new pool.fee_settings(OWNER, COLLECTOR));
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([COLLECTOR]);
      p2.create_pool(new pool.create_pool_arguments(VETH, OTHER, 300));
    }).toThrow("collector is not the owner");
  });

  it("rt-ins owner cannot be replaced by initialize, even with the contract key", () => {
    const p = setupWithLp();
    MockVM.commitTransaction(); // AB-036: save setup so the refused call below rolls back only itself
    expect(() => {
      const p2 = new Pool();
      authorize([CONTRACT_ID, OWNER]);
      p2.initialize(new pool.initialize_arguments(OTHER));
    }).toThrow("initialize runs once; there is no owner handover entry point");
    expect(Base58.encode(p.get_owner().value!)).toBe(Base58.encode(OWNER), "owner unchanged");
  });
});
