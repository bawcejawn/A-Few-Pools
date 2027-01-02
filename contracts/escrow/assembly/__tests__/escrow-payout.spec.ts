// A token can take its tax from the SENDER, on top of the amount, and can start doing so after a deal was made or only
// for some receivers. The escrow holds many deals in one token, so every way out (take, its fee, cancel, cancel_to)
// must refuse unless exactly the amount left: otherwise one deal would be paid with another deal's coins.
import { MockVM } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, MAKER, TAKER, OTHER, KOIN, VUSDT, E8, signer, fresh, createArgs, makeDeal, takeArgs, flush, because,
  setBal, bal, okAnswer, balAnswer,
} from "./helpers";

let E: Escrow | null = null;
let T: escrow.take_args | null = null;
const GIVE: u64 = 400 * E8, HELD: u64 = 2 * GIVE; // two deals in the same token

function twoDeals(): escrow.take_fees {
  E = fresh();
  setBal(KOIN, MAKER, 1000 * E8);
  const d = makeDeal(E!, createArgs(KOIN, GIVE, VUSDT, 100 * E8));
  makeDeal(E!, createArgs(KOIN, GIVE, VUSDT, 100 * E8));
  expect(bal(KOIN, CONTRACT_ID)).toBe(HELD);
  const f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
  T = takeArgs(d, TAKER, f.fee_give, f.fee_get);
  return f;
}
function getSideOk(): void { balAnswer(0); balAnswer(0); okAnswer(); balAnswer(100 * E8); okAnswer(); balAnswer(0); }
function untouched(): void {
  expect(E!.get_deal(new escrow.deal_id_args(1)).state).toBe(1);
  expect(E!.get_deal(new escrow.deal_id_args(2)).state).toBe(1);
}

describe("a token that charges the escrow on top of a payout", () => {
  it("take: refused when more (or less) than the taker's part leaves", () => {
    const f = twoDeals();
    const net = GIVE - f.fee_give;
    signer(TAKER);
    getSideOk(); balAnswer(HELD); balAnswer(0); okAnswer(); balAnswer(HELD - net - net / 20); flush();
    expect(() => { E!.take(T!); }).toThrow("5% on top"); because("took more than the amount sent");
    getSideOk(); balAnswer(HELD); balAnswer(0); okAnswer(); balAnswer(HELD - net - 1); flush();
    expect(() => { E!.take(T!); }).toThrow("1 unit on top"); because("took more than the amount sent");
    getSideOk(); balAnswer(HELD); balAnswer(0); okAnswer(); balAnswer(HELD - net + 1); flush();
    expect(() => { E!.take(T!); }).toThrow("1 unit less"); because("took more than the amount sent");
    untouched();
  });

  it("take: refused when only the fee payment is charged on top", () => {
    const f = twoDeals();
    const net = GIVE - f.fee_give;
    expect(f.fee_give > 0).toBe(true);
    signer(TAKER);
    getSideOk(); balAnswer(HELD); balAnswer(0); okAnswer(); balAnswer(HELD - net); balAnswer(net);
    balAnswer(HELD - net); okAnswer(); balAnswer(HELD - GIVE - 1); flush();
    expect(() => { E!.take(T!); }).toThrow("fee charged on top"); because("took more than the amount sent");
    untouched();
  });

  it("cancel and cancel_to: refused too, and both work again once the token stops charging", () => {
    twoDeals();
    signer(MAKER);
    balAnswer(HELD); okAnswer(); balAnswer(HELD - GIVE - 1); flush();
    expect(() => { E!.cancel(new escrow.deal_id_args(1)); }).toThrow("cancel"); because("took more than the amount sent");
    balAnswer(HELD); okAnswer(); balAnswer(HELD - GIVE - GIVE / 20); flush();
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(1, OTHER)); }).toThrow("cancel_to"); because("took more than the amount sent");
    // the token pays its tax INTO the escrow (its tax wallet points here): less leaves than was sent, refused the same way
    balAnswer(HELD); okAnswer(); balAnswer(HELD - GIVE + GIVE / 20); flush();
    expect(() => { E!.cancel(new escrow.deal_id_args(1)); }).toThrow("cancel, less left"); because("took more than the amount sent");
    balAnswer(HELD); okAnswer(); balAnswer(HELD - GIVE + 1); flush();
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(1, OTHER)); }).toThrow("cancel_to, less left"); because("took more than the amount sent");
    untouched();
    MockVM.commitTransaction();
    balAnswer(HELD); okAnswer(); balAnswer(HELD - GIVE); flush();
    expect(E!.cancel(new escrow.deal_id_args(1)).state).toBe(3);
    MockVM.commitTransaction();
    balAnswer(GIVE); okAnswer(); balAnswer(0); flush();
    expect(E!.cancel_to(new escrow.cancel_to_args(2, OTHER)).state).toBe(3);
  });
});
