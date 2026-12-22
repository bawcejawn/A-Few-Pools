// Pool v2, Carl's choices of 2026-12-02:
// (1) fee controls: the owner can raise or lower each pool's fee (1..300 bps = up to 3%) and the owner's cut of it
//     (0..2000 bps of the fee = up to 20%) at any time, delay on or off, never past those hard caps;
// (2) the 24-hour (48 before v5) upgrade delay is built in but OFF; one owner switch turns it on for good (review option B).
//     While it is off, an upload still needs an owner announcement (within 24 hours) AND the contract key.
// The test contract key below is throwaway, test only (same as pool-v2.spec.ts).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { feesOn } from "./fee-helpers";
import { upArgs, upArgsBytes, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls, u128 } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const COLLECTOR = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const BPS: u64 = 10000;
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals
let Q: u64 = 0;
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
function upload(): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
}
function fees(fee: u32, share: u32): pool.set_pool_fees_arguments {
  return new pool.set_pool_fees_arguments(VETH, VUSDT, fee, share);
}
function poolNow(p: Pool): pool.pool_object { return p.get_pool(new pool.pair_arguments(VETH, VUSDT)); }
// fee rounded up, owner's cut rounded down (as in Pool._quote)
function feeOf(amount: u64, feeBps: u64): u64 { return (amount * feeBps + BPS - 1) / BPS; }
function ownerCutOf(fee: u64, shareBps: u64): u64 { return fee * shareBps / BPS; }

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

describe("pool v2: fee controls", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("a new pool starts with the owner's cut at 10% of the fee (unchanged from v1)", () => {
    const p = fresh();
    expect(poolNow(p).fee_bps).toBe(100);
    expect(poolNow(p).owner_share_bps).toBe(1000);
  });

  it("the owner can raise and lower the fee and the owner's cut freely, in any order", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(fees(300, 2000));
    expect(poolNow(p).fee_bps).toBe(300); expect(poolNow(p).owner_share_bps).toBe(2000);
    p.set_pool_fees(fees(1, 0));
    expect(poolNow(p).fee_bps).toBe(1); expect(poolNow(p).owner_share_bps).toBe(0);
    p.set_pool_fees(fees(250, 1500));
    expect(poolNow(p).fee_bps).toBe(250); expect(poolNow(p).owner_share_bps).toBe(1500);
    p.set_pool_fees(fees(30, 500));
    expect(poolNow(p).fee_bps).toBe(30); expect(poolNow(p).owner_share_bps).toBe(500);
  });

  it("cap edges that are allowed: fee 1 and 300 bps, owner cut 0 and 2000 bps", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(fees(1, 2000));
    expect(poolNow(p).fee_bps).toBe(1); expect(poolNow(p).owner_share_bps).toBe(2000);
    p.set_pool_fees(fees(300, 0));
    expect(poolNow(p).fee_bps).toBe(300); expect(poolNow(p).owner_share_bps).toBe(0);
  });

  it("a fee of 0 is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(0, 1000)); }).toThrow("fee 0 must be refused");
  });

  it("a fee of 301 bps (above 3%) is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(301, 1000)); }).toThrow("fee above 3% must be refused");
  });

  it("a huge fee (u32 max) is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(u32.MAX_VALUE, 1000)); }).toThrow("fee u32 max must be refused");
  });

  it("an owner cut of 2001 bps (above 20% of the fee) is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(100, 2001)); }).toThrow("owner cut above 20% must be refused");
  });

  it("an owner cut of u32 max is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(100, u32.MAX_VALUE)); }).toThrow("owner cut u32 max must be refused");
  });

  it("a stranger cannot change fees", () => {
    const p = fresh(); auth(USER); P = p;
    expect(() => { P!.set_pool_fees(fees(300, 2000)); }).toThrow("only the owner changes fees");
  });

  it("the fee collector cannot change fees", () => {
    const p = fresh();
    auth(OWNER);
    feesOn(p, new pool.fee_settings(OWNER, COLLECTOR));
    auth(COLLECTOR); P = p;
    expect(() => { P!.set_pool_fees(fees(300, 2000)); }).toThrow("the collector is not the owner");
  });

  it("changing fees on a pool that does not exist is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(new pool.set_pool_fees_arguments(KOIN, VUSDT, 100, 1000)); }).toThrow("no such pool");
  });

  it("a bad token id is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(new pool.set_pool_fees_arguments(new Uint8Array(24), VUSDT, 100, 1000)); }).toThrow("24-byte token");
  });

  it("a missing token id is refused", () => {
    const p = fresh(); auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(new pool.set_pool_fees_arguments(null, VUSDT, 100, 1000)); }).toThrow("missing token");
  });

  it("refused while another pool call holds the lock (no change in the middle of a swap)", () => {
    const p = fresh();
    p.lock.put(new pool.uint64(p._lockToken())); // AB-094: a call running in this same block holds the flag
    auth(OWNER); P = p;
    expect(() => { P!.set_pool_fees(fees(300, 2000)); }).toThrow("reentrancy");
  });

  it("the tokens can be given in either order; the lock is released afterwards", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(new pool.set_pool_fees_arguments(VUSDT, VETH, 42, 1234));
    expect(poolNow(p).fee_bps).toBe(42); expect(poolNow(p).owner_share_bps).toBe(1234);
    expect(p.lock.get()!.value).toBe(0);
  });

  it("only the named pool changes; reserves, shares and owed fees stay the same", () => {
    const p = fresh();
    auth(OWNER);
    p.create_pool(new pool.create_pool_arguments(KOIN, VUSDT, 200));
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, 1, null));
    const before = poolNow(p);
    auth(OWNER);
    p.set_pool_fees(fees(300, 2000));
    const after = poolNow(p);
    expect(after.reserve_a).toBe(before.reserve_a); expect(after.reserve_b).toBe(before.reserve_b);
    expect(after.total_shares).toBe(before.total_shares);
    expect(after.owner_fees_a).toBe(before.owner_fees_a); expect(after.owner_fees_b).toBe(before.owner_fees_b);
    const other = p.get_pool(new pool.pair_arguments(KOIN, VUSDT));
    expect(other.fee_bps).toBe(200); expect(other.owner_share_bps).toBe(1000);
  });

  it("emits pool.pool_fees_event with the old and new values", () => {
    const p = fresh();
    MockVM.clearEvents();
    auth(OWNER);
    p.set_pool_fees(fees(250, 1500));
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("pool.pool_fees_event");
    const e = Protobuf.decode<pool.pool_fees_event>(ev[0].data!, pool.pool_fees_event.decode);
    expect(e.old_fee_bps).toBe(100); expect(e.new_fee_bps).toBe(250);
    expect(e.old_owner_share_bps).toBe(1000); expect(e.new_owner_share_bps).toBe(1500);
  });

  it("a swap after a change charges the new fee and sets aside the new owner's cut", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(fees(300, 2000));
    const before = poolNow(p);
    const amt: u64 = 1 * E8;
    const q = p.get_quote(new pool.quote_arguments(VETH, VUSDT, amt)).value;
    const inAfterFee = amt - feeOf(amt, 300);
    const want = u128.div(u128.mul(u128.fromU64(inAfterFee), u128.fromU64(before.reserve_b)), u128.fromU64(before.reserve_a + inAfterFee)).toU64();
    expect(q).toBe(want, "quote uses the new 3% fee");
    auth(USER); okCalls(2);
    expect(p.swap(new pool.swap_arguments(USER, VETH, VUSDT, amt, q, null)).value).toBe(q);
    const owed = ownerCutOf(feeOf(amt, 300), 2000);
    const after = poolNow(p);
    expect(after.owner_fees_a).toBe(owed, "owner's cut is 20% of the 3% fee");
    expect(after.reserve_a).toBe(before.reserve_a + amt - owed, "the rest of the fee stays with liquidity providers");
  });

  it("an owner cut of 0 sends the whole fee to liquidity providers", () => {
    const p = fresh();
    auth(OWNER);
    p.set_pool_fees(fees(100, 0));
    const before = poolNow(p);
    auth(USER); okCalls(2);
    p.swap(new pool.swap_arguments(USER, VUSDT, VETH, 3000 * E8, 1, null));
    const after = poolNow(p);
    expect(after.owner_fees_b).toBe(0);
    expect(after.reserve_b).toBe(before.reserve_b + 3000 * E8);
  });

  it("a fee raised just before a trade lands: min_out protects the trader", () => {
    const p = fresh();
    Q = p.get_quote(new pool.quote_arguments(VETH, VUSDT, 1 * E8)).value; // quoted at 1%
    auth(OWNER);
    p.set_pool_fees(fees(300, 1000)); // raised to 3% before the trade lands
    auth(USER); okCalls(2); P = p;
    expect(() => { P!.swap(new pool.swap_arguments(USER, VETH, VUSDT, 1 * E8, Q, null)); }).toThrow("min_out protects the trader");
  });

  it("fee changes still work, within the same caps, after the upgrade delay is switched on", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    p.set_pool_fees(fees(300, 2000));
    expect(poolNow(p).fee_bps).toBe(300); expect(poolNow(p).owner_share_bps).toBe(2000);
    p.set_pool_fees(fees(1, 0));
    expect(poolNow(p).fee_bps).toBe(1); expect(poolNow(p).owner_share_bps).toBe(0);
  });

  it("after the delay is on, a fee above 3% is still refused", () => {
    const p = fresh(); auth(OWNER); p.enable_upgrade_delay(); P = p;
    expect(() => { P!.set_pool_fees(fees(301, 1000)); }).toThrow();
  });

  it("after the delay is on, an owner cut above 20% is still refused", () => {
    const p = fresh(); auth(OWNER); p.enable_upgrade_delay(); P = p;
    expect(() => { P!.set_pool_fees(fees(100, 2001)); }).toThrow();
  });
});

describe("pool v2: upgrade delay switch (built in, OFF, one way)", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("starts off", () => {
    const p = fresh();
    expect(p.get_upgrade_delay().value).toBe(false);
  });

  it("delay off: an upload with no announcement is refused, even signed by the contract key", () => {
    const p = fresh();
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false);
  });

  it("delay off: after an announcement, the contract key may upload at once and up to 24 hours later", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    const u = p.get_upgrade();
    expect(u.announced_at).toBe(T0);
    expect(u.allowed_from).toBe(T0, "no waiting while the delay is off");
    expect(u.allowed_until).toBe(T0 + 24 * HOUR);
    signedBy(SIG_CONTRACT);
    // AB-043: an approved upload uses the announcement up, so each time edge is probed and then rolled back
    // (as if that upload was never sent)
    MockVM.commitTransaction();
    expect(p.authorize(upload()).value).toBe(true, "same moment: allowed");
    expect(p.get_upgrade().announced_at).toBe(0, "the approved upload used the announcement up");
    MockVM.rollbackTransaction();
    at(T0 + 24 * HOUR);
    expect(p.authorize(upload()).value).toBe(true, "exactly 24 hours later: allowed");
    MockVM.rollbackTransaction();
    at(T0 + 24 * HOUR + 1);
    expect(p.authorize(upload()).value).toBe(false, "after 24 hours: refused");
  });

  it("a REAL upload transaction (80 KB of wasm inside) signed by the contract key passes the gate", () => {
    // regression: reading the whole transaction (System.getTransaction) overflows the system-call buffer when the
    // transaction carries the new wasm, which made every upload impossible (found on the local chain)
    // (AB-123: the announcement names this 80 KB code, and the upload carries it with all three flags on)
    const p = fresh();
    auth(OWNER);
    const big = new Uint8Array(80000); for (let i = 0; i < 80000; i++) big[i] = <u8>(i % 251);
    p.announce_upgrade(upArgsBytes(big));
    const tx = paidByOwner(new protocol.transaction(bytes(TXID)));
    tx.operations.push(new protocol.operation(new protocol.upload_contract_operation(CONTRACT_ID, big, "", true, true, true)));
    tx.signatures.push(bytes(SIG_OTHER));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(tx);
    expect(p.authorize(upload()).value).toBe(true, "delay off, inside the window, contract key's signature (second of two)");
    auth(OWNER);
    p.cancel_upgrade();
    expect(p.authorize(upload()).value).toBe(false, "same transaction, window closed");
  });

  it("delay off: the announcement alone is not enough; the contract key must sign", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    signedBy(SIG_OTHER);
    expect(p.authorize(upload()).value).toBe(false, "signed by another key: refused");
    MockVM.setTransaction(paidByOwner(new protocol.transaction(new Uint8Array(0))));
    expect(p.authorize(upload()).value).toBe(false, "no transaction id / signature: refused");
  });

  it("delay off: cancel closes the window", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    p.cancel_upgrade();
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false);
    expect(p.get_upgrade().announced_at).toBe(0);
  });

  it("a stranger cannot switch the delay on", () => {
    const p = fresh(); auth(USER); P = p;
    expect(() => { P!.enable_upgrade_delay(); }).toThrow("only the owner switches the delay on");
  });

  it("the fee collector cannot switch the delay on", () => {
    const p = fresh();
    auth(OWNER);
    feesOn(p, new pool.fee_settings(OWNER, COLLECTOR));
    auth(COLLECTOR); P = p;
    expect(() => { P!.enable_upgrade_delay(); }).toThrow();
  });

  it("the owner switches it on; it emits pool.upgrade_delay_event", () => {
    const p = fresh();
    MockVM.clearEvents();
    auth(OWNER);
    p.enable_upgrade_delay();
    expect(p.get_upgrade_delay().value).toBe(true);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("pool.upgrade_delay_event");
    expect(Protobuf.decode<pool.upgrade_delay_event>(ev[0].data!, pool.upgrade_delay_event.decode).enabled).toBe(true);
  });

  it("one way: switching it on a second time is refused and it stays on", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    P = p;
    expect(p.get_upgrade_delay().value).toBe(true);
    expect(() => { P!.enable_upgrade_delay(); }).toThrow("already on");
    // (mock-vm does not roll back a refused call, so state is not read after it; the local-chain test checks that)
  });

  it("one way: pausing, resuming, fee changes, announce and cancel never switch it off", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    p.set_paused(new pool.bool_value(true));
    p.set_paused(new pool.bool_value(false));
    p.set_pool_fees(fees(1, 0));
    p.announce_upgrade(upArgs());
    p.cancel_upgrade();
    expect(p.get_upgrade_delay().value).toBe(true);
  });

  it("switching it on clears an earlier announcement, so the 24-hour wait starts fresh", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    at(T0 + 72 * HOUR);
    p.enable_upgrade_delay();
    expect(p.get_upgrade().announced_at).toBe(0);
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false, "the old announcement no longer opens the gate");
  });

  it("delay on: exact edges: 24 h minus 1 ms refused, 24 h allowed, 24 h + 7 days allowed, 1 ms later refused", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    p.announce_upgrade(upArgs());
    const u = p.get_upgrade();
    expect(u.allowed_from).toBe(T0 + 24 * HOUR);
    expect(u.allowed_until).toBe(T0 + 24 * HOUR + 7 * 24 * HOUR);
    signedBy(SIG_CONTRACT);
    MockVM.commitTransaction(); // each approved probe below is rolled back: an approved upload uses the announcement up (AB-043)
    at(T0); expect(p.authorize(upload()).value).toBe(false, "right after the announcement: refused");
    at(T0 + 24 * HOUR - 1); expect(p.authorize(upload()).value).toBe(false, "1 ms early: refused");
    at(T0 + 24 * HOUR); expect(p.authorize(upload()).value).toBe(true, "24 h: allowed"); MockVM.rollbackTransaction();
    at(T0 + 24 * HOUR + 7 * 24 * HOUR); expect(p.authorize(upload()).value).toBe(true, "last moment: allowed"); MockVM.rollbackTransaction();
    at(T0 + 24 * HOUR + 7 * 24 * HOUR + 1); expect(p.authorize(upload()).value).toBe(false, "1 ms late: refused");
  });

  it("delay on: announce emits the 24-hour times (v5) in pool.upgrade_event", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    MockVM.clearEvents();
    p.announce_upgrade(upArgs());
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    const e = Protobuf.decode<pool.upgrade_event>(ev[0].data!, pool.upgrade_event.decode);
    expect(e.allowed_from).toBe(T0 + 24 * HOUR);
    expect(e.allowed_until).toBe(T0 + 24 * HOUR + 7 * 24 * HOUR);
  });

  it("the contract-key lockout is the same with the delay off and on", () => {
    const p = fresh();
    const transferBy = (caller: Uint8Array): authority.authorize_arguments =>
      new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VUSDT, 0x27f576ca, caller, new Uint8Array(0)));
    signedBy(SIG_CONTRACT);
    expect(p.authorize(transferBy(new Uint8Array(0))).value).toBe(false, "delay off: a transfer signed with the contract key is refused");
    expect(p.authorize(transferBy(CONTRACT_ID)).value).toBe(true, "delay off: the pool paying out is allowed");
    auth(OWNER);
    p.enable_upgrade_delay();
    expect(p.authorize(transferBy(new Uint8Array(0))).value).toBe(false, "delay on: still refused");
    expect(p.authorize(transferBy(CONTRACT_ID)).value).toBe(true, "delay on: payouts still allowed");
  });

  it("withdrawals still work while paused, with the delay on", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    p.set_paused(new pool.bool_value(true));
    auth(USER); okCalls(2);
    // the mock VM's head info is set again (same value as beforeEach): without it, after the AB-113 change, mock-vm fails
    // to decode get_head_info here (protobufjs "index out of range" in System.getHeadInfo from _updateOracle). Mock only.
    at(T0);
    const shares = p.get_shares(new pool.shares_arguments(VETH, VUSDT, USER)).value;
    const r = p.remove_liquidity(new pool.remove_liquidity_arguments(USER, VETH, VUSDT, shares, 0, 0));
    expect(r.amount_a > 0 && r.amount_b > 0).toBe(true);
  });
});
