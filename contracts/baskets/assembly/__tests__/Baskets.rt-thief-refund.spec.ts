// RED-TEAM (THIEF), fix-check run 2026-12-05, Baskets contract (live 175Wqv9S...): who can take sponsor money.
//
// Attacks in plain words:
//   1. Another sponsor (or a stranger) withdraws MY waiting request and so gets my payment refunded... to me, or
//      tries to make the refund go to itself (refund always goes to r.sponsor, Baskets.ts:513; withdraw needs the
//      sponsor's authority, Baskets.ts:502).
//   2. Withdraw twice; withdraw after approval (money already paid to fee_to); approve after a withdrawal
//      (money already refunded): the contract would pay twice from other sponsors' waiting money.
//   3. Conservation over a sequence: the contract's real pay-token balance (from its transfer calls) always equals
//      the sum of `paid` over WAITING requests; fee_to gets exactly approved payments + request fees.
// Asserts the SAFE behaviour: every test fails if the attack works.
// Helpers (addresses, throwaway test contract-key signature, okCalls, auth, signedBy) copied unchanged from the
// repo's own contracts/baskets/assembly/__tests__/baskets.spec.ts.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls, transfers } from "./pay-calls";
import { Arrays, Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const OTHER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const RFEE: u64 = E8 / 2; // request fee
const HOUR: u64 = 3600 * 1000;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
  MockVM.clearCallContractArguments();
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
function mix(name: string): baskets.basket {
  const k = new baskets.basket(name);
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  return k;
}

// real pay-token movements (module globals: no closures)
let HELD: i64 = 0;      // the contract's own vUSDT
let TO_FEE: i64 = 0;    // vUSDT received by fee_to
let TO_USER: i64 = 0;   // vUSDT paid back to USER
let TO_OTHER: i64 = 0;  // vUSDT paid back to OTHER
function book(): void {
  const l = transfers();
  for (let i = 0; i < l.length; i++) {
    if (!Arrays.equal(l[i].contract_id, VUSDT)) continue;
    const t = Protobuf.decode<baskets.token_transfer_arguments>(l[i].args, baskets.token_transfer_arguments.decode);
    if (Arrays.equal(t.to!, CONTRACT_ID)) HELD += t.value as i64;
    if (Arrays.equal(t.from!, CONTRACT_ID)) {
      HELD -= t.value as i64;
      if (Arrays.equal(t.to!, USER)) TO_USER += t.value as i64;
      if (Arrays.equal(t.to!, OTHER)) TO_OTHER += t.value as i64;
    }
    if (Arrays.equal(t.to!, FEE_TO)) TO_FEE += t.value as i64;
  }
  MockVM.clearCallContractArguments();
}

let ID_USER: u64 = 0;
let ID_OTHER: u64 = 0;
function fresh(): Baskets {
  HELD = 0; TO_FEE = 0; TO_USER = 0; TO_OTHER = 0;
  const b = new Baskets();
  signedBy(SIG_CONTRACT);
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, 3, RFEE));
  auth(USER);
  payCalls(2 * PRICE);
  ID_USER = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("Mine"), 2, 2 * PRICE + RFEE)).value;
  book();
  auth(OTHER);
  payCalls(4 * PRICE);
  ID_OTHER = b.request_sponsor(new baskets.request_sponsor_arguments(OTHER, mix("Theirs"), 4, 4 * PRICE + RFEE)).value;
  book();
  MockVM.commitTransaction(); // mock-vm rolls back to the last commit when a later call reverts
  return b;
}
function waitingPaid(b: Baskets): i64 {
  let s: i64 = 0;
  const w = b.get_waiting(new baskets.page_arguments(0, 0));
  for (let i = 0; i < w.requests.length; i++) s += w.requests[i].paid as i64;
  return s;
}

describe("rt-thief Baskets sponsor money", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("rt-thief-baskets-a: another sponsor can't withdraw my waiting request", () => {
    fresh();
    expect(() => {
      const b2 = new Baskets(); auth(OTHER); okCalls(1);
      b2.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-a: OTHER withdrew USER's request");
  });

  it("rt-thief-baskets-b: the owner can't use withdraw_sponsor on a sponsor's request", () => {
    fresh();
    expect(() => {
      const b2 = new Baskets(); auth(OWNER); okCalls(1);
      b2.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-b: owner withdrew USER's request");
  });

  it("rt-thief-baskets-c: a withdrawal refunds the sponsor only, once", () => {
    const b = fresh();
    auth(USER);
    okCalls(1);
    b.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    book();
    expect(TO_USER).toBe((2 * PRICE) as i64, "rt-thief-baskets-c: refund != weekly payment");
    expect(TO_OTHER).toBe(0, "rt-thief-baskets-c: someone else was paid");
    expect(HELD).toBe(waitingPaid(b), "rt-thief-baskets-c: held != sum of waiting payments");
    MockVM.commitTransaction();
    expect(() => {
      const b2 = new Baskets(); auth(USER); okCalls(1);
      b2.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-c: refunded twice");
  });

  it("rt-thief-baskets-d: a withdrawn request can't be approved (its money was already refunded)", () => {
    const b = fresh();
    auth(USER);
    okCalls(1);
    b.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    MockVM.commitTransaction();
    expect(() => {
      const b2 = new Baskets(); auth(OWNER); okCalls(1);
      b2.approve_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-d: approved after refund (paid fee_to from OTHER's money)");
  });

  it("rt-thief-baskets-e: an approved request can't be withdrawn (its money already went to fee_to)", () => {
    const b = fresh();
    auth(OWNER);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ID_USER));
    MockVM.commitTransaction();
    expect(() => {
      const b2 = new Baskets(); auth(USER); okCalls(1);
      b2.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-e: refunded after payout");
  });

  it("rt-thief-baskets-f: an approved request can't be refused (no refund after payout)", () => {
    const b = fresh();
    auth(OWNER);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ID_USER));
    MockVM.commitTransaction();
    expect(() => {
      const b2 = new Baskets(); auth(OWNER); okCalls(1);
      b2.refuse_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-f: refunded after payout");
  });

  it("rt-thief-baskets-g: approve twice is refused (no double payout)", () => {
    const b = fresh();
    auth(OWNER);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ID_USER));
    MockVM.commitTransaction();
    expect(() => {
      const b2 = new Baskets(); auth(OWNER); okCalls(1);
      b2.approve_sponsor(new baskets.id_arguments(ID_USER));
    }).toThrow("rt-thief-baskets-g: approved twice");
  });

  it("rt-thief-baskets-h: over a full sequence nothing is stranded or paid twice", () => {
    const b = fresh();
    expect(HELD).toBe(((2 + 4) * PRICE) as i64, "rt-thief-baskets-h: held after two requests");
    expect(TO_FEE).toBe((2 * RFEE) as i64, "rt-thief-baskets-h: request fees");
    auth(USER);
    payCalls(PRICE);
    const third = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("Third"), 1, PRICE + RFEE)).value;
    book();
    auth(OWNER);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ID_OTHER));
    book();
    auth(OWNER);
    okCalls(1);
    b.refuse_sponsor(new baskets.id_arguments(third));
    book();
    expect(HELD).toBe(waitingPaid(b), "rt-thief-baskets-h: held != waiting payments (mid)");
    auth(USER);
    okCalls(1);
    b.withdraw_sponsor(new baskets.id_arguments(ID_USER));
    book();
    expect(HELD).toBe(0, "rt-thief-baskets-h: money stranded in the contract");
    expect(TO_FEE).toBe((3 * RFEE + 4 * PRICE) as i64, "rt-thief-baskets-h: fee_to got != approved + request fees");
    expect(TO_USER).toBe((2 * PRICE + PRICE) as i64, "rt-thief-baskets-h: USER refunds");
    expect(TO_OTHER).toBe(0, "rt-thief-baskets-h: OTHER (approved) refunded");
  });
});
