// RUN 6 audit. AB-284: only a record really stored at number count + 1 tells `id <= count` from `id <= count + 1` (an
// empty slot is refused by the second check with the same words, so swaplock-rs5.spec.ts could not see the difference).
// AB-281: with the published settings (KOIN only, at most 1,000 KOIN a claim) a large claim keeps exactly the cap.
import { MockVM } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";
import { CONTRACT_ID, FEE_TO, SENDER, RECEIVER, OTHER, KOIN, VUSDT, E8, DAY, at, now, bal, setBal, signer, nobody, settings, fresh, lockArgs, makeLock, queuePayOut, flush, secretOf, because } from "./helpers";

// closures in AssemblyScript can't capture locals: calls that must be refused go through these
let C: SwapLock | null = null;
const SECRET = secretOf(92);
const CAP: u64 = 1000 * E8; // js/pools-config.js koinosSwapLock

function idKey(id: u64): Uint8Array {
  const k = new Uint8Array(8);
  for (let i = 0; i < 8; i++) k[i] = u8((id >> (u64(56) - u64(i) * 8)) & 0xff);
  return k;
}

function claimed(amount: u64, fee: u64): void {
  const c = fresh(settings(FEE_TO, 15, [KOIN], [CAP], [KOIN]));
  setBal(KOIN, SENDER, amount);
  const l = makeLock(c, lockArgs(KOIN, amount, SECRET));
  nobody();
  queuePayOut(KOIN, RECEIVER, amount, fee);
  flush();
  const r = c.claim(new swaplock.claim_args(l.id, SECRET));
  MockVM.commitTransaction();
  expect(r.fee).toBe(fee);
  expect(r.received).toBe(amount - fee);
  expect(bal(KOIN, RECEIVER)).toBe(amount - fee);
  expect(bal(KOIN, CONTRACT_ID)).toBe(fee);
  expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(fee);
}

describe("swap lock: a record planted at count + 1 (AB-284)", () => {
  it("is never read, claimed or refunded", () => {
    C = fresh();
    makeLock(C!, lockArgs(KOIN, 10 * E8, secretOf(91)));
    makeLock(C!, lockArgs(KOIN, 10 * E8, SECRET));
    MockVM.commitTransaction();
    expect(C!.get_info().lock_count).toBe(2);
    const p = C!.get_lock(new swaplock.lock_id_args(2));
    p.id = 3; // a complete open lock at number 3, as if left in storage from before the set-up
    C!.locks.put(idKey(3), p);
    MockVM.commitTransaction();
    expect(C!.locks.get(idKey(3))!.id).toBe(3); // it really is there
    nobody();
    expect(() => { C!.get_lock(new swaplock.lock_id_args(3)); }).toThrow("get_lock 3"); because("no lock with that number");
    expect(() => { C!.claim(new swaplock.claim_args(3, SECRET)); }).toThrow("claim 3"); because("no lock with that number");
    signer(RECEIVER);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(3, SECRET, OTHER)); }).toThrow("claim_to 3"); because("no lock with that number");
    at(now() + 8 * DAY);
    signer(SENDER);
    expect(() => { C!.refund(new swaplock.lock_id_args(3)); }).toThrow("refund 3"); because("no lock with that number");
    expect(() => { C!.refund_to(new swaplock.refund_to_args(3, OTHER)); }).toThrow("refund_to 3"); because("no lock with that number");
  });
});

describe("swap lock: the published KOIN cap (AB-281)", () => {
  it("a claim of 10,000,000 KOIN keeps exactly 1,000 KOIN", () => { claimed(10000000 * E8, CAP); });
  it("a claim of 100,000 KOIN keeps the plain 0.15% (150 KOIN)", () => { claimed(100000 * E8, 150 * E8); });
  it("the cap starts exactly where 0.15% passes it", () => {
    const c = fresh(settings(FEE_TO, 15, [KOIN], [CAP], [KOIN]));
    const edge: u64 = 66666666666667; // the first amount whose 0.15% rounds down to 1,000 KOIN
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, edge - 1)).value).toBe(CAP - 1);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, edge)).value).toBe(CAP);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, edge * 100)).value).toBe(CAP);
  });
  it("only KOIN can be locked", () => {
    C = fresh(settings(FEE_TO, 15, [KOIN], [CAP], [KOIN]));
    signer(SENDER);
    expect(() => { C!.lock(lockArgs(VUSDT, 10 * E8, SECRET)); }).toThrow("vUSDT");
  });
});
