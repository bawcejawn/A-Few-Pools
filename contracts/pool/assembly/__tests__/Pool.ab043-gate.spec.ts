// AB-043 (audit round 3): a REFUSED upload changes nothing (the window stays as announced); an APPROVED one uses the
// announcement up and says so in pool.upgrade_event (cancelled), which the owner's upgrade alert reads.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload, NEW_CODE } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, protocol } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const STRANGER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const T0: u64 = 1000 * 3600 * 1000;
// throwaway test key material, copied from Pool.rt-ins-upgradenow.spec.ts
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function tx(payer: Uint8Array, withKey: bool): void {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = payer; t.header = h;
  if (withKey) t.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(t));
}
const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
function announced(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.announce_upgrade(upArgs());
  MockVM.commitTransaction();
  MockVM.clearEvents();
  return p;
}

// AB-123 (RUN 5): owner-paid and signed by the contract key, but not the announced upload: refused, nothing changes
function keyTx(): protocol.transaction {
  const t = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header(); h.payer = OWNER; t.header = h;
  t.signatures.push(bytes(SIG_CONTRACT));
  return t;
}

describe("AB-043 upload gate", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, T0, 1));
  });

  it("a refused upload (wrong payer, or no contract key) leaves the window open and emits nothing", () => {
    const p = announced();
    tx(STRANGER, true);
    expect(p.authorize(upload()).value).toBe(false, "paid by a stranger");
    expect(p.get_upgrade().announced_at).toBe(T0, "the window is unchanged after a refusal");
    tx(OWNER, false);
    expect(p.authorize(upload()).value).toBe(false, "owner-paid but no contract key");
    expect(p.get_upgrade().announced_at).toBe(T0, "still unchanged");
    expect(MockVM.getEvents().length).toBe(0, "a refusal emits no event");
  });

  it("an approved upload closes the window and emits pool.upgrade_event (cancelled)", () => {
    const p = announced();
    tx(OWNER, true);
    expect(p.authorize(upload()).value).toBe(true);
    expect(p.get_upgrade().announced_at).toBe(0);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("pool.upgrade_event");
    expect(Protobuf.decode<pool.upgrade_event>(ev[0].data!, pool.upgrade_event.decode).cancelled).toBe(true);
  });

  it("AB-123: other code, a flag off, two uploads or no upload are all refused", () => {
    const p = announced();
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, [0, 97, 115, 109, 1, 0, 0, 0, 6, 6]));
    expect(p.authorize(upload()).value).toBe(false, "code other than the announced one");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, NEW_CODE, false, true, true));
    expect(p.authorize(upload()).value).toBe(false, "authorizes_call_contract off");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, NEW_CODE, true, false, true));
    expect(p.authorize(upload()).value).toBe(false, "authorizes_transaction_application off");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID, NEW_CODE, true, true, false));
    expect(p.authorize(upload()).value).toBe(false, "authorizes_upload_contract off");
    MockVM.setTransaction(withUpload(withUpload(keyTx(), CONTRACT_ID), CONTRACT_ID));
    expect(p.authorize(upload()).value).toBe(false, "two uploads of this pool in one transaction");
    MockVM.setTransaction(withUpload(keyTx(), OWNER));
    expect(p.authorize(upload()).value).toBe(false, "only an upload of another contract");
    expect(p.get_upgrade().announced_at).toBe(T0, "the window is unchanged after every refusal");
    MockVM.setTransaction(withUpload(keyTx(), CONTRACT_ID));
    expect(p.authorize(upload()).value).toBe(true, "the announced code with all three flags: allowed");
  });
});
