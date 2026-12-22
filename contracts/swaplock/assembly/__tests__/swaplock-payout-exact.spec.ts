// Every way tokens leave the lock takes exactly the amount out of it, or the whole call is refused and nothing changes.
// The mocked token took a normal lock, and only afterwards starts to charge the lock extra when it pays one
// wallet. Another lock is open in the same token, so an extra charge would come out of someone else's tokens.
import { MockVM } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";
import { CONTRACT_ID, FEE_TO, SENDER, RECEIVER, OTHER, OTHER2, KOIN, E8, DAY, T0, at, bal, setBal, signer, nobody, fresh, lockArgs, makeLock, queueSend, balAnswer, okAnswer, flush, secretOf, because } from "./helpers";

// closures in AssemblyScript can't capture locals: calls that must be refused go through these
let C: SwapLock | null = null;
let ID: u64 = 0;
const SECRET = secretOf(77);
const AMT: u64 = 1000 * E8, FEE: u64 = 15 * E8 / 10;

function start(): SwapLock {
  const c = fresh();
  setBal(KOIN, SENDER, AMT);
  setBal(KOIN, OTHER, AMT);
  ID = makeLock(c, lockArgs(KOIN, AMT, SECRET)).id;
  makeLock(c, lockArgs(KOIN, AMT, secretOf(78), 72, OTHER, OTHER2)); // must stay backed
  C = c;
  return c;
}
/** The token's answers when paying `to` takes `extra` more (or, below 0, less) than `sent` out of the lock. */
function odd(to: Uint8Array, sent: u64, extra: i64): void {
  const held = bal(KOIN, CONTRACT_ID), had = bal(KOIN, to);
  balAnswer(held); balAnswer(had); okAnswer(); balAnswer(held - sent - u64(extra)); balAnswer(had + sent);
  flush();
}
function untouched(c: SwapLock, kept: u64, owed: u64): void {
  because("more or less than the amount");
  expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(kept, "kept fees");
  expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(owed, "owed");
}

describe("swap lock: a payout takes exactly the amount out of the lock", () => {
  it("claim: one unit too much or too little is refused; claim_to another wallet still works", () => {
    const c = start();
    nobody();
    odd(RECEIVER, AMT - FEE, 1);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SECRET)); }).toThrow("too much"); untouched(c, 0, 2 * AMT);
    odd(RECEIVER, AMT - FEE, -1);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SECRET)); }).toThrow("too little"); untouched(c, 0, 2 * AMT);
    expect(c.get_lock(new swaplock.lock_id_args(ID)).state).toBe(1);
    signer(RECEIVER);
    queueSend(KOIN, OTHER2, AMT - FEE); flush();
    expect(c.claim_to(new swaplock.claim_to_args(ID, SECRET, OTHER2)).state).toBe(2);
    MockVM.commitTransaction();
    expect(bal(KOIN, CONTRACT_ID)).toBe(AMT + FEE);
  });

  it("claim_to: one unit too much or too little is refused", () => {
    const c = start();
    signer(RECEIVER);
    odd(OTHER2, AMT - FEE, 1);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SECRET, OTHER2)); }).toThrow("too much"); untouched(c, 0, 2 * AMT);
    odd(OTHER2, AMT - FEE, -1);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SECRET, OTHER2)); }).toThrow("too little"); untouched(c, 0, 2 * AMT);
  });

  it("refund: one unit too much or too little is refused; refund_to another wallet still works", () => {
    const c = start();
    at(T0 + 3 * DAY);
    nobody();
    odd(SENDER, AMT, 1);
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("too much"); untouched(c, 0, 2 * AMT);
    odd(SENDER, AMT, -1);
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("too little"); untouched(c, 0, 2 * AMT);
    expect(c.get_lock(new swaplock.lock_id_args(ID)).state).toBe(1);
    signer(SENDER);
    queueSend(KOIN, OTHER2, AMT); flush();
    expect(c.refund_to(new swaplock.refund_to_args(ID, OTHER2)).state).toBe(3);
    MockVM.commitTransaction();
    expect(bal(KOIN, CONTRACT_ID)).toBe(AMT);
  });

  it("refund_to: one unit too much or too little is refused", () => {
    const c = start();
    at(T0 + 3 * DAY);
    signer(SENDER);
    odd(OTHER2, AMT, 1);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, OTHER2)); }).toThrow("too much"); untouched(c, 0, 2 * AMT);
    odd(OTHER2, AMT, -1);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, OTHER2)); }).toThrow("too little"); untouched(c, 0, 2 * AMT);
  });

  it("withdraw_fees: one unit too much or too little is refused and the fees stay kept", () => {
    const c = start();
    nobody();
    queueSend(KOIN, RECEIVER, AMT - FEE); flush();
    c.claim(new swaplock.claim_args(ID, SECRET));
    MockVM.commitTransaction();
    odd(FEE_TO, FEE, 1);
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("too much"); untouched(c, FEE, AMT + FEE);
    odd(FEE_TO, FEE, -1);
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("too little"); untouched(c, FEE, AMT + FEE);
  });
});
