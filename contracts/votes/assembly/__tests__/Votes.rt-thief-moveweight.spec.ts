// RED-TEAM (THIEF), fix-check run 2026-12-05, Votes contract (NOT deployed): token-weighted double counting.
//
// Attack in plain words:
//   On a token-weighted item (mode 1) a vote counts the voter's balance AT VOTE TIME (Votes.ts:181-184) and stays
//   counted after the tokens leave. ANN (100 tokens) votes UP, sends the 100 tokens to BOB, BOB votes UP, sends them
//   to CAT, CAT votes UP: 300 votes from 100 tokens. Can be done in ONE transaction (vote, transfer, vote, ...), or
//   with tokens borrowed for a moment (buy on a pool, vote, sell back in the same transaction: only swap fees).
//   The contract's answer is recount (Votes.ts:203-212): ANYONE can re-read a voter's balance and correct the vote.
//   So the inflated total holds until somebody recounts every wallet the attacker used (one transaction each).
// Test a asserts the ideal SAFE property (total weight <= tokens that exist): it FAILS today, which documents the
// design gap (fine for a non-binding roadmap poll if the page recounts or says so; not fine for anything binding).
// Tests b-e assert what the contract does promise: recount removes the double count, anyone can trigger it, a
// recount can't raise a vote above the current balance or flip its direction, one-wallet items can't be stuffed.
// (repo note: Carl's decision 2026-12-05 for AB-049: weighted results are ADVISORY. Test a therefore asserts the
// documented limit (balances at vote time count until someone recounts) instead of an impossible "never twice";
// the page labels weighted totals advisory and offers weights only for tokens on its fixed official list.
// Test d opens its item first: since AB-049 only owner-opened items accept votes.)
// Helpers (addresses, throwaway test contract-key signature, balances(), signedBy, auth) copied unchanged from the
// repo's own contracts/votes/assembly/__tests__/votes.spec.ts.
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { Base58, MockVM, Protobuf, authority, chain, kcs4, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd"); // also the owner
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const OWNER = ANN;
const HOUR: u64 = 3600 * 1000;
const SUPPLY: u64 = 100; // all the tokens that exist in this test
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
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
// the next token balance_of call answers this balance
function balance(v: u64): void {
  const r: system_calls.exit_arguments[] = [];
  r.push(new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new kcs4.balance_of_result(v), kcs4.balance_of_result.encode))));
  MockVM.setCallContractResults(r);
}
function fresh(): Votes {
  const v = new Votes();
  signedBy(SIG_CONTRACT);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  auth(OWNER);
  v.set_rule(new votes.rule("w", 1, KOIN));
  MockVM.commitTransaction();
  return v;
}
function voteWith(v: Votes, who: Uint8Array, item: string, choice: u32, bal: u64): void {
  auth(who);
  balance(bal);
  v.vote(new votes.vote_arguments(who, item, choice));
  MockVM.commitTransaction();
}
function tally(v: Votes, item: string): votes.tally {
  const a = new votes.items();
  a.ids.push(item);
  return v.get_tallies(a).tallies[0];
}
// the same 100 tokens pass ANN -> BOB -> CAT, each votes UP while holding them
function relay(v: Votes): void {
  voteWith(v, ANN, "w", 1, SUPPLY);
  voteWith(v, BOB, "w", 1, SUPPLY);
  voteWith(v, CAT, "w", 1, SUPPLY);
}
function recountAs(v: Votes, stranger: Uint8Array, voter: Uint8Array, bal: u64): void {
  auth(stranger);
  balance(bal);
  v.recount(new votes.get_vote_arguments(voter, "w"));
  MockVM.commitTransaction();
}

describe("rt-thief token-weighted votes", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("rt-thief-votes-a: [ADVISORY by decision] moved tokens count again until recounted (documented limit)", () => {
    const v = fresh();
    relay(v);
    expect(tally(v, "w").up).toBe(3 * SUPPLY, "rt-thief-votes-a: balances count as of each vote until someone recounts (advisory totals)");
  });

  it("rt-thief-votes-b: recounting the wallets that sent the tokens away removes the double count", () => {
    const v = fresh();
    relay(v);
    recountAs(v, CAT, ANN, 0);
    recountAs(v, CAT, BOB, 0);
    const t = tally(v, "w");
    expect(t.up).toBe(SUPPLY, "rt-thief-votes-b: total after recount");
    expect(t.voters).toBe(1, "rt-thief-votes-b: emptied wallets lose their vote");
  });

  it("rt-thief-votes-c: a recount can't raise a vote above the voter's current balance or flip its direction", () => {
    const v = fresh();
    voteWith(v, ANN, "w", 2, 40); // ANN votes DOWN with 40
    recountAs(v, BOB, ANN, 25);    // BOB recounts ANN after ANN sold 15
    const t = tally(v, "w");
    expect(t.down).toBe(25, "rt-thief-votes-c: down weight after recount");
    expect(t.up).toBe(0, "rt-thief-votes-c: a recount turned a DOWN into an UP");
    expect(v.get_vote(new votes.get_vote_arguments(ANN, "w")).value).toBe(2, "rt-thief-votes-c: direction kept");
  });

  it("rt-thief-votes-d: on a one-wallet item, voting again or with a big balance still counts 1", () => {
    const v = fresh();
    auth(OWNER);
    v.set_rule(new votes.rule("plain", 0, new Uint8Array(0))); // the owner opens the item (AB-049)
    MockVM.commitTransaction();
    auth(BOB);
    v.vote(new votes.vote_arguments(BOB, "plain", 1));
    MockVM.commitTransaction();
    auth(BOB);
    v.vote(new votes.vote_arguments(BOB, "plain", 1));
    MockVM.commitTransaction();
    const t = tally(v, "plain");
    expect(t.up).toBe(1, "rt-thief-votes-d: one wallet counted twice");
    expect(t.voters).toBe(1, "rt-thief-votes-d: voters");
  });

  it("rt-thief-votes-e: nobody can cast a vote for another wallet", () => {
    fresh();
    expect(() => {
      const v2 = new Votes(); auth(BOB); balance(SUPPLY);
      v2.vote(new votes.vote_arguments(ANN, "w", 1));
    }).toThrow("rt-thief-votes-e: BOB voted as ANN");
  });
});
