// Audit Bot red-team (SABOTEUR), A-Few-Pools commit b8b3564 (fix-check). Votes contract (not uploaded yet).
// (from the audit of b8b3564; kept as a regression test since the round-3 fixes)
//
// Attack (lock the owner out of an item's counting rule): any wallet may vote on ANY item id (Votes.ts:183-197), and
// the first vote sets tally.locked = true for good (Votes.ts:165), even if the vote is taken back. set_rule then
// refuses that id forever (Votes.ts:276). A griefer votes on the ids the owner is about to make token-weighted
// (ids are public on roadmap.html / index.html, or the owner's set_rule is seen in the mempool and the vote lands
// first in the same block). The owner's only answer is "use a new item id" (docs/votes-contract.md:19), which the
// griefer can lock again the same way. Cost: one vote transaction's mana per id.
//
// Asserts the SAFE behaviour (fails while the attack works). It encodes one fix: a vote is accepted only on an item
// the owner has opened (e.g. set_rule / open_item), so nobody but the owner fixes an item's rule. If the fix chosen
// is different (e.g. set_rule allowed while the rule was never set and nobody's vote is live), adapt the test.
// Helpers copied from the repo's own votes.spec.ts (unchanged).
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd"); // also the owner
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj"); // the griefer
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const OWNER = ANN;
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

describe("rt-sab-prelock votes rule lock griefing", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("rt-sab-prelock a stranger cannot vote on an item id the owner has not opened", () => {
    V = fresh();
    auth(CAT);
    expect(() => { V!.vote(new votes.vote_arguments(CAT, "koin-weighted-poll", 1)); })
      .toThrow("RT-SAB prelock: a stranger's first vote on an unopened id locks its rule for good, so the owner's set_rule(mode 1) is refused forever");
  });

});

