// Liquidity lock for pool shares: lock until a date or for good, unlock only after the date and only by the lock's
// owner, extend only later, nobody can cancel; the pool must really move the shares here. The pool is mocked: each
// pool call answers the next result set with pool(...). The test contract key and signatures are throwaway, test only
// (the same ones the votes contract's tests use).
import { ShareLock } from "../ShareLock";
import { sharelock } from "../proto/sharelock";
import { withUpload } from "./upload-helper";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const POOL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const TOK = Base58.decode("1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ");
const DAY: u64 = 24 * 3600 * 1000;
const T0: u64 = 1000 * DAY;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];
let L: ShareLock | null = null; // closures in AssemblyScript can't capture locals

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(tx, CONTRACT_ID)); // RUN 5 AB-126: initialize rides on the upload
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function noAuth(): void { MockVM.setAuthorities([]); }
const ok = (): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
const shares = (n: u64): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new sharelock.uint64(n), sharelock.uint64.encode)));
const refused = (): system_calls.exit_arguments => new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("not enough shares")));
function pool(r: system_calls.exit_arguments[]): void { MockVM.setCallContractResults(r); }
function fresh(): ShareLock {
  const l = new ShareLock();
  signedBy(SIG_CONTRACT);
  l.initialize(new sharelock.initialize_arguments(POOL));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return l;
}
// ANN locks n shares (the pool holds `before` for this contract before the move)
function lockAs(l: ShareLock, who: Uint8Array, n: u64, until: u64, before: u64 = 0): u64 {
  auth(who);
  pool([shares(before), ok(), shares(before + n)]);
  const id = l.lock(new sharelock.lock_arguments(who, KOIN, TOK, n, until, until == 0)).value; // v2: a lifetime lock must be confirmed
  MockVM.commitTransaction();
  return id;
}

describe("sharelock", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("initialize: once, only with the contract key's signature, a real pool address", () => {
    L = new ShareLock();
    signedBy(SIG_OTHER);
    expect(() => { L!.initialize(new sharelock.initialize_arguments(POOL)); }).toThrow("another key");
    signedBy(SIG_CONTRACT);
    expect(() => { L!.initialize(new sharelock.initialize_arguments(new Uint8Array(3))); }).toThrow("bad pool");
    expect(() => { L!.initialize(new sharelock.initialize_arguments(CONTRACT_ID)); }).toThrow("not itself");
    L!.initialize(new sharelock.initialize_arguments(POOL));
    MockVM.commitTransaction();
    expect(Base58.encode(L!.get_settings().pool!)).toBe(Base58.encode(POOL));
    expect(() => { L!.initialize(new sharelock.initialize_arguments(BOB)); }).toThrow("only once");
  });

  it("not initialized: nothing can be locked", () => {
    L = new ShareLock();
    auth(ANN);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow();
  });

  it("locks: records the lock, counts the pool's total, and emits an event", () => {
    L = fresh();
    const id = lockAs(L!, ANN, 500, T0 + 90 * DAY);
    expect(id).toBe(1);
    const x = L!.get_lock(new sharelock.id_arguments(1));
    expect(Base58.encode(x.owner!)).toBe(Base58.encode(ANN));
    expect(x.shares).toBe(500); expect(x.start_ms).toBe(T0); expect(x.unlock_ms).toBe(T0 + 90 * DAY);
    expect(x.lifetime).toBe(false); expect(x.withdrawn).toBe(false);
    // either token order reads the same pool
    const t = L!.get_pair_total(new sharelock.pair_arguments(TOK, KOIN));
    expect(t.shares).toBe(500); expect(t.locks).toBe(1); expect(t.lifetime_shares).toBe(0);
    expect(MockVM.getEvents().length).toBe(1);
    expect(MockVM.getEvents()[0].name).toBe("sharelock.lock_event");
    expect(lockAs(L!, BOB, 300, 0, 500)).toBe(2, "ids count up");
    const t2 = L!.get_pair_total(new sharelock.pair_arguments(KOIN, TOK));
    expect(t2.shares).toBe(800); expect(t2.locks).toBe(2); expect(t2.lifetime_shares).toBe(300);
    expect(L!.get_locks(new sharelock.list_arguments(1, 10)).locks.length).toBe(2);
    expect(L!.get_locks(new sharelock.list_arguments(2, 10)).locks[0].id).toBe(2);
  });

  it("refuses bad locks: someone else's shares, no shares, past or too far dates, same token twice", () => {
    L = fresh();
    noAuth();
    pool([shares(0), ok(), shares(100)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow("needs ANN's signature");
    auth(ANN);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 0, T0 + DAY)); }).toThrow("no shares");
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 10, T0)); }).toThrow("date not in the future");
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 10, T0 + 101 * 365 * DAY)); }).toThrow("too far: use lifetime");
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, KOIN, 10, T0 + DAY)); }).toThrow("same token");
    expect(() => { L!.lock(new sharelock.lock_arguments(CONTRACT_ID, KOIN, TOK, 10, T0 + DAY)); }).toThrow("from this contract");
  });

  it("refuses when the pool did not move exactly that many shares here (or refused)", () => {
    L = fresh();
    auth(ANN);
    pool([shares(0), ok(), shares(99)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow("moved fewer");
    pool([shares(0), ok(), shares(101)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow("moved more");
    pool([shares(0), refused()]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow("pool refused");
  });

  it("unlock: only after the date, only the lock's owner, only once; shares go back to the owner", () => {
    L = fresh();
    lockAs(L!, ANN, 500, T0 + 30 * DAY);
    auth(ANN);
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("still locked");
    at(T0 + 30 * DAY);
    auth(BOB);
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("not the owner");
    expect(() => { L!.unlock(new sharelock.id_arguments(7)); }).toThrow("no such lock");
    auth(ANN);
    pool([ok()]);
    L!.unlock(new sharelock.id_arguments(1));
    MockVM.commitTransaction();
    expect(L!.get_lock(new sharelock.id_arguments(1)).withdrawn).toBe(true);
    expect(L!.get_pair_total(new sharelock.pair_arguments(KOIN, TOK)).shares).toBe(0);
    expect(L!.get_pair_total(new sharelock.pair_arguments(KOIN, TOK)).locks).toBe(0);
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("only once");
  });

  it("unlock fails as a whole if the pool refuses to pay out (the lock stays)", () => {
    L = fresh();
    lockAs(L!, ANN, 500, T0 + DAY);
    at(T0 + DAY);
    auth(ANN);
    pool([refused()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("pool refused");
    expect(L!.get_lock(new sharelock.id_arguments(1)).withdrawn).toBe(false, "rolled back");
  });

  it("a lifetime lock never unlocks, even 1,000 years later", () => {
    L = fresh();
    lockAs(L!, ANN, 500, 0);
    expect(L!.get_lock(new sharelock.id_arguments(1)).lifetime).toBe(true);
    at(T0 + 365000 * DAY);
    auth(ANN);
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("lifetime");
  });

  it("extend: only later, or to lifetime; never earlier; only the owner", () => {
    L = fresh();
    lockAs(L!, ANN, 500, T0 + 30 * DAY);
    auth(ANN);
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 10 * DAY)); }).toThrow("earlier");
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 30 * DAY)); }).toThrow("same");
    auth(BOB);
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 60 * DAY)); }).toThrow("not the owner");
    auth(ANN);
    L!.extend(new sharelock.extend_arguments(1, T0 + 60 * DAY));
    MockVM.commitTransaction();
    expect(L!.get_lock(new sharelock.id_arguments(1)).unlock_ms).toBe(T0 + 60 * DAY);
    // the date has passed: a new date later than the old one but still in the past is refused with a clear reason
    at(T0 + 100 * DAY);
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 70 * DAY)); }).toThrow("past date");
    expect(L!.get_lock(new sharelock.id_arguments(1)).unlock_ms).toBe(T0 + 60 * DAY);
    expect(() => { L!.extend(new sharelock.extend_arguments(1, 0)); }).toThrow("lifetime not confirmed");
    L!.extend(new sharelock.extend_arguments(1, 0, true));
    MockVM.commitTransaction();
    expect(L!.get_lock(new sharelock.id_arguments(1)).lifetime).toBe(true);
    expect(L!.get_pair_total(new sharelock.pair_arguments(KOIN, TOK)).lifetime_shares).toBe(500);
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 90 * DAY)); }).toThrow("already lifetime");
  });

  it("v2: a lifetime lock needs confirm_lifetime; a dated lock does not", () => {
    L = fresh();
    auth(ANN);
    pool([shares(0), ok(), shares(500)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 500, 0)); }).toThrow("lifetime not confirmed");
    expect(L!.get_settings().next_id).toBe(1, "nothing locked");
    expect(lockAs(L!, ANN, 500, T0 + DAY)).toBe(1, "dated lock needs no confirmation");
    expect(lockAs(L!, ANN, 200, 0, 500)).toBe(2, "confirmed lifetime lock");
    expect(L!.get_lock(new sharelock.id_arguments(2)).lifetime).toBe(true);
  });

  it("v2: lock, unlock and extend refuse a call from another contract; the account's own wallet contract may call", () => {
    L = fresh();
    lockAs(L!, ANN, 500, T0 + DAY);
    at(T0 + DAY);
    auth(ANN);
    MockVM.setCaller(new chain.caller_data(BOB, chain.privilege.user_mode));
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("unlock through another contract");
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 9 * DAY)); }).toThrow("extend through another contract");
    pool([shares(500), ok(), shares(600)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + 9 * DAY)); }).toThrow("lock through another contract");
    // ANN's own smart wallet (caller == ANN) is the account itself
    MockVM.setCaller(new chain.caller_data(ANN, chain.privilege.user_mode));
    L!.extend(new sharelock.extend_arguments(1, T0 + 9 * DAY));
    MockVM.commitTransaction();
    expect(L!.get_lock(new sharelock.id_arguments(1)).unlock_ms).toBe(T0 + 9 * DAY);
  });

  it("v2: the busy lock is this transaction's id: a call back in is refused, a lock left by an earlier transaction is not", () => {
    L = fresh();
    auth(ANN);
    L!.state.put(new sharelock.busy_lock(bytes(TXID)));
    pool([shares(0), ok(), shares(100)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 100, T0 + DAY)); }).toThrow("same transaction refused");
    L!.state.put(new sharelock.busy_lock(bytes([1, 2, 3])));
    MockVM.commitTransaction();
    expect(lockAs(L!, ANN, 100, T0 + DAY)).toBe(1, "an old lock never blocks");
    expect(L!.state.get()!.transaction!.length).toBe(0, "released after the call");
  });

  it("v2: unlock and extend take the busy lock before reading the lock or asking the owner's authorize()", () => {
    L = fresh();
    lockAs(L!, ANN, 500, T0 + DAY);
    at(T0 + DAY);
    auth(ANN);
    // as if ANN's wallet contract called back in from its authorize() during this same transaction
    L!.state.put(new sharelock.busy_lock(bytes(TXID)));
    pool([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(1)); }).toThrow("unlock re-entry refused");
    L!.state.put(new sharelock.busy_lock(bytes(TXID))); // the mock VM rolls back to the last commit on a revert
    expect(() => { L!.extend(new sharelock.extend_arguments(1, T0 + 9 * DAY)); }).toThrow("extend re-entry refused");
    expect(L!.get_lock(new sharelock.id_arguments(1)).withdrawn).toBe(false);
    L!.state.remove();
    MockVM.commitTransaction();
    L!.extend(new sharelock.extend_arguments(1, T0 + 9 * DAY));
    MockVM.commitTransaction();
    expect(L!.state.get()!.transaction!.length).toBe(0, "extend releases the busy lock");
  });

  it("v2: the account's own wallet contract (caller == from) may lock and unlock", () => {
    L = fresh();
    auth(ANN);
    MockVM.setCaller(new chain.caller_data(ANN, chain.privilege.user_mode));
    pool([shares(0), ok(), shares(500)]);
    expect(L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 500, T0 + DAY)).value).toBe(1);
    MockVM.commitTransaction();
    at(T0 + DAY);
    pool([ok()]);
    L!.unlock(new sharelock.id_arguments(1));
    MockVM.commitTransaction();
    expect(L!.get_lock(new sharelock.id_arguments(1)).withdrawn).toBe(true);
  });

  it("authorize: no uploads, no transactions; contract calls only from its own code", () => {
    L = fresh();
    const own = new authority.call_data(CONTRACT_ID, 0, CONTRACT_ID, new Uint8Array(0));
    const other = new authority.call_data(CONTRACT_ID, 0, BOB, new Uint8Array(0));
    const none = new authority.call_data(CONTRACT_ID, 0, new Uint8Array(0), new Uint8Array(0));
    expect(L!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, own)).value).toBe(true);
    expect(L!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, other)).value).toBe(false);
    expect(L!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, none)).value).toBe(false);
    signedBy(SIG_CONTRACT);
    expect(L!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload, null)).value).toBe(false, "not even the contract key");
    expect(L!.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application, null)).value).toBe(false);
  });
});
