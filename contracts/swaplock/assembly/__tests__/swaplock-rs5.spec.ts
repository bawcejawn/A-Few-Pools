// AB-190: claim, claim_to, refund, refund_to (and get_lock) name a lock by number. Only numbers 1..count exist: the number right
// after the last lock (count + 1), 0 and the largest number must all be refused with "no lock with that number",
// even when the secret is right, the deadline has passed and the caller is the sender.
import { MockVM } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";
import { SENDER, OTHER, KOIN, E8, DAY, at, now, nobody, signer, fresh, lockArgs, makeLock, secretOf, because } from "./helpers";

// closures in AssemblyScript can't capture locals: calls that must be refused go through these
let C: SwapLock | null = null;
let ID: u64 = 0;
const SECRET = secretOf(90);

function setup(): void {
  C = fresh();
  makeLock(C!, lockArgs(KOIN, 10 * E8, secretOf(91)));
  makeLock(C!, lockArgs(KOIN, 10 * E8, SECRET));
}

function refusedEverywhere(id: u64): void {
  ID = id;
  nobody();
  expect(() => { C!.claim(new swaplock.claim_args(ID, SECRET)); }).toThrow("claim " + ID.toString());
  because("no lock with that number");
  expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SECRET, OTHER)); }).toThrow("claim_to " + ID.toString());
  because("no lock with that number");
  at(now() + 8 * DAY); // every real lock's deadline has passed
  signer(SENDER);
  expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("refund " + ID.toString());
  because("no lock with that number");
  expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, OTHER)); }).toThrow("refund_to " + ID.toString());
  because("no lock with that number");
  expect(() => { C!.get_lock(new swaplock.lock_id_args(ID)); }).toThrow("get_lock " + ID.toString());
  because("no lock with that number");
}

describe("swap lock: lock numbers (AB-190)", () => {
  it("the number right after the last lock (count + 1) is refused by claim, claim_to, refund and refund_to", () => {
    setup();
    expect(C!.get_info().lock_count).toBe(2);
    refusedEverywhere(3);
  });

  it("lock 0 and the largest number are refused the same way", () => {
    setup();
    refusedEverywhere(0);
    setup();
    refusedEverywhere(u64.MAX_VALUE);
  });

  it("a real lock number still works after the refusals (nothing was changed)", () => {
    setup();
    refusedEverywhere(3);
    expect(C!.get_info().lock_count).toBe(2);
    MockVM.commitTransaction();
    const l = C!.get_lock(new swaplock.lock_id_args(2));
    expect(l.id).toBe(2);
    expect(l.amount).toBe(10 * E8);
  });
});
