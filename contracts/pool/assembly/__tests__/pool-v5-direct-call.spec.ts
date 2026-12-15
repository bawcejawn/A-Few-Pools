// AB-065 (audit 2026-12-11): transfer_shares and claim_balance must be called directly by the signed transaction (or by
// the account's own smart wallet). A contract running inside a transaction the LP signed (a token hook, a router leg)
// must not move the LP's shares or claimable balance, even though the LP's signature is present.
import { Base58, MockVM, authority, chain, system_calls, Protobuf } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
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
  sign(LP); okCalls(2);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  MockVM.commitTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }

describe("pool v5 AB-065 direct-call rule", () => {
  it("transfer_shares from another contract inside the LP's transaction is refused; nothing moves", () => {
    setup();
    sign(LP); caller(EVIL);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, lpShares)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
    caller(NONE);
    expect(sharesOf(EVIL)).toBe(0);
    expect(sharesOf(LP)).toBe(lpShares);
  });

  it("transfer_shares signed and called directly still works; the LP's own smart wallet may call it too", () => {
    setup();
    sign(LP); caller(NONE);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, OTHER, VETH, VUSDT, 1000));
    MockVM.commitTransaction();
    expect(sharesOf(OTHER)).toBe(1000);
    sign(LP); caller(LP);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, OTHER, VETH, VUSDT, 500));
    MockVM.commitTransaction();
    expect(sharesOf(OTHER)).toBe(1500);
  });

  it("claim_balance from another contract inside the account's transaction is refused", () => {
    setup();
    sign(LP); caller(EVIL);
    expect(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
    // called directly, the direct-call rule passes and the normal rule answers (nothing to claim here)
    sign(LP); caller(NONE);
    expect(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, LP)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("nothing to claim");
    MockVM.rollbackTransaction();
  });

  it("the Share lock the owner named may move an LP's shares to ITSELF from inside the LP's transaction, nothing else", () => {
    setup();
    // EVIL stands for the Share lock contract here
    // not named yet: refused
    sign(LP); caller(EVIL);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, 1000)); }).toThrow();
    MockVM.rollbackTransaction();
    caller(NONE); sign(OWNER);
    new Pool().set_share_lock(new pool.address(EVIL));
    MockVM.commitTransaction();
    expect(new Pool().get_share_lock().value!.length).toBe(25);
    // named: it may move shares to itself
    sign(LP); caller(EVIL);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, 1000));
    MockVM.commitTransaction();
    caller(NONE);
    expect(sharesOf(EVIL)).toBe(1000);
    // but never to anyone else, and never claim_balance
    sign(LP); caller(EVIL);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, OTHER, VETH, VUSDT, 1000)); }).toThrow();
    MockVM.rollbackTransaction();
    sign(LP); caller(EVIL);
    expect(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
    // another contract can't pose as it
    sign(LP); caller(OTHER);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, 1000)); }).toThrow();
    MockVM.rollbackTransaction();
  });

  it("only the owner, called directly, can name the Share lock; never the pool itself; empty turns it off", () => {
    setup();
    caller(NONE); sign(LP);
    expect(() => { new Pool().set_share_lock(new pool.address(EVIL)); }).toThrow();
    MockVM.rollbackTransaction();
    sign(OWNER); caller(EVIL);
    expect(() => { new Pool().set_share_lock(new pool.address(EVIL)); }).toThrow();
    MockVM.rollbackTransaction();
    caller(NONE); sign(OWNER);
    expect(() => { new Pool().set_share_lock(new pool.address(CONTRACT_ID)); }).toThrow();
    MockVM.rollbackTransaction();
    sign(OWNER);
    new Pool().set_share_lock(new pool.address(EVIL));
    new Pool().set_share_lock(new pool.address(new Uint8Array(0)));
    MockVM.commitTransaction();
    const v = new Pool().get_share_lock().value;
    expect(v ? v!.length : 0).toBe(0);
    // switched off: the former lock is an ordinary contract again and is refused
    sign(LP); caller(EVIL);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, 1000)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
  });
});
