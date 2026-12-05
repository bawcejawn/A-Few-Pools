// Red-team INSIDER (fix-check, commit b8b3564). Place at contracts/pool/assembly/__tests__/audit-bot/Pool.rt-ins-window.spec.ts
// Run: cd contracts/pool && npx asp --config as-pect.config.js --as-config asconfig.test.json --no-logo assembly/__tests__/audit-bot/Pool.rt-ins-window.spec.ts
// (the package "test" glob is not recursive, so give the path explicitly)
//
// Abuse 1 (window stays open): the owner announces, the contract key uploads (authorize says yes). Nothing in
// authorize() consumes the announcement (Pool.ts:650-655), so for the rest of the 24 h the contract key ALONE can
// upload again: any code, with any permission flags (the flags come from the upload operation, not from the gate).
// Closing it is a manual "Cancel upgrade" the runbook asks for afterwards (deploy.js:451).
// Abuse 2 (owner's key not on the upload): the gate only checks "an announcement exists" + "the contract key signed"
// (Pool.ts:651-655). The owner paying for the upload is a tooling convention (deploy.js:96), not a contract rule, so
// a stolen contract key can use ANY payer inside an open window. Requiring header.payer == owner would put the
// owner's own signature on the exact upload (code + flags) it pays for.
// Asserts the SAFE behaviour: FAILS on b8b3564 where the abuse works. Helpers, throwaway test key and signature copied
// unchanged from Pool.rt-ins-upgradenow.spec.ts / pool-v2-fees.spec.ts.
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const STRANGER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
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
// an upload transaction signed by the contract key, paid by `payer`
function uploadTx(payer: Uint8Array): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header();
  h.payer = payer;
  tx.header = h;
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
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
  MockVM.commitTransaction();
  return p;
}

describe("rt-ins upgrade window (delay off by owner decision)", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("rt-ins-window-legit: the owner-paid upload right after the announcement still works (owner's decision)", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade();
    uploadTx(OWNER);
    expect(p.authorize(upload()).value).toBe(true, "legit use: announcement + contract key + owner pays");
  });

  it("rt-ins-window-second: after one upload, a SECOND upload in the same window without a new announcement is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade();
    uploadTx(OWNER);
    expect(p.authorize(upload()).value).toBe(true, "first upload (legit)");
    MockVM.commitTransaction();
    at(T0 + 2 * HOUR); // two hours later, the owner never pressed Cancel upgrade
    uploadTx(OWNER);
    expect(p.authorize(upload()).value).toBe(false, "RT-INS window: one announcement must allow ONE upload; the contract key alone re-uploads for the rest of 24 h");
  });

  it("rt-ins-window-closed: after an upload the announcement is used up (get_upgrade shows none open)", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade();
    uploadTx(OWNER);
    expect(p.authorize(upload()).value).toBe(true, "first upload (legit)");
    expect(p.get_upgrade().announced_at).toBe(0, "RT-INS window: the window should close by itself once the upload is authorized, not depend on a manual Cancel upgrade");
  });

  it("rt-ins-window-payer: inside an open window, an upload signed by the contract key but NOT paid (signed) by the owner is refused", () => {
    const p = fresh();
    auth(OWNER);
    p.announce_upgrade();
    uploadTx(STRANGER); // the thief of the contract key pays with its own wallet
    expect(p.authorize(upload()).value).toBe(false, "RT-INS payer: the owner's signature (as payer) should be on the exact upload, so a stolen contract key can't choose code and flags alone");
  });
});
