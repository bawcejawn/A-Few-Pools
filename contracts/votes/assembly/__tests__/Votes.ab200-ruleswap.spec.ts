// AB-200: once an item is open, its counting rule (and so the token contract a vote calls) can't be changed, whether or
// not anyone has voted yet: vote() on a token item calls that token inside the voter's own signed transaction, so the
// token must be the one the voter saw. Fails on the code before the fix (set_rule accepted until the first vote).
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const EVIL = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS"); // another contract
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let V: Votes | null = null; // closures in AssemblyScript can't capture locals

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function fresh(): Votes {
  const v = new Votes();
  signedBy(SIG_CONTRACT);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return v;
}

describe("AB-200: an open item's rule is fixed", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("an item opened as one wallet one vote can not be switched to a token rule", () => {
    V = fresh();
    auth(OWNER);
    V!.set_rule(new votes.rule("next-feature", 0, new Uint8Array(0)));
    MockVM.commitTransaction();
    at(1000 * HOUR + 60 * 1000);
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("next-feature", 1, EVIL)); })
      .toThrow("an open one-wallet item can't become a token item");
  });

  it("an item opened as KOIN-weighted can not be switched to another token", () => {
    V = fresh();
    auth(OWNER);
    V!.set_rule(new votes.rule("koin-poll", 1, KOIN));
    MockVM.commitTransaction();
    at(1000 * HOUR + 60 * 1000);
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("koin-poll", 1, EVIL)); })
      .toThrow("an open KOIN-weighted item can't count another token");
  });

  it("the item keeps the rule it was opened with, and another item can still be opened with any rule", () => {
    V = fresh();
    auth(OWNER);
    V!.set_rule(new votes.rule("koin-poll", 1, KOIN));
    MockVM.commitTransaction();
    expect(() => { V!.set_rule(new votes.rule("koin-poll", 1, KOIN)); }).toThrow("even the same rule again: an item is opened once");
    V!.set_rule(new votes.rule("koin-poll-2", 0, new Uint8Array(0)));
    MockVM.commitTransaction();
    const q = new votes.items();
    q.ids.push("koin-poll"); q.ids.push("koin-poll-2");
    const t = V!.get_tallies(q).tallies;
    expect(t[0].mode).toBe(1); expect(t[0].open).toBe(true);
    expect(Base58.encode(t[0].token!)).toBe(Base58.encode(KOIN));
    expect(t[1].mode).toBe(0); expect(t[1].open).toBe(true);
  });
});
