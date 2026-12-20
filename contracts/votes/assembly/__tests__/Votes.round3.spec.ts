// Audit round 3 (AB-052, AB-047): rule, owner and upgrade-window changes are public events naming the owner; a refused
// upload changes nothing. Throwaway test key material copied from votes.spec.ts.
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function tx(payer: Uint8Array): void {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = payer; t.header = h;
  t.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(t)); // RUN 5 AB-123: the announced code, all three flags on
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function fresh(): Votes {
  const v = new Votes();
  tx(OWNER);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.clearEvents();
  return v;
}
const b58 = (a: Uint8Array): string => Base58.encode(a);
let VV: Votes | null = null; // closures in AssemblyScript can't capture locals

describe("votes round 3", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("set_rule opens the item and emits votes.rule_event naming the owner", () => {
    const v = fresh();
    auth(OWNER);
    v.set_rule(new votes.rule("next", 0, new Uint8Array(0)));
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("votes.rule_event");
    expect(b58(ev[0].impacted[0])).toBe(b58(OWNER));
    expect(Protobuf.decode<votes.rule>(ev[0].data!, votes.rule.decode).item!).toBe("next");
  });

  it("propose and accept emit votes.settings_event; accept closes an open window with an upgrade event", () => {
    const v = fresh();
    auth(OWNER);
    v.propose_owner(new votes.address(BOB));
    let ev = MockVM.getEvents();
    expect(ev[0].name).toBe("votes.settings_event");
    expect(b58(ev[0].impacted[1])).toBe(b58(BOB), "names the offered wallet");
    v.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    MockVM.clearEvents();
    auth(BOB);
    v.accept_owner();
    ev = MockVM.getEvents();
    expect(ev.length).toBe(2);
    expect(ev[0].name).toBe("votes.settings_event");
    expect(ev[1].name).toBe("votes.upgrade_event");
    expect(b58(ev[1].impacted[0])).toBe(b58(CONTRACT_ID));
    expect(b58(ev[1].impacted[1])).toBe(b58(OWNER), "names the old owner");
    expect(v.get_upgrade().announced_at).toBe(0);
  });

  it("announce and cancel emit votes.upgrade_event naming the contract and the owner", () => {
    const v = fresh();
    auth(OWNER);
    v.announce_upgrade(upArgs());
    v.cancel_upgrade();
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(2);
    expect(ev[0].name).toBe("votes.upgrade_event");
    expect(b58(ev[0].impacted[0])).toBe(b58(CONTRACT_ID));
    expect(b58(ev[0].impacted[1])).toBe(b58(OWNER));
    expect(Protobuf.decode<votes.upgrade_info>(ev[1].data!, votes.upgrade_info.decode).announced_at).toBe(0, "cancel");
  });

  it("a refused upload (paid by another wallet) leaves the window open; the approved one closes it", () => {
    const v = fresh();
    auth(OWNER);
    v.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    MockVM.clearEvents();
    const up = new authority.authorize_arguments(authority.authorization_type.contract_upload);
    tx(BOB);
    expect(v.authorize(up).value).toBe(false);
    expect(v.get_upgrade().announced_at).toBe(1000 * HOUR, "unchanged after a refusal");
    expect(MockVM.getEvents().length).toBe(0);
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR + 24 * HOUR, 1)); // RUN 5 AB-116: 24 hours later
    tx(OWNER);
    expect(v.authorize(up).value).toBe(true);
    expect(v.get_upgrade().announced_at).toBe(0);
    expect(MockVM.getEvents()[0].name).toBe("votes.upgrade_event");
  });
});

describe("votes round 3: direct calls only (AB-041)", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("accept_owner and cancel_upgrade made by another contract inside a signed transaction are refused", () => {
    const EVIL = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
    VV = fresh();
    auth(OWNER);
    VV!.propose_owner(new votes.address(BOB));
    VV!.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    auth(BOB);
    expect(() => { VV!.accept_owner(); }).toThrow("accept_owner from inside another contract");
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    auth(OWNER);
    expect(() => { VV!.cancel_upgrade(); }).toThrow("cancel_upgrade from inside another contract");
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    expect(b58(VV!.get_settings().owner!)).toBe(b58(OWNER));
  });

  it("replacing an owner offer names the withdrawn wallet too", () => {
    const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
    const v = fresh();
    auth(OWNER);
    v.propose_owner(new votes.address(BOB));
    MockVM.clearEvents();
    v.propose_owner(new votes.address(CAT));
    const ev = MockVM.getEvents();
    expect(ev[0].impacted.length).toBe(3);
    expect(b58(ev[0].impacted[1])).toBe(b58(CAT));
    expect(b58(ev[0].impacted[2])).toBe(b58(BOB), "the replaced offer's wallet sees it too");
  });
});
