// Audit Bot red-team IMPERSONATOR (fix check, A-Few-Pools b8b3564). KX-33 / AB-021 not carried over to Votes.
// Attack: Votes._requireOwner (Votes.ts:135-139) only asks checkAuthority; the owner (the same plain wallet as the pool
// owner, js/pools.js doSendVotes) authorizes ANY contract code running in a transaction it signed. Such code can:
//   set_rule(item, 1, EVIL)  -> an unvoted item now counts EVIL.balance_of, so EVIL's code runs inside every voter's
//                               signed vote transaction (Votes.ts:142-148) and can move the voter's KOIN with the
//                               voter's signature. (The page hides items weighted by unknown tokens, js/roadmap-votes.js:58,
//                               but a rule set between the page's read and the voter's send is not seen; vote() takes no
//                               expected rule.)
//   propose_owner(ATTACKER)  -> attacker accepts: takeover;   announce_upgrade() -> first upgrade key.
// Asserts the SAFE behaviour: FAILS while the attack works, PASSES once owner actions require a direct call.
// Votes is NOT uploaded yet: fix before the first upload.
// (from the audit of b8b3564; kept as a regression test since the round-3 fixes)
// Helpers copied from contracts/votes/assembly/__tests__/votes.spec.ts (throwaway test key + signature).
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let V: Votes | null = null; // closures in AssemblyScript can't capture locals

function bytes(a: u8[]): Uint8Array { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; }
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
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function fresh(): Votes {
  direct();
  const v = new Votes();
  signedBy(SIG_CONTRACT);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return v;
}

describe("rt-imp votes nested owner: a contract inside an owner-signed transaction", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    direct();
    at(1000 * HOUR);
  });

  it("rt-imp-votes-nested-rule: EVIL cannot make an item count EVIL's own balance_of", () => {
    V = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { V!.set_rule(new votes.rule("next-feature", 1, EVIL)); })
      .toThrow("RT-IMP Votes: set_rule called by another contract in an owner-signed tx must revert (EVIL code would run in every vote)");
  });

  it("rt-imp-votes-nested-propose: EVIL cannot propose the attacker as owner", () => {
    V = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { V!.propose_owner(new votes.address(ATTACKER)); })
      .toThrow("RT-IMP Votes: propose_owner called by another contract must revert");
  });

  it("rt-imp-votes-nested-announce: EVIL cannot open the upgrade window", () => {
    V = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { V!.announce_upgrade(upArgs()); })
      .toThrow("RT-IMP Votes: announce_upgrade called by another contract must revert");
  });

  it("rt-imp-votes-nested-control: the owner calling directly still sets a rule", () => {
    const v = fresh();
    direct();
    auth(OWNER);
    v.set_rule(new votes.rule("q", 1, KOIN));
    MockVM.commitTransaction();
    const a = new votes.items();
    a.ids.push("q");
    expect(v.get_tallies(a).tallies[0].mode).toBe(1, "direct owner call still works");
  });
});
