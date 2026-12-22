// AB-090 (audit 2026-12-11, AFP-C-02): request_sponsor and withdraw_sponsor check the sponsor's signature AND a direct
// call: a contract running inside a transaction the sponsor signed can't make a paid request in the sponsor's name or
// withdraw the sponsor's waiting request (Share lock v2's AB-065 rule). Adapted from the audit's placed spec.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls } from "./pay-calls";
import { Base58, MockVM, Protobuf, System, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const SPONSOR = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const EVIL = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let B: Baskets | null = null;
let reqId: u64 = 0;

function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function basket(): baskets.basket { const k = new baskets.basket("Evil pick"); k.entries.push(new baskets.entry(KOIN, 10000)); return k; }
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  B = new Baskets();
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 10 * E8, 3, E8));
  MockVM.commitTransaction();
}

describe("baskets v3 AB-090 sponsor actions need a direct call", () => {
  it("a contract inside the sponsor's transaction can not spend the sponsor's tokens on a request", () => {
    setup();
    sign(SPONSOR); payCalls(40 * E8);
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 4, 41 * E8)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
  });
  it("a contract inside the sponsor's transaction can not withdraw the sponsor's waiting request", () => {
    setup();
    sign(SPONSOR); payCalls(10 * E8);
    reqId = B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 11 * E8)).value;
    MockVM.commitTransaction();
    sign(SPONSOR); okCalls(1);
    MockVM.setCaller(new chain.caller_data(EVIL, chain.privilege.user_mode));
    expect(() => { B!.withdraw_sponsor(new baskets.id_arguments(reqId)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("call this directly from your wallet, not through another contract");
    MockVM.rollbackTransaction();
  });
  it("called directly, or by the sponsor's own smart wallet, both still work", () => {
    setup();
    sign(SPONSOR); payCalls(10 * E8);
    reqId = B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 11 * E8)).value;
    MockVM.commitTransaction();
    sign(SPONSOR); okCalls(1);
    MockVM.setCaller(new chain.caller_data(SPONSOR, chain.privilege.user_mode));
    B!.withdraw_sponsor(new baskets.id_arguments(reqId));
    MockVM.commitTransaction();
    expect(reqId > 0).toBe(true);
  });
});


describe("baskets v3 AB-094 + RUN 5 AB-144: the busy flag holds the transaction id", () => {
  it("a call is refused while a call of the same transaction is inside; a flag left by another transaction never blocks", () => {
    setup();
    B!.busy.put(new baskets.busy_state(bytes(TXID)));
    sign(SPONSOR); payCalls(10 * E8);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 11 * E8)); }).toThrow();
    expect(MockVM.getErrorMessage()).toBe("reentrancy");
    MockVM.rollbackTransaction();
    const other = bytes(TXID); other[33] = other[33] ^ 1; // left by another transaction, even in this same block
    new Baskets().busy.put(new baskets.busy_state(other));
    MockVM.commitTransaction();
    sign(SPONSOR); payCalls(10 * E8);
    const b = new Baskets();
    b.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 11 * E8));
    const left = b.busy.get()!.txid;
    expect(left ? left!.length : 0).toBe(0, "released after the call");
  });
  it("a v2 block-time flag left in space 4 is never read", () => {
    setup();
    const k = new Uint8Array(0);
    System.putBytes(new chain.object_space(false, System.getContractId(), 4), k, Protobuf.encode(new baskets.uint64(1700000000000), baskets.uint64.encode));
    MockVM.commitTransaction();
    sign(SPONSOR); payCalls(10 * E8);
    new Baskets().request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, basket(), 1, 11 * E8));
  });
});
