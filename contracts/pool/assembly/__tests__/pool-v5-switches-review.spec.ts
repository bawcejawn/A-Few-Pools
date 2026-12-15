// v5 security switches, review fixes (own file: as-pect runs out of room in one big file). Carl 2026-12-15: per-token pause, a pause-only guardian, optional outflow and price-move
// limits (OFF until the owner turns them on, bounded 5% to 90%), owner fee claims only to the owner or fee_to, and
// the 24-hour one-way upgrade delay. Withdrawals are never paused or limited.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const GUARD = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const FEE_TO = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
const NONE = new Uint8Array(0);

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
let lpShares: u64 = 0;
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  at(T0);
  caller(NONE);
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  new Pool().create_pool(new pool.create_pool_arguments(KOIN, VUSDT, 100));
  sign(LP); okCalls(2);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, KOIN, VUSDT, 100000 * E8, 1000 * E8, 0));
  MockVM.commitTransaction();
}
function swapEth(amountIn: u64): u64 {
  sign(LP); okCalls(2);
  const out = new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, amountIn, 0)).value;
  MockVM.commitTransaction();
  return out;
}
function has(list: Uint8Array[], a: Uint8Array): bool {
  for (let i = 0; i < list.length; i++) if (Base58.encode(list[i]) == Base58.encode(a)) return true;
  return false;
}
function eventImpacts(name: string, a: Uint8Array, b: Uint8Array): bool {
  const ev = MockVM.getEvents();
  let found = false;
  for (let i = 0; i < ev.length; i++) if (ev[i].name == name) { found = true; if (!(has(ev[i].impacted, a) && has(ev[i].impacted, b))) return false; }
  return found;
}
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function owner(): void { sign(OWNER); caller(NONE); }
function withGuardian(): void {
  setup();
  owner();
  new Pool().set_guardian(new pool.address(GUARD));
  MockVM.commitTransaction();
  expect(new Pool().get_guardian().value).toStrictEqual(GUARD);
}
const TOKEN_PAUSED = "paused: this token is paused (withdrawals still work)";
const OUTFLOW = "limit: this swap would take more out of the pool than the owner's outflow limit allows right now";
const PRICE = "limit: this swap would move the price more than the owner's price limit allows right now";

describe("pool v5 switches: review fixes", () => {
  it("swap_exact_out is limited too, and exit_liquidity never is", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(2500, 0, 0));
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VETH, VUSDT, 9000 * E8, 100 * E8)); }, OUTFLOW);
    sign(LP); okCalls(2);
    new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VETH, VUSDT, 3000 * E8, 100 * E8));
    MockVM.commitTransaction();
    // the LP leaves with 95% of the shares through the single-sided exit: never limited
    sign(LP); okCalls(1);
    new Pool().exit_liquidity(new pool.exit_liquidity_arguments(LP, VETH, VUSDT, lpShares * 95 / 100, 0, 0, VETH));
    MockVM.commitTransaction();
    expect(new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, LP)).value).toBe(lpShares - lpShares * 95 / 100);
  });

  it("the price limit works with huge reserves (no silent u128 wrap)", () => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    at(T0); caller(NONE);
    sign(CONTRACT_ID);
    new Pool().initialize(new pool.initialize_arguments(OWNER));
    sign(OWNER);
    new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    const HUGE: u64 = 9000000000000000000; // 9e18 raw on each side: reserve_a * reserve_b is about 8e37
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, HUGE, HUGE, 0));
    MockVM.commitTransaction();
    owner();
    new Pool().set_limits(new pool.limits(0, 1500, 0));
    MockVM.commitTransaction();
    // a ~1% move: allowed
    sign(LP); okCalls(2);
    new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, HUGE / 200, 0));
    MockVM.commitTransaction();
    // a ~40% move: refused
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, HUGE / 4, 0)); }, PRICE);
  });

  it("an owner handover removes the old owner's guardian", () => {
    withGuardian();
    owner();
    new Pool().propose_owner(new pool.propose_owner_arguments(OTHER));
    MockVM.commitTransaction();
    sign(OTHER); caller(NONE);
    MockVM.clearEvents(); // (a long event list overflows the mock's read buffer)
    new Pool().accept_owner();
    expect(eventImpacts("pool.guardian_event", CONTRACT_ID, OTHER)).toBe(true);
    MockVM.commitTransaction();
    expect(new Pool().get_guardian().value!.length).toBe(0);
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_paused(new pool.bool_value(true)); }, "only the owner or the guardian can pause");
  });

  it("turning limits off and back on starts a fresh window (no stale start after liquidity left)", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(2500, 0, 0));
    MockVM.commitTransaction();
    expect(swapEth(E8 / 10) > 0).toBe(true); // opens a window at the full pool size
    owner();
    new Pool().set_limits(new pool.limits(0, 0, 0));
    MockVM.commitTransaction();
    // while off, the LP takes out 80%: not rescaled
    sign(LP); okCalls(2);
    new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, lpShares * 8 / 10, 0, 0));
    MockVM.commitTransaction();
    at(T0 + 60 * 1000);
    owner();
    new Pool().set_limits(new pool.limits(2500, 0, 0));
    MockVM.commitTransaction();
    expect(new Pool().get_limits().set_at_s).toBe((T0 + 60 * 1000) / 1000);
    // the same hour: a small swap goes through, measured from now, not from the old, larger start
    expect(swapEth(E8 / 100) > 0).toBe(true);
    expect(new Pool().get_limit_state(new pool.pair_arguments(VETH, VUSDT)).start_s).toBe((T0 + 60 * 1000) / 1000);
  });

  it("pause and token pause events name the contract and the owner, so the bot's watch sees them", () => {
    setup();
    MockVM.clearEvents();
    owner();
    new Pool().set_paused(new pool.bool_value(true));
    expect(eventImpacts("pool.paused_event", CONTRACT_ID, OWNER)).toBe(true);
    MockVM.commitTransaction();
    MockVM.clearEvents();
    owner();
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    expect(eventImpacts("pool.token_paused_event", CONTRACT_ID, OWNER)).toBe(true);
    MockVM.commitTransaction();
  });
});
