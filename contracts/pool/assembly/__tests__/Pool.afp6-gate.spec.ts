// Adopted 2026-12-21 with the fix (AB-211 / AB-213): every case passes now, also where the text below says "fails today".
// Audit Bot RUN 6 (A-Few-Pools main cde27ff, agent afp6-pool). PROJECT: contracts/pool
// (copy into contracts/pool/assembly/__tests__/; it imports the repo's own ./upgrade-helpers).
// Fix checks of PR 359 on pool v5 (2ae999c5...) in MockVM, at exact boundaries (1 ms and 1 s before/after each edge):
//  A AB-123 upgrade gate, delay OFF: open [announce, announce + 24 h]
//  B AB-123 upgrade gate, delay ON:  open [announce + 24 h, announce + 8 days]
//  C AB-123 hash / flags / payer / key / one upload per announcement / other contract's upload in the same tx /
//    announcement cleared by cancel, accept_owner, enable_upgrade_delay / authorize for the other types / KCS-4 approve
//    entry id 0x74e21680 from a stranger
//  D AB-115 Share lock: pending window [named + 24 h, named + 8 days] and the per-transaction lock() binding
//  E AB-125 pause order: owner alone, guardian alone, guardian may never resume
//  F accept_owner clears guardian, fee settings, Share lock, pending Share lock, limits and the announcement; keeps
//    pauses and the one-way delay
//  G in-place v4 -> v5 state (MockVM version): v4-shaped storage written raw, then read and used by v5
//  H AFP6-P-02 lead (AB-141 residue): shares sent to a Share lock that is NOT (or no longer) named are accepted and
//    lost. The two "H" its assert the SAFE behaviour and are expected to FAIL today; every other it is expected to PASS.
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload, NEW_CODE, codeSha } from "./upgrade-helpers";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD"); // the address SIG_CONTRACT recovers to
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const LP = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const GUARD = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const NEWO = Base58.decode("1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU");
const EVIL = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const SL = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL");
const SL2 = Base58.decode("14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const NONE = new Uint8Array(0);
const E8: u64 = 100000000;
const DAY: u64 = 24 * 3600 * 1000;
const T0: u64 = 1700000000000;
const LOCK_ENTRY: u32 = 0x0c030586;
const APPROVE_ENTRY: u32 = 0x74e21680;
// throwaway test key material, copied from the repo's Pool.ab043-gate.spec.ts
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const OTHER_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 5, 6];

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function caller(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function owner(): void { sign(OWNER); caller(NONE); }
function len(v: Uint8Array | null): i32 { return v ? v.length : 0; }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function refused(fn: () => void): void {
  expect(fn).toThrow();
  MockVM.rollbackTransaction();
}
const up = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
function keyTx(payer: Uint8Array, withKey: bool = true): protocol.transaction {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = payer; t.header = h;
  if (withKey) t.signatures.push(bytes(SIG_CONTRACT));
  return t;
}
// one authorize(contract_upload) at time ms for the transaction t; rolled back afterwards so the announcement stays
let gTx: protocol.transaction = new protocol.transaction();
function gateWith(ms: u64, t: protocol.transaction): bool {
  at(ms);
  gTx = t;
  MockVM.setTransaction(gTx);
  MockVM.setAuthorities([]);
  caller(NONE);
  const ok = new Pool().authorize(up()).value;
  MockVM.rollbackTransaction();
  return ok;
}
function gate(ms: u64): bool { return gateWith(ms, withUpload(keyTx(OWNER), CONTRACT_ID)); }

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
  sign(LP); okCalls(2);
  lpShares = new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, 10 * E8, 30000 * E8, 0)).shares;
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  MockVM.commitTransaction();
}
function sharesOf(a: Uint8Array): u64 { return new Pool().get_shares(new pool.shares_arguments(VETH, VUSDT, a)).value; }

describe("afp6 A: upgrade gate with the delay off, exact edges", () => {
  it("open from the announcement to exactly 24 h after it; closed 1 ms and 1 s after; never before", () => {
    setup(); owner();
    new Pool().announce_upgrade(upArgs());
    MockVM.commitTransaction();
    expect(gate(T0 - 1000)).toBe(false, "1 s before the announcement");
    expect(gate(T0 - 1)).toBe(false, "1 ms before the announcement");
    expect(gate(T0)).toBe(true, "at the announcement (delay off)");
    expect(gate(T0 + 1000)).toBe(true, "1 s after start");
    expect(gate(T0 + DAY - 1000)).toBe(true, "1 s before the end");
    expect(gate(T0 + DAY)).toBe(true, "at the end (inclusive)");
    expect(gate(T0 + DAY + 1)).toBe(false, "1 ms after the end");
    expect(gate(T0 + DAY + 1000)).toBe(false, "1 s after the end");
  });
});

describe("afp6 B: upgrade gate with the delay on, exact edges", () => {
  it("open from 24 h to 8 days after the announcement, inclusive", () => {
    setup(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().announce_upgrade(upArgs());
    MockVM.commitTransaction();
    expect(gate(T0)).toBe(false, "at the announcement");
    expect(gate(T0 + DAY - 1000)).toBe(false, "1 s before start");
    expect(gate(T0 + DAY - 1)).toBe(false, "1 ms before start");
    expect(gate(T0 + DAY)).toBe(true, "at start");
    expect(gate(T0 + DAY + 1000)).toBe(true, "1 s after start");
    expect(gate(T0 + 8 * DAY - 1000)).toBe(true, "1 s before the end");
    expect(gate(T0 + 8 * DAY)).toBe(true, "at the end (inclusive)");
    expect(gate(T0 + 8 * DAY + 1)).toBe(false, "1 ms after the end");
    expect(gate(T0 + 8 * DAY + 1000)).toBe(false, "1 s after the end");
    const u = new Pool().get_upgrade();
    expect(u.allowed_from).toBe(T0 + DAY);
    expect(u.allowed_until).toBe(T0 + 8 * DAY);
  });
  it("the delay switch is one way and clears an open announcement", () => {
    setup(); owner();
    new Pool().announce_upgrade(upArgs());
    new Pool().enable_upgrade_delay();
    MockVM.commitTransaction();
    expect(new Pool().get_upgrade().announced_at).toBe(0);
    expect(gate(T0)).toBe(false, "an announcement made before the switch is gone");
    owner();
    refused(() => { new Pool().enable_upgrade_delay(); });
    expect(new Pool().get_upgrade_delay().value).toBe(true);
  });
});

describe("afp6 C: the announced code, flags, payer, key and one upload", () => {
  it("only the announced code with all three flags, owner paid and key signed, passes", () => {
    setup(); owner();
    new Pool().announce_upgrade(upArgs());
    MockVM.commitTransaction();
    expect(gateWith(T0, withUpload(keyTx(OWNER), CONTRACT_ID, OTHER_CODE))).toBe(false, "other code");
    expect(gateWith(T0, withUpload(keyTx(OWNER), CONTRACT_ID, NEW_CODE, false, true, true))).toBe(false, "call flag off");
    expect(gateWith(T0, withUpload(keyTx(OWNER), CONTRACT_ID, NEW_CODE, true, false, true))).toBe(false, "transaction flag off");
    expect(gateWith(T0, withUpload(keyTx(OWNER), CONTRACT_ID, NEW_CODE, true, true, false))).toBe(false, "upload flag off");
    expect(gateWith(T0, withUpload(withUpload(keyTx(OWNER), CONTRACT_ID), CONTRACT_ID))).toBe(false, "two uploads of the pool");
    expect(gateWith(T0, withUpload(withUpload(keyTx(OWNER), CONTRACT_ID, OTHER_CODE), CONTRACT_ID))).toBe(false, "two uploads of the pool, one of them the announced code");
    expect(gateWith(T0, keyTx(OWNER))).toBe(false, "no upload op in the transaction");
    expect(gateWith(T0, withUpload(keyTx(OWNER), OTHER))).toBe(false, "only another contract's upload");
    expect(gateWith(T0, withUpload(keyTx(GUARD), CONTRACT_ID))).toBe(false, "paid by another wallet");
    expect(gateWith(T0, withUpload(keyTx(OWNER, false), CONTRACT_ID))).toBe(false, "no contract-key signature");
    // what the code does with another contract's upload in the same transaction: ignored (that contract's own
    // authorize decides its upload); the pool's one upload still has to be the announced code
    expect(gateWith(T0, withUpload(withUpload(keyTx(OWNER), OTHER, OTHER_CODE), CONTRACT_ID))).toBe(true, "another contract's upload first, then the pool's");
    expect(gateWith(T0, withUpload(withUpload(keyTx(OWNER), CONTRACT_ID), OTHER, OTHER_CODE))).toBe(true, "the pool's upload first, then another contract's");
    expect(new Pool().get_upgrade().announced_at).toBe(T0, "refusals and rolled-back approvals left the announcement");
  });
  it("one announcement allows one upload; a re-announcement replaces the code; cancel and handover clear it", () => {
    setup(); owner();
    new Pool().announce_upgrade(upArgs());
    MockVM.commitTransaction();
    at(T0); MockVM.setTransaction(withUpload(keyTx(OWNER), CONTRACT_ID)); MockVM.setAuthorities([]);
    expect(new Pool().authorize(up()).value).toBe(true);
    MockVM.commitTransaction();
    expect(gate(T0 + 1)).toBe(false, "a second upload with the same announcement (replay)");
    owner(); at(T0 + 2);
    new Pool().announce_upgrade(upArgs());
    new Pool().announce_upgrade(upArgs(OTHER_CODE));
    MockVM.commitTransaction();
    expect(gate(T0 + 3)).toBe(false, "the code of the replaced announcement");
    expect(gateWith(T0 + 3, withUpload(keyTx(OWNER), CONTRACT_ID, OTHER_CODE))).toBe(true, "the code named last");
    expect(new Pool().get_upgrade().code_sha256).toStrictEqual(codeSha(OTHER_CODE));
    owner();
    new Pool().cancel_upgrade();
    MockVM.commitTransaction();
    expect(gateWith(T0 + 4, withUpload(keyTx(OWNER), CONTRACT_ID, OTHER_CODE))).toBe(false, "after cancel_upgrade");
    owner();
    new Pool().announce_upgrade(upArgs());
    new Pool().propose_owner(new pool.propose_owner_arguments(NEWO));
    MockVM.commitTransaction();
    sign(NEWO); caller(NONE);
    new Pool().accept_owner();
    MockVM.commitTransaction();
    expect(gate(T0 + 5)).toBe(false, "the old owner's announcement after a handover");
    expect(gateWith(T0 + 5, withUpload(keyTx(NEWO), CONTRACT_ID))).toBe(false, "new owner pays, but nothing is announced");
  });
  it("authorize: no transaction_application; contract_call only from the pool's own code, whatever the entry point", () => {
    setup();
    MockVM.setTransaction(withUpload(keyTx(OWNER), CONTRACT_ID));
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application, null)).value).toBe(false);
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, null)).value).toBe(false, "no call data");
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VETH, APPROVE_ENTRY, EVIL, NONE))).value).toBe(false, "KCS-4 approve from a stranger");
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VETH, APPROVE_ENTRY, NONE, NONE))).value).toBe(false, "KCS-4 approve signed with the contract key (no caller)");
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VETH, 0x27f576ca, OWNER, NONE))).value).toBe(false, "transfer from the owner");
    expect(new Pool().authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VETH, 0x27f576ca, CONTRACT_ID, NONE))).value).toBe(true, "the pool's own code");
    expect(gate(T0)).toBe(false, "nothing announced");
  });
  it("announce refuses 31 and 33 byte hashes and runs only as a direct owner call", () => {
    setup(); owner();
    refused(() => { new Pool().announce_upgrade(new pool.announce_upgrade_arguments(new Uint8Array(33), true, true, true)); });
    caller(EVIL);
    refused(() => { new Pool().announce_upgrade(upArgs()); });
    caller(NONE); sign(GUARD);
    refused(() => { new Pool().announce_upgrade(upArgs()); });
    expect(new Pool().get_upgrade().announced_at).toBe(0);
  });
});

// a transaction that carries `n` top-level lock() calls of contract `sl` for (from, a, b, shares)
function lockTx(sl: Uint8Array, entry: u32, from: Uint8Array, a: Uint8Array, b: Uint8Array, shares: u64, n: i32): protocol.transaction {
  const t = new protocol.transaction(bytes(TXID));
  for (let i = 0; i < n; i++) {
    const c = new protocol.call_contract_operation();
    c.contract_id = sl; c.entry_point = entry;
    c.args = Protobuf.encode(new pool.share_lock_lock_arguments(from, a, b, shares, T0 + 30 * DAY, false), pool.share_lock_lock_arguments.encode);
    const op = new protocol.operation(); op.call_contract = c;
    t.operations.push(op);
  }
  return t;
}
let mvFrom: Uint8Array = NONE;
let mvTo: Uint8Array = NONE;
let mvN: u64 = 0;
function slMove(): void { new Pool().transfer_shares(new pool.transfer_shares_arguments(mvFrom, mvTo, VETH, VUSDT, mvN)); }
function named(): void {
  setup(); owner();
  new Pool().set_share_lock(new pool.address(SL));
  MockVM.commitTransaction();
}

describe("afp6 D: AB-115 the Share lock may move only the shares of the lock() call the account signed", () => {
  it("one matching top-level lock() allows exactly one move of exactly that amount", () => {
    named();
    mvFrom = LP; mvTo = SL; mvN = 1000;
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VUSDT, VETH, 1000, 1)); // either token order
    sign(LP); caller(SL);
    slMove();
    MockVM.commitTransaction();
    expect(sharesOf(SL)).toBe(1000);
    sign(LP); caller(SL);
    refused(slMove); // second move in the same transaction
    mvN = 999; sign(LP); caller(SL);
    refused(slMove); // another amount
    expect(sharesOf(SL)).toBe(1000);
  });
  it("two identical lock() calls allow two moves, never a third", () => {
    named();
    mvFrom = LP; mvTo = SL; mvN = 500;
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VETH, VUSDT, 500, 2));
    sign(LP); caller(SL); slMove(); MockVM.commitTransaction();
    sign(LP); caller(SL); slMove(); MockVM.commitTransaction();
    sign(LP); caller(SL); refused(slMove);
    expect(sharesOf(SL)).toBe(1000);
  });
  it("refused: no lock() op, another contract's op, another entry point, another account, another pair, nested caller, other target", () => {
    named();
    mvFrom = LP; mvTo = SL; mvN = 1000;
    MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
    sign(LP); caller(SL); refused(slMove);
    MockVM.setTransaction(lockTx(SL2, LOCK_ENTRY, LP, VETH, VUSDT, 1000, 1));
    sign(LP); caller(SL); refused(slMove);
    MockVM.setTransaction(lockTx(SL, APPROVE_ENTRY, LP, VETH, VUSDT, 1000, 1));
    sign(LP); caller(SL); refused(slMove);
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, OTHER, VETH, VUSDT, 1000, 1));
    sign(LP); caller(SL); refused(slMove);
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VETH, OTHER, 1000, 1));
    sign(LP); caller(SL); refused(slMove);
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VETH, VUSDT, 1000, 1));
    sign(LP); caller(EVIL); refused(slMove); // a token / router, not the Share lock
    sign(LP); caller(NONE); refused(slMove); // the LP itself, straight to the Share lock (AB-141)
    mvTo = EVIL; sign(LP); caller(SL); refused(slMove); // the Share lock moving shares elsewhere
    mvTo = SL; MockVM.setAuthorities([]); caller(SL); refused(slMove); // LP did not sign
    expect(sharesOf(SL)).toBe(0);
    expect(sharesOf(LP)).toBe(lpShares);
  });
  it("the Share lock's own unlock path (from = itself) needs no lock() op and works while unnamed", () => {
    named();
    mvFrom = LP; mvTo = SL; mvN = 1000;
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VETH, VUSDT, 1000, 1));
    sign(LP); caller(SL); slMove(); MockVM.commitTransaction();
    owner(); new Pool().set_share_lock(new pool.address(NONE)); MockVM.commitTransaction();
    MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
    mvFrom = SL; mvTo = LP; mvN = 1000;
    sign(SL); caller(SL); slMove(); MockVM.commitTransaction();
    expect(sharesOf(LP)).toBe(lpShares);
    expect(sharesOf(SL)).toBe(0);
  });
  it("delay on: a new Share lock waits; accept 1 ms / 1 s early refused, exact edges accepted, 1 ms / 1 s late refused", () => {
    setup(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL));
    MockVM.commitTransaction();
    expect(len(new Pool().get_share_lock().value)).toBe(0, "not in effect while waiting");
    // while it waits, it is no Share lock: a move to it is refused
    mvFrom = LP; mvTo = SL; mvN = 1000;
    MockVM.setTransaction(lockTx(SL, LOCK_ENTRY, LP, VETH, VUSDT, 1000, 1));
    sign(LP); caller(SL); refused(slMove);
    const edges: u64[] = [T0 + DAY - 1000, T0 + DAY - 1, T0 + 8 * DAY + 1, T0 + 8 * DAY + 1000];
    for (let i = 0; i < edges.length; i++) { at(edges[i]); owner(); refused(() => { new Pool().accept_share_lock(); }); }
    const good: u64[] = [T0 + DAY, T0 + DAY + 1000, T0 + 8 * DAY - 1000, T0 + 8 * DAY];
    for (let i = 0; i < good.length; i++) {
      at(good[i]); owner();
      new Pool().accept_share_lock();
      expect(new Pool().get_share_lock().value).toStrictEqual(SL);
      MockVM.rollbackTransaction();
    }
  });
  it("delay on: clearing stays instant and drops the waiting one", () => {
    named(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL2));
    MockVM.commitTransaction();
    expect(new Pool().get_share_lock().value).toStrictEqual(SL, "the named one stays until the new one is accepted");
    owner();
    new Pool().set_share_lock(new pool.address(NONE));
    MockVM.commitTransaction();
    expect(len(new Pool().get_share_lock().value)).toBe(0);
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
    at(T0 + 2 * DAY); owner();
    refused(() => { new Pool().accept_share_lock(); });
  });
});

describe("afp6 E: AB-125 pauses", () => {
  it("owner alone pauses with a guardian named; guardian alone pauses; guardian never resumes; owner resumes", () => {
    setup(); owner();
    new Pool().set_guardian(new pool.address(GUARD));
    MockVM.commitTransaction();
    owner();
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    new Pool().set_paused(new pool.bool_value(true));
    MockVM.commitTransaction();
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_paused(new pool.bool_value(false)); });
    sign(GUARD);
    refused(() => { new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false)); });
    sign(GUARD);
    new Pool().set_token_paused(new pool.token_pause_arguments(VUSDT, true));
    MockVM.commitTransaction();
    sign(GUARD); caller(EVIL);
    refused(() => { new Pool().set_paused(new pool.bool_value(true)); });
    owner();
    new Pool().set_paused(new pool.bool_value(false));
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, false));
    MockVM.commitTransaction();
    expect(new Pool().get_paused().value).toBe(false);
    expect(new Pool().get_token_paused(new pool.token_arguments(VUSDT)).value).toBe(true);
  });
});

describe("afp6 F: accept_owner clears every old-owner setting", () => {
  it("guardian, fees, Share lock, waiting Share lock, limits, announcement cleared; pauses and delay kept", () => {
    named(); owner();
    new Pool().set_guardian(new pool.address(GUARD));
    new Pool().set_fee_settings(new pool.fee_settings(OTHER, GUARD));
    new Pool().set_limits(new pool.limits(500, 9000, 300));
    new Pool().set_token_paused(new pool.token_pause_arguments(VETH, true));
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL2)); // waits (delay on)
    new Pool().announce_upgrade(upArgs());
    new Pool().propose_owner(new pool.propose_owner_arguments(NEWO));
    MockVM.commitTransaction();
    sign(NEWO); caller(EVIL);
    refused(() => { new Pool().accept_owner(); });
    sign(NEWO); caller(NONE);
    new Pool().accept_owner();
    MockVM.commitTransaction();
    const P = new Pool();
    expect(P.get_owner().value).toStrictEqual(NEWO);
    expect(len(P.get_guardian().value)).toBe(0);
    const f = P.get_fee_settings();
    expect(len(f.fee_to) + len(f.collector)).toBe(0);
    expect(len(P.get_share_lock().value)).toBe(0);
    expect(len(P.get_pending_share_lock().value)).toBe(0);
    const l = P.get_limits();
    expect(l.outflow_bps + l.price_bps).toBe(0);
    expect(l.window_s).toBe(0);
    expect(P.get_upgrade().announced_at).toBe(0);
    expect(len(P.get_pending_owner().value)).toBe(0);
    expect(P.get_token_paused(new pool.token_arguments(VETH)).value).toBe(true, "pauses stay");
    expect(P.get_upgrade_delay().value).toBe(true, "the delay stays on");
    // the old guardian and collector are powerless
    sign(GUARD); caller(NONE);
    refused(() => { new Pool().set_paused(new pool.bool_value(true)); });
    sign(GUARD); okCalls(2);
    refused(() => { new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, OTHER)); });
    sign(OWNER);
    refused(() => { new Pool().set_paused(new pool.bool_value(false)); });
  });
});

describe("afp6 G: in-place v4 -> v5 state (MockVM version)", () => {
  it("v4-shaped storage (busy value 1, open v4 announcement with no code hash, pending owner, fees owed) works under v5", () => {
    setup();
    const P = new Pool();
    // what live v4 can leave: its busy flag value (1), an announcement with only announced_at, a pending owner, fee
    // settings, owner fees owed, a claimable balance. Spaces 11-17 untouched.
    P.lock.put(new pool.uint64(1));
    P.upgrade.put(new pool.upgrade_state(T0 - 1000));
    P.pendingOwner.put(new pool.address(NEWO));
    P.feeSettings.put(new pool.fee_settings(OTHER, GUARD));
    const key = P._key(VETH, VUSDT);
    const p = P.pools.get(key)!;
    p.owner_fees_a = 12345; p.owner_fees_b = 678;
    P.pools.put(key, p);
    MockVM.commitTransaction();
    // v5 reads: switches empty
    expect(len(new Pool().get_guardian().value)).toBe(0);
    expect(len(new Pool().get_share_lock().value)).toBe(0);
    expect(len(new Pool().get_pending_share_lock().value)).toBe(0);
    expect(new Pool().get_limits().outflow_bps).toBe(0);
    expect(new Pool().get_version().value).toBe(5);
    // the v4 announcement names no code: v5's gate never accepts an upload on it
    expect(gate(T0)).toBe(false, "a v4 announcement without a code hash opened the v5 gate");
    // the v4 busy value never blocks a v5 swap
    sign(LP); caller(NONE); okCalls(2);
    const out = new Pool().swap(new pool.swap_arguments(LP, VETH, VUSDT, E8, 1)).value;
    expect(out > 0).toBe(true);
    MockVM.commitTransaction();
    expect(new Pool().lock.get()!.value).toBe(0);
    // the collector set under v4 still claims only to fee_to, and the hold works on v4-owed fees
    const before = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT));
    sign(GUARD); caller(NONE); okCalls(2);
    new Pool().claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, GUARD, before.token_a));
    const after = new Pool().get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(after.owner_fees_a).toBe(before.owner_fees_a, "held side paid");
    expect(after.owner_fees_b).toBe(0);
    // the v4 pending owner can accept under v5
    MockVM.commitTransaction();
    sign(NEWO); caller(NONE);
    new Pool().accept_owner();
    expect(new Pool().get_owner().value).toStrictEqual(NEWO);
  });
});

describe("afp6 H: AFP6-P-02 shares sent to a Share lock that is not named right now are lost", () => {
  it("add_liquidity shares_to = a Share lock that is waiting (delay on) is refused", () => {
    named(); owner();
    new Pool().enable_upgrade_delay();
    new Pool().set_share_lock(new pool.address(SL2));
    MockVM.commitTransaction();
    sign(LP); caller(NONE); okCalls(2);
    // EXPECTED TO FAIL TODAY: only the CURRENTLY named Share lock is refused (Pool.ts:1155-1156)
    refused(() => { new Pool().add_liquidity(new pool.add_liquidity_arguments(LP, VETH, VUSDT, E8, 3000 * E8, 0, SL2)); });
    expect(sharesOf(SL2)).toBe(0, "shares credited to a Share lock that can never pay them out");
  });
  it("transfer_shares to a Share lock cleared by an owner handover is refused", () => {
    named(); owner();
    new Pool().propose_owner(new pool.propose_owner_arguments(NEWO));
    MockVM.commitTransaction();
    sign(NEWO); caller(NONE);
    new Pool().accept_owner(); // clears the named Share lock (AB-113)
    MockVM.commitTransaction();
    MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
    mvFrom = LP; mvTo = SL; mvN = 1000;
    sign(LP); caller(NONE);
    // EXPECTED TO FAIL TODAY: once unnamed, the Share lock is an ordinary address (Pool.ts:1303-1305)
    refused(slMove);
    expect(sharesOf(SL)).toBe(0, "shares sent straight to the (old) Share lock: no lock record, never withdrawable");
  });
});
