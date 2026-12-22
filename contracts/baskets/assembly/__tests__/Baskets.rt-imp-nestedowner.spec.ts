// Audit Bot red-team IMPERSONATOR (fix check, A-Few-Pools b8b3564). KX-33 / AB-021 not carried over to Baskets.
// Attack: the Baskets owner is the same plain wallet as the pool owner (js/pools.js doSendBaskets: W.address === OWNER).
// A plain wallet's signature authorizes EVERY contract that asks for its authority inside a transaction it signed.
// The pool fixed this (AB-021: _requireDirect, Pool.ts:301-311), but Baskets._requireOwner (Baskets.ts:175-179) only
// asks checkAuthority. So any contract code running in an owner-signed transaction (e.g. the "Other token..." approve in
// the owner panel's create-pool + first deposit, js/pools.js:930-931, or any token the owner swaps) can call:
//   set_settings(fee_to = ATTACKER) + approve_sponsor(id)  -> every waiting sponsor payment goes to the attacker
//   propose_owner(ATTACKER)                                 -> attacker accepts with its own key: full owner takeover
//   announce_upgrade()                                      -> first of the two upgrade keys, silently
// MockVM: owner "signed" = setAuthorities([OWNER]); the nested call = setCaller(EVIL).
// Asserts the SAFE behaviour: FAILS while the attack works, PASSES once owner actions require a direct call
// (System.getCaller().caller.length == 0), as in the pool. The control test shows the site's top-level calls still work.
// Place at: contracts/baskets/assembly/__tests__/audit-bot/Baskets.rt-imp-nestedowner.spec.ts
// Helpers copied unchanged from contracts/baskets/assembly/__tests__/baskets.spec.ts (throwaway test key + signature).
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls } from "./pay-calls";
import { upArgs } from "./upgrade-helpers";
import { Base58, MockVM, Arrays, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");    // attacker's token / contract
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const HOUR: u64 = 3600 * 1000;
const SLOTS: u32 = 3;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
let B: Baskets | null = null; // closures in AssemblyScript can't capture locals
let ID: u64 = 0;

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
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function mix(name: string): baskets.basket {
  const k = new baskets.basket(name);
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  return k;
}
// initialized Baskets with one waiting sponsor request (its payment sits in the contract)
function fresh(): Baskets {
  direct();
  const b = new Baskets();
  signedBy(SIG_CONTRACT);
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, SLOTS, 0));
  MockVM.commitTransaction();
  auth(USER);
  payCalls(PRICE, false);
  ID = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("Alt"), 1, PRICE)).value;
  MockVM.commitTransaction();
  return b;
}

describe("rt-imp baskets nested owner: a contract inside an owner-signed transaction", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    direct();
    at(1000 * HOUR);
  });

  it("rt-imp-baskets-nested-settings: EVIL cannot point fee_to at the attacker with the owner's signature", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(ATTACKER, PRICE, SLOTS, 0)); })
      .toThrow("RT-IMP Baskets: set_settings called by another contract in an owner-signed tx must revert (redirects every approved payment)");
  });

  it("rt-imp-baskets-nested-approve: EVIL cannot approve a waiting request (moves the sponsor's payment)", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); })
      .toThrow("RT-IMP Baskets: approve_sponsor called by another contract must revert");
  });

  it("rt-imp-baskets-nested-propose: EVIL cannot propose the attacker as the next owner", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { B!.propose_owner(new baskets.address(ATTACKER)); })
      .toThrow("RT-IMP Baskets: propose_owner called by another contract must revert (attacker then accepts = takeover)");
  });

  it("rt-imp-baskets-nested-announce: EVIL cannot open the upgrade window", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { B!.announce_upgrade(upArgs()); })
      .toThrow("RT-IMP Baskets: announce_upgrade called by another contract must revert (first upgrade key)");
  });

  it("rt-imp-baskets-nested-refuse: EVIL cannot refuse a waiting request", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    okCalls(1);
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); })
      .toThrow("RT-IMP Baskets: refuse_sponsor called by another contract must revert");
  });

  // Handover gap (Baskets.ts:311-319 vs Pool.ts:431-434 and Votes.ts:314): the old owner's announcement survives
  // accept_owner, so the old owner + contract key can still replace the code for up to 24 h after handing over.
  it("rt-imp-baskets-handover-upgrade: accept_owner cancels the old owner's announced upgrade", () => {
    const b = fresh();
    direct();
    auth(OWNER);
    b.announce_upgrade(upArgs());
    b.propose_owner(new baskets.address(USER));
    MockVM.commitTransaction();
    auth(USER);
    b.accept_owner();
    MockVM.commitTransaction();
    expect(Arrays.equal(b.get_settings().owner, USER)).toBe(true, "fixture: USER is the owner now");
    signedBy(SIG_CONTRACT);
    const up = new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
    expect(b.authorize(up).value).toBe(false, "RT-IMP Baskets: after the handover the OLD owner's announcement must not open the upload gate");
  });

  it("rt-imp-baskets-nested-control: the owner calling directly still works (the site sends top-level operations)", () => {
    const b = fresh();
    direct();
    auth(OWNER);
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, 20 * E8, SLOTS, 0));
    MockVM.commitTransaction();
    expect(b.get_settings().price_per_week).toBe(20 * E8, "direct owner call still changes the settings");
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ID));
    MockVM.commitTransaction();
    expect(b.get_request(new baskets.id_arguments(ID)).status).toBe(1, "direct owner approve still works");
    expect(Arrays.equal(b.get_settings().fee_to, FEE_TO)).toBe(true);
  });
});
