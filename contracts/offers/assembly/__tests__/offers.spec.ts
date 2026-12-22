// Offer board: listings cost a fee paid straight to the fee wallet, at most 10 open per wallet, 1 to 30 days, only the
// lister cancels, no owner, no uploads. The test contract key and signatures below are throwaway, test only (same as
// the votes contract's tests).
import { Offers } from "../Offers";
import { offers } from "../proto/offers";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd"); // also the owner
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const FEE_TO = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
const ESCROW = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const FEE: u64 = 100000000; // 1 vUSDT (8 decimals)
const HOUR: u64 = 3600 * 1000;
const DAY: u64 = 24 * HOUR;
const T0: u64 = 1000 * HOUR;
let LONG = "";
let A: offers.post_arguments | null = null;
let B: Offers | null = null; // closures in AssemblyScript can't capture locals
let PRUNE: offers.prune_arguments | null = null;

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function signedBy(sig: u8[]): void {
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(sig));
  MockVM.setTransaction(tx);
}
function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }
function auth(account: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true)]);
}
// the next token transfer calls answer these codes, in order
function transfers(codes: i32[]): void {
  const r: system_calls.exit_arguments[] = [];
  for (let i = 0; i < codes.length; i++) r.push(new system_calls.exit_arguments(codes[i], codes[i] == 0 ? new chain.result(new Uint8Array(0)) : new chain.result(new Uint8Array(0), new chain.error_data("refused"))));
  MockVM.setCallContractResults(r);
}
function fresh(): Offers {
  const b = new Offers();
  signedBy(SIG_CONTRACT);
  b.initialize(new offers.settings(VUSDT, FEE_TO, FEE));
  MockVM.commitTransaction();
  MockVM.setTransaction(new protocol.transaction(bytes(TXID)));
  return b;
}
function deal(lister: Uint8Array, id: u64, days: u32 = 7): offers.post_arguments {
  return new offers.post_arguments(lister, 1, ESCROW, id, "", days);
}
function xchain(lister: Uint8Array, note: string, days: u32 = 7): offers.post_arguments {
  return new offers.post_arguments(lister, 2, new Uint8Array(0), 0, note, days);
}
function post(b: Offers, a: offers.post_arguments): offers.listing {
  auth(a.lister!);
  transfers([0]);
  const l = b.post(a);
  MockVM.commitTransaction(); // mock-vm rolls back to the last commit when a later call reverts
  return l;
}

describe("offer board", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    at(T0);
  });

  it("initialize: once, only with the contract key's signature, sane settings", () => {
    B = new Offers();
    signedBy(SIG_OTHER);
    expect(() => { B!.initialize(new offers.settings(VUSDT, FEE_TO, FEE)); }).toThrow("another key");
    signedBy(SIG_CONTRACT);
    expect(() => { B!.initialize(new offers.settings(new Uint8Array(3), FEE_TO, FEE)); }).toThrow("bad token");
    expect(() => { B!.initialize(new offers.settings(VUSDT, CONTRACT_ID, FEE)); }).toThrow("fee to itself");
    expect(() => { B!.initialize(new offers.settings(VUSDT, FEE_TO, 0)); }).toThrow("zero fee");
    B!.initialize(new offers.settings(VUSDT, FEE_TO, FEE));
    MockVM.commitTransaction();
    const s = B!.get_settings();
    expect(Base58.encode(s.fee_token!)).toBe(Base58.encode(VUSDT));
    expect(Base58.encode(s.fee_to!)).toBe(Base58.encode(FEE_TO));
    expect(s.fee_amount).toBe(FEE);
    expect(() => { B!.initialize(new offers.settings(VUSDT, BOB, 1)); }).toThrow("only once");
  });

  it("nothing can be posted before initialize", () => {
    B = new Offers();
    auth(ANN);
    expect(() => { B!.post(deal(ANN, 1)); }).toThrow("not initialized");
  });

  it("posting pays exactly the fee from the lister to the fee wallet, in the fee token", () => {
    const b = fresh();
    const l = post(b, deal(ANN, 5));
    expect(l.id).toBe(1);
    expect(l.kind).toBe(1);
    expect(l.ref_id).toBe(5);
    expect(l.created).toBe(T0);
    expect(l.expires).toBe(T0 + 7 * DAY);
    const calls = MockVM.getCallContractArguments();
    expect(calls.length).toBe(1);
    expect(Base58.encode(calls[0].contract_id!)).toBe(Base58.encode(VUSDT));
    expect(calls[0].entry_point).toBe(0x27f576ca);
    const t = Protobuf.decode<offers.token_transfer_arguments>(calls[0].args!, offers.token_transfer_arguments.decode);
    expect(Base58.encode(t.from!)).toBe(Base58.encode(ANN));
    expect(Base58.encode(t.to!)).toBe(Base58.encode(FEE_TO));
    expect(t.value).toBe(FEE);
    const x = post(b, xchain(BOB, "give 10 KOIN on koinos, want 0.01 ETH on base"));
    expect(x.id).toBe(2);
    expect(x.note!).toBe("give 10 KOIN on koinos, want 0.01 ETH on base");
  });

  // (as-pect's toThrow text is only a label: these prove a refusal; the fee amounts kept and paid are checked exactly)
  it("stackable fee: 0 pays the minimum, more is kept as paid, below the minimum or over 1000 times is refused", () => {
    B = fresh();
    const a = post(B!, deal(ANN, 1));
    expect(a.paid).toBe(FEE, "0 means the minimum");
    const t1 = Protobuf.decode<offers.token_transfer_arguments>(MockVM.getCallContractArguments()[0].args!, offers.token_transfer_arguments.decode);
    expect(t1.value).toBe(FEE);
    const x = xchain(BOB, "give 1 KOIN, want 1 vUSDT");
    x.fee = 3 * FEE;
    const b = post(B!, x);
    expect(b.paid).toBe(3 * FEE);
    const calls = MockVM.getCallContractArguments();
    const t2 = Protobuf.decode<offers.token_transfer_arguments>(calls[calls.length - 1].args!, offers.token_transfer_arguments.decode);
    expect(t2.value).toBe(3 * FEE, "the lister pays exactly what it chose");
    expect(Base58.encode(t2.to!)).toBe(Base58.encode(FEE_TO));
    expect(B!.get_listing(new offers.id_arguments(2)).paid).toBe(3 * FEE, "stored");
    const top = deal(CAT, 3);
    top.fee = 1000 * FEE;
    expect(post(B!, top).paid).toBe(1000 * FEE, "1000 times is the most");
    A = deal(CAT, 4);
    A!.fee = FEE - 1;
    auth(CAT);
    transfers([0]);
    expect(() => { B!.post(A!); }).toThrow("below the minimum");
    A!.fee = 1000 * FEE + 1;
    auth(CAT);
    transfers([0]);
    expect(() => { B!.post(A!); }).toThrow("over 1000 times");
    MockVM.commitTransaction();
    A = new offers.post_arguments(ANN, 3, new Uint8Array(0), 2, "link", 2);
    A!.fee = FEE;
    auth(ANN);
    expect(() => { B!.post(A!); }).toThrow("a paid message");
    A!.fee = 0;
    auth(ANN);
    expect(B!.post(A!).paid).toBe(0, "a message pays nothing");
  });

  it("a failed fee payment refuses the listing", () => {
    B = fresh();
    auth(ANN);
    transfers([1]);
    expect(() => { B!.post(deal(ANN, 1)); }).toThrow("fee not paid");
    expect(B!.get_listing(new offers.id_arguments(1)).id).toBe(0, "nothing stored");
    expect(B!.get_listings(new offers.list_arguments(0, 10)).listings.length).toBe(0);
  });

  it("only the lister can post for itself, and only directly", () => {
    B = fresh();
    auth(BOB);
    transfers([0]);
    expect(() => { B!.post(deal(ANN, 1)); }).toThrow("BOB can't list as ANN");
    MockVM.setAuthorities([]);
    expect(() => { B!.post(deal(ANN, 1)); }).toThrow("no signature");
    MockVM.setCaller(new chain.caller_data(ESCROW, chain.privilege.user_mode));
    auth(ANN);
    transfers([0]);
    expect(() => { B!.post(deal(ANN, 1)); }).toThrow("called from a contract");
  });

  it("checks the arguments", () => {
    B = fresh();
    auth(ANN);
    expect(() => { B!.post(deal(ANN, 1, 0)); }).toThrow("0 days");
    expect(() => { B!.post(deal(ANN, 1, 31)); }).toThrow("31 days");
    expect(() => { B!.post(deal(ANN, 0)); }).toThrow("deal 0");
    expect(() => { B!.post(new offers.post_arguments(ANN, 1, new Uint8Array(0), 1, "", 7)); }).toThrow("no escrow");
    expect(() => { B!.post(new offers.post_arguments(ANN, 1, CONTRACT_ID, 1, "", 7)); }).toThrow("board as escrow");
    expect(() => { B!.post(xchain(ANN, "")); }).toThrow("empty terms");
    expect(() => { B!.post(new offers.post_arguments(ANN, 2, ESCROW, 0, "x", 7)); }).toThrow("xchain with contract");
    expect(() => { B!.post(new offers.post_arguments(ANN, 2, new Uint8Array(0), 3, "x", 7)); }).toThrow("xchain with id");
    expect(() => { B!.post(new offers.post_arguments(ANN, 4, new Uint8Array(0), 0, "x", 7)); }).toThrow("kind 4");
    expect(() => { B!.post(new offers.post_arguments(new Uint8Array(3), 2, new Uint8Array(0), 0, "x", 7)); }).toThrow("bad lister");
    expect(() => { B!.post(new offers.post_arguments(CONTRACT_ID, 2, new Uint8Array(0), 0, "x", 7)); }).toThrow("board lists");
    LONG = "";
    for (let i = 0; i < 1001; i++) LONG += "a";
    expect(() => { B!.post(xchain(ANN, LONG)); }).toThrow("note too long");
    MockVM.commitTransaction();
    post(B!, xchain(ANN, LONG.slice(1))); // 1000 bytes is fine
  });

  it("messages: free, answer an open listing or message, and count toward the 10", () => {
    B = fresh();
    post(B!, xchain(ANN, "give 1 KOIN, want 0.001 ETH"));
    const before = MockVM.getCallContractArguments().length;
    auth(BOB);
    const m = B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "offer link", 2));
    MockVM.commitTransaction();
    expect(m.kind).toBe(3);
    expect(m.ref_id).toBe(1);
    expect(MockVM.getCallContractArguments().length).toBe(before, "no fee for a message");
    auth(ANN);
    const r = B!.post(new offers.post_arguments(ANN, 3, new Uint8Array(0), 2, "reply link", 2)); // answers the message
    MockVM.commitTransaction();
    expect(r.ref_id).toBe(2);
    auth(BOB);
    expect(() => { B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 9, "x", 2)); }).toThrow("no listing 9");
    expect(() => { B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "", 2)); }).toThrow("empty message");
    expect(() => { B!.post(new offers.post_arguments(BOB, 3, ESCROW, 1, "x", 2)); }).toThrow("message with contract");
    auth(ANN);
    B!.cancel(new offers.id_arguments(1));
    MockVM.commitTransaction();
    auth(BOB);
    expect(() => { B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "x", 2)); }).toThrow("cancelled listing");
    at(T0 + 3 * DAY);
    auth(ANN);
    expect(() => { B!.post(new offers.post_arguments(ANN, 3, new Uint8Array(0), 2, "x", 2)); }).toThrow("expired message");
    MockVM.commitTransaction();
    for (let i: u64 = 1; i <= 10; i++) post(B!, xchain(CAT, "c"));
    auth(CAT);
    expect(() => { B!.post(new offers.post_arguments(CAT, 3, new Uint8Array(0), 5, "x", 2)); }).toThrow("11th open (a message)");
  });

  it("at most 10 open listings per wallet; cancelled and expired ones free a slot", () => {
    B = fresh();
    for (let i: u64 = 1; i <= 10; i++) post(B!, deal(ANN, i, 1));
    auth(ANN);
    transfers([0]);
    expect(() => { B!.post(deal(ANN, 11)); }).toThrow("11th");
    post(B!, deal(BOB, 11)); // others are not limited by ANN
    auth(ANN);
    B!.cancel(new offers.id_arguments(3));
    MockVM.commitTransaction();
    post(B!, deal(ANN, 12));
    auth(ANN);
    transfers([0]);
    expect(() => { B!.post(deal(ANN, 13)); }).toThrow("10 open again");
    at(T0 + DAY); // the nine one-day listings expire
    post(B!, deal(ANN, 13));
    expect(B!.get_open_by_lister(new offers.lister_arguments(ANN)).listings.length).toBe(2);
  });

  it("the same escrow deal can't be listed twice while open", () => {
    B = fresh();
    post(B!, deal(ANN, 4));
    auth(ANN);
    transfers([0]);
    expect(() => { B!.post(deal(ANN, 4)); }).toThrow("twice");
    auth(ANN);
    B!.cancel(new offers.id_arguments(1));
    MockVM.commitTransaction();
    post(B!, deal(ANN, 4)); // after cancel it can be listed again
  });

  it("only the lister cancels, once, directly", () => {
    B = fresh();
    post(B!, deal(ANN, 1));
    auth(BOB);
    expect(() => { B!.cancel(new offers.id_arguments(1)); }).toThrow("BOB cancels ANN's");
    auth(ANN);
    expect(() => { B!.cancel(new offers.id_arguments(9)); }).toThrow("no listing 9");
    MockVM.setCaller(new chain.caller_data(ESCROW, chain.privilege.user_mode));
    auth(ANN);
    expect(() => { B!.cancel(new offers.id_arguments(1)); }).toThrow("from a contract");
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    auth(ANN);
    const l = B!.cancel(new offers.id_arguments(1));
    MockVM.commitTransaction();
    expect(l.cancelled).toBe(true);
    auth(ANN);
    expect(() => { B!.cancel(new offers.id_arguments(1)); }).toThrow("twice");
    expect(B!.get_open_by_lister(new offers.lister_arguments(ANN)).listings.length).toBe(0);
  });

  it("cancel never moves tokens", () => {
    B = fresh();
    post(B!, deal(ANN, 1));
    const before = MockVM.getCallContractArguments().length;
    auth(ANN);
    B!.cancel(new offers.id_arguments(1));
    MockVM.commitTransaction();
    expect(MockVM.getCallContractArguments().length).toBe(before, "no refund call");
  });

  it("reads the open paid list from a place, with its total, in pages of at most 20", () => {
    B = fresh();
    for (let i: u64 = 1; i <= 7; i++) post(B!, deal((i & 1) == 0 ? ANN : CAT, i));
    let r = B!.get_listings(new offers.list_arguments(0, 3));
    expect(r.total).toBe(7);
    expect(r.listings.length).toBe(3);
    expect(r.listings[0].id).toBe(1);
    expect(r.listings[2].id).toBe(3);
    r = B!.get_listings(new offers.list_arguments(3, 20));
    expect(r.listings.length).toBe(4, "from place 3: the other 4");
    expect(r.listings[3].id).toBe(7);
    expect(B!.get_listings(new offers.list_arguments(7, 5)).listings.length).toBe(0, "skip to the end");
    expect(B!.get_listings(new offers.list_arguments(99, 5)).listings.length).toBe(0, "skip past the end");
    expect(B!.get_listings(new offers.list_arguments(0, 0)).listings.length).toBe(0, "limit 0");
    expect(() => { B!.get_listings(new offers.list_arguments(0, 21)); }).toThrow("21");
    expect(() => { B!.get_replies(new offers.replies_arguments(1, 0, 21)); }).toThrow("21");
  });

  it("free messages never mix with paid listings; cancelled ones leave at once; at most 3 per wallet on one listing", () => {
    B = fresh();
    post(B!, xchain(ANN, "paid and old"));
    for (let i = 0; i < 60; i++) {
      const who = i % 2 == 0 ? BOB : CAT;
      auth(who);
      const m = B!.post(new offers.post_arguments(who, 3, new Uint8Array(0), 1, "m" + i.toString(), 1));
      MockVM.commitTransaction();
      auth(who);
      B!.cancel(new offers.id_arguments(m.id)); // cancelled: it leaves the list at once
      MockVM.commitTransaction();
    }
    const r = B!.get_listings(new offers.list_arguments(0, 20));
    expect(r.total).toBe(1, "only the paid listing");
    expect(r.listings[0].id).toBe(1);
    expect(B!.get_replies(new offers.replies_arguments(1, 0, 20)).total).toBe(0, "every cancelled message left");
    for (let i = 0; i < 3; i++) {
      auth(BOB);
      B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "b" + i.toString(), 1));
      MockVM.commitTransaction();
    }
    auth(BOB);
    A = new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "a fourth", 1);
    expect(() => { B!.post(A!); }).toThrow("at most 3 open messages per wallet on one listing");
    const rep = B!.get_replies(new offers.replies_arguments(1, 0, 20));
    expect(rep.total).toBe(3);
    expect(rep.listings[0].note!).toBe("b0");
    expect(B!.get_replies(new offers.replies_arguments(2, 0, 20)).listings.length).toBe(0, "a message with no replies");
    // a reply to a message (the lister answers a taker's offer link) is read from that message's own list
    const offer = B!.get_replies(new offers.replies_arguments(1, 0, 20)).listings[0];
    auth(ANN);
    B!.post(new offers.post_arguments(ANN, 3, new Uint8Array(0), offer.id, "reply link", 2));
    MockVM.commitTransaction();
    const back = B!.get_replies(new offers.replies_arguments(offer.id, 0, 20)).listings;
    expect(back.length).toBe(1);
    expect(back[0].note!).toBe("reply link");
    expect(B!.get_listings(new offers.list_arguments(0, 20)).total).toBe(1, "still only the paid listing");
  });

  it("cancelled or expired paid spam can never push open listings out of view: cancel, sweep and prune", () => {
    B = fresh();
    post(B!, xchain(ANN, "the real offer", 30));
    for (let i = 0; i < 40; i++) {
      const who = i % 2 == 0 ? BOB : CAT;
      const l = post(B!, xchain(who, "spam " + i.toString(), 1));
      auth(who);
      B!.cancel(new offers.id_arguments(l.id));
      MockVM.commitTransaction();
    }
    expect(B!.get_listings(new offers.list_arguments(0, 20)).total).toBe(1, "every cancelled listing left");
    // expired ones: 8 short listings, then a day passes
    for (let i = 0; i < 4; i++) { post(B!, xchain(BOB, "short b" + i.toString(), 1)); post(B!, xchain(CAT, "short c" + i.toString(), 1)); }
    expect(B!.get_listings(new offers.list_arguments(0, 20)).total).toBe(9);
    at(T0 + 2 * DAY);
    // a post sweeps 3 of the open paid list (and cleans the poster's own expired ones)
    post(B!, xchain(ANN, "new"));
    const left = B!.get_listings(new offers.list_arguments(0, 20));
    expect(left.total < 9).toBe(true, "the sweep took expired ones out");
    // anyone prunes the rest; open ones are left alone
    const p = new offers.prune_arguments();
    for (let i = 0; i < left.listings.length; i++) p.ids.push(new offers.id_arguments(left.listings[i].id));
    auth(CAT);
    B!.prune(p);
    MockVM.commitTransaction();
    const after = B!.get_listings(new offers.list_arguments(0, 20));
    expect(after.total).toBe(2, "only the two open listings are left");
    expect(after.listings[0].id == 1 || after.listings[1].id == 1).toBe(true, "the real offer is still there");
    PRUNE = new offers.prune_arguments();
    for (let i: u64 = 0; i < 51; i++) PRUNE!.ids.push(new offers.id_arguments(i));
    expect(() => { B!.prune(PRUNE!); }).toThrow("51 ids");
  });

  it("prune reads the ids exactly as a wallet sends them", () => {
    // koilib's bytes for ids 1 and 300 (tests/site/rt-contract-number-lists.test.js makes the same ones)
    const sent = Protobuf.decode<offers.prune_arguments>(bytes([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x03, 0x08, 0xac, 0x02]), offers.prune_arguments.decode);
    expect(sent.ids.length).toBe(2);
    expect(sent.ids[0].id).toBe(1);
    expect(sent.ids[1].id).toBe(300);
    B = fresh();
    post(B!, xchain(ANN, "short", 1));
    at(T0 + 2 * DAY);
    B!.prune(sent);
    MockVM.commitTransaction();
    expect(B!.get_listings(new offers.list_arguments(0, 20)).total).toBe(0, "the expired listing left the list");
  });

  it("expired messages leave their listing's list as new messages come; the only entry of a list can leave and come back", () => {
    B = fresh();
    post(B!, xchain(ANN, "the listing", 30));
    // 9 short messages from 3 wallets (3 each), then 2 days pass: all expired
    for (let i = 0; i < 9; i++) {
      const who = i % 3 == 0 ? BOB : i % 3 == 1 ? CAT : ANN;
      auth(who);
      B!.post(new offers.post_arguments(who, 3, new Uint8Array(0), 1, "old " + i.toString(), 1));
      MockVM.commitTransaction();
    }
    expect(B!.get_replies(new offers.replies_arguments(1, 0, 20)).total).toBe(9);
    at(T0 + 2 * DAY);
    // each new message checks 3 earlier ones: 3 new messages take all 9 expired ones out
    for (let i = 0; i < 3; i++) {
      auth(BOB);
      B!.post(new offers.post_arguments(BOB, 3, new Uint8Array(0), 1, "new " + i.toString(), 2));
      MockVM.commitTransaction();
    }
    const r = B!.get_replies(new offers.replies_arguments(1, 0, 20));
    expect(r.total).toBe(3, "only the 3 new messages are left");
    for (let i = 0; i < 3; i++) expect(r.listings[i].note!.startsWith("new")).toBe(true);
    // the only entry of a list leaves (cancel) and the list is empty; the next one starts at place 0 again
    auth(CAT);
    const m = B!.post(new offers.post_arguments(CAT, 3, new Uint8Array(0), r.listings[0].id, "only", 2));
    MockVM.commitTransaction();
    auth(CAT);
    B!.cancel(new offers.id_arguments(m.id));
    MockVM.commitTransaction();
    expect(B!.get_replies(new offers.replies_arguments(r.listings[0].id, 0, 20)).total).toBe(0);
    auth(CAT);
    const m2 = B!.post(new offers.post_arguments(CAT, 3, new Uint8Array(0), r.listings[0].id, "again", 2));
    MockVM.commitTransaction();
    const again = B!.get_replies(new offers.replies_arguments(r.listings[0].id, 0, 20));
    expect(again.total).toBe(1);
    expect(again.listings[0].id).toBe(m2.id);
    // the last entry of the paid list leaves: the list shrinks by one and keeps the rest
    const last = post(B!, xchain(CAT, "last one"));
    expect(B!.get_listings(new offers.list_arguments(0, 20)).total).toBe(2);
    auth(CAT);
    B!.cancel(new offers.id_arguments(last.id));
    MockVM.commitTransaction();
    const paid = B!.get_listings(new offers.list_arguments(0, 20));
    expect(paid.total).toBe(1);
    expect(paid.listings[0].id).toBe(1);
  });

  it("nobody can act as the board or upload new code", () => {
    const b = fresh();
    signedBy(SIG_CONTRACT);
    expect(b.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload)).value).toBe(false);
    expect(b.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call)).value).toBe(false);
    expect(b.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application)).value).toBe(false);
  });
});
