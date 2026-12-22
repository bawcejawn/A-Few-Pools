// 2026-12-22 fixes in pool v5: only a Share lock contract made for this pool can be named (so no wallet lands on the list
// of refused destinations), and a token must deliver exactly what the books credit.
import { Base58, MockVM, authority, chain, Protobuf, protocol, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const SL = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL");
const SL2 = Base58.decode("14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const T0: u64 = 1700000000000;
const NONE = new Uint8Array(0);

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function inTx(n: u8): void { const t = new protocol.transaction(new Uint8Array(34)); t.id![0] = 0x12; t.id![1] = 0x20; t.id![2] = n; MockVM.setTransaction(t); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function owner(): void { sign(OWNER); caller(NONE); }
function len(v: Uint8Array | null): i32 { return v ? v.length : 0; }
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }
function concat(a: Uint8Array, b: Uint8Array): Uint8Array { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; }
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  at(T0); inTx(1);
  caller(NONE);
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  owner();
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  MockVM.commitTransaction();
}

const NOT_OURS = "only a Share lock contract made for this pool can be named";
const SHORT = "this token did not deliver the full amount, so the pool can not take it";

// what the named address answers when the pool asks for its Share lock settings
function answers(code: i32, pool_: Uint8Array): void {
  const res = code ? new chain.result(new Uint8Array(0), new chain.error_data("contract does not exist")) : new chain.result(Protobuf.encode(new pool.share_lock_settings(pool_), pool.share_lock_settings.encode));
  MockVM.setCallContractResults([new system_calls.exit_arguments(code, res)]);
}
// transfers that say "ok"; got[i] is what really reaches (or leaves) the pool (the test harness reads it, as-pect.config.js)
function delivers(got: u64[]): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < got.length; i++) {
    const b = new Uint8Array(8);
    for (let k = 0; k < 8; k++) b[k] = <u8>(got[i] >> (8 * k));
    list.push(new system_calls.exit_arguments(0, new chain.result(b)));
  }
  MockVM.setCallContractResults(list);
}

describe("only a Share lock made for this pool can be named", () => {
  it("a wallet, a contract without that answer and another pool's Share lock are refused, delay on or off", () => {
    for (let k = 0; k < 2; k++) {
      setup(); owner(); if (k == 1) { new Pool().enable_upgrade_delay(); MockVM.commitTransaction(); }
      answers(1, NONE);
      expect(() => { new Pool().set_share_lock(new pool.address(LP)); }).toThrow(); MockVM.rollbackTransaction();
      answers(0, OTHER);
      refused(() => { new Pool().set_share_lock(new pool.address(SL)); }, NOT_OURS);
      answers(0, LP);
      refused(() => { new Pool().set_share_lock(new pool.address(LP)); }, NOT_OURS);
      expect(len(new Pool().get_share_lock().value) + len(new Pool().get_pending_share_lock().value)).toBe(0);
      answers(0, CONTRACT_ID);
      new Pool().set_share_lock(new pool.address(SL));
      expect(len(k ? new Pool().get_pending_share_lock().value : new Pool().get_share_lock().value)).toBe(25);
      new Pool().set_share_lock(new pool.address(NONE)); // clearing asks nobody
      expect(len(new Pool().get_share_lock().value) + len(new Pool().get_pending_share_lock().value)).toBe(0);
    }
  });
  it("a Share lock the pool was never told about (locks from before the upgrade) can still give shares back", () => {
    setup(); owner();
    new Pool().shares.put(concat(new Pool()._key(VETH, VUSDT), SL2), new pool.uint64(5000)); // locked under v4
    MockVM.commitTransaction();
    answers(1, NONE);
    expect(() => { new Pool().set_share_lock(new pool.address(LP)); }).toThrow(); MockVM.rollbackTransaction();
    const before = sharesOf(LP);
    caller(SL2); sign(SL2);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(SL2, LP, VETH, VUSDT, 5000));
    expect(sharesOf(LP)).toBe(before + 5000);
    expect(sharesOf(SL2)).toBe(0);
  });
});

describe("a token must deliver what the books credit", () => {
  it("a deposit where either token brings less, more or nothing is refused and changes nothing", () => {
    setup(); const s0 = sharesOf(LP);
    const a: u64 = E8, b: u64 = 3000 * E8; // the pool's own ratio; VUSDT sorts first
    const p0 = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT)), usdtFirst = p0.token_a![1] == VUSDT[1] && p0.token_a![2] == VUSDT[2];
    const x = usdtFirst ? b : a, y = usdtFirst ? a : b;
    const bad: u64[][] = [[x - 1, y], [x, y - 1], [x, 0], [0, y], [x + 1, y], [x / 100 * 99, y / 100 * 99]];
    for (let i = 0; i < bad.length; i++) {
      sign(LP); caller(NONE); delivers(bad[i]);
      refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0)); }, SHORT);
      expect(sharesOf(LP)).toBe(s0);
      expect(new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT)).reserve_a).toBe(p0.reserve_a);
    }
    sign(LP); delivers([x, y]);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0));
    expect(sharesOf(LP) > s0).toBe(true);
  });
  it("a swap is refused the same way, both kinds; a fee charged on top of the amount is fine", () => {
    setup(); sign(LP); MockVM.commitTransaction();
    delivers([E8 - 1, 1]);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, LP)); }, SHORT);
    delivers([0, 1]);
    refused(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, LP)); }, SHORT);
    delivers([1, 1]);
    refused(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VETH, VUSDT, 100 * E8, E8, LP)); }, SHORT);
    okCalls(2);
    expect(new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 0, LP)).value > 0).toBe(true);
  });
  it("withdrawals are held to the exact amount too (every payout: pool-v5-payouts.spec.ts)", () => {
    setup(); sign(LP); MockVM.commitTransaction(); delivers([0, 0]);
    refused(() => { new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, 1000000, 0, 0)); }, "this token did not move exactly the amount to pay, so the pool can not send it");
    okCalls(2);
    const r = new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, 1000000, 0, 0));
    expect(r.amount_a > 0 && r.amount_b > 0).toBe(true);
  });
});
