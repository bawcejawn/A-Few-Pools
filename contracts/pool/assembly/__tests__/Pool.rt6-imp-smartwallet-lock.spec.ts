// rt6-impersonator, lead RT6-I1 (Info, legitimate use): an LP whose account is a smart wallet (a contract account)
// can lock its pool shares only by putting the Share lock's lock() as a TOP-LEVEL operation of the transaction. If the
// smart wallet makes the lock() call itself (the normal way a contract wallet acts: one top-level call into the wallet,
// which then calls out), ShareLock v2 accepts it (ShareLock.ts:121-124, caller == from), but pool v5 refuses the share
// move: _lockCallsInTx (Pool.ts:485-496) only counts top-level call_contract ops to the Share lock, so
// transfer_shares fails at Pool.ts:1312 "the Share lock can move only the shares of your own lock call".
// Nothing is lost (the whole transaction reverts); the lock is just impossible through the wallet.
//
// Test 1 (expected PASS today): the top-level path works for a smart-wallet LP (regression for AB-115).
// Test 2 (A Few Pools, AB-219): by design the wrapped path stays refused, and nothing moves. The pool can only bind the
//   Share lock to what the account signed at the top level of the transaction (AB-115); the limit is in the README.
// Project: contracts/pool (copy into contracts/pool/assembly/__tests__/).
import { Base58, MockVM, authority, chain, system_calls, Protobuf, protocol } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const SW = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy"); // the LP: a smart-wallet contract account
const SL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // the Share lock the owner named
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const NONE = new Uint8Array(0);

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
let lpShares: u64 = 0;
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  caller(NONE);
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  new Pool().set_share_lock(new pool.address(SL));
  MockVM.commitTransaction();
  sign(SW); okCalls(2);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(SW, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  MockVM.commitTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }

describe("rt6 impersonator smart wallet share lock", () => {
  it("rt6 a smart wallet LP can lock with a top level lock call", () => {
    setup();
    const t = new protocol.transaction(new Uint8Array(34));
    t.id![0] = 11;
    const op = new protocol.operation();
    op.call_contract = new protocol.call_contract_operation(SL, 0x0c030586, Protobuf.encode(new pool.share_lock_lock_arguments(SW, VETH, VUSDT, 1000, 0, true), pool.share_lock_lock_arguments.encode));
    t.operations.push(op);
    MockVM.setTransaction(t);
    sign(SW); caller(SL);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(SW, SL, VETH, VUSDT, 1000));
    MockVM.commitTransaction();
    caller(NONE);
    expect(sharesOf(SL)).toBe(1000);
    expect(sharesOf(SW)).toBe(lpShares - 1000);
  });

  it("rt6 a lock made inside the smart wallet's own call is refused and moves nothing (documented limit)", () => {
    setup();
    // the transaction's only top-level op is a call of the LP's own smart wallet (any entry point); the wallet then
    // calls ShareLock.lock(from = SW), which ShareLock v2 allows (caller == from), and the Share lock calls the pool
    const t = new protocol.transaction(new Uint8Array(34));
    t.id![0] = 12;
    const op = new protocol.operation();
    op.call_contract = new protocol.call_contract_operation(SW, 0x01020304, new Uint8Array(0));
    t.operations.push(op);
    MockVM.setTransaction(t);
    sign(SW); caller(SL);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(SW, SL, VETH, VUSDT, 1000)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("the Share lock can move only the shares of your own lock call");
    MockVM.rollbackTransaction();
    caller(NONE);
    expect(sharesOf(SL)).toBe(0);
    expect(sharesOf(SW)).toBe(lpShares);
  });
});
