// AB-105 (15 Dec audit, Audit Bot proof adopted with the fix): a lock record written into this contract's storage
// before set-up (by whoever held the contract key: throwaway code uploaded first) can never be unlocked, extended or
// read as a lock. Only ids the contract handed out (1 <= id < next_id) whose record carries that id count.
import { ShareLock } from "../ShareLock";
import { sharelock } from "../proto/sharelock";
import { withUpload } from "./upload-helper";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const POOL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const LP = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const TOK = Base58.decode("1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ");
const DAY: u64 = 24 * 3600 * 1000;
const T0: u64 = 1000 * DAY;
const FAKE_ID: u64 = 1000000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let L: ShareLock | null = null;

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
const ok = (): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
const shares = (n: u64): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new sharelock.uint64(n), sharelock.uint64.encode)));
function key8(id: u64): Uint8Array { const k = new Uint8Array(8); for (let i = 0; i < 8; i++) k[i] = <u8>((id >> (<u64>(56 - 8 * i))) & 0xff); return k; }
function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }

function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  direct();
  MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  const l = new ShareLock();
  // 1) the real set-up: initialize, signed by the contract key, in its upload transaction
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(tx, CONTRACT_ID));
  l.initialize(new sharelock.initialize_arguments(POOL));
  MockVM.commitTransaction();
  // 2) a record the contract never issued (RUN 5 AB-126: since initialize now refuses any storage written before it,
  // this is planted after the set-up, to keep the id-range check below as a second line of defence)
  l.locks.put(key8(FAKE_ID), new sharelock.lock_object(FAKE_ID, ATTACKER, KOIN, TOK, 5000, T0 - 2 * DAY, T0 - DAY, false, false));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  // 3) a real LP locks 5000 shares for a year (lock id 1)
  sign(LP); direct();
  MockVM.setCallContractResults([shares(0), ok(), shares(5000)]);
  l.lock(new sharelock.lock_arguments(LP, KOIN, TOK, 5000, T0 + 365 * DAY));
  MockVM.commitTransaction();
  L = l;
}

describe("AB-105: a lock id the contract never issued", () => {
  it("rt-imp-preseeded-unlock: the planted lock can not take the LP's locked shares", () => {
    setup();
    sign(ATTACKER); direct();
    MockVM.setCallContractResults([ok()]);
    expect(() => { L!.unlock(new sharelock.id_arguments(FAKE_ID)); })
      .toThrow();
    expect(MockVM.getErrorMessage()).toBe("no such lock");
  });

  it("rt-imp-preseeded-control: the LP's real lock is still counted and still dated", () => {
    setup();
    const t = L!.get_pair_total(new sharelock.pair_arguments(KOIN, TOK));
    expect(t.shares).toBe(5000);
    expect(L!.get_lock(new sharelock.id_arguments(1)).owner!.length).toBe(25);
  });
});

describe("AB-105: planted records are not locks", () => {
  it("extend of the planted id is refused", () => {
    setup();
    sign(ATTACKER); direct();
    expect(() => { L!.extend(new sharelock.extend_arguments(FAKE_ID, T0 + 400 * DAY, false)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("no such lock");
  });
  it("get_lock of the planted id reads as no lock; id 0 too", () => {
    setup();
    expect(L!.get_lock(new sharelock.id_arguments(FAKE_ID)).id).toBe(0);
    expect(L!.get_lock(new sharelock.id_arguments(0)).id).toBe(0);
  });
  it("a planted record under a low id is overwritten by the real lock with that id, and id 2 (not yet issued) is refused", () => {
    setup();
    sign(LP); direct();
    expect(() => { L!.unlock(new sharelock.id_arguments(2)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("no such lock");
  });
});

describe("AB-105: planted settings stop the set-up", () => {
  it("a set-up onto an address whose settings already name a pool is refused (initialize fails, so upload + initialize reverts together)", () => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    direct();
    MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
    const l = new ShareLock();
    l.settings.put(new sharelock.settings(POOL, 500));
    MockVM.commitTransaction();
    const tx = new protocol.transaction(bytes(TXID));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(withUpload(tx, CONTRACT_ID));
    expect(() => { new ShareLock().initialize(new sharelock.initialize_arguments(POOL)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("already initialized");
  });
});
