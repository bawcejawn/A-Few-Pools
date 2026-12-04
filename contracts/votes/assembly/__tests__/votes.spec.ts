// Roadmap votes contract: one thumbs up or down per wallet per item, changeable, totals for anyone.
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { Base58, MockVM, authority, chain } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
let V: Votes | null = null; // closures in AssemblyScript can't capture locals
let A: votes.items | null = null;

function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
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

describe("votes", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("counts one vote per wallet per item", () => {
    const v = new Votes();
    expect(tally(v, "base-tab").up).toBe(0, "starts empty");
    vote(v, ANN, "base-tab", 1);
    vote(v, BOB, "base-tab", 1);
    vote(v, CAT, "base-tab", 2);
    vote(v, ANN, "base-tab", 1); // the same vote again changes nothing
    let t = tally(v, "base-tab");
    expect(t.up).toBe(2);
    expect(t.down).toBe(1);
    expect(t.item!).toBe("base-tab");
    expect(mine(v, ANN, "base-tab")).toBe(1);
    expect(mine(v, CAT, "base-tab")).toBe(2);
    expect(tally(v, "lp-share-move").up).toBe(0, "items are separate");
    expect(mine(v, ANN, "lp-share-move")).toBe(0);
  });

  it("a wallet can change its vote or take it back", () => {
    const v = new Votes();
    vote(v, ANN, "x", 1);
    vote(v, ANN, "x", 2);
    let t = tally(v, "x");
    expect(t.up).toBe(0);
    expect(t.down).toBe(1);
    vote(v, ANN, "x", 0);
    t = tally(v, "x");
    expect(t.up).toBe(0);
    expect(t.down).toBe(0);
    expect(mine(v, ANN, "x")).toBe(0);
    vote(v, ANN, "x", 0); // taking back a vote that is not there is harmless
    expect(tally(v, "x").down).toBe(0, "never below zero");
  });

  it("only the voter's own signature counts", () => {
    const v = new Votes();
    V = v;
    auth(BOB);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 1)); }).toThrow("BOB can't vote as ANN");
    MockVM.setAuthorities([]);
    expect(() => { V!.vote(new votes.vote_arguments(ANN, "x", 1)); }).toThrow("no signature");
    expect(tally(v, "x").up).toBe(0);
  });

  it("refuses bad items, choices and voters", () => {
    V = new Votes();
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
    const v = new Votes();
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

  it("nobody can act as the contract or upload new code over it", () => {
    const v = new Votes();
    expect(v.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call)).value).toBe(false);
    expect(v.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload)).value).toBe(false);
    expect(v.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application)).value).toBe(false);
  });
});
