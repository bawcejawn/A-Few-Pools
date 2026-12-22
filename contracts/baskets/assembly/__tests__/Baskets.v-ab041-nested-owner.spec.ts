// Verification of AB-041 (independent reviewer). Baskets owner functions only ask System.checkAuthority(owner); they never
// check that Baskets was called directly (Pool has _requireDirect, Pool.ts:301-311; Baskets.ts:175-179 has nothing).
// A contract running inside an owner-signed transaction (caller = EVIL, owner has no authorize override, modelled by
// setAuthorities([OWNER])) redirects fee_to and approves a waiting sponsor request, taking its escrowed payment.
// Asserts the SAFE behaviour: each `it` FAILS while the attack works.
// Place at: contracts/baskets/assembly/__tests__/audit-bot/Baskets.v-ab041-nested-owner.spec.ts
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls } from "./pay-calls";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const HOUR: u64 = 3600 * 1000;
// throwaway test key material, copied from contracts/baskets/assembly/__tests__/baskets.spec.ts
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let B: Baskets | null = null;
let ID: u64 = 0;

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
function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
function calledBy(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }
function fresh(): Baskets {
  direct();
  const b = new Baskets();
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, 3, 0));
  MockVM.commitTransaction();
  return b;
}
function request(b: Baskets): u64 {
  direct();
  auth(USER);
  payCalls(PRICE * 4, false);
  const k = new baskets.basket("Alt");
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  const id = b.request_sponsor(new baskets.request_sponsor_arguments(USER, k, 4, PRICE * 4)).value;
  MockVM.commitTransaction();
  return id;
}

describe("AB-041 verify: Baskets owner functions from a nested contract", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("v-ab041-a: EVIL (called inside an owner-signed tx) cannot set fee_to = ATTACKER", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(ATTACKER, PRICE, 3, 0)); })
      .toThrow("set_settings from another contract must revert (Baskets.ts:281-290 has no direct-call guard)");
  });

  it("v-ab041-b: EVIL cannot approve a waiting sponsor request (the escrowed 40 vUSDT would go to fee_to)", () => {
    B = fresh();
    ID = request(B!);
    calledBy(EVIL);
    auth(OWNER);
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); })
      .toThrow("approve_sponsor from another contract must revert");
  });

  it("v-ab041-c: EVIL cannot propose ATTACKER as the next owner", () => {
    B = fresh();
    calledBy(EVIL);
    auth(OWNER);
    expect(() => { B!.propose_owner(new baskets.address(ATTACKER)); })
      .toThrow("propose_owner from another contract must revert");
  });

  it("v-ab041-d: combined: fee_to redirected then approve pays ATTACKER (shows the full impact if a-b fail)", () => {
    B = fresh();
    ID = request(B!);
    calledBy(EVIL);
    auth(OWNER);
    // (changed with the AB-041 fix: as-pect counts an abort inside it() as a failure, so "reverts = safe" is asserted
    // with toThrow, one step at a time; the attack steps are unchanged)
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(ATTACKER, PRICE, 3, 0)); })
      .toThrow("step 1 (fee_to = ATTACKER) from a nested contract must revert");
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); })
      .toThrow("step 2 (approve, which would pay fee_to) from a nested contract must revert");
    expect(Base58.encode(B!.get_settings().fee_to!)).toBe(Base58.encode(FEE_TO), "fee_to unchanged");
  });

  it("v-ab041-control: the owner calling directly still works", () => {
    B = fresh();
    direct();
    auth(OWNER);
    B!.set_settings(new baskets.set_settings_arguments(FEE_TO, 20 * E8, 3, 0));
    expect(B!.get_settings().price_per_week).toBe(20 * E8);
  });
});
