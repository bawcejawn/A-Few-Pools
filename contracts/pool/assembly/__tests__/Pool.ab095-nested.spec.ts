// AB-095 (15 Dec audit, Audit Bot proof AFP-P-01/02, adopted with the fix): every pool action that spends a position or
// tokens refuses a call from inside another contract, even with the account's signature (a plain wallet's signature
// covers any contract running inside a transaction it signed). Modelled with MockVM.setCaller(EVIL) + the LP's signature.
// The account's own smart wallet (caller == from) and a direct call still work.
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const EVIL = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const EMPTY = new Uint8Array(0);
const E8: u64 = 100000000;
let G_S: u64 = 0; // closures in AssemblyScript can't capture locals

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function direct(): void { MockVM.setCaller(new chain.caller_data(EMPTY, chain.privilege.user_mode)); }
function from(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  direct();
  sign(CONTRACT_ID);
  new Pool().initialize(new pool.initialize_arguments(OWNER));
  sign(OWNER);
  new Pool().create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  sign(LP); okCalls(2);
  new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  sign(LP); okCalls(2);
  new Pool().exit_liquidity(new pool.exit_liquidity_arguments(LP, VETH, VUSDT, 1000000, 0, 0, VETH)); // a claimable
  MockVM.commitTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }

describe("AB-065 paths stay fixed", () => {
  it("transfer_shares from inside another contract is refused even with the LP's signature", () => {
    setup();
    sign(LP); from(EVIL); okCalls(0);
    expect(() => { new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, EVIL, VETH, VUSDT, 100)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
  it("claim_balance from inside another contract is refused even with the LP's signature", () => {
    setup();
    sign(LP); from(EVIL); okCalls(1);
    expect(() => { new Pool().claim_balance(new pool.claim_balance_arguments(VETH, LP, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
  it("the LP's own smart wallet (caller == from) may still move its shares", () => {
    setup();
    sign(LP); from(LP); okCalls(0);
    new Pool().transfer_shares(new pool.transfer_shares_arguments(LP, OWNER, VETH, VUSDT, 100));
    direct();
    expect(sharesOf(OWNER)).toBe(100);
  });
});

describe("AB-095: value can't be redirected by a contract inside the victim's transaction", () => {
  it("swap(from = LP, receiver = EVIL) called by EVIL inside the LP's transaction is refused", () => {
    setup();
    sign(LP); from(EVIL); okCalls(2);
    expect(() => { new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 1, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
  it("swap_exact_out(from = LP, receiver = EVIL) called by EVIL inside the LP's transaction is refused", () => {
    setup();
    sign(LP); from(EVIL); okCalls(2);
    expect(() => { new Pool().swap_exact_out(new pool.swap_exact_out_arguments(LP, VUSDT, VETH, E8 / 10, 1000 * E8, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
  it("add_liquidity(from = LP, shares_to = EVIL) called by EVIL inside the LP's transaction is refused", () => {
    setup();
    sign(LP); from(EVIL); okCalls(2);
    expect(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, EVIL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
});

describe("AB-095: no forced exit", () => {
  it("remove_liquidity(from = LP) called by EVIL inside the LP's transaction is refused", () => {
    setup();
    G_S = sharesOf(LP);
    sign(LP); from(EVIL); okCalls(2);
    expect(() => { new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, G_S, 0, 0)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
  it("exit_liquidity(from = LP) called by EVIL inside the LP's transaction is refused", () => {
    setup();
    G_S = sharesOf(LP);
    sign(LP); from(EVIL); okCalls(2);
    expect(() => { new Pool().exit_liquidity(new pool.exit_liquidity_arguments(LP, VETH, VUSDT, G_S, 0, 0, VUSDT)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
  });
});

describe("AB-095: direct calls and the LP's own smart wallet still work", () => {
  it("a direct swap, add and remove by the LP still work", () => {
    setup();
    sign(LP); direct(); okCalls(2);
    new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 1));
    sign(LP); direct(); okCalls(2);
    new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0));
    direct();
    G_S = sharesOf(LP);
    sign(LP); direct(); okCalls(2);
    new Pool().remove_liquidity(new pool.remove_liquidity_arguments(LP, VETH, VUSDT, G_S / 2, 0, 0));
    direct();
    expect(sharesOf(LP)).toBe(G_S - G_S / 2);
  });
  it("the LP's own smart wallet (caller == from) may still swap", () => {
    setup();
    sign(LP); from(LP); okCalls(2);
    new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 1));
    direct();
    expect(sharesOf(LP)).toBeGreaterThan(0);
  });
});
