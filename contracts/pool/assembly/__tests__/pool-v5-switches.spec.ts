// v5 security switches (Carl 2026-12-15): per-token pause, a pause-only guardian, optional outflow and price-move
// limits (OFF until the owner turns them on, bounded 5% to 90%), owner fee claims only to the owner or fee_to, and
// the 24-hour one-way upgrade delay. Withdrawals are never paused or limited.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { upArgs, withUpload } from "./upgrade-helpers";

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

describe("pool v5 switches: defaults", () => {
  it("everything ships OFF: no limits, no guardian, no token paused, and a large swap goes through", () => {
    setup();
    const l = new Pool().get_limits();
    expect(l.outflow_bps).toBe(0);
    expect(l.price_bps).toBe(0);
    expect(l.window_s).toBe(0);
    expect(new Pool().get_guardian().value!.length).toBe(0);
    expect(new Pool().get_token_paused(new pool.token_arguments(VETH)).value).toBe(false);
    // takes about half of the vUSDT side: allowed while the limits are off
    expect(swapEth(10 * E8) > 14000 * E8).toBe(true);
    // nothing was written for the limits while they are off
    expect(new Pool().get_limit_state(new pool.pair_arguments(VETH, VUSDT)).start_s).toBe(0);
  });
});

describe("pool v5 switches: pause one token", () => {
  it("the owner pauses a token: its pools refuse swaps and deposits, other pools trade, withdrawals work, owner resumes", () => {
    setup();
    owner();
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    MockVM.commitTransaction();
    expect(new Pool().get_token_paused(new pool.token_arguments(VETH)).value).toBe(true);
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0)); }, TOKEN_PAUSED);
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VUSDT, VETH, E8, 0)); }, TOKEN_PAUSED);
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VUSDT, VETH, E8, 100000 * E8)); }, TOKEN_PAUSED);
    sign(LP); okCalls(2);
    refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0)); }, TOKEN_PAUSED);
    // another pool that shares the other token keeps trading
    sign(LP); okCalls(2);
    new Pool().swap(new pool.swap_arguments(LP, KOIN, VUSDT, 100 * E8, 0));
    MockVM.commitTransaction();
    // withdrawals still work
    sign(LP); okCalls(2);
    new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, lpShares / 2, 0, 0));
    MockVM.commitTransaction();
    // the owner resumes
    owner();
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false));
    MockVM.commitTransaction();
    expect(swapEth(E8 / 10) > 0).toBe(true);
  });

  it("nobody else can pause or resume a token", () => {
    setup();
    sign(LP); caller(NONE);
    refused(() => { new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true)); }, "only the owner or the guardian can pause");
    sign(LP); caller(NONE);
    refused(() => { new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false)); }, "only the owner can resume");
  });
});

describe("pool v5 switches: guardian", () => {
  it("the guardian can pause everything and one token, but never resume", () => {
    withGuardian();
    sign(GUARD); caller(NONE);
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    MockVM.commitTransaction();
    expect(new Pool().get_token_paused(new pool.token_arguments(VETH)).value).toBe(true);
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false)); }, "only the owner can resume");
    sign(GUARD); caller(NONE);
    new Pool().set_paused(new pool.bool_value(true));
    MockVM.commitTransaction();
    expect(new Pool().get_paused().value).toBe(true);
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_paused(new pool.bool_value(false)); }, "only the owner can resume");
    owner();
    new Pool().set_paused(new pool.bool_value(false));
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false));
    MockVM.commitTransaction();
    expect(new Pool().get_paused().value).toBe(false);
    expect(swapEth(E8 / 10) > 0).toBe(true);
  });

  it("the guardian has no other power: no settings, no limits, no fees, no new guardian", () => {
    withGuardian();
    sign(GUARD); caller(NONE);
    expect(() => { new Pool().set_limits(new pool.limits(500, 0, 0)); }).toThrow(); MockVM.rollbackTransaction();
    sign(GUARD); caller(NONE);
    expect(() => { new Pool().set_guardian(new pool.address(OTHER)); }).toThrow(); MockVM.rollbackTransaction();
    sign(GUARD); caller(NONE);
    expect(() => { new Pool().set_fee_settings(new pool.fee_settings(GUARD, GUARD)); }).toThrow(); MockVM.rollbackTransaction();
    sign(GUARD); caller(NONE); okCalls(2);
    expect(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, GUARD)); }).toThrow(); MockVM.rollbackTransaction();
    sign(GUARD); caller(NONE);
    expect(() => { new Pool().announce_upgrade(upArgs()); }).toThrow(); MockVM.rollbackTransaction();
    expect(new Pool().get_limits().outflow_bps).toBe(0);
    expect(new Pool().get_guardian().value).toStrictEqual(GUARD);
  });

  it("the guardian must call directly; a contract inside the guardian's transaction can't pause", () => {
    withGuardian();
    sign(GUARD); caller(OTHER);
    refused(() => { new Pool().set_paused(new pool.bool_value(true)); }, "owner actions must be called directly, not from another contract");
    expect(new Pool().get_paused().value).toBe(false);
  });

  it("only the owner names the guardian; never the owner or the pool itself; the empty address removes it", () => {
    setup();
    sign(LP); caller(NONE);
    expect(() => { new Pool().set_guardian(new pool.address(GUARD)); }).toThrow(); MockVM.rollbackTransaction();
    owner();
    refused(() => { new Pool().set_guardian(new pool.address(OWNER)); }, "the guardian must be a different wallet from the owner");
    owner();
    refused(() => { new Pool().set_guardian(new pool.address(CONTRACT_ID)); }, "guardian can not be the pool contract itself");
    owner();
    new Pool().set_guardian(new pool.address(GUARD));
    new Pool().set_guardian(new pool.address(NONE));
    MockVM.commitTransaction();
    expect(new Pool().get_guardian().value!.length).toBe(0);
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_paused(new pool.bool_value(true)); }, "only the owner or the guardian can pause");
  });
});

describe("pool v5 switches: limits", () => {
  it("only the owner sets limits, each 0 (off) or 5% to 90%, window 0 or 5 min to 24 h", () => {
    setup();
    sign(LP); caller(NONE);
    expect(() => { new Pool().set_limits(new pool.limits(2500, 0, 0)); }).toThrow(); MockVM.rollbackTransaction();
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(499, 0, 0)); }, "outflow limit must be 0 (off) or 500 to 9000 bps");
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(9001, 0, 0)); }, "outflow limit must be 0 (off) or 500 to 9000 bps");
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(0, 499, 0)); }, "price limit must be 0 (off) or 500 to 9000 bps");
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(0, 9001, 0)); }, "price limit must be 0 (off) or 500 to 9000 bps");
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(2500, 0, 299)); }, "window must be 0 (one hour) or 300 to 86400 seconds");
    owner();
    refused(() => { new Pool().set_limits(new pool.limits(2500, 0, 86401)); }, "window must be 0 (one hour) or 300 to 86400 seconds");
    owner();
    new Pool().set_limits(new pool.limits(500, 9000, 300));
    new Pool().set_limits(new pool.limits(0, 0, 0));
    MockVM.commitTransaction();
    expect(new Pool().get_limits().outflow_bps).toBe(0);
  });

  it("outflow limit: swaps together may take at most X% of a side within the window; a new window opens room again", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(2500, 0, 0));
    MockVM.commitTransaction();
    // ~16.5% of the vUSDT side: allowed
    expect(swapEth(2 * E8) > 4900 * E8).toBe(true);
    // another ~12% would make ~28% inside the hour: refused
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, 2 * E8, 0)); }, OUTFLOW);
    // a smaller one that stays under 25% in total is fine
    expect(swapEth(E8 / 2) > 0).toBe(true);
    // swaps in the other direction give the room back (the limit is net)
    sign(LP); okCalls(2);
    new Pool().swap(new pool.swap_arguments(LP, VUSDT, VETH, 4000 * E8, 0));
    MockVM.commitTransaction();
    expect(swapEth(E8) > 0).toBe(true);
    // one hour later the window starts again from where the pool stands
    at(T0 + 3600 * 1000);
    expect(swapEth(2 * E8) > 0).toBe(true);
  });

  it("price-move limit: a swap may not move the price more than Y% from the window-start price, either way", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(0, 1500, 0));
    MockVM.commitTransaction();
    // ~9% price move: allowed
    expect(swapEth(E8 / 2) > 0).toBe(true);
    // another half vETH: ~17% from the window start: refused
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8 / 2, 0)); }, PRICE);
    // the other way: a big buy of vETH moving the price up more than 15% is refused too
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VUSDT, VETH, 9000 * E8, 0)); }, PRICE);
    // the next window measures from the new price
    at(T0 + 3600 * 1000);
    expect(swapEth(E8 / 2) > 0).toBe(true);
  });

  it("withdrawals are never limited, and a provider leaving does not count as outflow for the swaps after", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(2500, 1500, 0));
    MockVM.commitTransaction();
    expect(swapEth(E8 / 2) > 0).toBe(true); // opens the window
    // the LP takes out 90% of their liquidity: allowed
    sign(LP); okCalls(2);
    new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, lpShares * 9 / 10, 0, 0));
    MockVM.commitTransaction();
    // a small swap afterwards is measured against the rescaled start, so it goes through
    expect(swapEth(E8 / 50) > 0).toBe(true);
    // a deposit does not open extra room either: the start grows with it
    sign(LP); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
    MockVM.commitTransaction();
    const st = new Pool().get_limit_state(new pool.pair_arguments(VETH, VUSDT));
    const p = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT));
    // the start stays close to the pool's size (within the ~10% the earlier swaps moved it)
    expect(st.ref_b > p.reserve_b * 9 / 10 && st.ref_b < p.reserve_b * 11 / 10).toBe(true);
  });

  it("switching limits off removes them at once", () => {
    setup();
    owner();
    new Pool().set_limits(new pool.limits(500, 0, 0));
    MockVM.commitTransaction();
    sign(LP); okCalls(2);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, 2 * E8, 0)); }, OUTFLOW);
    owner();
    new Pool().set_limits(new pool.limits(0, 0, 0));
    MockVM.commitTransaction();
    expect(swapEth(2 * E8) > 0).toBe(true);
  });
});

describe("pool v5 switches: owner fees and the delay", () => {
  it("the owner's own fee claim goes only to the owner or fee_to", () => {
    setup();
    expect(swapEth(E8) > 0).toBe(true); // makes some owner fees
    owner(); okCalls(2);
    refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OTHER)); }, "owner fees can only go to the owner or the fee wallet");
    owner();
    feesOn(new Pool(), new pool.fee_settings(FEE_TO, FEE_TO));
    MockVM.commitTransaction();
    owner(); okCalls(2);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, FEE_TO));
    MockVM.commitTransaction();
    expect(swapEth(E8) > 0).toBe(true);
    owner(); okCalls(2);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    MockVM.commitTransaction();
    const p = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(p.owner_fees_a + p.owner_fees_b).toBe(0);
  });

  it("the one-way delay is 24 hours: the upload window opens 24 h after the announcement", () => {
    setup();
    owner();
    new Pool().enable_upgrade_delay();
    new Pool().announce_upgrade(upArgs());
    MockVM.commitTransaction();
    const u = new Pool().get_upgrade();
    expect(u.allowed_from).toBe(T0 + 24 * 3600 * 1000);
    expect(u.allowed_until).toBe(T0 + 24 * 3600 * 1000 + 7 * 24 * 3600 * 1000);
  });
});
