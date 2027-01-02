// A random model test: a seeded run of locks, claims, claim_tos, refunds, refund_tos and time jumps, with a small
// model of what must be true. After every step: the contract holds exactly the open locks' amounts plus the kept
// fees of each token, the kept fees are exactly what the model expects (0.15%, capped on the stablecoins, never on
// refunds, never when the fee wallet is paid), withdrawals send exactly the kept fees, every
// closed lock stays closed, and every refused call left nothing behind. One seed per spec file (as-pect runs out of
// memory after a few hundred refused calls in one file).
import { MockVM } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";
import {
  CONTRACT_ID, SENDER, RECEIVER, OTHER, OTHER2, FEE_TO, KOIN, VUSDT, E8, HOUR, DAY, T0, at, now, signer, nobody, fresh,
  secretOf, hashOf, flush, bal, setBal, b58, lockArgs, queueLock, queuePayOut, queueSend, because,
} from "./helpers";

class Rng {
  s: u64;
  constructor(seed: u64) { this.s = seed * 6364136223846793005 + 1442695040888963407; }
  next(): u64 { this.s ^= this.s << 13; this.s ^= this.s >> 7; this.s ^= this.s << 17; return this.s; }
  below(n: u64): u64 { return this.next() % n; }
}

class M { id: u64 = 0; sender: Uint8Array = new Uint8Array(0); receiver: Uint8Array = new Uint8Array(0); token: Uint8Array = new Uint8Array(0); amount: u64 = 0; secret: u32 = 0; deadline: u64 = 0; state: u32 = 1; }

const PEOPLE: Uint8Array[] = [SENDER, RECEIVER, OTHER, OTHER2, FEE_TO];
const CAP: u64 = 30 * E8;

let C: SwapLock | null = null;
let ARGS: swaplock.lock_args | null = null;
let CA: swaplock.claim_args | null = null;
let CTA: swaplock.claim_to_args | null = null;
let RA: swaplock.lock_id_args | null = null;
let RTA: swaplock.refund_to_args | null = null;
let WT: Uint8Array = new Uint8Array(0);

function feeOf(token: Uint8Array, amount: u64): u64 {
  let f = (amount / 10000) * 15 + ((amount % 10000) * 15) / 10000;
  if (b58(token) == b58(VUSDT) && f > CAP) f = CAP;
  return f;
}

export function runRandom(seed: u64, steps: i32): void {
  const r = new Rng(seed);
  const c = fresh();
  C = c;
  const model: M[] = [];
  let feesKoin: u64 = 0, feesUsdt: u64 = 0, keptK: u64 = 0, keptU: u64 = 0, withdrawals = 0;
  let nextSecret: u32 = seed as u32 * 1000;
  for (let i = 0; i < PEOPLE.length; i++) { setBal(KOIN, PEOPLE[i], 1000000000 * E8); setBal(VUSDT, PEOPLE[i], 1000000 * E8); }
  let refused = 0, claims = 0, refunds = 0, capped = 0;

  for (let step = 0; step < steps; step++) {
    const op = r.below(10);
    if (op < 4 || model.length == 0) {
      // lock
      const s = PEOPLE[i32(r.below(5))];
      let rc = PEOPLE[i32(r.below(5))];
      if (b58(rc) == b58(s)) rc = PEOPLE[(PEOPLE.indexOf(s) + 1) % 5];
      const tok = r.below(2) == 0 ? KOIN : VUSDT;
      const amt = r.below(4) == 0 ? 1 + r.below(1000) : 1 + r.below(50000 * E8);
      const hours = 1 + r.below(7 * 24);
      const sec = ++nextSecret;
      const a = lockArgs(tok, amt, secretOf(sec), hours, s, rc);
      signer(s);
      queueLock(tok, s, amt);
      flush();
      const l = c.lock(a);
      MockVM.commitTransaction();
      const m = new M(); m.id = l.id; m.sender = s; m.receiver = rc; m.token = tok; m.amount = amt; m.secret = sec; m.deadline = a.deadline;
      model.push(m);
      expect(l.id).toBe(model.length as u64);
      // AB-149: the same sender may not lock with this secret again
      if (r.below(8) == 0 && refused < 150) {
        ARGS = lockArgs(tok, amt, secretOf(sec), 2, s, rc);
        expect(() => { C!.lock(ARGS!); }).toThrow("reused hashlock"); because("one lock per secret");
        refused++;
      }
    } else if (op < 7) {
      // claim or claim_to
      const m = model[i32(r.below(model.length))];
      const open = m.state == 1 && now() < m.deadline;
      if (!open || r.below(6) == 0) {
        if (refused < 150) {
          nobody();
          CA = new swaplock.claim_args(m.id, secretOf(open ? m.secret + 7777 : m.secret));
          expect(() => { C!.claim(CA!); }).toThrow("claim refused"); because(open ? "wrong secret" : (m.state != 1 ? "already closed" : "deadline has passed"));
          refused++;
        }
      } else {
        const toOther = r.below(3) == 0;
        const to = toOther ? PEOPLE[i32(r.below(5))] : m.receiver;
        const fee = feeOf(m.token, m.amount);
        const paid = b58(to) == b58(FEE_TO) ? 0 : fee;
        const toBefore = bal(m.token, to);
        queuePayOut(m.token, to, m.amount, fee);
        flush();
        let l: swaplock.lock;
        if (toOther) { signer(m.receiver); l = c.claim_to(new swaplock.claim_to_args(m.id, secretOf(m.secret), to)); }
        else { nobody(); l = c.claim(new swaplock.claim_args(m.id, secretOf(m.secret))); }
        MockVM.commitTransaction();
        expect(l.state).toBe(2);
        expect(l.fee).toBe(paid);
        expect(l.received).toBe(m.amount - paid);
        expect(bal(m.token, to) - toBefore).toBe(m.amount - paid);
        if (b58(m.token) == b58(KOIN)) { feesKoin += paid; keptK += paid; } else { feesUsdt += paid; keptU += paid; }
        m.state = 2;
        claims++;
        if (fee == CAP) capped++;
      }
    } else if (op == 9 && r.below(3) == 0) {
      // withdraw the kept fees of one token
      const tok = r.below(2) == 0 ? KOIN : VUSDT;
      const kept = b58(tok) == b58(KOIN) ? keptK : keptU;
      if (kept == 0) {
        if (refused < 150) {
          WT = tok;
          expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(WT)); }).toThrow("nothing kept"); because("no fees kept");
          refused++;
        }
      } else {
        const fb = bal(tok, FEE_TO);
        nobody();
        queueSend(tok, FEE_TO, kept);
        flush();
        const e = c.withdraw_fees(new swaplock.fee_token_args(tok));
        MockVM.commitTransaction();
        expect(e.amount).toBe(kept);
        expect(bal(tok, FEE_TO) - fb).toBe(kept);
        if (b58(tok) == b58(KOIN)) keptK = 0; else keptU = 0;
        withdrawals++;
      }
    } else if (op < 9) {
      // refund or refund_to
      const m = model[i32(r.below(model.length))];
      const due = m.state == 1 && now() >= m.deadline;
      if (!due) {
        if (refused < 150) {
          nobody();
          RA = new swaplock.lock_id_args(m.id);
          expect(() => { C!.refund(RA!); }).toThrow("refund refused"); because(m.state != 1 ? "already closed" : "not yet");
          refused++;
        }
      } else {
        const toOther = r.below(3) == 0;
        const to = toOther ? PEOPLE[i32(r.below(5))] : m.sender;
        const before = bal(m.token, to);
        queuePayOut(m.token, to, m.amount, 0);
        flush();
        let l: swaplock.lock;
        if (toOther) { signer(m.sender); l = c.refund_to(new swaplock.refund_to_args(m.id, to)); }
        else { nobody(); l = c.refund(new swaplock.lock_id_args(m.id)); }
        MockVM.commitTransaction();
        expect(l.state).toBe(3);
        expect(l.fee).toBe(0);
        expect(bal(m.token, to) - before).toBe(m.amount);
        m.state = 3;
        refunds++;
      }
    } else {
      // time moves on
      at(now() + 1 + r.below(r.below(4) == 0 ? 3 * DAY : 6 * HOUR));
    }

    // the checks
    let openK: u64 = 0, openU: u64 = 0;
    for (let k = 0; k < model.length; k++) {
      if (model[k].state != 1) continue;
      if (b58(model[k].token) == b58(KOIN)) openK += model[k].amount; else openU += model[k].amount;
    }
    expect(bal(KOIN, CONTRACT_ID)).toBe(openK + keptK, "KOIN backing at step " + step.toString());
    expect(bal(VUSDT, CONTRACT_ID)).toBe(openU + keptU, "vUSDT backing at step " + step.toString());
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(keptK);
    expect(c.get_kept_fees(new swaplock.fee_token_args(VUSDT)).value).toBe(keptU);
    expect(c.get_info().lock_count).toBe(model.length as u64);
    if (step % 25 == 0 || step == steps - 1) {
      for (let k = 0; k < model.length; k++) {
        const g = c.get_lock(new swaplock.lock_id_args(model[k].id));
        expect(g.state).toBe(model[k].state);
        expect(g.amount).toBe(model[k].amount);
      }
    }
  }
  // the run really did the things it checks
  expect(claims >= 15).toBe(true, "claims " + claims.toString());
  expect(refunds >= 3).toBe(true, "refunds " + refunds.toString());
  expect(capped >= 1).toBe(true, "capped fees " + capped.toString());
  expect(refused >= 10).toBe(true, "refused " + refused.toString());
  expect(withdrawals >= 1).toBe(true, "withdrawals " + withdrawals.toString());
  // fees: the fee wallet also locks, claims and refunds as a person here, so compare the fees each lock recorded
  let recK: u64 = 0, recU: u64 = 0;
  for (let k = 0; k < model.length; k++) {
    const g = c.get_lock(new swaplock.lock_id_args(model[k].id));
    if (b58(model[k].token) == b58(KOIN)) recK += g.fee; else recU += g.fee;
  }
  expect(recK).toBe(feesKoin);
  expect(recU).toBe(feesUsdt);
  // every token is still accounted for (no payout used a wrong amount)
  let totalK: u64 = 0, totalU: u64 = 0;
  for (let i = 0; i < PEOPLE.length; i++) { totalK += bal(KOIN, PEOPLE[i]); totalU += bal(VUSDT, PEOPLE[i]); }
  totalK += bal(KOIN, CONTRACT_ID); totalU += bal(VUSDT, CONTRACT_ID);
  expect(totalK).toBe(5 * 1000000000 * E8);
  expect(totalU).toBe(5 * 1000000 * E8);
}
