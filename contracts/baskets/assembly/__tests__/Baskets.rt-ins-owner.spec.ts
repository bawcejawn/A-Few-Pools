// Red-team INSIDER (fix-check, commit b8b3564). Place at contracts/baskets/assembly/__tests__/audit-bot/Baskets.rt-ins-owner.spec.ts
// Run: cd contracts/baskets && npx asp --config as-pect.config.js --as-config asconfig.test.json --no-logo assembly/__tests__/audit-bot/Baskets.rt-ins-owner.spec.ts
//
// Baskets is LIVE and holds sponsor payments waiting for a decision. Owner powers abused:
// - nested owner (KX-08, the pool's AB-021 never ported): _requireOwner (Baskets.ts:175) only checks the owner's
//   authority, not that the call is direct. A token or contract running inside ANY transaction the owner signs can
//   call set_settings (fee_to = attacker), then approve_sponsor on every waiting request: each waiting payment goes
//   to the new fee_to (Baskets.ts:485). It can also call announce_upgrade: the owner's half of the two-key upgrade.
// - silent fee_to change: set_settings emits no event (Baskets.ts:281-290), so no alert or user sees it.
// - handover leaves the old owner's upgrade window open: accept_owner (Baskets.ts:311) doesn't clear `upgrade`
//   (the pool and Votes do).
// - window not used up and owner not on the upload: same as the pool (Baskets.ts:363-367).
// Asserts the SAFE behaviour; each it() FAILS on b8b3564. Helpers, throwaway key/signature copied from baskets.spec.ts.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls } from "./pay-calls";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC"); // a token/contract the owner's transaction touches
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
const SLOTS: u32 = 3;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let B: Baskets | null = null; // closures in AssemblyScript can't capture locals
let RID: u64 = 0;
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
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function uploadTx(payer: Uint8Array): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header();
  h.payer = payer;
  tx.header = h;
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(tx)); // RUN 5 AB-123: the announced code, all three flags on
}
function upload(): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
}
function mix(): baskets.basket {
  const k = new baskets.basket("Alt");
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  return k;
}
function fresh(): Baskets {
  direct();
  const b = new Baskets();
  signedBy(SIG_CONTRACT);
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, SLOTS, 0));
  MockVM.commitTransaction();
  return b;
}
function request(b: Baskets): u64 {
  direct();
  auth(USER);
  payCalls(PRICE, false);
  const id = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix(), 1, PRICE)).value;
  MockVM.commitTransaction();
  return id;
}

describe("rt-ins Baskets owner powers", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    direct();
    at(T0);
  });

  it("rt-ins-baskets-nested-settings: a contract inside an owner-signed transaction can't redirect fee_to", () => {
    B = fresh();
    auth(OWNER);
    calledBy(EVIL);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(ATTACKER, PRICE, SLOTS, 0)); })
      .toThrow("RT-INS nested owner: set_settings called by another contract (caller = EVIL) must revert, like the pool's AB-021");
  });

  it("rt-ins-baskets-nested-approve: a contract inside an owner-signed transaction can't approve (move) a waiting payment", () => {
    B = fresh();
    RID = request(B!);
    auth(OWNER);
    calledBy(EVIL);
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(RID)); })
      .toThrow("RT-INS nested owner: approve_sponsor called by another contract must revert");
  });

  it("rt-ins-baskets-nested-announce: a contract inside an owner-signed transaction can't open the upgrade window", () => {
    B = fresh();
    auth(OWNER);
    calledBy(EVIL);
    expect(() => { B!.announce_upgrade(upArgs()); })
      .toThrow("RT-INS nested owner: announce_upgrade (the owner's half of the two-key upgrade) called by another contract must revert");
  });

  it("rt-ins-baskets-settings-event: changing fee_to / price is announced by an event", () => {
    const b = fresh();
    auth(OWNER);
    const before = MockVM.getEvents().length;
    b.set_settings(new baskets.set_settings_arguments(ATTACKER, PRICE, SLOTS, 0));
    expect(MockVM.getEvents().length).toBeGreaterThan(before, "RT-INS silent settings: a fee_to change must emit an event so the alert and users can see it");
  });

  it("rt-ins-baskets-handover-cancels: accept_owner cancels the old owner's announced upgrade", () => {
    const b = fresh();
    auth(OWNER);
    b.announce_upgrade(upArgs());
    auth(OWNER);
    b.propose_owner(new baskets.address(ATTACKER));
    auth(ATTACKER);
    b.accept_owner();
    expect(b.get_upgrade().announced_at).toBe(0, "RT-INS handover: the old owner's open upgrade window must close at handover (the pool and Votes do this)");
  });

  it("rt-ins-baskets-window-second: one announcement allows ONE upload", () => {
    const b = fresh();
    auth(OWNER);
    b.announce_upgrade(upArgs());
    at(T0 + 25 * HOUR); // RUN 5 AB-116: uploads open 24 hours after the announcement
    uploadTx(OWNER);
    expect(b.authorize(upload()).value).toBe(true, "first upload (legit)");
    MockVM.commitTransaction();
    at(T0 + 27 * HOUR);
    uploadTx(OWNER);
    expect(b.authorize(upload()).value).toBe(false, "RT-INS window: the contract key alone re-uploads for the rest of the 24 h");
  });

  it("rt-ins-baskets-window-payer: an upload not paid (signed) by the owner is refused even inside the window", () => {
    const b = fresh();
    auth(OWNER);
    b.announce_upgrade(upArgs());
    at(T0 + 25 * HOUR);
    uploadTx(ATTACKER);
    expect(b.authorize(upload()).value).toBe(false, "RT-INS payer: a stolen contract key alone chooses the code and flags");
  });
});
