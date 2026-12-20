// Verification of AB-043 (independent reviewer). Pool.authorize (Pool.ts:650-656) approves contract_upload whenever an
// announcement is in its window and the contract key signed; nothing in authorize clears announced_at, so a second (and
// third) upload in the same window is approved by the contract key ALONE. With the delay ON the window is 7 days.
// Asserts the SAFE behaviour (one upload per announcement): FAILS while the gap exists.
// (from the audit of b8b3564, where it failed; kept as a regression test since the AB-043 fix)
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
// throwaway test key material, copied from Pool.rt-ins-upgradenow.spec.ts
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
// (repo note: since the AB-043 fix a legitimate upload is paid by the owner wallet, so the fixture sets that payer;
// the second upload is refused even when the owner pays: the announcement is used up)
function ownerPaidUpload(): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = OWNER; tx.header = h;
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(tx));
}
const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);

describe("AB-043 verify: one announcement, many uploads", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("v-ab043-a: delay off: after the legitimate upload, a second upload 20 hours later is refused", () => {
    const p = new Pool();
    auth(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    auth(OWNER);
    p.announce_upgrade(upArgs());
    ownerPaidUpload();
    expect(p.authorize(upload()).value).toBe(true, "fixture: the legitimate upload is approved");
    MockVM.commitTransaction();
    at(T0 + 20 * HOUR); // the owner has not pressed Cancel yet
    ownerPaidUpload();
    expect(p.authorize(upload()).value).toBe(false, "a second upload by the contract key alone must need a new announcement");
    expect(p.get_upgrade().announced_at).toBe(0, "the first upload used the announcement up");
  });

  it("v-ab043-b: delay on: window is 7 days; a second upload 6 days after the first is refused", () => {
    const p = new Pool();
    auth(CONTRACT_ID);
    p.initialize(new pool.initialize_arguments(OWNER));
    auth(OWNER);
    p.enable_upgrade_delay();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    at(T0 + 49 * HOUR);
    ownerPaidUpload();
    expect(p.authorize(upload()).value).toBe(true, "fixture: first upload inside the delayed window");
    MockVM.commitTransaction();
    at(T0 + 49 * HOUR + 6 * 24 * HOUR);
    ownerPaidUpload();
    expect(p.authorize(upload()).value).toBe(false, "a second upload days later by the contract key alone must be refused");
  });
});
