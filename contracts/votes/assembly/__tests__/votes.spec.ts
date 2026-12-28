// Roadmap votes contract: a thumbs up or down per wallet per item, changeable, totals for anyone. Items count one
// wallet one vote unless the owner made them token-weighted before anyone voted; anyone can recount a weighted vote.
// The test contract key and signatures below are throwaway, test only (same as the pool and Baskets contracts' tests).
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, kcs4, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd"); // also the owner
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const OWNER = ANN;
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];
let V: Votes | null = null; // closures in AssemblyScript can't capture locals
let A: votes.items | null = null;

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
// (an upload is paid by the owner wallet: AB-043)
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = OWNER; tx.header = h;
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(tx)); // RUN 5 AB-123: the announced code, all three flags on
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
// the next token balance_of calls answer these balances, in order
function balances(list: u64[]): void {
  const r: system_calls.exit_arguments[] = [];
  for (let i = 0; i < list.length; i++) {
    r.push(new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new kcs4.balance_of_result(list[i]), kcs4.balance_of_result.encode))));
  }
  MockVM.setCallContractResults(r);
}
function fresh(): Votes {
  const v = new Votes();
  signedBy(SIG_CONTRACT);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return v;
}
function vote(v: Votes, who: Uint8Array, item: string, choice: u32): void {
  auth(who);
  v.vote(new votes.vote_arguments(who, item, choice));
  MockVM.commitTransaction(); // mock-vm rolls back to the last commit when a later call reverts
}
function tally(v: Votes, item: string): votes.tally {
  const a = new votes.items();
  a.ids.push(item);
  return v.get_tallies(a).tallies[0];
}
function mine(v: Votes, who: Uint8Array, item: string): u32 {
  return v.get_vote(new votes.get_vote_arguments(who, item)).value;
}
// AB-049: the owner opens an item (one wallet, one vote) before anyone can vote on it
function open(v: Votes, item: string): void {
  auth(OWNER);
  v.set_rule(new votes.rule(item, 0, new Uint8Array(0)));
  MockVM.commitTransaction();
}
function weighted(v: Votes, item: string): void {
  auth(OWNER);
  v.set_rule(new votes.rule(item, 1, KOIN));
  MockVM.commitTransaction();
}

describe("votes", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("initialize: once, only with the contract key's signature, a real owner", () => {
    V = new Votes();
    signedBy(SIG_OTHER);
    expect(() => { V!.initialize(new votes.initialize_arguments(OWNER)); }).toThrow("another key");
    signedBy(SIG_CONTRACT);
    expect(() => { V!.initialize(new votes.initialize_arguments(new Uint8Array(3))); }).toThrow("bad owner");
    expect(() => { V!.initialize(new votes.initialize_arguments(CONTRACT_ID)); }).toThrow("contract can't own itself");
    V!.initialize(new votes.initialize_arguments(OWNER));
    MockVM.commitTransaction();
    expect(Base58.encode(V!.get_settings().owner!)).toBe(Base58.encode(OWNER));
    expect(() => { V!.initialize(new votes.initialize_arguments(BOB)); }).toThrow("only once");
  });

  it("counts one vote per wallet per item", () => {
    const v = fresh();
    open(v, "base-tab");
    expect(tally(v, "base-tab").up).toBe(0, "starts empty");
    vote(v, ANN, "base-tab", 1);
    vote(v, BOB, "base-tab", 1);
    vote(v, CAT, "base-tab", 2);
    vote(v, ANN, "base-tab", 1); // the same vote again changes nothing
    let t = tally(v, "base-tab");
    expect(t.up).toBe(2);
    expect(t.down).toBe(1);
    expect(t.voters).toBe(3);
    expect(t.mode).toBe(0);
    expect(t.item!).toBe("base-tab");
    expect(mine(v, ANN, "base-tab")).toBe(1);
    expect(mine(v, CAT, "base-tab")).toBe(2);
    expect(v.get_vote(new votes.get_vote_arguments(ANN, "base-tab")).weight).toBe(1);
    expect(tally(v, "lp-share-move").up).toBe(0, "items are separate");
    expect(mine(v, ANN, "lp-share-move")).toBe(0);
    expect(MockVM.getCallContractArguments().length).toBe(0, "one-wallet items never call a token");
  });

  it("AB-049: only items the owner opened accept votes; before initialize nobody can open one", () => {
    MockVM.commitTransaction(); // a refused call rolls the mock back to here
    V = new Votes();
    auth(ANN);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 1)); }).toThrow("not open before initialize");
    V = fresh();
    auth(BOB);
    expect(() => { V!.vote(new votes.vote_arguments(BOB, "x", 1)); }).toThrow("not opened by the owner");
    auth(BOB); // (a refused call rolls the mock back, signatures included)
    V!.vote(new votes.vote_arguments(BOB, "x", 0)); // taking back (nothing) always works
    MockVM.commitTransaction();
    expect(tally(V!, "x").locked).toBe(false, "a refused vote locks nothing");
    expect(tally(V!, "x").open).toBe(false);
    open(V!, "x");
    expect(tally(V!, "x").open).toBe(true);
    vote(V!, BOB, "x", 1);
    expect(tally(V!, "x").up).toBe(1);
  });

  it("a wallet can change its vote or take it back", () => {
    const v = fresh();
    open(v, "x");
    vote(v, ANN, "x", 1);
    vote(v, ANN, "x", 2);
    let t = tally(v, "x");
    expect(t.up).toBe(0);
    expect(t.down).toBe(1);
    vote(v, ANN, "x", 0);
    t = tally(v, "x");
    expect(t.up).toBe(0);
    expect(t.down).toBe(0);
    expect(t.voters).toBe(0);
    expect(mine(v, ANN, "x")).toBe(0);
    vote(v, ANN, "x", 0); // taking back a vote that is not there is harmless
    expect(tally(v, "x").down).toBe(0, "never below zero");
    expect(tally(v, "x").voters).toBe(0);
  });

  it("only the voter's own signature counts", () => {
    V = fresh();
    open(V!, "x");
    auth(BOB);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 1)); }).toThrow("BOB can't vote as ANN");
    MockVM.setAuthorities([]);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 1)); }).toThrow("no signature");
    expect(tally(V!, "x").up).toBe(0);
  });

  it("refuses bad items, choices and voters", () => {
    V = fresh();
    open(V!, "x"); open(V!, "a".repeat(32));
    auth(ANN);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "", 1)); }).toThrow("empty item");
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "a".repeat(33), 1)); }).toThrow("33 characters");
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "Base", 1)); }).toThrow("capital letter");
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "a b", 1)); }).toThrow("space");
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 3)); }).toThrow("choice 3");
    expect(() => { V!.vote(new votes.vote_arguments(new Uint8Array(3), "x", 1)); }).toThrow("short voter");
    expect(() => { V!.vote(new votes.vote_arguments(null, "x", 1)); }).toThrow("no voter");
    V!.vote(new votes.vote_arguments(ANN, "a".repeat(32), 1));
    expect(tally(V!, "a".repeat(32)).up).toBe(1, "32 characters is fine");
  });

  it("reads up to 20 items at once, in the order asked", () => {
    const v = fresh();
    open(v, "b");
    vote(v, ANN, "b", 1);
    const a = new votes.items();
    a.ids.push("a"); a.ids.push("b");
    const got = v.get_tallies(a).tallies;
    expect(got.length).toBe(2);
    expect(got[0].item!).toBe("a");
    expect(got[1].up).toBe(1);
    for (let i = 0; i < 19; i++) a.ids.push("c" + i.toString());
    V = v; A = a;
    expect(() => { V!.get_tallies(A!); }).toThrow("21 items");
  });

  it("set_rule: owner only, once per item (AB-200), sane values", () => {
    V = fresh();
    auth(BOB);
    expect(() => { V!.set_rule(new votes.rule("w", 1, KOIN)); }).toThrow("not the owner");
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("w", 2, KOIN)); }).toThrow("mode 2");
    expect(() => { V!.set_rule(new votes.rule("w", 1, new Uint8Array(0))); }).toThrow("no token");
    expect(() => { V!.set_rule(new votes.rule("w", 1, CONTRACT_ID)); }).toThrow("this contract is not a token");
    expect(() => { V!.set_rule(new votes.rule("W", 1, KOIN)); }).toThrow("bad item");
    V!.set_rule(new votes.rule("w", 1, KOIN));
    MockVM.commitTransaction();
    let t = tally(V!, "w");
    expect(t.mode).toBe(1);
    expect(Base58.encode(t.token!)).toBe(Base58.encode(KOIN));
    expect(() => { V!.set_rule(new votes.rule("w", 0, new Uint8Array(0))); }).toThrow("already open, nobody voted yet (AB-200)");
    expect(tally(V!, "w").mode).toBe(1);
    V!.set_rule(new votes.rule("p", 0, new Uint8Array(0))); // another item is not affected
    MockVM.commitTransaction();
    vote(V!, BOB, "p", 1);
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("p", 1, KOIN)); }).toThrow("already voted");
    vote(V!, BOB, "p", 0); // the rule stays fixed even after every vote is taken back
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("p", 1, KOIN)); }).toThrow("fixed after the first vote");
    expect(tally(V!, "p").mode).toBe(0);
    expect(tally(V!, "p").locked).toBe(true);
  });

  it("token-weighted items count each voter's balance, read when it votes", () => {
    const v = fresh();
    weighted(v, "w");
    MockVM.clearCallContractArguments();
    balances([500]);
    vote(v, ANN, "w", 1);
    const calls = MockVM.getCallContractArguments();
    expect(calls.length).toBe(1);
    expect(Base58.encode(calls[0].contract_id)).toBe(Base58.encode(KOIN), "asks the item's token");
    expect(calls[0].entry_point).toBe(0x5c721497, "balance_of");
    const asked = Protobuf.decode<kcs4.balance_of_arguments>(calls[0].args, kcs4.balance_of_arguments.decode);
    expect(Base58.encode(asked.owner)).toBe(Base58.encode(ANN));
    balances([200]);
    vote(v, BOB, "w", 2);
    let t = tally(v, "w");
    expect(t.up).toBe(500);
    expect(t.down).toBe(200);
    expect(t.voters).toBe(2);
    expect(v.get_vote(new votes.get_vote_arguments(ANN, "w")).weight).toBe(500);
    balances([650]); // the same vote again with a new balance updates its weight
    vote(v, ANN, "w", 1);
    expect(tally(v, "w").up).toBe(650);
    expect(tally(v, "w").voters).toBe(2);
    balances([700]); // ANN switches sides with a bigger balance
    vote(v, ANN, "w", 2);
    t = tally(v, "w");
    expect(t.up).toBe(0);
    expect(t.down).toBe(900);
    MockVM.clearCallContractArguments();
    vote(v, ANN, "w", 0); // taking a vote back never asks the token
    expect(MockVM.getCallContractArguments().length).toBe(0);
    expect(tally(v, "w").down).toBe(200);
    expect(tally(v, "w").voters).toBe(1);
    V = v;
    balances([0]);
    auth(CAT);
    expect(() => { V!.vote(new votes.vote_arguments(CAT, "w", 1)); }).toThrow("holds none");
    MockVM.setCallContractResults([new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("refused")))]);
    expect(() => { V!.vote(new votes.vote_arguments(CAT, "w", 1)); }).toThrow("the token refused");
    expect(tally(v, "w").voters).toBe(1);
  });

  it("recount: anyone corrects a weighted vote after tokens moved", () => {
    const v = fresh();
    weighted(v, "w");
    balances([500]);
    vote(v, ANN, "w", 1);
    balances([300]);
    MockVM.setAuthorities([]); // nobody's signature needed
    v.recount(new votes.get_vote_arguments(ANN, "w"));
    MockVM.commitTransaction();
    expect(tally(v, "w").up).toBe(300);
    expect(mine(v, ANN, "w")).toBe(1);
    balances([0]); // ANN moved every token away: the vote is gone
    v.recount(new votes.get_vote_arguments(ANN, "w"));
    MockVM.commitTransaction();
    expect(tally(v, "w").up).toBe(0);
    expect(tally(v, "w").voters).toBe(0);
    expect(mine(v, ANN, "w")).toBe(0);
    MockVM.clearCallContractArguments();
    v.recount(new votes.get_vote_arguments(BOB, "w")); // never voted: nothing to do
    open(v, "x");
    MockVM.clearCallContractArguments();
    vote(v, BOB, "x", 1);
    v.recount(new votes.get_vote_arguments(BOB, "x")); // one-wallet item: nothing to do
    expect(MockVM.getCallContractArguments().length).toBe(0);
    expect(tally(v, "x").up).toBe(1);
  });

  it("owner handover: offered wallet must accept; it clears an announced upgrade", () => {
    V = fresh();
    auth(BOB);
    expect(() => { V!.propose_owner(new votes.address(BOB)); }).toThrow("not the owner");
    auth(OWNER);
    expect(() => { V!.propose_owner(new votes.address(CONTRACT_ID)); }).toThrow("itself");
    V!.propose_owner(new votes.address(BOB));
    V!.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    auth(CAT);
    expect(() => { V!.accept_owner(); }).toThrow("CAT was not offered");
    auth(BOB);
    V!.accept_owner();
    MockVM.commitTransaction();
    expect(Base58.encode(V!.get_settings().owner!)).toBe(Base58.encode(BOB));
    expect(V!.get_upgrade().announced_at).toBe(0, "the old owner's announcement is gone");
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("q", 1, KOIN)); }).toThrow("old owner");
  });

  it("nobody can act as the contract; an upload needs an announcement in the last 24 hours AND the contract key", () => {
    V = fresh();
    const call = new authority.authorize_arguments(authority.authorization_type.contract_call);
    const txa = new authority.authorize_arguments(authority.authorization_type.transaction_application);
    const up = new authority.authorize_arguments(authority.authorization_type.contract_upload);
    signedBy(SIG_CONTRACT);
    expect(V!.authorize(call).value).toBe(false, "not even with the contract key");
    expect(V!.authorize(txa).value).toBe(false);
    expect(V!.authorize(up).value).toBe(false, "no announcement");
    auth(BOB);
    expect(() => { V!.announce_upgrade(upArgs()); }).toThrow("only the owner announces");
    auth(OWNER);
    V!.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    signedBy(SIG_CONTRACT);
    expect(V!.authorize(up).value).toBe(false, "RUN 5 AB-116: not in the first 24 hours");
    at(1000 * HOUR + 24 * HOUR);
    expect(V!.authorize(up).value).toBe(true, "announced 24 hours ago + contract key, paid by the owner");
    expect(V!.get_upgrade().announced_at).toBe(0, "AB-043: the upload used the announcement up");
    MockVM.rollbackTransaction(); // probe only: that upload was not sent, the announcement is back
    expect(V!.get_upgrade().announced_at).toBe(1000 * HOUR);
    signedBy(SIG_OTHER);
    expect(V!.authorize(up).value).toBe(false, "announced but another key");
    signedBy(SIG_CONTRACT);
    at(1000 * HOUR + 8 * 24 * HOUR + 1);
    expect(V!.authorize(up).value).toBe(false, "window over 8 days after the announcement");
    at(1000 * HOUR + 25 * HOUR);
    auth(OWNER);
    V!.cancel_upgrade();
    MockVM.commitTransaction();
    signedBy(SIG_CONTRACT);
    expect(V!.authorize(up).value).toBe(false, "cancelled");
  });
});
