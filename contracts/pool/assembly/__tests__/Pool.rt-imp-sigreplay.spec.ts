// Red-team IMPERSONATOR: replay the contract key's signature into a different upload transaction.
// Attack: the upload gate (Pool.ts:504-515 -> _signedByContractKey, Pool.ts:223-237) recovers each signature over
// the CURRENT transaction id. An attacker who saw any transaction the contract key signed before (its signature is
// public on chain) copies that signature into their own upload transaction (different header, so a different id)
// during an open owner announcement, hoping the gate accepts "a signature by the contract key" without it being
// over THIS transaction. Also: a pool token (caller = a token the pool called) asking for the pool's authority on
// behalf of another contract, and the system-only authority types.
// Test vectors (TXID, SIG_CONTRACT for 1KfQ4ACh...) are the repo's own throwaway ones from pool-v2.spec.ts.
// Asserts the SAFE behaviour: fails if the attack works.
// Place at: contracts/pool/assembly/__tests__/audit-bot/Pool.rt-imp-sigreplay.spec.ts
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
const T0: u64 = 1000 * HOUR;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];

function bytes(a: u8[]): Uint8Array { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; }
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
// a transaction with the given id carrying the contract key's signature made over TXID
function txWithId(id: Uint8Array): void {
  const tx = new protocol.transaction(id);
  // Setup changed on purpose (repo adoption, AB-043): a legitimate upload is paid by the owner wallet, so the fixture
  // sets that payer; otherwise even the honest signature is refused.
  const h = new protocol.transaction_header(); h.payer = OWNER; tx.header = h;
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(withUpload(tx));
}
function otherId(): Uint8Array { const id = bytes(TXID); id[id.length - 1] = <u8>(id[id.length - 1] ^ 1); return id; }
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

describe("rt-imp contract-key signature replay and borrowed pool authority", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("rt-imp-sigreplay: a contract-key signature over another transaction id does not open the upload gate", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    // AB-043: one upload per announcement, so the replay is tried first (a refused upload leaves the window open),
    // then the honest transaction shows the fixture works.
    txWithId(otherId());
    expect(p.authorize(upload()).value).toBe(false, "the same signature copied into a transaction with another id must be refused");
    txWithId(bytes(TXID));
    expect(p.authorize(upload()).value).toBe(true, "fixture: the signature over THIS id is accepted inside the window");
  });

  it("rt-imp-sigreplay-empty-id: a signature with an empty transaction id is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade(upArgs());
    txWithId(new Uint8Array(0));
    expect(p.authorize(upload()).value).toBe(false, "no id: refused");
  });

  it("rt-imp-borrowed: a pool token cannot lend the pool's authority to another contract", () => {
    const p = new Pool();
    // KOIN asks for the pool's authority while VETH (a token the pool called) is KOIN's caller
    const viaToken = new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(KOIN, 0x27f576ca, VETH, new Uint8Array(0)));
    expect(p.authorize(viaToken).value).toBe(false, "KOIN.transfer(from = pool) started by a pool token must be refused");
    // the pool asking for its OWN authority (swap/add_liquidity with from = pool) when called directly
    const selfDirect = new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(CONTRACT_ID, 0x27f576ca, new Uint8Array(0), new Uint8Array(0)));
    expect(p.authorize(selfDirect).value).toBe(false, "from = pool on a direct call must be refused");
    const bogus = new authority.authorize_arguments(authority.authorization_type.transaction_application, new authority.call_data(KOIN, 0x27f576ca, CONTRACT_ID, new Uint8Array(0)));
    expect(p.authorize(bogus).value).toBe(false, "transaction_application is never granted, even with caller = pool in the call data");
  });
});
