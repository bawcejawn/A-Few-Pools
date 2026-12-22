// The safety limits measure against the window start for as long as the window lasts: liquidity moves, however many and
// however small, scale that start without wearing it down. Pools where one token has few units show any rounding best.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const FEW = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG"); // a token traded in whole units
const COIN = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
const NONE = new Uint8Array(0);
const OUTFLOW = "limit: this swap would take more out of the pool than the owner's outflow limit allows right now";
const PRICE = "limit: this swap would move the price more than the owner's price limit allows right now";

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function setup(few: u64, coin: u64, outflow: u32, price: u32): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  MockVM.setCaller(new chain.caller_data(NONE, chain.privilege.user_mode));
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(FEW, COIN, 100));
  new Pool().set_limits(new pool.limits(outflow, price, 0));
  add(LP, few, coin);
}
function add(who: Uint8Array, few: u64, coin: u64): u64 {
  sign(who); okCalls(2);
  const s = new Pool().add_liquidity(new pool.add_liquidity_arguments(who, FEW, COIN, few, coin, 0)).shares;
  MockVM.commitTransaction();
  return s;
}
function take(who: Uint8Array, shares: u64): void {
  sign(who); okCalls(2);
  new Pool().remove_liquidity(new pool.remove_liquidity_arguments(who, FEW, COIN, shares, 0, 0));
  MockVM.commitTransaction();
}
function buy(few: u64): void {
  sign(OTHER); okCalls(2);
  new Pool().swap_exact_out(new pool.swap_exact_out_arguments(OTHER, COIN, FEW, few, u64.MAX_VALUE));
  MockVM.commitTransaction();
}
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function left(): u64 { return new Pool().get_pool(new pool.pair_arguments(FEW, COIN)).reserve_a; }
function sharesNow(): u64 { return new Pool().get_pool(new pool.pair_arguments(FEW, COIN)).total_shares; }

describe("the limit window start does not wear down", () => {
  it("outflow limit: the same small deposit, with and without 500 one-share withdrawals, leaves the same room", () => {
    for (let k = 0; k < 2; k++) { // 0 = the control
      setup(1000, 10000 * E8, 1000, 0);
      buy(100); // the whole 10%
      refused(() => { buy(1); }, OUTFLOW);
      add(OTHER, 1, 100 * E8);
      if (k == 1) for (let i = 0; i < 500; i++) take(OTHER, 1);
      expect(left()).toBe(901);
      expect(new Pool().get_limit_state(new pool.pair_arguments(FEW, COIN)).ref_a).toBe(1000, "the stored start is never rewritten inside a window");
      refused(() => { buy(450); }, OUTFLOW);
    }
  });

  it("outflow limit: a start that is not whole is rounded up, never in the swap's favour", () => {
    setup(1000, 10000 * E8, 1000, 0);
    buy(99);
    add(OTHER, 1, 100 * E8); // the start is now about 1001.1 units, so 90% of 1002 must stay: more than 901
    expect(left()).toBe(902);
    refused(() => { buy(1); }, OUTFLOW);
  });

  it("price limit: 250 one-share withdrawals do not refuse other people's normal swaps, nor open room for big ones", () => {
    for (let k = 0; k < 2; k++) { // 0 = the control
      setup(1000, 10000 * E8, 0, 2000);
      buy(10); // opens the window
      if (k == 1) for (let i = 0; i < 250; i++) take(LP, 1);
      buy(10);
      refused(() => { buy(150); }, PRICE);
    }
  });

  it("the room follows the pool's size: twice the shares, twice the start; half the shares, half the start", () => {
    setup(100000, 10000 * E8, 1000, 0);
    buy(5000);
    add(LP, 95000, 20000 * E8); // the pool doubles: start 200,000, floor 180,000, in the pool 190,000
    expect(left()).toBe(190000);
    refused(() => { buy(10010); }, OUTFLOW);
    buy(9990);
    take(LP, sharesNow() / 2); // half of it leaves: start 100,000, floor 90,000
    expect(left() > 90000 && left() < 90010).toBe(true);
    refused(() => { buy(20); }, OUTFLOW);
  });

  it("a start that outgrows 64 bits is still measured exactly", () => {
    const HUGE: u64 = 12000000000000000000;
    setup(HUGE, 1000000000, 9000, 0);
    buy(HUGE / 5 * 4);
    add(LP, HUGE / 5 * 2, 100000000000); // three times the shares: start 3.6e19, floor 3.6e18, in the pool 7.2e18
    expect(left()).toBe(HUGE / 5 * 3);
    refused(() => { buy(HUGE / 100 * 31); }, OUTFLOW); // would leave 3.48e18
    buy(HUGE / 100 * 29);
  });

  it("a stored start without its share count opens a fresh window", () => {
    setup(1000, 10000 * E8, 1000, 0);
    const c = new Pool(), key = c._key(FEW, COIN);
    c.limitState.put(key, new pool.limit_state(T0 / 1000, 5000, 5000, 0));
    buy(100);
    const st = new Pool().get_limit_state(new pool.pair_arguments(FEW, COIN));
    expect(st.ref_a).toBe(1000);
    expect(st.ref_shares).toBe(new Pool().get_pool(new pool.pair_arguments(FEW, COIN)).total_shares);
  });
});
