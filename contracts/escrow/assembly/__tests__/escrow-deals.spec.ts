// Deals: the Koinos Tools escrow v2 behaviour (create, take, cancel, cancel_to, AB-101/105/106/111/113/114) plus the
// in-contract fee: 0.15% per side, capped per token, paid to the fee wallet inside the take; the maker always gets the
// exact price.
import { Base58, MockVM } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, OWNER, MAKER, TAKER, OTHER, FEE_TO, KOIN, VUSDT, VUSDC, VETH, E8, DAY, HOUR, T0, TXID, TXID2, bytes,
  at, tx, signer, signers, nobody, direct, viaContract, fresh, settings, createArgs, makeDeal, queueCreate, queueTake,
  queueCancel, takeArgs, flush, because, reset, transfersMade, xfer, bal, setBal, b58, refuseAnswer, okAnswer, balAnswer,
} from "./helpers";

// closures in AssemblyScript can't capture locals: calls that must be refused go through these
let E: Escrow | null = null;
let C: escrow.create_args | null = null;
let T: escrow.take_args | null = null;
let ID: u64 = 0;
let TO: Uint8Array = new Uint8Array(0);

function take(e: Escrow, d: escrow.deal, taker: Uint8Array): escrow.deal {
  const f = e.get_take_fees(new escrow.take_fees_args(d.id, taker));
  signer(taker);
  queueTake(d, taker, f.fee_give, f.fee_get, FEE_TO);
  flush();
  const r = e.take(takeArgs(d, taker, f.fee_give, f.fee_get));
  MockVM.commitTransaction();
  return r;
}

describe("escrow deals", () => {
  it("create pulls exactly the give amount and records an open deal", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(e, createArgs(KOIN, 100 * E8, VUSDT, 50 * E8));
    expect(d.id).toBe(1);
    expect(d.state).toBe(1);
    expect(bal(KOIN, CONTRACT_ID)).toBe(100 * E8);
    const t = transfersMade();
    // the deposit, then the AB-168 probe: 10,000 units (AB-323) back to the maker and in again (a token that can't send out is refused)
    expect(t.length).toBe(3);
    expect(t[0]).toBe(xfer(KOIN, MAKER, CONTRACT_ID, 100 * E8));
    expect(t[1]).toBe(xfer(KOIN, CONTRACT_ID, MAKER, 10000));
    expect(t[2]).toBe(xfer(KOIN, MAKER, CONTRACT_ID, 10000));
    expect(e.get_info().deal_count).toBe(1);
    const mine = e.get_account_deals(new escrow.account_list_args(MAKER, 0, 0, false));
    expect(mine.deals.length).toBe(1);
  });

  it("create refuses bad input", () => {
    E = fresh();
    signer(MAKER);
    C = createArgs(KOIN, 2, VUSDT, 1); C!.maker = new Uint8Array(3);
    expect(() => { E!.create(C!); }).toThrow("bad maker"); because("maker must be");
    C = createArgs(KOIN, 2, VUSDT, 1, MAKER);
    expect(() => { E!.create(C!); }).toThrow("taker = maker"); because("someone else");
    C = createArgs(KOIN, 2, VUSDT, 1, CONTRACT_ID);
    expect(() => { E!.create(C!); }).toThrow("escrow as taker"); because("escrow itself");
    C = createArgs(KOIN, 2, KOIN, 1);
    expect(() => { E!.create(C!); }).toThrow("same token"); because("must be different");
    C = createArgs(CONTRACT_ID, 2, KOIN, 1);
    expect(() => { E!.create(C!); }).toThrow("escrow as token"); because("not a token");
    C = createArgs(KOIN, 0, VUSDT, 1);
    expect(() => { E!.create(C!); }).toThrow("zero give"); because("more than 0");
    C = createArgs(KOIN, 1, VUSDT, 1);
    expect(() => { E!.create(C!); }).toThrow("give of 1"); because("at least 2 units");
    C = createArgs(KOIN, 2, VUSDT, 0);
    expect(() => { E!.create(C!); }).toThrow("zero get"); because("more than 0");
    C = createArgs(KOIN, 2, VUSDT, 1); C!.deadline = T0;
    expect(() => { E!.create(C!); }).toThrow("deadline now"); because("in the future");
    C = createArgs(KOIN, 2, VUSDT, 1); C!.deadline = T0 + 366 * DAY + 1;
    expect(() => { E!.create(C!); }).toThrow("deadline too far"); because("366 days");
    C = createArgs(KOIN, 2, VUSDT, 1); C!.note = "tab\there";
    expect(() => { E!.create(C!); }).toThrow("control char in note"); because("note:");
    C = createArgs(KOIN, 2, VUSDT, 1); C!.note = "x".repeat(101);
    expect(() => { E!.create(C!); }).toThrow("note too long"); because("note:");
    nobody();
    C = createArgs(KOIN, 2, VUSDT, 1);
    expect(() => { E!.create(C!); }).toThrow("not signed by the maker"); because("not signed by the maker");
    signer(MAKER);
    viaContract(OTHER);
    expect(() => { E!.create(C!); }).toThrow("through another contract"); because("through another contract");
    direct();
    // a 366-day deadline and a 100-character note are fine
    C = createArgs(KOIN, 2, VUSDT, 1); C!.deadline = T0 + 366 * DAY; C!.note = "y".repeat(100);
    setBal(KOIN, MAKER, 2);
    makeDeal(E!, C!);
    expect(E!.get_info().deal_count).toBe(1);
  });

  it("create refuses a token that keeps part of the deposit", () => {
    E = fresh();
    signer(MAKER);
    balAnswer(0); okAnswer(); balAnswer(99); flush();
    C = createArgs(KOIN, 100, VUSDT, 1);
    expect(() => { E!.create(C!); }).toThrow("taxed token"); because("full amount");
    expect(E!.get_info().deal_count).toBe(0);
  });

  it("AB-168: a deposit that can't leave again is refused at create (refused out, short out, short arrival)", () => {
    E = fresh();
    signer(MAKER);
    setBal(KOIN, MAKER, 30000);
    C = createArgs(KOIN, 20000, VUSDT, 1);
    // deposit arrives exactly, then the 10,000-unit probe back to the maker is refused by the token
    balAnswer(0); okAnswer(); balAnswer(20000); balAnswer(20000); balAnswer(10000); refuseAnswer("locked"); flush();
    expect(() => { E!.create(C!); }).toThrow("refused out"); because("locked"); // (on a real chain the token's refusal reverts the whole transaction)
    // the probe takes 1 more from the escrow than was sent (a sender fee)
    balAnswer(0); okAnswer(); balAnswer(20000); balAnswer(20000); balAnswer(10000); okAnswer(); balAnswer(9999); flush();
    expect(() => { E!.create(C!); }).toThrow("sender fee"); because("took more than the amount sent");
    // the probe leaves exactly but the maker gets less (a tax on the way out)
    balAnswer(0); okAnswer(); balAnswer(20000); balAnswer(20000); balAnswer(10000); okAnswer(); balAnswer(10000); balAnswer(19999); flush();
    expect(() => { E!.create(C!); }).toThrow("short arrival"); because("the maker would not receive");
    expect(E!.get_info().deal_count).toBe(0);
    expect(E!.get_open_count(new escrow.address(MAKER)).value).toBe(0);
  });

  it("AB-169: one maker can have at most 20 open deals; a cancel or take frees a slot", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    let first: escrow.deal | null = null;
    for (let i = 0; i < 20; i++) {
      const d = makeDeal(e, createArgs(KOIN, E8, VUSDT, E8));
      if (i == 0) first = d;
    }
    expect(e.get_open_count(new escrow.address(MAKER)).value).toBe(20);
    expect(e.get_info().max_open_per_maker).toBe(20);
    E = e;
    signer(MAKER);
    C = createArgs(KOIN, E8, VUSDT, E8);
    expect(() => { E!.create(C!); }).toThrow("21st"); because("20 open deals");
    signer(MAKER);
    queueCancel(first!, MAKER); flush();
    e.cancel(new escrow.deal_id_args(first!.id));
    MockVM.commitTransaction();
    expect(e.get_open_count(new escrow.address(MAKER)).value).toBe(19);
    makeDeal(e, createArgs(KOIN, E8, VUSDT, E8));
    expect(e.get_open_count(new escrow.address(MAKER)).value).toBe(20);
    setBal(VUSDT, TAKER, 10 * E8);
    take(e, e.get_deal(new escrow.deal_id_args(2)), TAKER);
    expect(e.get_open_count(new escrow.address(MAKER)).value).toBe(19);
    // cancel_to frees a slot too
    const d3 = e.get_deal(new escrow.deal_id_args(3));
    signer(MAKER);
    queueCancel(d3, OTHER); flush();
    e.cancel_to(new escrow.cancel_to_args(3, OTHER));
    MockVM.commitTransaction();
    expect(e.get_open_count(new escrow.address(MAKER)).value).toBe(18);
    // another maker is not affected
    setBal(KOIN, OTHER, 10 * E8);
    const C2 = createArgs(KOIN, E8, VUSDT, E8); C2.maker = OTHER;
    makeDeal(e, C2);
    expect(e.get_open_count(new escrow.address(OTHER)).value).toBe(1);
  });

  it("nothing works before initialize", () => {
    reset();
    E = new Escrow();
    signer(MAKER);
    C = createArgs(KOIN, 2, VUSDT, 1);
    expect(() => { E!.create(C!); }).toThrow("not initialized"); because("not initialized");
  });

  it("take: maker gets exactly the price, the taker pays the get fee on top and gets give minus the give fee", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VETH, TAKER, 10 * E8);
    const d = makeDeal(e, createArgs(KOIN, 1000 * E8, VETH, 2 * E8));
    const f = e.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(150000000); // 0.15% of 1000 KOIN = 1.5 KOIN (no cap on KOIN)
    expect(f.fee_get).toBe(300000);     // 0.15% of 2 vETH (no cap)
    expect(b58(f.fee_to)).toBe(b58(FEE_TO));
    const r = take(e, d, TAKER);
    expect(r.state).toBe(2);
    expect(r.fee_give).toBe(150000000);
    expect(r.fee_get).toBe(300000);
    const t = transfersMade();
    expect(t.length).toBe(4);
    expect(t[0]).toBe(xfer(VETH, TAKER, MAKER, 2 * E8));
    expect(t[1]).toBe(xfer(VETH, TAKER, FEE_TO, 300000));
    expect(t[2]).toBe(xfer(KOIN, CONTRACT_ID, TAKER, 1000 * E8 - 150000000));
    expect(t[3]).toBe(xfer(KOIN, CONTRACT_ID, FEE_TO, 150000000));
    expect(bal(KOIN, CONTRACT_ID)).toBe(0);
    expect(bal(VETH, MAKER)).toBe(2 * E8);
    const theirs = e.get_account_deals(new escrow.account_list_args(TAKER, 0, 0, false));
    expect(theirs.deals.length).toBe(1);
  });

  it("caps: vUSDT and vUSDC fees stop at 30, other tokens are uncapped", () => {
    const e = fresh();
    setBal(VUSDT, MAKER, 100000 * E8);
    setBal(KOIN, TAKER, 10000000 * E8);
    const d = makeDeal(e, createArgs(VUSDT, 100000 * E8, KOIN, 1000000 * E8));
    const f = e.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(30 * E8);    // 0.15% of 100,000 = 150, capped at 30
    expect(f.fee_get).toBe(1500 * E8);   // 0.15% of 1,000,000 KOIN, no cap
    take(e, d, TAKER);
    expect(bal(VUSDT, TAKER)).toBe(100000 * E8 - 30 * E8);
    expect(bal(VUSDT, FEE_TO)).toBe(30 * E8);
    expect(bal(KOIN, FEE_TO)).toBe(1500 * E8);
    expect(bal(KOIN, MAKER)).toBe(1000000 * E8);
  });

  it("tiny amounts: the fee rounds up, so splitting a deal into dust never dodges it (AB-169)", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 666);
    setBal(VUSDT, TAKER, 6);
    const d = makeDeal(e, createArgs(KOIN, 666, VUSDT, 5));
    const f = e.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(1);   // 0.999 -> 1
    expect(f.fee_get).toBe(1);    // 0.0075 -> 1
    take(e, d, TAKER);
    expect(transfersMade().length).toBe(4);
    expect(bal(KOIN, TAKER)).toBe(665);
    expect(bal(VUSDT, MAKER)).toBe(5);
  });

  it("rounding: 0.15% rounds up, exact at the 10,000 boundary, no overflow on huge amounts", () => {
    const e = fresh();
    const big: u64 = 18000000000000000000; // close to the u64 limit
    setBal(KOIN, MAKER, big);
    setBal(VETH, TAKER, 10000); setBal(VETH, MAKER, 6666);
    const d = makeDeal(e, createArgs(KOIN, big, VETH, 10000));
    const f = e.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(27000000000000000); // 18e18 * 15 / 10000 exactly
    expect(f.fee_get).toBe(15);
    const d2 = makeDeal(e, createArgs(VETH, 6666, KOIN, 13333));
    const f2 = e.get_take_fees(new escrow.take_fees_args(d2.id, TAKER));
    expect(f2.fee_give).toBe(10);  // 9.999 -> 10
    expect(f2.fee_get).toBe(20);   // 19.9995 -> 20
  });

  it("the fee wallet as taker pays no fee; a 0 bps setting charges nothing", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, FEE_TO, 100 * E8);
    const d = makeDeal(e, createArgs(KOIN, 1000 * E8, VUSDT, 100 * E8));
    const f = e.get_take_fees(new escrow.take_fees_args(d.id, FEE_TO));
    expect(f.fee_give).toBe(0);
    expect(f.fee_get).toBe(0);
    take(e, d, FEE_TO);
    expect(bal(KOIN, FEE_TO)).toBe(1000 * E8);
    const e2 = fresh(settings(null, 0));
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, TAKER, 100 * E8);
    const d2 = makeDeal(e2, createArgs(KOIN, 1000 * E8, VUSDT, 100 * E8));
    const f2 = e2.get_take_fees(new escrow.take_fees_args(d2.id, TAKER));
    expect(f2.fee_give).toBe(0);
    expect(f2.fee_get).toBe(0);
    take(e2, d2, TAKER);
    expect(bal(KOIN, TAKER)).toBe(1000 * E8);
  });

  it("take refuses wrong terms, wrong fees, the wrong taker, closed and expired deals", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 1000 * E8, VUSDT, 100 * E8, TAKER));
    const f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    signer(TAKER);
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.get_amount = 99 * E8;
    expect(() => { E!.take(T!); }).toThrow("changed price"); because("not the ones you reviewed");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.give_amount = 1001 * E8;
    expect(() => { E!.take(T!); }).toThrow("changed amount"); because("not the ones you reviewed");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.get_token = VUSDC;
    expect(() => { E!.take(T!); }).toThrow("changed token"); because("not the ones you reviewed");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.maker = OTHER;
    expect(() => { E!.take(T!); }).toThrow("changed maker"); because("not the ones you reviewed");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.maker = null;
    expect(() => { E!.take(T!); }).toThrow("no maker"); because("not the ones you reviewed");
    T = takeArgs(d, TAKER, f.fee_give + 1, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow("wrong give fee"); because("fees are not");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get - 1);
    expect(() => { E!.take(T!); }).toThrow("wrong get fee"); because("fees are not");
    T = takeArgs(d, TAKER, 0, 0);
    expect(() => { E!.take(T!); }).toThrow("no fee"); because("fees are not");
    signer(OTHER);
    T = takeArgs(d, OTHER, f.fee_give, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow("not the named taker"); because("only for one wallet");
    T = takeArgs(d, MAKER, f.fee_give, f.fee_get);
    signer(MAKER);
    expect(() => { E!.take(T!); }).toThrow("maker takes own deal"); because("can't take their own");
    nobody();
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow("not signed by the taker"); because("not signed by the taker");
    signer(TAKER);
    viaContract(OTHER);
    expect(() => { E!.take(T!); }).toThrow("through another contract"); because("through another contract");
    direct();
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.id = 2;
    expect(() => { E!.take(T!); }).toThrow("no deal 2 (AB-101)"); because("no deal with that number");
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get); T!.id = 0;
    expect(() => { E!.take(T!); }).toThrow("no deal 0"); because("no deal with that number");
    at(d.deadline);
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow("deadline passed"); because("deadline has passed");
    at(d.deadline - 1);
    take(E!, d, TAKER);
    expect(() => { E!.take(T!); }).toThrow("already taken"); because("already closed");
  });

  it("take refuses a get token that shorts the maker, or moves the escrow's balance; a give token that shorts the taker", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 1000 * E8, VUSDT, 100 * E8));
    const f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    T = takeArgs(d, TAKER, f.fee_give, f.fee_get);
    signer(TAKER);
    // maker receives 1 less
    balAnswer(0); balAnswer(0); okAnswer(); balAnswer(100 * E8 - 1); flush();
    expect(() => { E!.take(T!); }).toThrow("short maker"); because("maker would not receive");
    // the escrow's own vUSDT balance moved
    balAnswer(0); balAnswer(0); okAnswer(); balAnswer(100 * E8); okAnswer(); balAnswer(5); flush();
    expect(() => { E!.take(T!); }).toThrow("escrow balance moved"); because("moved the escrow");
    // the taker is shorted on the give side
    balAnswer(0); balAnswer(0); okAnswer(); balAnswer(100 * E8); okAnswer(); balAnswer(0);
    balAnswer(1000 * E8); balAnswer(0); okAnswer(); balAnswer(1000 * E8 - (1000 * E8 - f.fee_give)); balAnswer(1); flush();
    expect(() => { E!.take(T!); }).toThrow("short taker"); because("taker would not receive");
    // a refused transfer
    balAnswer(0); balAnswer(0); refuseAnswer("no allowance"); flush();
    expect(() => { E!.take(T!); }).toThrow("refused transfer"); because("no allowance");
    expect(E!.get_deal(new escrow.deal_id_args(1)).state).toBe(1);
  });

  it("cancel: the maker any time, anyone after the deadline, always back to the maker", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 400 * E8, VUSDT, 1));
    signer(OTHER);
    ID = d.id;
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow("stranger before the deadline"); because("not signed by the maker");
    signer(MAKER);
    queueCancel(d, MAKER); flush();
    const c = E!.cancel(new escrow.deal_id_args(ID));
    MockVM.commitTransaction();
    expect(c.state).toBe(3);
    expect(transfersMade()[0]).toBe(xfer(KOIN, CONTRACT_ID, MAKER, 400 * E8));
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow("already cancelled"); because("already closed");
    const d2 = makeDeal(E!, createArgs(KOIN, 300 * E8, VUSDT, 1));
    at(d2.deadline);
    nobody();
    queueCancel(d2, MAKER); flush();
    const c2 = E!.cancel(new escrow.deal_id_args(d2.id));
    expect(b58(c2.cancelled_to)).toBe(b58(MAKER));
    expect(transfersMade()[0]).toBe(xfer(KOIN, CONTRACT_ID, MAKER, 300 * E8));
  });

  it("cancel_to: maker only, to another wallet, not the escrow", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 400 * E8, VUSDT, 1));
    ID = d.id;
    signer(OTHER);
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, OTHER)); }).toThrow("stranger"); because("not signed by the maker");
    at(d.deadline + DAY);
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, OTHER)); }).toThrow("stranger after the deadline"); because("not signed by the maker");
    signer(MAKER);
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, CONTRACT_ID)); }).toThrow("to the escrow"); because("Koinos address");
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, new Uint8Array(0))); }).toThrow("to nowhere"); because("Koinos address");
    queueCancel(d, OTHER); flush();
    const c = E!.cancel_to(new escrow.cancel_to_args(ID, OTHER));
    expect(b58(c.cancelled_to)).toBe(b58(OTHER));
    expect(transfersMade()[0]).toBe(xfer(KOIN, CONTRACT_ID, OTHER, 400 * E8));
  });

  it("a cancel back to the maker works even with a token that taxes transfers out (never stuck)", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 400 * E8, VUSDT, 1));
    signer(MAKER);
    // the escrow's balance drops by exactly the amount; the maker's own receipt is not checked
    balAnswer(400 * E8); okAnswer(); balAnswer(0); flush();
    expect(E!.cancel(new escrow.deal_id_args(d.id)).state).toBe(3);
  });

  it("busy lock: a call back in during the same transaction is refused; a later transaction is not blocked (AB-113)", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 400 * E8, VUSDT, 1));
    // a lock left by this same transaction (as during a token's callback) refuses
    signer(MAKER);
    const l = new escrow.busy_lock(); l.transaction = bytes(TXID); E!.lock.put(l);
    ID = d.id;
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow("busy"); because("busy");
    // a lock left by another transaction does not block
    tx(null, null, TXID2);
    queueCancel(d, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(ID)).state).toBe(3);
  });

  it("lists: by account (maker always, named taker only once taken, AB-111) and all deals both ways", () => {
    const e = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, TAKER, 1000 * E8);
    makeDeal(e, createArgs(KOIN, 1 * E8, VUSDT, 1 * E8, TAKER));
    const d2 = makeDeal(e, createArgs(KOIN, 2 * E8, VUSDT, 2 * E8));
    makeDeal(e, createArgs(KOIN, 3 * E8, VUSDT, 3 * E8));
    expect(e.get_account_deals(new escrow.account_list_args(TAKER, 0, 0, false)).deals.length).toBe(0);
    take(e, d2, TAKER);
    const t = e.get_account_deals(new escrow.account_list_args(TAKER, 0, 0, false));
    expect(t.deals.length).toBe(1);
    expect(t.deals[0].id).toBe(2);
    const m = e.get_account_deals(new escrow.account_list_args(MAKER, 0, 2, true));
    expect(m.deals.length).toBe(2);
    expect(m.deals[0].id).toBe(3);
    expect(m.deals[1].id).toBe(2);
    const m2 = e.get_account_deals(new escrow.account_list_args(MAKER, 2, 5, false));
    expect(m2.deals.length).toBe(2);
    expect(m2.deals[0].id).toBe(2);
    const all = e.get_deals(new escrow.list_args(0, 0, true));
    expect(all.deals.length).toBe(3);
    expect(all.deals[0].id).toBe(3);
    const from2 = e.get_deals(new escrow.list_args(2, 1, false));
    expect(from2.deals.length).toBe(1);
    expect(from2.deals[0].id).toBe(2);
  });
});
