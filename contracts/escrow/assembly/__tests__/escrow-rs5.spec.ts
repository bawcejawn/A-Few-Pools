// RUN 5 audit fixes for the escrow:
//  AB-170: initialize only with all three authorize flags on the upload and on empty storage;
//  AB-172: an announced upload goes in only when no deal is open;
//  AB-173: the event sent at the upload says "applied" (not "cancelled") and names the code that went in;
//  AB-176: two uploads of the escrow in one transaction are refused; deal number count + 1 is "no deal".
import { MockVM, Protobuf, System, authority, chain } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, OWNER, MAKER, TAKER, OTHER, KOIN, VUSDT, E8, DAY, T0, SIG_CONTRACT,
  at, tx, signer, reset, fresh, stdSettings, createArgs, makeDeal, queueCancel, queueTake, takeArgs, flush, setBal, b58, because, FEE_TO,
  uploadTx, upgradeArgs, uploadOp, twoUploads, codeSha, NEW_CODE,
} from "./helpers";

let E: Escrow | null = null;
let NEXT: u64 = 0;
let TK: escrow.take_args | null = null;
const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
function uploadOk(e: Escrow): bool { signer(OWNER); return e.authorize(upload()).value; }
function init(e: Escrow): void { e.initialize(new escrow.initialize_args(OWNER, stdSettings())); }
function announceAndWait(e: Escrow): void {
  signer(OWNER);
  e.announce_upgrade(upgradeArgs());
  MockVM.commitTransaction();
  at(T0 + DAY);
}
// plant a raw record in one of the escrow's storage spaces, as earlier code at this address could have
function plant(space: u32, key: Uint8Array): void {
  System.putBytes(new chain.object_space(false, CONTRACT_ID, space), key, new Uint8Array(3));
  MockVM.commitTransaction();
}

describe("RUN 5 AB-170: initialize needs the three authorize flags and empty storage", () => {
  it("refused when any of the three flags is off on the escrow's upload", () => {
    reset(); E = new Escrow();
    uploadTx(OWNER, SIG_CONTRACT, CONTRACT_ID, false, true, true);
    expect(() => { init(E!); }).toThrow(); because("all three authorize flags on");
    uploadTx(OWNER, SIG_CONTRACT, CONTRACT_ID, true, false, true);
    expect(() => { init(E!); }).toThrow(); because("all three authorize flags on");
    uploadTx(OWNER, SIG_CONTRACT, CONTRACT_ID, true, true, false);
    expect(() => { init(E!); }).toThrow(); because("all three authorize flags on");
    uploadTx(OWNER, SIG_CONTRACT);
    init(E!);
    MockVM.commitTransaction();
    expect(b58(E!.get_owner().value)).toBe(b58(OWNER));
  });

  it("refused when anything is stored at the address already, in any of its storage spaces (planted deals, counters, roles)", () => {
    for (let space: u32 = 0; space <= 13; space++) {
      reset(); E = new Escrow();
      // a single-value space uses the empty key, a map a real key: plant both kinds
      plant(space, space % 2 == 0 ? new Uint8Array(0) : new Uint8Array(8));
      uploadTx(OWNER, SIG_CONTRACT);
      expect(() => { init(E!); }).toThrow();
      // space 4 holds the owner: a planted owner already reads as "initialized" (refused before the storage check)
      if (space != 4) because("storage is not empty");
    }
  });
});

describe("RUN 5 AB-172 + AB-173: the upload waits for every deal to close, and its event names the code", () => {
  it("an open deal blocks the announced upload; once it is closed the upload goes in and the event says applied", () => {
    E = fresh();
    setBal(KOIN, MAKER, 10 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 2, VUSDT, 1));
    expect(E!.get_open_total().value).toBe(1);
    announceAndWait(E!);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    // anyone may return an open deal to its maker while an upgrade is announced (AB-160): here a stranger does
    signer(OTHER);
    queueCancel(d, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(d.id)).state).toBe(3);
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(0);
    MockVM.clearEvents();
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(true);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("escrow.upgrade_event");
    const e = Protobuf.decode<escrow.upgrade_event>(ev[0].data!, escrow.upgrade_event.decode);
    expect(e.applied).toBe(true);
    expect(e.cancelled).toBe(false);
    expect(b58(e.code_sha256)).toBe(b58(codeSha(NEW_CODE)));
    expect(e.announced_at).toBe(T0);
  });

  it("the open total counts every maker and goes down on cancel", () => {
    E = fresh();
    setBal(KOIN, MAKER, 10 * E8);
    makeDeal(E!, createArgs(KOIN, 2, VUSDT, 1));
    const d2 = makeDeal(E!, createArgs(KOIN, 3, VUSDT, 1));
    expect(E!.get_open_total().value).toBe(2);
    signer(MAKER);
    queueCancel(d2, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(d2.id));
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(1);
  });
});

describe("RUN 5 AB-172 (review): every way a deal closes lowers the open total", () => {
  it("take, cancel and cancel_to each lower it by one; at 0 the announced upload goes in again", () => {
    E = fresh();
    setBal(KOIN, MAKER, 10 * E8);
    const d1 = makeDeal(E!, createArgs(KOIN, 2, VUSDT, 1));
    const d2 = makeDeal(E!, createArgs(KOIN, 3, VUSDT, 1));
    const d3 = makeDeal(E!, createArgs(KOIN, 4, VUSDT, 1));
    expect(E!.get_open_total().value).toBe(3);
    announceAndWait(E!);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    // take
    setBal(VUSDT, TAKER, 10 * E8);
    const f = E!.get_take_fees(new escrow.take_fees_args(d1.id, TAKER));
    tx(); signer(TAKER);
    queueTake(d1, TAKER, f.fee_give, f.fee_get, FEE_TO); flush();
    E!.take(takeArgs(d1, TAKER, f.fee_give, f.fee_get));
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(2);
    // cancel_to
    signer(MAKER);
    queueCancel(d2, OTHER); flush();
    E!.cancel_to(new escrow.cancel_to_args(d2.id, OTHER));
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(1);
    // cancel
    signer(MAKER);
    queueCancel(d3, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(d3.id));
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(0);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(true);
  });
});

describe("RUN 5 AB-176: two uploads in one transaction; deal number count + 1", () => {
  it("authorize refuses a transaction holding two uploads of the escrow, even the announced code twice", () => {
    E = fresh();
    announceAndWait(E!);
    tx(OWNER, SIG_CONTRACT); twoUploads(NEW_CODE);
    expect(uploadOk(E!)).toBe(false);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(true);
  });

  it("take, cancel and cancel_to on the next unissued deal number say there is no such deal", () => {
    E = fresh();
    setBal(KOIN, MAKER, 10 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 2, VUSDT, 1));
    NEXT = d.id + 1;
    signer(TAKER);
    TK = takeArgs(d, TAKER, 0, 0); TK!.id = NEXT;
    expect(() => { E!.take(TK!); }).toThrow(); because("no deal with that number");
    signer(MAKER);
    expect(() => { E!.cancel(new escrow.deal_id_args(NEXT)); }).toThrow(); because("no deal with that number");
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(NEXT, MAKER)); }).toThrow(); because("no deal with that number");
  });
});
