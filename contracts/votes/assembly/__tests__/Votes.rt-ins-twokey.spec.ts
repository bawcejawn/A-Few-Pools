// Red-team INSIDER (fix-check, commit b8b3564). Place at contracts/votes/assembly/__tests__/audit-bot/Votes.rt-ins-twokey.spec.ts
// Run: cd contracts/votes && npx asp --config as-pect.config.js --as-config asconfig.test.json --no-logo assembly/__tests__/audit-bot/Votes.rt-ins-twokey.spec.ts
//
// Claim (Votes.ts:17-19, docs/votes-contract.md:27): "New code needs TWO keys: an owner announcement and then, within
// 24 hours, the contract key's signature on the upload." Abuses of that claim:
// - the owner's half can be taken by any contract the owner's transaction touches (no direct-call check,
//   Votes.ts:135-139, 323-330);
// - one announcement allows unlimited uploads for 24 h (authorize never uses it up, Votes.ts:356-359);
// - the owner never signs the upload itself: whoever holds the contract key picks the code AND the permission flags
//   of the next version (flags off = contract key alone from then on).
// Asserts the SAFE behaviour; each it() FAILS on b8b3564. Helpers, throwaway key/signature copied from votes.spec.ts.
import { Votes } from "../Votes";
import { votes } from "../proto/votes";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const STRANGER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let V: Votes | null = null; // closures in AssemblyScript can't capture locals
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function uploadTx(payer: Uint8Array): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header();
  h.payer = payer;
  tx.header = h;
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(tx)); // RUN 5 AB-123: the announced code, all three flags on
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function upload(): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
}
function fresh(): Votes {
  direct();
  const v = new Votes();
  signedBy(SIG_CONTRACT);
  v.initialize(new votes.initialize_arguments(OWNER));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return v;
}

describe("rt-ins Votes two-key upgrade claim", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    direct();
    at(T0);
  });

  it("rt-ins-votes-nested-announce: a contract inside an owner-signed transaction can't make the owner's announcement", () => {
    V = fresh();
    auth(OWNER);
    calledBy(EVIL);
    expect(() => { V!.announce_upgrade(upArgs()); })
      .toThrow("RT-INS nested owner: announce_upgrade called by another contract (caller = EVIL) must revert");
  });

  it("rt-ins-votes-nested-rule: a contract inside an owner-signed transaction can't set an item's counting rule", () => {
    V = fresh();
    auth(OWNER);
    calledBy(EVIL);
    expect(() => { V!.set_rule(new votes.rule("next-feature", 1, KOIN)); })
      .toThrow("RT-INS nested owner: set_rule called by another contract must revert");
  });

  it("rt-ins-votes-window-second: one announcement allows ONE upload", () => {
    const v = fresh();
    auth(OWNER);
    v.announce_upgrade(upArgs());
    at(T0 + 25 * HOUR); // RUN 5 AB-116: uploads open 24 hours after the announcement
    uploadTx(OWNER);
    expect(v.authorize(upload()).value).toBe(true, "first upload (legit)");
    MockVM.commitTransaction();
    at(T0 + 27 * HOUR);
    uploadTx(OWNER);
    expect(v.authorize(upload()).value).toBe(false, "RT-INS window: the contract key alone re-uploads for the rest of the 24 h");
  });

  it("rt-ins-votes-window-payer: the owner must sign the upload itself (as payer), not only announce it", () => {
    const v = fresh();
    auth(OWNER);
    v.announce_upgrade(upArgs());
    at(T0 + 25 * HOUR);
    uploadTx(STRANGER);
    expect(v.authorize(upload()).value).toBe(false, "RT-INS payer: with only an announcement, the contract key alone picks the code and the flags");
  });
});
