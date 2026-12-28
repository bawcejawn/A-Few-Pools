// v4: move pool shares to another wallet (transfer_shares), get_version, and the pool's own address refused as a
// receiver everywhere (swap / swap_exact_out receiver, shares_to, claim_owner_fees to, claim_balance to, fee_to and
// collector, transfer_shares to).
import { Arrays, Base58, MockVM, Protobuf, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const NEW_WALLET = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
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
function calls(): i32 { return MockVM.getCallContractArguments().length; }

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
// the shares key the contract uses: token_a + token_b (sorted, VETH first) + account
function concat2(a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length + c.length);
  out.set(a, 0); out.set(b, a.length); out.set(c, a.length + b.length);
  return out;
}
function sharesOf(p: Pool, a: Uint8Array): u64 {
  return p.get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value;
}
// token_a / token_b in the order the caller likes; the pool sorts them
function move(from: Uint8Array, to: Uint8Array, shares: u64, ta: Uint8Array = VUSDT, tb: Uint8Array = VETH): pool.transfer_shares_arguments {
  return new pool.transfer_shares_arguments(from, to, ta, tb, shares);
}

describe("v4 transfer_shares", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("v4-move-a: moves all the shares; no token moves, the pool's books stay exactly the same, one event", () => {
    const p = setup();
    const before = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    MockVM.clearEvents();
    authorize(USER);
    okCalls(0);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    expect(calls()).toBe(0, "no token contract is called");
    expect(sharesOf(p, USER)).toBe(0, "the old wallet has none left");
    expect(sharesOf(p, NEW_WALLET)).toBe(SHARES, "the new wallet has them all");
    const after = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.reserve_a).toBe(before.reserve_a);
    expect(after.reserve_b).toBe(before.reserve_b);
    expect(after.total_shares).toBe(before.total_shares, "no shares made or burned");
    expect(after.owner_fees_a).toBe(before.owner_fees_a);
    expect(after.owner_fees_b).toBe(before.owner_fees_b);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("pool.shares_transfer_event");
    const e = Protobuf.decode<pool.shares_transfer_event>(ev[0].data!, pool.shares_transfer_event.decode);
    expect(Arrays.equal(e.from, USER) && Arrays.equal(e.to, NEW_WALLET)).toBe(true);
    expect(Arrays.equal(e.token_a, VETH) && Arrays.equal(e.token_b, VUSDT)).toBe(true, "the event names the pair in the pool's own order");
    expect(e.shares).toBe(SHARES);
    expect(ev[0].impacted.length).toBe(3, "both wallets and the pool see it in their history");
    expect(Arrays.equal(ev[0].impacted[2], CONTRACT_ID)).toBe(true);
  });

  it("v4-move-b: part of the shares, onto a wallet that already has some; the totals add up", () => {
    const p = setup();
    const ownerShares = sharesOf(p, OWNER);
    authorize(USER);
    p.transfer_shares(move(USER, OWNER, SHARES / 3));
    expect(sharesOf(p, USER)).toBe(SHARES - SHARES / 3);
    expect(sharesOf(p, OWNER)).toBe(ownerShares + SHARES / 3);
    // a second move of the rest, with the tokens in the pool's order this time
    authorize(USER);
    p.transfer_shares(move(USER, OWNER, SHARES - SHARES / 3, VETH, VUSDT));
    expect(sharesOf(p, USER)).toBe(0);
    expect(sharesOf(p, OWNER)).toBe(ownerShares + SHARES);
  });

  it("v4-move-c: the new wallet withdraws exactly what the old one would have; the old one can't", () => {
    const p = setup();
    authorize(USER);
    okCalls(2);
    const direct = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0));
    MockVM.rollbackTransaction();

    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, 1, 0, 0));
    }).toThrow("the old wallet has no shares left to withdraw");
    authorize(NEW_WALLET);
    okCalls(2);
    const moved = p.remove_liquidity(new pool.remove_liquidity_arguments(NEW_WALLET, VETH, VUSDT, SHARES, 0, 0));
    expect(moved.amount_a).toBe(direct.amount_a, "same vETH");
    expect(moved.amount_b).toBe(direct.amount_b, "same vUSDT");
    const paidTo = MockVM.getCallContractArguments();
    const t = Protobuf.decode<pool.token_transfer_arguments>(paidTo[0].args, pool.token_transfer_arguments.decode);
    expect(Arrays.equal(t.to, NEW_WALLET)).toBe(true, "paid to the new wallet");
  });

  it("v4-move-d: only the shares' owner can move them (not a stranger, the pool owner or the contract key)", () => {
    const p = setup();
    expect(() => {
      const p2 = new Pool(); authorize(STRANGER);
      p2.transfer_shares(move(USER, STRANGER, SHARES));
    }).toThrow("a stranger must not move USER's shares");
    expect(() => {
      const p2 = new Pool(); authorize(OWNER);
      p2.transfer_shares(move(USER, OWNER, SHARES));
    }).toThrow("the pool owner must not move USER's shares");
    expect(() => {
      const p2 = new Pool(); authorize(CONTRACT_ID);
      p2.transfer_shares(move(USER, NEW_WALLET, SHARES));
    }).toThrow("the contract key must not move USER's shares");
    expect(sharesOf(p, USER)).toBe(SHARES, "untouched");
    expect(sharesOf(p, STRANGER)).toBe(0);
  });

  it("v4-move-e: refuses more than owned, zero, the same wallet, the pool itself, a bad address, a missing pool", () => {
    const p = setup();
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, NEW_WALLET, SHARES + 1)); }).toThrow("more than owned");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, NEW_WALLET, 0)); }).toThrow("zero");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, USER, 1)); }).toThrow("to = from");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, CONTRACT_ID, 1)); }).toThrow("to = the pool contract");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, new Uint8Array(3), 1)); }).toThrow("3-byte to");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, new Uint8Array(0), 1)); }).toThrow("empty to");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(new Uint8Array(0), NEW_WALLET, 1)); }).toThrow("empty from");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, NEW_WALLET, 1, KOIN, VETH)); }).toThrow("no such pool");
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, NEW_WALLET, 1, VETH, VETH)); }).toThrow("identical tokens");
    expect(sharesOf(p, USER)).toBe(SHARES, "untouched");
    expect(sharesOf(p, NEW_WALLET)).toBe(0);
  });

  it("v4-move-f: nobody holds the 1,000 locked shares, so nobody can move them", () => {
    const p = setup();
    const total = p.get_pool(new pool.pair_arguments(VETH, VUSDT)).total_shares;
    expect(total).toBe(sharesOf(p, OWNER) + SHARES + 1000, "every share but the locked 1,000 belongs to a wallet");
    expect(sharesOf(p, CONTRACT_ID)).toBe(0, "the pool itself holds none");
    expect(() => { const p2 = new Pool(); authorize(CONTRACT_ID); p2.transfer_shares(move(CONTRACT_ID, NEW_WALLET, 1)); }).toThrow();
  });

  it("v4-move-f2: shares held in the pool's own name (possible under v3) can't be moved, even with its authority", () => {
    const p = setup();
    p.shares.put(concat2(VETH, VUSDT, CONTRACT_ID), new pool.uint64(500));
    MockVM.commitTransaction();
    expect(() => { const p2 = new Pool(); authorize(CONTRACT_ID); p2.transfer_shares(move(CONTRACT_ID, NEW_WALLET, 1)); }).toThrow("from = the pool");
    expect(sharesOf(p, CONTRACT_ID)).toBe(500, "still there");
    expect(sharesOf(p, NEW_WALLET)).toBe(0);
  });

  it("v4-move-g: works while swaps and deposits are paused (like withdrawals)", () => {
    const p = setup();
    authorize(OWNER);
    p.set_paused(new pool.bool_value(true));
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, SHARES));
    expect(sharesOf(p, NEW_WALLET)).toBe(SHARES);
  });

  it("v4-move-h: refused inside another pool call (reentrancy lock), and the lock is released after a move", () => {
    const p = setup();
    p.lock.put(new pool.uint64(p._lockToken())); // a pool call in this same block holds the flag (AB-094)
    MockVM.commitTransaction();
    expect(() => { const p2 = new Pool(); authorize(USER); p2.transfer_shares(move(USER, NEW_WALLET, 1)); }).toThrow("locked");
    p.lock.put(new pool.uint64(0));
    authorize(USER);
    p.transfer_shares(move(USER, NEW_WALLET, 1));
    expect(p.lock.get()!.value).toBe(0, "lock released");
    authorize(USER);
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8 / 100, 1, new Uint8Array(0)));
  });

  it("v4-version: get_version answers 4 or later (5 since v5, audit 2026-12-09)", () => {
    const p = setup();
    expect(p.get_version().value).toBe(5);
  });
});

describe("v4 the pool's own address is never a receiver", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("v4-self-a: swap and swap_exact_out refuse receiver = the pool; another receiver still works", () => {
    const p = setup();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8 / 10, 1, CONTRACT_ID));
    }).toThrow("swap receiver = pool");
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.swap_exact_out(new pool.swap_exact_out_arguments(USER, VETH, VUSDT, 100 * E8, E8, CONTRACT_ID));
    }).toThrow("swap_exact_out receiver = pool");
    authorize(USER);
    okCalls(2);
    expect(p.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8 / 10, 1, NEW_WALLET)).value > 0).toBe(true);
  });

  it("v4-self-b: add_liquidity refuses shares_to = the pool; another shares_to still works", () => {
    const p = setup();
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(2);
      p2.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, E8, 3000 * E8, 0, CONTRACT_ID));
    }).toThrow("shares_to = pool");
    expect(sharesOf(p, CONTRACT_ID)).toBe(0);
    authorize(USER);
    okCalls(2);
    const r = p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, E8, 3000 * E8, 0, NEW_WALLET));
    expect(sharesOf(p, NEW_WALLET)).toBe(r.shares);
  });

  it("v4-self-c: claim_owner_fees, claim_balance and set_fee_settings refuse the pool as destination", () => {
    const p = setup();
    authorize(USER);
    okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8, 1, new Uint8Array(0))); // makes some owner fees
    authorize(USER);
    okCalls(1);
    p.exit_liquidity(new pool.exit_liquidity_arguments(USER, VETH, VUSDT, SHARES, 0, 0, VUSDT)); // a claimable balance
    MockVM.commitTransaction();
    expect(() => {
      const p2 = new Pool(); authorize(OWNER); okCalls(2);
      p2.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, CONTRACT_ID));
    }).toThrow("owner fees to = pool");
    expect(() => {
      const p2 = new Pool(); authorize(USER); okCalls(1);
      p2.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, CONTRACT_ID));
    }).toThrow("claim_balance to = pool");
    expect(() => {
      const p2 = new Pool(); authorize(OWNER);
      p2.set_fee_settings(new pool.fee_settings(CONTRACT_ID, STRANGER));
    }).toThrow("fee_to = pool");
    expect(() => {
      const p2 = new Pool(); authorize(OWNER);
      p2.set_fee_settings(new pool.fee_settings(STRANGER, CONTRACT_ID));
    }).toThrow("collector = pool");
    // the same calls to a normal address still work
    authorize(OWNER);
    okCalls(2);
    p.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OWNER));
    authorize(USER);
    okCalls(1);
    expect(p.claim_balance(new pool.claim_balance_arguments(VUSDT, USER, NEW_WALLET)).value > 0).toBe(true);
    authorize(OWNER);
    feesOn(p, new pool.fee_settings(STRANGER, STRANGER));
  });
});
