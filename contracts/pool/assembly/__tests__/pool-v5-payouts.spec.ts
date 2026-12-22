// Every payout must take exactly the booked amount out of the pool, on each of the payout paths; a provider can always
// leave with the other token. (The harness answers balance_of from the transfers, as-pect.config.js.)
import { Base58, MockVM, StringBytes, System, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG"); // token a of the pool
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh"); // token b
const E8: u64 = 100000000;
const NONE = new Uint8Array(0);
const WRONG = "this token did not move exactly the amount to pay, so the pool can not send it";
const FULL: i64 = 0; // the token moves exactly what it is asked to

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
// one answer per transfer; moved[i] != FULL is what really reaches or leaves the pool instead of the amount asked for
function moves(moved: i64[]): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < moved.length; i++) {
    const b = new Uint8Array(moved[i] == FULL ? 0 : 8);
    for (let k = 0; k < b.length; k++) b[k] = <u8>(moved[i] >> (8 * k));
    list.push(new system_calls.exit_arguments(0, new chain.result(b)));
  }
  MockVM.setCallContractResults(list);
}
let lpShares: u64 = 0;
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  MockVM.setCaller(new chain.caller_data(NONE, chain.privilege.user_mode));
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  sign(LP); moves([FULL, FULL]);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 100 * E8, 100 * E8, 0)).shares;
  MockVM.commitTransaction();
}
function refused(fn: () => void): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(WRONG);
  MockVM.rollbackTransaction();
}
function state(): pool.pool_object { return new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT)); }
function swap(): u64 { return new Pool().swap(new pool.swap_arguments(LP, VUSDT, VETH, E8, 0, OTHER)).value; }
function leave(): pool.remove_liquidity_result { return new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, lpShares / 2, 0, 0)); }
function exit(hold: Uint8Array): pool.remove_liquidity_result { return new Pool().exit_liquidity(new pool.exit_liquidity_arguments(LP, VETH, VUSDT, lpShares / 2, 0, 0, hold)); }

// from here on, any balance_of of this token fails
function breaks(token: Uint8Array): void {
  let hex = "";
  for (let i = 0; i < token.length; i++) hex += (token[i] < 16 ? "0" : "") + token[i].toString(16);
  System.putBytes(MockVM.METADATA_SPACE, "held by the pool: " + hex, StringBytes.stringToBytes("broken"));
  MockVM.commitTransaction();
}

let good: u64 = 0;
describe("a payout moves exactly the booked amount", () => {
  it("swap: one unit more, one unit less, or nothing leaving is refused; the exact amount goes through", () => {
    setup();
    sign(LP); moves([FULL, FULL]);
    good = swap();
    expect(good > 0).toBe(true);
    for (let k = 0; k < 2; k++) {
      setup();
      sign(LP); moves([FULL, k == 0 ? good + 1 : good - 1]);
      refused(() => { swap(); });
      expect(state().reserve_a).toBe(100 * E8);
    }
  });

  it("swap_exact_out is held to the same", () => {
    for (let k = 0; k < 2; k++) {
      setup();
      sign(LP); moves([FULL, k == 0 ? E8 + 1 : E8 - 1]);
      refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VUSDT, VETH, E8, 10 * E8, OTHER)); });
    }
    sign(LP); moves([FULL, FULL]);
    expect(new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VUSDT, VETH, E8, 10 * E8, OTHER)).value > E8).toBe(true);
  });

  it("remove_liquidity: either token off by one is refused, and the provider still leaves by holding that token back", () => {
    setup();
    sign(LP); moves([FULL, FULL]);
    const out = leave();
    for (let k = 0; k < 4; k++) {
      const bad = (k & 1 ? out.amount_a + 1 : out.amount_a - 1) as i64;
      setup();
      sign(LP); moves(k < 2 ? [bad, FULL] : [FULL, bad]);
      refused(() => { leave(); });
      expect(new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, LP)).value).toBe(lpShares);
      // one transfer only, of the good token: the held one is not called (a queued answer for it would be left over)
      sign(LP); moves([FULL]); MockVM.clearCallContractArguments();
      const e = exit(k < 2 ? VETH : VUSDT);
      expect(e.amount_a).toBe(out.amount_a);
      expect(e.amount_b).toBe(out.amount_b);
      expect(MockVM.getCallContractArguments().length).toBe(1);
      expect(new Pool().get_claimable(new pool.claimable_arguments(k < 2 ? VETH : VUSDT, LP)).value).toBe(out.amount_a);
    }
  });

  it("a token whose balance can't even be read: no plain withdrawal, but holding it back never touches it", () => {
    for (let k = 0; k < 2; k++) {
      setup();
      const bad = k == 0 ? VETH : VUSDT;
      breaks(bad);
      sign(LP); moves([FULL, FULL]); MockVM.commitTransaction();
      expect(() => { leave(); }).toThrow(); MockVM.rollbackTransaction();
      sign(LP); moves([FULL]); MockVM.commitTransaction();
      const e = exit(bad);
      expect(e.amount_a > 0 && e.amount_b > 0).toBe(true);
      expect(new Pool().get_claimable(new pool.claimable_arguments(bad, LP)).value > 0).toBe(true);
    }
  });

  it("exit_liquidity: the token that is paid must move exactly too, whichever side it is", () => {
    for (let k = 0; k < 2; k++) {
      setup();
      sign(LP); moves([E8]);
      if (k == 0) refused(() => { exit(VETH); }); else refused(() => { exit(VUSDT); });
    }
  });

  it("claim_balance: refused while the token moves something else, the balance stays; paid once it moves exactly", () => {
    setup();
    sign(LP); moves([FULL]);
    exit(VETH);
    MockVM.commitTransaction();
    const owed = new Pool().get_claimable(new pool.claimable_arguments(VETH, LP)).value;
    expect(owed > 0).toBe(true);
    sign(LP); moves([owed + 1]);
    refused(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, OTHER)); });
    expect(new Pool().get_claimable(new pool.claimable_arguments(VETH, LP)).value).toBe(owed);
    sign(LP); moves([FULL]);
    expect(new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, OTHER)).value).toBe(owed);
  });

  it("claim_owner_fees: either token off by one is refused; holding it back pays the other", () => {
    setup();
    sign(LP); moves([FULL, FULL]); swap();
    sign(LP); moves([FULL, FULL]);
    new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, 2 * E8, 0));
    MockVM.commitTransaction();
    const fa = state().owner_fees_a, fb = state().owner_fees_b;
    expect(fa > 0 && fb > 0).toBe(true);
    for (let k = 0; k < 2; k++) {
      sign(OWNER); moves(k == 0 ? [fa + 1, FULL] : [FULL, fb + 1]);
      refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER)); });
      expect(state().owner_fees_a).toBe(fa);
    }
    sign(OWNER); moves([FULL]);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER, VETH));
    expect(state().owner_fees_a).toBe(fa);
    expect(state().owner_fees_b).toBe(0);
  });
});
