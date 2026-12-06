// Verification of AB-049 part 1 (independent reviewer). Any wallet can vote on any well-formed item id, and the first
// vote sets tally.locked (Votes.ts:165), after which set_rule refuses (Votes.ts:276), even if the vote is taken back.
// Asserts the SAFE behaviour (a stranger's vote can't lock the owner's rule): FAILS while the grief works.
// Part 2 (balance counted at vote time, same tokens vote from A, B, C) is by design and documented (Votes.ts:10-12);
// no test needed: _weight reads balance_of at vote time and nothing re-reads it except recount.
// (repo note, AB-049 fix: only owner-opened items accept votes, so the stranger's vote is now refused outright; the
// test checks that refusal and that the owner can still set the rule afterwards)
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const STRANGER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let V: Votes | null = null;
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}

describe("AB-049 verify: first vote locks the rule", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000, 1));
  });

  it("v-ab049-a: a stranger's vote (then taken back) must not stop the owner from setting the rule", () => {
    const v = new Votes();
    const tx = new protocol.transaction(bytes(TXID));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(tx);
    v.initialize(new votes.initialize_arguments(OWNER));
    MockVM.commitTransaction();
    V = v;
    auth(STRANGER);
    expect(() => { V!.vote(new votes.vote_arguments(STRANGER, "next-feature", 1)); }).toThrow("a stranger can't vote on an item the owner has not opened");
    auth(STRANGER);
    V!.vote(new votes.vote_arguments(STRANGER, "next-feature", 0)); // taken back: no votes left
    MockVM.commitTransaction();
    auth(OWNER);
    V!.set_rule(new votes.rule("next-feature", 1, KOIN)); // reverts today: "people already voted on this item"
    const q = new votes.items();
    q.ids.push("next-feature");
    expect(V!.get_tallies(q).tallies[0].mode).toBe(1, "owner rule applied");
  });
});
