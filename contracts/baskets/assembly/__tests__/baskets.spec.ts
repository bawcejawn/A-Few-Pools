// Baskets contract: Baskets saved per wallet, and owner-approved sponsored Baskets paid in vUSDT.
// The test contract key and signatures below are throwaway, test only (same as the pool contract's tests).
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { upArgs, withUpload } from "./upgrade-helpers";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const PRICE: u64 = 10 * E8; // $10 a week
const HOUR: u64 = 3600 * 1000;
const WEEK: u64 = 7 * 24 * HOUR;
const SLOTS: u32 = 3; // max_active in most tests (the real setting starts at 50)
let B: Baskets | null = null; // closures in AssemblyScript can't capture locals
let ID: u64 = 0;
let BIG: baskets.basket | null = null;
const P0 = new baskets.page_arguments(0, 0);
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];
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
function paidBy(sig: u8[], payer: Uint8Array): void {
  const tx = new protocol.transaction(bytes(TXID));
  const h = new protocol.transaction_header();
  h.payer = payer;
  tx.header = h;
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(withUpload(tx)); // RUN 5 AB-123: the announced code, all three flags on
}
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function lastTransfer(): baskets.token_transfer_arguments {
  const calls = MockVM.getCallContractArguments();
  return Protobuf.decode<baskets.token_transfer_arguments>(calls[calls.length - 1].args, baskets.token_transfer_arguments.decode);
}
function lastTransferTo(): Uint8Array { return MockVM.getCallContractArguments()[MockVM.getCallContractArguments().length - 1].contract_id; }
function entry(t: Uint8Array, bps: u32): baskets.entry { return new baskets.entry(t, bps); }
function mix(name: string, a: Uint8Array, pa: u32, b: Uint8Array, pb: u32): baskets.basket {
  const k = new baskets.basket(name);
  k.entries.push(entry(a, pa));
  if (pb > 0) k.entries.push(entry(b, pb));
  return k;
}
function fresh(): Baskets {
  const b = new Baskets();
  signedBy(SIG_CONTRACT);
  b.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, SLOTS, 0));
  MockVM.commitTransaction();
  return b;
}
function request(b: Baskets, weeks: u32): u64 {
  auth(USER);
  okCalls(1);
  MockVM.clearCallContractArguments();
  const id = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("Alt", KOIN, 6000, VETH, 4000), weeks, PRICE * u64(weeks))).value;
  MockVM.commitTransaction(); // mock-vm rolls back to the last commit when a later call reverts
  return id;
}

describe("baskets", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(1000 * HOUR);
  });

  it("initialize: once, only in a transaction signed by the contract key (works with the overrides on), sane values", () => {
    const b = fresh();
    const s = b.get_settings();
    expect(s.price_per_week).toBe(PRICE);
    B = b;
    expect(() => { B!.initialize(new baskets.initialize_arguments(USER, VUSDT, USER, PRICE, SLOTS, 0)); }).toThrow("only once");
    MockVM.reset(); MockVM.setContractId(CONTRACT_ID); at(1000 * HOUR);
    B = new Baskets();
    signedBy(SIG_OTHER);
    auth(CONTRACT_ID); // even a passing authority check is not enough: it must be the contract key's signature
    expect(() => { B!.initialize(new baskets.initialize_arguments(USER, VUSDT, USER, PRICE, SLOTS, 0)); }).toThrow("signed by another key");
    signedBy(SIG_CONTRACT);
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 0, SLOTS, 0)); }).toThrow("price 0");
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, 0, 0)); }).toThrow("max_active 0");
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, PRICE, SLOTS, 100000 * E8 + 1)); }).toThrow("fee above the typo guard");
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 100000 * E8 + 1, SLOTS, 0)); }).toThrow("price above the typo guard");
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, CONTRACT_ID, PRICE, SLOTS, 0)); }).toThrow("fee_to = the contract would trap approved payments");
    expect(() => { B!.initialize(new baskets.initialize_arguments(OWNER, new Uint8Array(3), FEE_TO, PRICE, SLOTS, 0)); }).toThrow("bad pay token");
    signedBy(SIG_CONTRACT);
    B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 100000 * E8, SLOTS, 0));
    expect(B!.get_settings().price_per_week).toBe(100000 * E8, "the guard's own value is allowed");
  });

  it("saved Baskets: only the wallet itself can save or delete; up to 10 slots", () => {
    const b = fresh();
    auth(USER);
    b.save_basket(new baskets.save_basket_arguments(USER, 0, mix("Mine", KOIN, 5000, VETH, 5000)));
    MockVM.commitTransaction();
    b.save_basket(new baskets.save_basket_arguments(USER, 9, mix("Mine 2", KOIN, 10000, VETH, 0)));
    MockVM.commitTransaction();
    let got = b.get_baskets(new baskets.address(USER));
    expect(got.baskets.length).toBe(2);
    expect(got.baskets[0].basket!.name!).toBe("Mine");
    expect(got.baskets[1].slot).toBe(9);
    B = b;
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 10, mix("X", KOIN, 10000, VETH, 0))); }).toThrow("slot 10 refused");
    auth(OWNER);
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 1, mix("X", KOIN, 10000, VETH, 0))); }).toThrow("another wallet can't save for USER");
    expect(() => { B!.delete_basket(new baskets.slot_arguments(USER, 0)); }).toThrow("another wallet can't delete USER's Basket");
    auth(USER);
    b.delete_basket(new baskets.slot_arguments(USER, 0));
    MockVM.commitTransaction();
    got = b.get_baskets(new baskets.address(USER));
    expect(got.baskets.length).toBe(1);
    expect(b.get_baskets(new baskets.address(OWNER)).baskets.length).toBe(0, "another wallet's list is separate");
  });

  it("a Basket must be well-formed: name, 1-10 different tokens, shares adding up to 10000", () => {
    const b = fresh();
    B = b;
    auth(USER);
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("", KOIN, 5000, VETH, 5000))); }).toThrow("no name");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("12345678901234567890123456789012345678901", KOIN, 5000, VETH, 5000))); }).toThrow("41-byte name");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("A", KOIN, 5000, VETH, 4999))); }).toThrow("99.99%");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("A", KOIN, 5000, KOIN, 5000))); }).toThrow("same token twice");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("A", new Uint8Array(3), 5000, VETH, 5000))); }).toThrow("bad token id");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, mix("A", KOIN, 0, VETH, 10000))); }).toThrow("a 0% share");
    BIG = new baskets.basket("Big");
    for (let i = 0; i < 11; i++) { const t = new Uint8Array(25); t[0] = 0; t[1] = u8(i + 1); BIG!.entries.push(entry(t, i < 10 ? 909 : 910)); }
    B = b;
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, BIG!)); }).toThrow("11 tokens");
    expect(() => { B!.save_basket(new baskets.save_basket_arguments(USER, 0, new baskets.basket("Empty"))); }).toThrow("no tokens");
  });

  it("sponsor: pays price x weeks into the contract; approve sends it to fee_to and shows it for exactly those weeks", () => {
    const b = fresh();
    const id = request(b, 2);
    let t = lastTransfer();
    expect(Base58.encode(lastTransferTo())).toBe(Base58.encode(VUSDT), "paid in vUSDT");
    expect(Base58.encode(t.from!)).toBe(Base58.encode(USER));
    expect(Base58.encode(t.to!)).toBe(Base58.encode(CONTRACT_ID), "held by the contract until decided");
    expect(t.value).toBe(2 * PRICE);
    expect(b.get_waiting(P0).total).toBe(1);
    expect(b.get_sponsored(P0).total).toBe(0, "not shown before the owner approves");
    auth(OWNER);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(id));
    MockVM.commitTransaction();
    t = lastTransfer();
    expect(Base58.encode(t.from!)).toBe(Base58.encode(CONTRACT_ID));
    expect(Base58.encode(t.to!)).toBe(Base58.encode(FEE_TO));
    expect(t.value).toBe(2 * PRICE);
    expect(b.get_sponsored(P0).total).toBe(1);
    expect(b.get_waiting(P0).total).toBe(0);
    at(1000 * HOUR + 2 * WEEK - 1);
    expect(b.get_sponsored(P0).total).toBe(1, "still shown just before the end");
    at(1000 * HOUR + 2 * WEEK);
    expect(b.get_sponsored(P0).total).toBe(0, "gone when the paid time is over");
  });

  it("sponsor: refuse refunds everything; the sponsor can withdraw a waiting request; nothing twice", () => {
    const b = fresh();
    const id = request(b, 4);
    auth(OWNER);
    okCalls(1);
    b.refuse_sponsor(new baskets.id_arguments(id));
    MockVM.commitTransaction();
    let t = lastTransfer();
    expect(Base58.encode(t.to!)).toBe(Base58.encode(USER), "refund to the sponsor");
    expect(t.value).toBe(4 * PRICE);
    expect(b.get_request(new baskets.id_arguments(id)).status).toBe(2);
    B = b; ID = id;
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("a refused request can't be approved");
    okCalls(1);
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("no second refund");
    const id2 = request(b, 1);
    auth(USER);
    okCalls(1);
    b.withdraw_sponsor(new baskets.id_arguments(id2));
    MockVM.commitTransaction();
    t = lastTransfer();
    expect(Base58.encode(t.to!)).toBe(Base58.encode(USER));
    expect(t.value).toBe(PRICE);
    expect(b.get_request(new baskets.id_arguments(id2)).status).toBe(3);
  });

  it("sponsor: only the owner decides; only the sponsor withdraws", () => {
    const b = fresh();
    const id = request(b, 1);
    B = b; ID = id;
    auth(USER);
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("a sponsor can't approve itself");
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("only the owner refuses");
    auth(OWNER);
    expect(() => { B!.withdraw_sponsor(new baskets.id_arguments(ID)); }).toThrow("the owner can't withdraw the sponsor's money to them... or anyone");
    auth(USER);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(OWNER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE)); }).toThrow("can't make someone else pay");
  });

  it("sponsor: weeks 1, 2 or 4 only; the price can't be higher than the sponsor agreed to", () => {
    const b = fresh();
    B = b;
    auth(USER);
    okCalls(1);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 3, 3 * PRICE)); }).toThrow("3 weeks");
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE - 1)); }).toThrow("price above max_pay");
    auth(OWNER);
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, 20 * E8, SLOTS, 0));
    MockVM.commitTransaction();
    expect(b.get_settings().price_per_week).toBe(20 * E8);
    auth(USER);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE)); }).toThrow("raised price, old max_pay");
    auth(USER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(USER, 1, SLOTS, 0)); }).toThrow("only the owner sets the price");
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(FEE_TO, 0, SLOTS, 0)); }).toThrow("price 0");
  });

  it("at most 3 sponsored Baskets at a time; a place frees up when one runs out", () => {
    const b = fresh();
    const ids: u64[] = [];
    for (let i = 0; i < 4; i++) ids.push(request(b, 1));
    auth(OWNER);
    for (let i = 0; i < 3; i++) { okCalls(1); b.approve_sponsor(new baskets.id_arguments(ids[i])); MockVM.commitTransaction(); }
    B = b; ID = ids[3];
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("a 4th at the same time");
    expect(b.get_sponsored(P0).total).toBe(3);
    at(1000 * HOUR + WEEK);
    okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(ids[3]));
    MockVM.commitTransaction();
    expect(b.get_sponsored(P0).total).toBe(1, "the first three ran out, the fourth is shown");
  });

  it("max_active: the owner sets how many sponsored Baskets run at once (1 to 100); lowering it keeps running ones", () => {
    const b = fresh();
    B = b;
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 0, 0)); }).toThrow("max_active 0");
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 101, 0)); }).toThrow("max_active 101");
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 100, 0));
    MockVM.commitTransaction();
    expect(b.get_settings().max_active).toBe(100, "100 is allowed");
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 60, 0));
    MockVM.commitTransaction();
    const ids: u64[] = [];
    for (let i = 0; i < 61; i++) ids.push(request(b, 1));
    auth(OWNER);
    for (let i = 0; i < 60; i++) { okCalls(1); b.approve_sponsor(new baskets.id_arguments(ids[i])); MockVM.commitTransaction(); }
    expect(b.get_sponsored(P0).total).toBe(60, "60 running at once");
    ID = ids[60];
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("the 61st");
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, 2, 0));
    MockVM.commitTransaction();
    expect(b.get_sponsored(P0).total).toBe(60, "lowering the setting stops no running Basket");
    okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("still full under the lower setting");
  });

  it("request fee: paid to fee_to with the request, never refunded; max_pay covers price + fee", () => {
    const b = fresh();
    B = b;
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, SLOTS, 100000 * E8 + 1)); }).toThrow("fee above the typo guard");
    b.set_settings(new baskets.set_settings_arguments(FEE_TO, PRICE, SLOTS, E8));
    MockVM.commitTransaction();
    expect(b.get_settings().request_fee).toBe(E8);
    auth(USER); okCalls(2);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE)); }).toThrow("max_pay without the fee");
    auth(USER); okCalls(2);
    MockVM.clearCallContractArguments();
    const id = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE + E8)).value;
    MockVM.commitTransaction();
    const calls = MockVM.getCallContractArguments();
    expect(calls.length).toBe(2);
    const pay = Protobuf.decode<baskets.token_transfer_arguments>(calls[0].args, baskets.token_transfer_arguments.decode);
    expect(Base58.encode(pay.to!)).toBe(Base58.encode(CONTRACT_ID), "the weekly payment is held");
    expect(pay.value).toBe(PRICE);
    const fee = Protobuf.decode<baskets.token_transfer_arguments>(calls[1].args, baskets.token_transfer_arguments.decode);
    expect(Base58.encode(fee.from!)).toBe(Base58.encode(USER));
    expect(Base58.encode(fee.to!)).toBe(Base58.encode(FEE_TO), "the fee goes to fee_to at once");
    expect(fee.value).toBe(E8);
    expect(b.get_request(new baskets.id_arguments(id)).fee).toBe(E8);
    auth(OWNER); okCalls(1);
    MockVM.clearCallContractArguments();
    b.refuse_sponsor(new baskets.id_arguments(id));
    MockVM.commitTransaction();
    expect(MockVM.getCallContractArguments().length).toBe(1, "one transfer on refusal");
    expect(lastTransfer().value).toBe(PRICE, "only the weekly payment comes back");
    expect(Base58.encode(lastTransfer().to!)).toBe(Base58.encode(USER));
    // a failed fee transfer undoes the whole request
    auth(USER);
    MockVM.setCallContractResults([new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))), new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("refused")))]);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE + E8)); }).toThrow("fee transfer failed");
    expect(b.get_waiting(P0).total).toBe(0, "no request when the fee failed");
    auth(USER); okCalls(2);
    const w = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE + E8)).value;
    MockVM.commitTransaction();
    auth(USER); okCalls(1);
    MockVM.clearCallContractArguments();
    b.withdraw_sponsor(new baskets.id_arguments(w));
    MockVM.commitTransaction();
    expect(MockVM.getCallContractArguments().length).toBe(1, "one transfer on withdraw");
    expect(lastTransfer().value).toBe(PRICE, "withdraw returns the weekly payment, not the fee");
  });

  it("reads come in pages of up to 25; total says how many", () => {
    const b = fresh();
    for (let i = 0; i < 60; i++) request(b, 1);
    let r = b.get_waiting(P0);
    expect(r.total).toBe(60);
    expect(r.requests.length).toBe(25, "limit 0 means 25");
    r = b.get_waiting(new baskets.page_arguments(50, 25));
    expect(r.requests.length).toBe(10, "the last page");
    expect(r.requests[0].id).toBe(b.get_waiting(new baskets.page_arguments(50, 1)).requests[0].id);
    expect(b.get_waiting(new baskets.page_arguments(10, 500)).requests.length).toBe(25, "never more than 25");
    expect(b.get_waiting(new baskets.page_arguments(60, 25)).requests.length).toBe(0, "past the end");
    expect(b.get_waiting(new baskets.page_arguments(5, 3)).requests.length).toBe(3);
  });

  it("authorize: tokens leave only through the contract's own code; uploads need an owner announcement AND the contract key", () => {
    const b = fresh();
    const call = (caller: Uint8Array): authority.authorize_arguments =>
      new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(VUSDT, 0x27f576ca, caller, new Uint8Array(0)));
    expect(b.authorize(call(CONTRACT_ID)).value).toBe(true, "a refund or approval made by this contract");
    expect(b.authorize(call(new Uint8Array(0))).value).toBe(false, "the contract key alone can't move the held payments");
    expect(b.authorize(call(USER)).value).toBe(false);
    const up = new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
    // AB-043: an upload is paid by the owner wallet and signed by the contract key
    paidBy(SIG_CONTRACT, OWNER);
    expect(b.authorize(up).value).toBe(false, "no announcement: refused even with the contract key");
    B = b;
    auth(USER);
    expect(() => { B!.announce_upgrade(upArgs()); }).toThrow("only the owner announces");
    auth(OWNER);
    b.announce_upgrade(upArgs());
    MockVM.commitTransaction();
    paidBy(SIG_OTHER, OWNER);
    expect(b.authorize(up).value).toBe(false, "announced but another key: refused");
    paidBy(SIG_CONTRACT, USER);
    expect(b.authorize(up).value).toBe(false, "announced + contract key but not paid by the owner: refused");
    signedBy(SIG_CONTRACT);
    expect(b.authorize(up).value).toBe(false, "no payer in the header: refused");
    paidBy(SIG_CONTRACT, OWNER);
    at(1000 * HOUR + 24 * HOUR - 1);
    expect(b.authorize(up).value).toBe(false, "RUN 5 AB-116: not before 24 hours after the announcement");
    at(1000 * HOUR + 8 * 24 * HOUR + 1);
    expect(b.authorize(up).value).toBe(false, "window over 8 days after the announcement");
    at(1000 * HOUR + 24 * HOUR);
    expect(b.authorize(up).value).toBe(true, "announced 24 hours ago + contract key + paid by the owner");
    MockVM.commitTransaction();
    expect(b.get_upgrade().announced_at).toBe(0, "the upload used the announcement up");
    expect(b.authorize(up).value).toBe(false, "a second upload needs a new announcement");
    auth(OWNER);
    b.announce_upgrade(upArgs());
    b.cancel_upgrade();
    MockVM.commitTransaction();
    expect(b.authorize(up).value).toBe(false, "cancelled");
  });

  it("no refund after a payout, no payout after a refund, nothing twice", () => {
    const b = fresh();
    B = b;
    const a = request(b, 1);
    auth(OWNER); okCalls(1);
    b.approve_sponsor(new baskets.id_arguments(a));
    MockVM.commitTransaction();
    ID = a;
    auth(USER); okCalls(1);
    expect(() => { B!.withdraw_sponsor(new baskets.id_arguments(ID)); }).toThrow("withdraw after approval");
    auth(OWNER); okCalls(1);
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("refuse after approval");
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("approve twice");
    const w = request(b, 1);
    auth(USER); okCalls(1);
    b.withdraw_sponsor(new baskets.id_arguments(w));
    MockVM.commitTransaction();
    ID = w;
    okCalls(1);
    expect(() => { B!.withdraw_sponsor(new baskets.id_arguments(ID)); }).toThrow("withdraw twice");
    auth(OWNER); okCalls(1);
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("approve after withdraw");
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("refuse after withdraw");
    ID = 999;
    expect(() => { B!.approve_sponsor(new baskets.id_arguments(ID)); }).toThrow("unknown id");
    ID = 0;
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("id 0");
  });

  it("a failed token transfer undoes the step (nothing recorded as paid or refunded)", () => {
    const b = fresh();
    B = b;
    auth(USER);
    MockVM.setCallContractResults([new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("refused")))]);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE)); }).toThrow("payment failed");
    expect(b.get_waiting(P0).total).toBe(0, "no request without the payment");
    const id = request(b, 1);
    ID = id;
    auth(OWNER);
    MockVM.setCallContractResults([new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data("refused")))]);
    expect(() => { B!.refuse_sponsor(new baskets.id_arguments(ID)); }).toThrow("refund failed");
    expect(b.get_request(new baskets.id_arguments(id)).status).toBe(0, "still waiting, money still held");
  });

  it("waiting requests: listed until decided, however many come after; at most 100 at a time", () => {
    const b = fresh();
    const first = request(b, 1);
    for (let i = 0; i < 99; i++) { const x = request(b, 1); auth(USER); okCalls(1); b.withdraw_sponsor(new baskets.id_arguments(x)); MockVM.commitTransaction(); }
    // 99 request+withdraw cycles later the first one is still listed for the owner
    expect(b.get_waiting(P0).total).toBe(1);
    expect(b.get_waiting(P0).requests[0].id).toBe(first);
    for (let i = 0; i < 99; i++) request(b, 1);
    expect(b.get_waiting(P0).total).toBe(100);
    B = b;
    auth(USER); okCalls(1);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 1, PRICE)); }).toThrow("101st waiting request");
    auth(OWNER); okCalls(1);
    b.refuse_sponsor(new baskets.id_arguments(first));
    MockVM.commitTransaction();
    expect(b.get_waiting(P0).total).toBe(99);
    request(b, 1);
    expect(b.get_waiting(P0).total).toBe(100, "a place opened up");
  });

  it("events say who, what and how much", () => {
    const b = fresh();
    auth(USER); okCalls(1);
    MockVM.clearEvents();
    const id = b.request_sponsor(new baskets.request_sponsor_arguments(USER, mix("X", KOIN, 10000, VETH, 0), 4, 4 * PRICE)).value;
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("baskets.sponsor_event");
    const e = Protobuf.decode<baskets.sponsor_event>(ev[0].data!, baskets.sponsor_event.decode);
    expect(e.id).toBe(id);
    expect(Base58.encode(e.sponsor!)).toBe(Base58.encode(USER));
    expect(e.paid).toBe(4 * PRICE);
    expect(e.fee).toBe(0);
    expect(e.status).toBe(0);
  });

  it("saving into a used slot replaces that Basket", () => {
    const b = fresh();
    auth(USER);
    b.save_basket(new baskets.save_basket_arguments(USER, 3, mix("Old", KOIN, 10000, VETH, 0)));
    MockVM.commitTransaction();
    b.save_basket(new baskets.save_basket_arguments(USER, 3, mix("New", VETH, 10000, KOIN, 0)));
    MockVM.commitTransaction();
    const got = b.get_baskets(new baskets.address(USER));
    expect(got.baskets.length).toBe(1);
    expect(got.baskets[0].basket!.name!).toBe("New");
  });

  it("owner role moves only when the new wallet accepts", () => {
    const b = fresh();
    auth(OWNER);
    b.propose_owner(new baskets.address(USER));
    MockVM.commitTransaction();
    expect(Base58.encode(b.get_settings().owner!)).toBe(Base58.encode(OWNER), "not moved yet");
    B = b;
    auth(OWNER);
    expect(() => { B!.accept_owner(); }).toThrow("the old owner can't accept for the new one");
    auth(USER);
    b.accept_owner();
    MockVM.commitTransaction();
    expect(Base58.encode(b.get_settings().owner!)).toBe(Base58.encode(USER));
    auth(OWNER);
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(OWNER, PRICE, SLOTS, 0)); }).toThrow("old owner has no say");
    auth(USER);
    expect(() => { B!.propose_owner(new baskets.address(CONTRACT_ID)); }).toThrow("the contract can't own itself");
    expect(() => { B!.set_settings(new baskets.set_settings_arguments(CONTRACT_ID, PRICE, SLOTS, 0)); }).toThrow("fee_to = the contract");
    b.propose_owner(new baskets.address(OWNER));
    MockVM.commitTransaction();
    b.propose_owner(new baskets.address(new Uint8Array(0)));
    MockVM.commitTransaction();
    auth(OWNER);
    expect(() => { B!.accept_owner(); }).toThrow("the offer was cancelled");
  });
});
