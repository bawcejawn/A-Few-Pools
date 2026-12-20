// AB-005 (audit round 2), adopted red-team INSIDER spec, rewritten to record the owner's decision (3 Dec 2026):
// the 48-hour upgrade delay stays OFF. With it off, owner + contract key together can announce and upload at once,
// so the safeguard is the upgrade alert (the bot emails the owner when get_upgrade / pool.upgrade_event shows an
// announcement), not a waiting time. If the owner ever switches the delay on (one way, for good), the same upload must
// be refused. Helpers and the throwaway test key/signature copied unchanged from pool-v2-fees.spec.ts.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
// AB-043: an upload transaction is paid by the owner wallet unless a test says otherwise
function paidByOwner(tx: protocol.transaction): protocol.transaction { const h = new protocol.transaction_header(); h.payer = OWNER; tx.header = h; return tx; }
function signedBy(sig: u8[]): void {
  const tx = paidByOwner(new protocol.transaction(bytes(TXID)));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(tx));
}
function upload(): authority.authorize_arguments {
  return new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
}
function fresh(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  return p;
}

describe("rt-ins upgrade gate (owner decision: delay off, alert on)", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("rt-ins-upgradenow-a: delay off (the owner's choice): an upload right after the announcement is allowed", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    expect(p.get_upgrade().announced_at).toBe(T0, "the announcement is on chain for the alert to see");
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(true, "with the delay off the upload may follow the announcement at once");
    expect(p.get_upgrade().announced_at).toBe(0, "AB-043: the upload used the announcement up");
  });

  it("rt-ins-upgradenow-b: delay off: without an announcement the contract key alone still can't upload", () => {
    const p = fresh();
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false);
  });

  it("rt-ins-upgradenow-c: once the delay is switched on, an upload in the same block, or a minute later, is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.enable_upgrade_delay();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    signedBy(SIG_CONTRACT);
    expect(p.authorize(upload()).value).toBe(false, "same block");
    at(T0 + 60 * 1000);
    expect(p.authorize(upload()).value).toBe(false, "one minute later");
    at(T0 + 48 * HOUR);
    expect(p.authorize(upload()).value).toBe(true, "after 48 hours");
  });
});
