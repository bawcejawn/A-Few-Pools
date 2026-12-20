// RUN 5 AB-126: Share lock v2's initialize is tied to its own upload transaction (exactly one upload of this contract,
// all three authorize flags on) and runs only on empty storage (no settings, locks, pair totals or busy flag left by
// earlier code at this address); extend can't wrap the lifetime total.
import { ShareLock } from "../ShareLock";
import { sharelock } from "../proto/sharelock";
import { withUpload } from "./upload-helper";
import { Base58, MockVM, Protobuf, System, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OTHER = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const POOL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const LP = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const TOK = Base58.decode("1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ");
const DAY: u64 = 24 * 3600 * 1000;
const T0: u64 = 1000 * DAY;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
const ok = (): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
const shares = (n: u64): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new sharelock.uint64(n), sharelock.uint64.encode)));
let L: ShareLock | null = null;

function reset(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  L = new ShareLock();
}
function keyTx(): protocol.transaction { const t = new protocol.transaction(bytes(TXID)); t.signatures.push(bytes(SIG_CONTRACT)); return t; }
function init(): void { L!.initialize(new sharelock.initialize_arguments(POOL)); }
function refused(msg: string): void {
  expect(init).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }

describe("RUN 5 AB-126: initialize is tied to the upload transaction", () => {
  it("refused without an upload of this contract in the transaction, or with another contract's upload only", () => {
    reset();
    MockVM.setTransaction(keyTx());
    refused("initialize must be in the same transaction as the Share lock's upload");
    MockVM.setTransaction(withUpload(keyTx(), OTHER));
    refused("initialize must be in the same transaction as the Share lock's upload");
  });

  it("refused with two uploads of this contract in one transaction", () => {
    reset();
    MockVM.setTransaction(withUpload(withUpload(keyTx(), CONTRACT_ID), CONTRACT_ID));
    refused("initialize must be in the same transaction as the Share lock's upload");
  });

  it("refused when any of the three authorize flags is off", () => {
    reset();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, false, true, true));
    refused("the Share lock must be uploaded with all three authorize flags on");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, true, false, true));
    refused("the Share lock must be uploaded with all three authorize flags on");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, true, true, false));
    refused("the Share lock must be uploaded with all three authorize flags on");
  });

  it("accepted in the upload transaction with all three flags on", () => {
    reset();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    init();
    MockVM.commitTransaction();
    expect(Base58.encode(L!.get_settings().pool!)).toBe(Base58.encode(POOL));
    expect(L!.get_settings().next_id).toBe(1);
  });
});

describe("RUN 5 AB-126: initialize runs only on empty storage", () => {
  it("a planted pair total (near u64 max, which would block every lock of that pair) stops the set-up", () => {
    reset();
    L!.totals.put(L!._pairKey(KOIN, TOK), new sharelock.pair_total(u64.MAX_VALUE - 1, 1, 0));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    refused("the Share lock's storage is not empty: refused (records from earlier code)");
  });

  it("a planted lock record stops the set-up", () => {
    reset();
    const k = new Uint8Array(8); k[7] = 9;
    L!.locks.put(k, new sharelock.lock_object(9, LP, KOIN, TOK, 5000, T0, T0 + DAY, false, false));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    refused("the Share lock's storage is not empty: refused (records from earlier code)");
  });

  it("planted settings with no pool named (a high next_id) stop the set-up", () => {
    reset();
    L!.settings.put(new sharelock.settings(new Uint8Array(0), 500));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    refused("the Share lock's storage is not empty: refused (records from earlier code)");
  });

  it("a planted busy flag stops the set-up", () => {
    reset();
    L!.state.put(new sharelock.busy_lock(bytes(TXID)));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    refused("the Share lock's storage is not empty: refused (records from earlier code)");
  });
});

describe("RUN 5 AB-126: extend to a lifetime lock can't wrap the lifetime total", () => {
  it("refused when the pair's lifetime total would pass u64 max", () => {
    reset();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    init();
    MockVM.commitTransaction();
    MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
    sign(LP);
    MockVM.setCallContractResults([shares(0), ok(), shares(5000)]);
    L!.lock(new sharelock.lock_arguments(LP, KOIN, TOK, 5000, T0 + 30 * DAY));
    MockVM.commitTransaction();
    const pk = L!._pairKey(KOIN, TOK);
    const t = L!.totals.get(pk)!;
    t.lifetime_shares = u64.MAX_VALUE - 10;
    L!.totals.put(pk, t);
    MockVM.commitTransaction();
    sign(LP);
    expect(extendLife).toThrow();
    expect(MockVM.getErrorMessage()).toBe("total too large");
    MockVM.rollbackTransaction();
  });
});
function extendLife(): void { L!.extend(new sharelock.extend_arguments(1, 0, true)); }
