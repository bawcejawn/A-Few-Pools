// Audit Bot RUN 1 mutation follow-up: kills survivor M0005 (Votes.ts:189, the no-op guard in _apply removed).
// An unchanged vote must change nothing: no new vote_event, same totals. Expected today: PASS.
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, kcs4, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const O1 = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const O2 = Base58.decode("1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU");
const A = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const EVIL = Base58.decode("17JXKTCKbhAemkUnU7414frEXBj2X6DebR");
const TOKEN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

let V: Votes | null = null;
function auth(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function balance(v: u64): void { MockVM.setCallContractResults([new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(new kcs4.balance_of_result(v), kcs4.balance_of_result.encode)))]); }
function upload(payer: Uint8Array): bool {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = payer; t.header = h;
  t.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(t)); // RUN 5 AB-123: the announced code, all three flags on
  const r = V!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload, null)).value;
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return r;
}
function announce(ms: u64): void { at(ms); auth(V!.get_settings().owner!); V!.announce_upgrade(upArgs()); MockVM.commitTransaction(); }
function callVoteBeta(): void { V!.vote(new votes.vote_arguments(A, "beta", 1)); }
function callRuleAlpha(): void { V!.set_rule(new votes.rule("alpha", 1, TOKEN)); }
function callInit(): void { V!.initialize(new votes.initialize_arguments(O2)); }
function callProposeSelf(): void { V!.propose_owner(new votes.address(CONTRACT_ID)); }
function refused(fn: () => void, why: string): void { expect(fn).toThrow(why); MockVM.rollbackTransaction(); MockVM.commitTransaction(); }

function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  at(T0);
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  V = new Votes();
  V!.initialize(new votes.initialize_arguments(O1));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
}

function tally(): votes.tally { const q = new votes.items(); q.ids.push("alpha"); return V!.get_tallies(q).tallies[0]; }

describe("votes mutation follow-up", () => {
  it("repeating the same vote emits no event and keeps the totals (M0005)", () => {
    setup();
    auth(O1);
    V!.set_rule(new votes.rule("alpha", 0, new Uint8Array(0)));
    MockVM.commitTransaction();
    auth(A);
    V!.vote(new votes.vote_arguments(A, "alpha", 1));
    MockVM.commitTransaction();
    const before = MockVM.getEvents().length;
    const t1 = tally();
    V!.vote(new votes.vote_arguments(A, "alpha", 1));
    MockVM.commitTransaction();
    expect(MockVM.getEvents().length).toBe(before, "an unchanged vote emitted a vote_event");
    const t2 = tally();
    expect(t2.up).toBe(t1.up, "up total changed");
    expect(t2.voters).toBe(t1.voters, "voter count changed");
  });
});
