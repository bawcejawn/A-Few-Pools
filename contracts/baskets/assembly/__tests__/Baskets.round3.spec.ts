// Audit round 3 (v2): the owner guard on accept_owner and cancel_upgrade (AB-041), the events and who they name
// (AB-052, AB-047), and that an accepted upload names the contract and the owner. Helpers as in baskets.spec.ts.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Arrays, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const NEXT = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let B: Baskets | null = null;
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function tx(sig: u8[], payer: Uint8Array): void {
  const t = new protocol.transaction(bytes(TXID));
  if (payer.length > 0) { const h = new protocol.transaction_header(); h.payer = payer; t.header = h; }
  t.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(t)); // RUN 5 AB-123: the announced code, all three flags on
}
function fresh(): Baskets {
  direct();
  const b = new Baskets();
  tx(SIG_CONTRACT, new Uint8Array(0));
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, 3, 0));
  MockVM.commitTransaction();
  return b;
}
// the last event: its name, and whether it names each of the given addresses (and nothing else)
function lastEvent(name: string, who: Uint8Array[]): bool {
  const ev = MockVM.getEvents();
  if (ev.length == 0) return false;
  const e = ev[ev.length - 1];
  MockVM.clearEvents(); // the mock VM's event buffer is small: read a few at a time
  if (e.name != name || e.impacted.length != who.length) return false;
  for (let i = 0; i < who.length; i++) if (!Arrays.equal(e.impacted[i], who[i])) return false;
  return true;
}

describe("Baskets v2 (audit round 3)", () => {
  beforeEach(() => { MockVM.reset(); MockVM.setContractId(CONTRACT_ID); direct(); MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1)); });

  it("AB-041: accept_owner and cancel_upgrade from inside another contract revert", () => {
    B = fresh();
    auth(OWNER);
    B!.propose_owner(new baskets.address(NEXT));
    B!.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    auth(NEXT);
    calledBy(EVIL);
    expect(() => { B!.accept_owner(); }).toThrow("a contract running in a transaction NEXT signed can't accept the owner role");
    auth(OWNER);
    expect(() => { B!.cancel_upgrade(); }).toThrow("nested cancel_upgrade reverts");
    direct();
    auth(NEXT);
    B!.accept_owner();
    expect(Arrays.equal(B!.get_settings().owner!, NEXT)).toBe(true, "a direct accept still works");
  });

  it("AB-052/AB-047: settings, offers, handover, announce and cancel are events naming the right wallets", () => {
    const b = fresh();
    auth(OWNER);
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, 2 * PRICE, 3, 0));
    expect(lastEvent("baskets.settings_event", [OWNER, FEE_TO])).toBe(true, "set_settings names the owner and fee_to");
    b.propose_owner(new baskets.address(NEXT));
    expect(lastEvent("baskets.settings_event", [OWNER, FEE_TO, NEXT])).toBe(true, "an offer names the offered wallet");
    b.propose_owner(new baskets.address(new Uint8Array(0)));
    expect(lastEvent("baskets.settings_event", [OWNER, FEE_TO, NEXT])).toBe(true, "withdrawing the offer still names that wallet");
    b.announce_upgrade(upArgs());
    expect(lastEvent("baskets.upgrade_event", [CONTRACT_ID, OWNER])).toBe(true, "announce names the contract and the owner");
    b.cancel_upgrade();
    expect(lastEvent("baskets.upgrade_event", [CONTRACT_ID, OWNER])).toBe(true, "cancel names the contract and the owner");
    expect(b.get_upgrade().announced_at).toBe(0);
    b.propose_owner(new baskets.address(NEXT));
    b.announce_upgrade(upArgs());
    MockVM.clearEvents();
    auth(NEXT);
    b.accept_owner();
    expect(lastEvent("baskets.upgrade_event", [CONTRACT_ID, OWNER, NEXT])).toBe(true, "the handover closes the old window: names the contract, old and new owner");
    expect(b.get_upgrade().announced_at).toBe(0);
  });

  it("AB-052 (audit 2026-12-09): a handover points fee_to at the new owner, and the old owner is named", () => {
    const b = fresh();
    expect(Arrays.equal(b.get_settings().fee_to!, FEE_TO)).toBe(true, "precondition: the old owner's fee_to");
    auth(OWNER);
    b.propose_owner(new baskets.address(NEXT));
    MockVM.clearEvents();
    auth(NEXT);
    b.accept_owner();
    expect(Arrays.equal(b.get_settings().fee_to!, NEXT)).toBe(true, "sponsor payments no longer go to the old owner's fee_to");
    expect(lastEvent("baskets.settings_event", [NEXT, OWNER])).toBe(true, "the handover names the new owner (also fee_to) and the old owner");
    // the new owner can choose another fee_to afterwards
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 3, 0));
    expect(Arrays.equal(b.get_settings().fee_to!, FEE_TO)).toBe(true);
  });

  it("settings events name fee_to once when it is the owner itself", () => {
    const b = fresh();
    auth(OWNER);
    b.set_settings(new baskets.set_settings_arguments(OWNER, PRICE, 3, 0));
    expect(lastEvent("baskets.settings_event", [OWNER])).toBe(true, "owner and fee_to are the same wallet: listed once");
  });

  it("AB-043/AB-047: an accepted upload closes the window with an event naming the contract and the owner", () => {
    const b = fresh();
    auth(OWNER);
    b.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR + 25 * HOUR, 1)); // RUN 5 AB-116: 24 hours later
    tx(SIG_CONTRACT, OWNER);
    expect(b.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload, null)).value).toBe(true);
    expect(lastEvent("baskets.upgrade_event", [CONTRACT_ID, OWNER])).toBe(true);
    expect(b.get_upgrade().announced_at).toBe(0);
  });

  it("AB-062: the contract's own address can never pay a transaction (transaction_application is refused)", () => {
    const b = fresh();
    tx(SIG_CONTRACT, CONTRACT_ID);
    expect(b.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application, null)).value).toBe(false);
  });
});
