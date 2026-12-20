// Audit review (contracts), A-Few-Pools 77b1bd6 (AB-065), fixed in Share lock v2.
//
// Finding RC-03: ShareLock.lock (ShareLock.ts:168-201) has no direct-call rule. Any contract that runs inside a
// transaction the LP signed (a token's transfer hook, an aggregator leg) passes checkAuthority(from) for a wallet
// without an authorize override, and can lock ALL of the LP's shares with unlock_ms = 0 (lifetime): irreversible,
// nobody can undo it (ShareLock has no owner, its code can't change).
// Asserts the SAFE behaviour: lock called from inside another contract is refused, even with confirm_lifetime set.
import { ShareLock } from "../ShareLock";
import { sharelock } from "../proto/sharelock";
import { withUpload } from "./upload-helper";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const POOL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // a token / contract running in ANN's transaction
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const TOK = Base58.decode("1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ");
const DAY: u64 = 24 * 3600 * 1000;
const T0: u64 = 1000 * DAY;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let L: ShareLock | null = null;

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
const ok = (): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
const shares = (n: u64): system_calls.exit_arguments => new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new sharelock.uint64(n), sharelock.uint64.encode)));

describe("RC-03: ShareLock.lock must be the LP's own direct call", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  });

  it("rc-03: a contract inside ANN's transaction can't lock ANN's shares for life", () => {
    const l = new ShareLock();
    const tx = new protocol.transaction(bytes(TXID));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(withUpload(tx, CONTRACT_ID));
    l.initialize(new sharelock.initialize_arguments(POOL));
    MockVM.commitTransaction();
    L = l;
    // ANN signed the transaction (so checkAuthority(ANN) is true for every contract in it), but the caller is EVIL
    const a: MockVM.MockAuthority[] = [];
    a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, ANN, true));
    MockVM.setAuthorities(a);
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    MockVM.setCallContractResults([shares(0), ok(), shares(5000)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 5000, 0)); }).toThrow("rc-03: a nested contract locked the LP's shares for life");
  });

  it("rc-03b: refused even when the nested contract also sets confirm_lifetime", () => {
    const l = new ShareLock();
    const tx = new protocol.transaction(bytes(TXID));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(withUpload(tx, CONTRACT_ID));
    l.initialize(new sharelock.initialize_arguments(POOL));
    MockVM.commitTransaction();
    L = l;
    const a: MockVM.MockAuthority[] = [];
    a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, ANN, true));
    MockVM.setAuthorities(a);
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    MockVM.setCallContractResults([shares(0), ok(), shares(5000)]);
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 5000, 0, true)); }).toThrow("rc-03b: a nested contract locked the LP's shares for life");
    expect(() => { L!.lock(new sharelock.lock_arguments(ANN, KOIN, TOK, 5000, T0 + DAY)); }).toThrow("rc-03b: a nested contract locked the LP's shares for a day");
  });
});
