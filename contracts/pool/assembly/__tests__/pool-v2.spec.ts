// Pool v2 (Step 3 of the audit fixes): authorize() override (AB-005), owner pause (AB-015), argument checks
// before the lock (AB-008), 25-byte token ids (AB-014). The test contract key below is throwaway, test only.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
// AB-043: an upload transaction is paid by the owner wallet unless a test says otherwise
function paidByOwner(tx: protocol.transaction): protocol.transaction { const h = new protocol.transaction_header(); h.payer = OWNER; tx.header = h; return tx; }
function signedBy(sig: u8[]): void {
  const tx = paidByOwner(new protocol.transaction(bytes(TXID)));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(tx));
}
function call(caller: Uint8Array): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(KOIN, 0x27f576ca, caller, new Uint8Array(0)));
}
function upload(): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
}
function fresh(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  return p;
}

describe("pool v2", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("AB-005: a token transfer for the pool is only authorized when the pool's own code makes it", () => {
    const p = new Pool();
    expect(p.authorize(call(CONTRACT_ID)).value).toBe(true, "the pool paying out (caller = pool) is allowed");
    expect(p.authorize(call(new Uint8Array(0))).value).toBe(false, "a transfer signed with the contract key (no caller) is refused");
    expect(p.authorize(call(USER)).value).toBe(false, "a transfer started by any other contract is refused");
    expect(p.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, null)).value).toBe(false);
    expect(p.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application, null)).value).toBe(false);
  });

  it("AB-005: delay ON: code upload needs an announcement 24 h to 8 days old (v5; was 48 h to 9 days) AND the contract key's signature", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false, "no announcement: refused");
    auth(OWNER);
    p.announce_upgrade(upArgs());
    const u = p.get_upgrade();
    expect(u.allowed_from).toBe(u.announced_at + 24 * HOUR);
    at(1000 * HOUR + 23 * HOUR);
    expect(p.authorize(upload()).value).toBe(false, "23 hours later: still refused");
    at(1000 * HOUR + 24 * HOUR);
    expect(p.authorize(upload()).value).toBe(true, "24 hours later, signed by the contract key: allowed");
    signedBy(SIG_OTHER);
    expect(p.authorize(upload()).value).toBe(false, "signed by another key: refused");
    signedBy(SIG_CONTRACT);
    at(1000 * HOUR + 24 * HOUR + 7 * 24 * HOUR + 1);
    expect(p.authorize(upload()).value).toBe(false, "window over: refused");
    at(1000 * HOUR + 26 * HOUR);
    auth(OWNER);
    p.cancel_upgrade();
    expect(p.authorize(upload()).value).toBe(false, "cancelled: refused");
  });

  it("AB-005: only the owner can announce an upgrade (delay off or on)", () => {
    const p = fresh();
    auth(USER);
    P = p;
    expect(() => { P!.announce_upgrade(upArgs()); }).toThrow("a stranger must not announce an upgrade (delay off)");
  });

  it("AB-005: only the owner can announce an upgrade once the delay is on", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    auth(USER);
    P = p;
    expect(() => { P!.announce_upgrade(upArgs()); }).toThrow("a stranger must not announce an upgrade (delay on)");
  });

  it("AB-015: paused stops swaps and deposits, withdrawals still work", () => {
    const p = fresh();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    expect(p.get_paused().value).toBe(true);
    auth(USER);
    okCalls(2);
    const shares = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, shares, 0, 0));
    expect(r.amount_a > 0 && r.amount_b > 0).toBe(true, "withdrawal works while paused");
  });

  it("AB-015: paused swap is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    auth(USER);
    okCalls(2);
    P = p;
    expect(() => { P!.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 0, null)); }).toThrow("swaps are stopped while paused");
  });

  it("AB-015: paused deposit is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    auth(USER);
    okCalls(2);
    P = p;
    expect(() => { P!.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 1 * E8, 3000 * E8, 0)); }).toThrow("deposits are stopped while paused");
  });

  it("AB-015: a stranger cannot pause", () => {
    const p = fresh();
    auth(USER);
    P = p;
    expect(() => { P!.set_paused(new pool.bool_value(true)); }).toThrow("only the owner pauses");
  });

  it("AB-015: resuming restores swaps", () => {
    const p = fresh();
    auth(OWNER);
    p.set_paused(new pool.bool_value(true));
    p.set_paused(new pool.bool_value(false));
    auth(USER);
    okCalls(2);
    expect(p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null)).value > 0).toBe(true);
  });

  it("AB-014: a 50-byte token id is refused when creating a pool", () => {
    const p = new Pool();
    auth(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    auth(OWNER);
    P = p;
    expect(() => { const long = new Uint8Array(50); long.set(VETH, 0); long.set(VUSDT, 25); P!.create_pool(new pool.create_pool_arguments(long, KOIN, 100)); }).toThrow("token ids must be 25 bytes");
  });
});
