// RUN 5 (audit 2026-12-18) fixes in the Votes contract before its upgrade upload (live Votes runs 129ef5a9…):
//   AB-116 (Carl's choice): every upload waits 24 hours after the announcement (window 24 hours to 8 days, always on);
//   AB-123: the announcement names the new code's sha256 and the upload must carry exactly that code, once, with all
//           three authorize flags on;
//   AB-147: test gaps from mutation testing (withdrawing an owner offer; saturating totals with a 0 weight).
//   (M0006, the re-read after the token call in recount, needs a token whose balance_of call changes the vote: the
//   mock VM can't run code during a call, so that guard is checked on the local chain only; see docs/votes-contract.md.)
import { Votes, addSat, subSat } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload, codeSha, NEW_CODE } from "./upgrade-helpers";
import { Base58, MockVM, Arrays, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OTHER_CONTRACT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1700000000000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const OTHER_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 6, 6];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let V: Votes | null = null;

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function len(v: Uint8Array | null): i32 { return v ? v.length : 0; }
function keyTx(payer: Uint8Array): protocol.transaction {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header();
  h.payer = payer;
  t.header = h;
  t.signatures.push(bytes(SIG_CONTRACT));
  return t;
}
function upload(): authority.authorize_arguments { return new authority.authorize_arguments(authority.authorization_type.contract_upload, null); }
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  at(T0);
  V = new Votes();
  MockVM.setTransaction(keyTx(new Uint8Array(0)));
  V!.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
}
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function announce(): void {
  sign(OWNER);
  V!.announce_upgrade(upArgs());
  MockVM.commitTransaction();
}
function badHash(): void { sign(OWNER); V!.announce_upgrade(new votes.announce_upgrade_arguments(new Uint8Array(31), true, true, true)); }
function noHash(): void { sign(OWNER); V!.announce_upgrade(new votes.announce_upgrade_arguments(null, true, true, true)); }
function flagOff(): void { sign(OWNER); V!.announce_upgrade(new votes.announce_upgrade_arguments(codeSha(NEW_CODE), true, false, true)); }

describe("RUN 5 AB-123: an announcement names the new code and all three flags", () => {
  it("announce refuses a missing or short hash and any flag off", () => {
    setup();
    refused(noHash, "name the new code's sha256 (32 bytes)");
    refused(badHash, "name the new code's sha256 (32 bytes)");
    refused(flagOff, "the new code must be uploaded with all three authorize flags on");
    expect(V!.get_upgrade().announced_at).toBe(0);
  });

  it("the upgrade view names the code and the 24-hour-to-8-day window; with nothing announced it is all zero", () => {
    setup();
    const none = V!.get_upgrade();
    expect(none.announced_at).toBe(0); expect(none.allowed_from).toBe(0); expect(none.allowed_until).toBe(0);
    expect(len(none.code_sha256)).toBe(0);
    announce();
    const u = V!.get_upgrade();
    expect(u.announced_at).toBe(T0);
    expect(u.allowed_from).toBe(T0 + 24 * HOUR);
    expect(u.allowed_until).toBe(T0 + 8 * 24 * HOUR);
    expect(Arrays.equal(u.code_sha256, codeSha(NEW_CODE))).toBe(true);
  });

  it("only the announced code, uploaded once with all three flags on, passes authorize", () => {
    setup(); announce(); at(T0 + 25 * HOUR);
    MockVM.setTransaction(keyTx(OWNER));
    expect(V!.authorize(upload()).value).toBe(false, "no upload in the transaction");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(V!.authorize(upload()).value).toBe(false, "other code than the announced one");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, false, true, true));
    expect(V!.authorize(upload()).value).toBe(false, "call-contract flag off");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, true, false, true));
    expect(V!.authorize(upload()).value).toBe(false, "transaction-application flag off");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, true, true, false));
    expect(V!.authorize(upload()).value).toBe(false, "upload flag off");
    MockVM.setTransaction(withUpload(withUpload(keyTx(OWNER)), null));
    expect(V!.authorize(upload()).value).toBe(false, "two uploads of this contract in one transaction");
    MockVM.setTransaction(withUpload(keyTx(OWNER), OTHER_CONTRACT));
    expect(V!.authorize(upload()).value).toBe(false, "the announced code uploaded to another contract");
    expect(V!.get_upgrade().announced_at).toBe(T0, "refusals leave the announcement");
    MockVM.setTransaction(withUpload(withUpload(keyTx(OWNER), OTHER_CONTRACT, OTHER_CODE)));
    expect(V!.authorize(upload()).value).toBe(true, "the announced code, once, all flags on (another contract's upload beside it is not ours)");
    MockVM.commitTransaction();
    expect(V!.get_upgrade().announced_at).toBe(0, "used up");
  });

  it("an announcement left by the live Votes code (time only, no code named) never opens an upload", () => {
    setup();
    V!.upgrade.put(new votes.upgrade_state(T0, null));
    MockVM.commitTransaction();
    at(T0 + 25 * HOUR);
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    expect(V!.authorize(upload()).value).toBe(false);
  });
});

describe("RUN 5 AB-116: every upload waits 24 hours (Votes has no switch: always on)", () => {
  it("refused before 24 hours and after 8 days; allowed in between", () => {
    setup(); announce();
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    at(T0);
    expect(V!.authorize(upload()).value).toBe(false, "right after the announcement");
    at(T0 + 24 * HOUR - 1);
    expect(V!.authorize(upload()).value).toBe(false, "one ms before 24 hours");
    at(T0 + 8 * 24 * HOUR + 1);
    expect(V!.authorize(upload()).value).toBe(false, "after 8 days");
    at(T0 + 8 * 24 * HOUR);
    expect(V!.authorize(upload()).value).toBe(true, "last ms of the window");
  });

  it("a new announcement restarts the 24 hours (an announcement can't be pre-made and swapped for other code)", () => {
    setup(); announce();
    at(T0 + 30 * HOUR);
    sign(OWNER);
    V!.announce_upgrade(upArgs(OTHER_CODE));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(V!.authorize(upload()).value).toBe(false, "the new code waits its own 24 hours");
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    expect(V!.authorize(upload()).value).toBe(false, "the replaced announcement's code is no longer allowed");
    at(T0 + 54 * HOUR);
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(V!.authorize(upload()).value).toBe(true);
  });
});

describe("RUN 5 AB-147: Votes test gaps from mutation testing", () => {
  it("proposing an empty owner withdraws a pending offer: the offered wallet can no longer accept", () => {
    setup();
    sign(OWNER);
    V!.propose_owner(new votes.address(BOB));
    MockVM.commitTransaction();
    expect(len(V!.get_settings().pending_owner)).toBe(25);
    V!.propose_owner(new votes.address(new Uint8Array(0)));
    MockVM.commitTransaction();
    expect(len(V!.get_settings().pending_owner)).toBe(0);
    sign(BOB);
    refused(acceptBob, "no owner offer");
    expect(Arrays.equal(V!.get_settings().owner, OWNER)).toBe(true);
  });

  it("saturating totals: adding 0 never pins a total at max; max stays max; a normal add and subtract are exact", () => {
    expect(addSat(5, 0)).toBe(5, "a 0 weight leaves a non-max total alone");
    expect(addSat(0, 0)).toBe(0);
    expect(addSat(5, 7)).toBe(12);
    expect(addSat(u64.MAX_VALUE - 1, 1)).toBe(u64.MAX_VALUE);
    expect(addSat(u64.MAX_VALUE - 1, 2)).toBe(u64.MAX_VALUE, "overflow saturates");
    expect(addSat(u64.MAX_VALUE, 0)).toBe(u64.MAX_VALUE);
    expect(subSat(12, 7)).toBe(5);
    expect(subSat(u64.MAX_VALUE, 7)).toBe(u64.MAX_VALUE, "max stays max");
  });
});
function acceptBob(): void { V!.accept_owner(); }
