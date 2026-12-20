// RUN 5 (audit 2026-12-18) fixes in Baskets v3 before its upload:
//   AB-116 (Carl's choice): every upload waits 24 hours after the announcement (window 24 hours to 8 days, always on);
//   AB-123: the announcement names the new code's sha256 and the upload must carry exactly that code, once, with all
//           three authorize flags on;
//   AB-147: test gaps from mutation testing (0 request fee makes no token call; slot 10 refused; fee = MAX_PRICE).
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { upArgs, withUpload, codeSha, NEW_CODE } from "./upgrade-helpers";
import { Base58, MockVM, Arrays, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OTHER_CONTRACT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const SPONSOR = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const MAX_PRICE: u64 = 100000 * E8;
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1700000000000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const OTHER_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 6, 6];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let B: Baskets | null = null;

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function basket(): baskets.basket { const k = new baskets.basket("Pick"); k.entries.push(new baskets.entry(KOIN, 10000)); return k; }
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
function setup(fee: u64 = E8): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  at(T0);
  B = new Baskets();
  MockVM.setTransaction(keyTx(new Uint8Array(0)));
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 10 * E8, 3, fee));
  MockVM.commitTransaction();
}
function refused(fn: () => void, msg: string): void {
  expect(fn).toThrow();
  expect(MockVM.getErrorMessage()).toBe(msg);
  MockVM.rollbackTransaction();
}
function announce(): void {
  sign(OWNER);
  B!.announce_upgrade(upArgs());
  MockVM.commitTransaction();
}
function badHash(): void { sign(OWNER); B!.announce_upgrade(new baskets.announce_upgrade_arguments(new Uint8Array(31), true, true, true)); }
function noHash(): void { sign(OWNER); B!.announce_upgrade(new baskets.announce_upgrade_arguments(null, true, true, true)); }
function flagOff(): void { sign(OWNER); B!.announce_upgrade(new baskets.announce_upgrade_arguments(codeSha(NEW_CODE), true, false, true)); }
function slot10(): void { sign(SPONSOR); B!.save_basket(new baskets.save_basket_arguments(SPONSOR, 10, basket())); }
function del10(): void { sign(SPONSOR); B!.delete_basket(new baskets.slot_arguments(SPONSOR, 10)); }
function feeOver(): void { sign(OWNER); B!.set_settings(new baskets.set_settings_arguments(FEE_TO, 10 * E8, 3, MAX_PRICE + 1)); }
function priceOver(): void { sign(OWNER); B!.set_settings(new baskets.set_settings_arguments(FEE_TO, MAX_PRICE + 1, 3, 0)); }

describe("RUN 5 AB-123: an announcement names the new code and all three flags", () => {
  it("announce refuses a missing or short hash and any flag off", () => {
    setup();
    refused(noHash, "name the new code's sha256 (32 bytes)");
    refused(badHash, "name the new code's sha256 (32 bytes)");
    refused(flagOff, "the new code must be uploaded with all three authorize flags on");
    expect(B!.get_upgrade().announced_at).toBe(0);
  });

  it("the upgrade view names the code and the 24-hour-to-8-day window; with nothing announced it is all zero", () => {
    setup();
    const none = B!.get_upgrade();
    expect(none.announced_at).toBe(0); expect(none.allowed_from).toBe(0); expect(none.allowed_until).toBe(0);
    expect(len(none.code_sha256)).toBe(0);
    announce();
    const u = B!.get_upgrade();
    expect(u.announced_at).toBe(T0);
    expect(u.allowed_from).toBe(T0 + 24 * HOUR);
    expect(u.allowed_until).toBe(T0 + 8 * 24 * HOUR);
    expect(Arrays.equal(u.code_sha256, codeSha(NEW_CODE))).toBe(true);
  });

  it("only the announced code, uploaded once with all three flags on, passes authorize", () => {
    setup(); announce(); at(T0 + 25 * HOUR);
    MockVM.setTransaction(keyTx(OWNER));
    expect(B!.authorize(upload()).value).toBe(false, "no upload in the transaction");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(B!.authorize(upload()).value).toBe(false, "other code than the announced one");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, false, true, true));
    expect(B!.authorize(upload()).value).toBe(false, "call-contract flag off");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, true, false, true));
    expect(B!.authorize(upload()).value).toBe(false, "transaction-application flag off");
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, NEW_CODE, true, true, false));
    expect(B!.authorize(upload()).value).toBe(false, "upload flag off");
    MockVM.setTransaction(withUpload(withUpload(keyTx(OWNER)), null));
    expect(B!.authorize(upload()).value).toBe(false, "two uploads of this contract in one transaction");
    MockVM.setTransaction(withUpload(keyTx(OWNER), OTHER_CONTRACT));
    expect(B!.authorize(upload()).value).toBe(false, "the announced code uploaded to another contract");
    expect(B!.get_upgrade().announced_at).toBe(T0, "refusals leave the announcement");
    MockVM.setTransaction(withUpload(withUpload(keyTx(OWNER), OTHER_CONTRACT, OTHER_CODE)));
    expect(B!.authorize(upload()).value).toBe(true, "the announced code, once, all flags on (another contract's upload beside it is not ours)");
    MockVM.commitTransaction();
    expect(B!.get_upgrade().announced_at).toBe(0, "used up");
  });

  it("an announcement left by v2 (time only, no code named) never opens an upload", () => {
    setup();
    B!.upgrade.put(new baskets.upgrade_state(T0, null));
    MockVM.commitTransaction();
    at(T0 + 25 * HOUR);
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    expect(B!.authorize(upload()).value).toBe(false);
  });
});

describe("RUN 5 AB-116: every upload waits 24 hours (Baskets has no switch: always on)", () => {
  it("refused before 24 hours and after 8 days; allowed in between", () => {
    setup(); announce();
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    at(T0);
    expect(B!.authorize(upload()).value).toBe(false, "right after the announcement");
    at(T0 + 24 * HOUR - 1);
    expect(B!.authorize(upload()).value).toBe(false, "one ms before 24 hours");
    at(T0 + 8 * 24 * HOUR + 1);
    expect(B!.authorize(upload()).value).toBe(false, "after 8 days");
    at(T0 + 8 * 24 * HOUR);
    expect(B!.authorize(upload()).value).toBe(true, "last ms of the window");
  });

  it("a new announcement restarts the 24 hours (an announcement can't be pre-made and swapped for other code)", () => {
    setup(); announce();
    at(T0 + 30 * HOUR);
    sign(OWNER);
    B!.announce_upgrade(upArgs(OTHER_CODE));
    MockVM.commitTransaction();
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(B!.authorize(upload()).value).toBe(false, "the new code waits its own 24 hours");
    MockVM.setTransaction(withUpload(keyTx(OWNER)));
    expect(B!.authorize(upload()).value).toBe(false, "the replaced announcement's code is no longer allowed");
    at(T0 + 54 * HOUR);
    MockVM.setTransaction(withUpload(keyTx(OWNER), null, OTHER_CODE));
    expect(B!.authorize(upload()).value).toBe(true);
  });
});

describe("RUN 5 AB-147: Baskets test gaps from mutation testing", () => {
  it("a request with a 0 request fee makes exactly one token call (the payment), none for the fee", () => {
    setup(0);
    sign(SPONSOR); okCalls(2);
    const before = MockVM.getCallContractArguments().length;
    B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 10 * E8));
    const calls = MockVM.getCallContractArguments();
    expect(calls.length - before).toBe(1);
    expect(Arrays.equal(calls[calls.length - 1].contract_id, VUSDT)).toBe(true);
  });

  it("slot 9 is the last slot: save and delete refuse slot 10", () => {
    setup();
    sign(SPONSOR);
    B!.save_basket(new baskets.save_basket_arguments(SPONSOR, 9, basket()));
    B!.delete_basket(new baskets.slot_arguments(SPONSOR, 9));
    MockVM.commitTransaction();
    refused(slot10, "slot must be 0 to 9");
    refused(del10, "slot must be 0 to 9");
  });

  it("a request fee or weekly price of exactly MAX_PRICE is allowed; one more is refused", () => {
    setup();
    sign(OWNER);
    B!.set_settings(new baskets.set_settings_arguments(FEE_TO, MAX_PRICE, 3, MAX_PRICE));
    MockVM.commitTransaction();
    expect(B!.get_settings().request_fee).toBe(MAX_PRICE);
    expect(B!.get_settings().price_per_week).toBe(MAX_PRICE);
    refused(feeOver, "invalid request fee");
    refused(priceOver, "invalid price");
  });
});
