// Red team 2026-12-22: a sponsor's payment is held only if all of it arrived, so the contract can always pay back every
// waiting request. The same the other way: exactly the payment may leave.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { HELD_BEFORE, balance, ok, refusal, transfers } from "./pay-calls";
import { Arrays, Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const SPONSOR = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8;
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
let B: Baskets | null = null;

function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1));
  B = new Baskets();
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, 3, E8));
  MockVM.commitTransaction();
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, SPONSOR, true)]);
  MockVM.clearCallContractArguments();
}
function ask(): u64 {
  const k = new baskets.basket("Alt"); k.entries.push(new baskets.entry(KOIN, 10000));
  return B!.request_sponsor(new baskets.request_sponsor_arguments(SPONSOR, k, 2, 2 * PRICE + E8)).value;
}
function refused(answers: system_calls.exit_arguments[], why: string): void {
  setup();
  MockVM.setCallContractResults(answers);
  expect(() => { ask(); }).toThrow(why);
  expect(MockVM.getErrorMessage()).toBe(why);
  MockVM.rollbackTransaction();
  expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(0, "no request is kept");
}
const SHORT = "the pay token did not deliver the full payment";

describe("Baskets: a sponsor's payment must arrive in full", () => {
  it("refused: 1 unit short, 2% short, nothing, less than before, or 1 unit too much", () => {
    refused([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + 2 * PRICE - 1), ok()], SHORT);
    refused([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + 2 * PRICE / 100 * 98), ok()], SHORT);
    refused([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE), ok()], SHORT);
    refused([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE - 1), ok()], SHORT);
    refused([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + 2 * PRICE + 1), ok()], SHORT);
    // what is already held never counts as this payment
    refused([balance(2 * PRICE), ok(), balance(2 * PRICE), ok()], SHORT);
  });
  it("refused: the token does not answer its balance", () => {
    refused([refusal(), ok(), balance(2 * PRICE), ok()], "could not read the pay token's balance");
    refused([balance(0), ok(), refusal(), ok()], "could not read the pay token's balance");
  });
  it("accepted when exactly the payment arrives; it reads its OWN balance of the pay token", () => {
    setup();
    MockVM.setCallContractResults([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + 2 * PRICE), ok()]);
    const id = ask();
    expect(B!.get_request(new baskets.id_arguments(id)).paid).toBe(2 * PRICE);
    const calls = MockVM.getCallContractArguments();
    expect(calls.length).toBe(4);
    for (let i = 0; i < 4; i++) expect(Arrays.equal(calls[i].contract_id, VUSDT)).toBe(true);
    for (let i = 0; i < 3; i += 2) {
      expect(calls[i].entry_point).toBe(0x5c721497);
      expect(Arrays.equal(Protobuf.decode<baskets.address>(calls[i].args, baskets.address.decode).value, CONTRACT_ID)).toBe(true);
    }
    expect(transfers().length).toBe(2);
  });
});

let ID: u64 = 0;
const OUT = "the pay token took more or less than the amount sent";
function sign(a: Uint8Array): void { MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, a, true)]); }
function step(which: i32): void {
  const id = new baskets.id_arguments(ID);
  if (which == 0) B!.approve_sponsor(id); else if (which == 1) B!.refuse_sponsor(id); else B!.withdraw_sponsor(id);
}
let WHICH: i32 = 0;
// one waiting request of 2 x PRICE, then a payout with these token answers
function held(which: i32, answers: system_calls.exit_arguments[]): void {
  setup();
  MockVM.setCallContractResults([balance(HELD_BEFORE), ok(), balance(HELD_BEFORE + 2 * PRICE), ok()]);
  ID = ask(); MockVM.commitTransaction();
  sign(which == 2 ? SPONSOR : OWNER);
  MockVM.clearCallContractArguments();
  MockVM.setCallContractResults(answers);
  WHICH = which;
}
function noPayout(answers: system_calls.exit_arguments[], why: string): void {
  for (let i = 0; i < 3; i++) {
    held(i, answers);
    expect(() => { step(WHICH); }).toThrow(why);
    expect(MockVM.getErrorMessage()).toBe(why);
    MockVM.rollbackTransaction();
    expect(B!.get_request(new baskets.id_arguments(ID)).status).toBe(0, "still waiting");
    expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(1, "still listed");
    expect(B!.get_sponsored(new baskets.page_arguments(0, 1)).total).toBe(0, "not shown");
  }
}

describe("Baskets: exactly the payment leaves (approve, refuse, withdraw)", () => {
  it("refused: any other amount leaves, or the balance grew", () => {
    const b = HELD_BEFORE + 4 * PRICE; // others' payments are held too
    noPayout([balance(b), ok(), balance(b - 2 * PRICE - 1)], OUT);
    noPayout([balance(b), ok(), balance(b - 2 * PRICE / 100 * 105)], OUT);
    noPayout([balance(b), ok(), balance(b - 2 * PRICE + 1)], OUT);
    noPayout([balance(b), ok(), balance(b)], OUT);
    noPayout([balance(b), ok(), balance(b + 2 * PRICE)], OUT);
  });
  it("refused: the token does not answer its balance", () => {
    noPayout([refusal(), ok(), balance(0)], "could not read the pay token's balance");
    noPayout([balance(2 * PRICE), ok(), refusal()], "could not read the pay token's balance");
  });
  it("paid when exactly the payment leaves, also the last one held; the same request works after a refused try", () => {
    for (let i = 0; i < 3; i++) {
      held(i, [balance(2 * PRICE), ok(), balance(0)]);
      step(i);
      const calls = MockVM.getCallContractArguments();
      expect(calls.length).toBe(3, "balance, transfer, balance");
      for (let j = 0; j < 3; j += 2) expect(Arrays.equal(Protobuf.decode<baskets.address>(calls[j].args, baskets.address.decode).value, CONTRACT_ID)).toBe(true);
      const t = Protobuf.decode<baskets.token_transfer_arguments>(calls[1].args, baskets.token_transfer_arguments.decode);
      expect(Arrays.equal(t.from, CONTRACT_ID)).toBe(true);
      expect(Arrays.equal(t.to, i == 0 ? FEE_TO : SPONSOR)).toBe(true);
      expect(t.value).toBe(2 * PRICE);
    }
    held(2, [balance(4 * PRICE), ok(), balance(2 * PRICE - 1)]);
    expect(() => { step(2); }).toThrow(OUT);
    MockVM.rollbackTransaction();
    MockVM.setCallContractResults([balance(4 * PRICE), ok(), balance(2 * PRICE)]);
    step(2);
    expect(B!.get_request(new baskets.id_arguments(ID)).status).toBe(3);
  });
});
