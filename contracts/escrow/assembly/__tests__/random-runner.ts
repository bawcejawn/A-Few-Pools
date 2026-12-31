// Stateful random test (one seed per spec file: as-pect runs out of memory after a few hundred refused calls in one
// file): several seeds x many random steps over creates, takes, cancels, cancel_to, pauses, token
// pauses, fee-setting changes, upgrade announcements and time jumps. A model in this file decides, independently of
// the contract, whether each step must succeed and what every token transfer must be. After EVERY step:
//  - for each token, what the escrow holds == the give amounts of its open deals (no deal can be short, nothing extra);
//  - every deal's state in the contract == the model's;
//  - the fee wallet has received exactly the fees the model computed (0.15% per side, 30 cap on the stablecoins,
//    nothing for the fee wallet itself, the old fee until a change is 24 hours old);
//  - the maker of every taken deal received exactly the price.
import { MockVM, authority } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, OWNER, GUARD, MAKER, TAKER, OTHER, FEE_TO, KOIN, VUSDT, VUSDC, VETH, E8, DAY, HOUR, T0,
  at, signer, nobody, fresh, settings, queueCreate, queueTake, queueCancel, takeArgs, flush, bal, setBal, b58,
  because, answers, upgradeArgs, OWNER2, tx, uploadOp, SIG_CONTRACT,
} from "./helpers";

const STEPS: i32 = 250;

let rngState: u32 = 1;
function rnd(): u32 { let x = rngState; x ^= x << 13; x ^= x >> 17; x ^= x << 5; rngState = x; return x; }
function below(n: u32): u32 { return rnd() % n; }
function chance(pct: u32): bool { return below(100) < pct; }

const TOKENS: Uint8Array[] = [KOIN, VUSDT, VUSDC, VETH];
const PEOPLE: Uint8Array[] = [MAKER, TAKER, OTHER, FEE_TO];

class MDeal {
  maker: i32 = 0; taker: i32 = -1; give: i32 = 0; get: i32 = 1;
  giveAmt: u64 = 0; getAmt: u64 = 0; deadline: u64 = 0; state: u32 = 1;
  parkedFor: u64 = 0; // the announcement it is parked for (AB-260)
}
let deals: MDeal[] = [];
let now: u64 = T0;
let paused = false;
let tokenPaused: bool[] = [false, false, false, false];
let upgradeAt: u64 = 0; let nextAnnounceAt: u64 = 0;
let openOf: i32[] = [0, 0, 0, 0];
let curBps: u32 = 15; let curFeeTo: i32 = 3; let curCapped: bool = true;
let pendBps: u32 = 0; let pendFeeTo: i32 = 3; let pendCapped: bool = true; let pendAt: u64 = 0;
let feesPaid: u64[] = [0, 0, 0, 0];
let makerGot: u64[] = [0, 0, 0, 0];
let lastPark: u64 = 0; let uploadsOk: i32 = 0; let uploadsWait: i32 = 0;
let step: i32 = 0; let seed: u32 = 0;

let E: Escrow | null = null;
let CA: escrow.create_args | null = null;
let TA: escrow.take_args | null = null;
let ID: u64 = 0;
let TO: Uint8Array = new Uint8Array(0);

function where(): string { return " (seed " + seed.toString() + " step " + step.toString() + ")"; }
function effective(): void { if (pendAt != 0 && now >= pendAt) { curBps = pendBps; curFeeTo = pendFeeTo; curCapped = pendCapped; pendAt = 0; } }
function feeOf(tok: i32, amt: u64): u64 {
  effective();
  let f = (amt * u64(curBps) + 9999) / 10000; // rounded up (AB-169); amounts here stay below 1e15, so this can't overflow
  if (curCapped && (tok == 1 || tok == 2) && f > 30 * E8) f = 30 * E8;
  return f;
}
function amount(): u64 {
  const r = below(6);
  if (r == 0) return 1;
  if (r == 1) return u64(below(10000)) + 1;
  if (r == 2) return 6666;
  if (r == 3) return u64(below(1000000)) * E8 / 100 + 1; // up to 10,000 whole tokens
  if (r == 4) return 100000 * E8 + u64(below(1000)); // big stablecoin-sized deals (cap applies)
  return u64(below(4000000000)) + 1;
}
function upgradeOpen(): bool { return upgradeAt != 0 && now <= upgradeAt + 8 * DAY; }
function nextAnnounce(): u64 { return upgradeAt != 0 && now > upgradeAt + 8 * DAY ? upgradeAt + 24 * DAY : nextAnnounceAt; } // open for 8 days: 16 days' wait (AB-175)
function isParked(m: MDeal): bool { return upgradeOpen() && m.parkedFor == upgradeAt; }

function check(): void {
  for (let t = 0; t < 4; t++) {
    let held: u64 = 0;
    for (let i = 0; i < deals.length; i++) if (deals[i].state == 1 && deals[i].give == t) held += deals[i].giveAmt;
    expect(bal(TOKENS[t], CONTRACT_ID)).toBe(held, "escrow holds exactly the open deals" + where());
    expect(bal(TOKENS[t], FEE_TO) - startFee[t]).toBe(feesPaid[t] + feeToAsSide[t], "fee wallet got exactly the fees" + where());
  }
  expect(E!.get_info().deal_count).toBe(u64(deals.length), "deal count" + where());
  let open: u64 = 0, parked: u64 = 0;
  for (let i = 0; i < deals.length; i++) if (deals[i].state == 1) { if (isParked(deals[i])) parked++; else open++; }
  expect(E!.get_open_total().value).toBe(open, "open total without the parked deals (AB-172, AB-260)" + where());
  expect(E!.get_parked_total().value).toBe(parked, "parked total (AB-260)" + where());
  for (let i = 0; i < deals.length; i++) {
    const d = E!.get_deal(new escrow.deal_id_args(u64(i + 1)));
    expect(d.state).toBe(deals[i].state, "deal state" + where());
  }
  // would the announced upload go in now? (asked and rolled back; that also
  // rolls back the mock clock, so every time jump is committed first) Only 24 hours to 8 days after the announcement, with no
  // deal open but parked ones, and 3 days after the last park while a parked one is left (AB-260, AB-320)
  const wait = parked > 0 && now < lastPark + 3 * DAY;
  const may = upgradeOpen() && now >= upgradeAt + DAY && open == 0;
  signer(OWNER); tx(OWNER, SIG_CONTRACT); uploadOp();
  const went = E!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_upload, null)).value;
  tx(); MockVM.rollbackTransaction();
  expect(went).toBe(may && !wait, "the upload gate" + where());
  if (went) uploadsOk++;
  if (may && wait) uploadsWait++;
}
let startFee: u64[] = [0, 0, 0, 0];
let feeToAsSide: u64[] = [0, 0, 0, 0]; // what the fee wallet got as a maker or taker (not a fee)

function doCreate(): void {
  const m = new MDeal();
  m.maker = i32(below(4));
  m.give = i32(below(4));
  m.get = i32(below(4));
  if (m.get == m.give) m.get = (m.give + 1) % 4;
  m.taker = chance(30) ? i32(below(4)) : -1;
  m.giveAmt = amount(); m.getAmt = amount();
  m.deadline = now + u64(below(10) + 1) * HOUR * 12;
  const a = new escrow.create_args(PEOPLE[m.maker], m.taker >= 0 ? PEOPLE[m.taker] : new Uint8Array(0), TOKENS[m.give], m.giveAmt, TOKENS[m.get], m.getAmt, m.deadline, "");
  const wrongSigner = chance(8);
  signer(wrongSigner ? PEOPLE[(m.maker + 1) % 4] : PEOPLE[m.maker]);
  CA = a;
  const ok = !wrongSigner && m.taker != m.maker && m.giveAmt >= 2 && openOf[m.maker] < 20 && !paused && !tokenPaused[m.give] && !tokenPaused[m.get] && !upgradeOpen();
  if (!ok) {
    expect(() => { E!.create(CA!); }).toThrow("create must be refused" + where());
    MockVM.rollbackTransaction();
    return;
  }
  setBal(TOKENS[m.give], PEOPLE[m.maker], bal(TOKENS[m.give], PEOPLE[m.maker]) + m.giveAmt);
  queueCreate(TOKENS[m.give], PEOPLE[m.maker], m.giveAmt); flush();
  const d = E!.create(a);
  MockVM.commitTransaction();
  expect(d.id).toBe(u64(deals.length + 1), "new id" + where());
  deals.push(m);
  openOf[m.maker]++;
}

function doTake(): void {
  if (deals.length == 0) return;
  const i = i32(below(u32(deals.length)));
  const m = deals[i];
  const ti = i32(below(4));
  const d = E!.get_deal(new escrow.deal_id_args(u64(i + 1)));
  // what the model expects the fees to be (0 when the taker is the fee wallet)
  effective();
  const feeWallet = curBps > 0 && curFeeTo == 3;
  let fg: u64 = 0, fG: u64 = 0;
  if (feeWallet && ti != 3) { fg = feeOf(m.give, m.giveAmt); fG = feeOf(m.get, m.getAmt); }
  const lie = chance(10);
  TA = takeArgs(d, PEOPLE[ti], lie ? fg + 1 : fg, fG);
  signer(PEOPLE[ti]);
  const ok = !lie && m.state == 1 && now < m.deadline && ti != m.maker && (m.taker < 0 || m.taker == ti) &&
    !paused && !tokenPaused[m.give] && !tokenPaused[m.get];
  if (!ok) {
    expect(() => { E!.take(TA!); }).toThrow("take must be refused" + where());
    MockVM.rollbackTransaction();
    return;
  }
  const getTok = TOKENS[m.get];
  setBal(getTok, PEOPLE[ti], bal(getTok, PEOPLE[ti]) + m.getAmt + fG);
  const makerBefore = bal(getTok, PEOPLE[m.maker]);
  queueTake(d, PEOPLE[ti], fg, fG, FEE_TO); flush();
  const r = E!.take(TA!);
  MockVM.commitTransaction();
  expect(r.fee_give).toBe(fg, "recorded give fee" + where());
  expect(r.fee_get).toBe(fG, "recorded get fee" + where());
  expect(bal(getTok, PEOPLE[m.maker]) - makerBefore).toBe(m.getAmt + (m.maker == 3 ? fG : 0), "maker got the exact price" + where());
  feesPaid[m.give] += fg; feesPaid[m.get] += fG;
  if (ti == 3) feeToAsSide[m.give] += m.giveAmt - fg;
  if (m.maker == 3) feeToAsSide[m.get] += m.getAmt;
  m.state = 2;
  openOf[m.maker]--;
}

function doCancel(): void {
  if (deals.length == 0) return;
  const i = i32(below(u32(deals.length)));
  const m = deals[i];
  const who = i32(below(4));
  const useTo = chance(30);
  ID = u64(i + 1);
  const none = chance(15);
  if (none) nobody(); else signer(PEOPLE[who]);
  const isMaker = !none && who == m.maker;
  if (useTo) {
    const to = i32(below(4));
    TO = PEOPLE[to];
    const ok = m.state == 1 && isMaker;
    if (!ok) { expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, TO)); }).toThrow("cancel_to must be refused" + where()); MockVM.rollbackTransaction(); return; }
    queueCancel(E!.get_deal(new escrow.deal_id_args(ID)), TO); flush();
    E!.cancel_to(new escrow.cancel_to_args(ID, TO));
    MockVM.commitTransaction();
    if (to == 3) feeToAsSide[m.give] += m.giveAmt;
  } else {
    const ok = m.state == 1 && (isMaker || now >= m.deadline || upgradeOpen()); // AB-160: anyone, while an upgrade is announced
    if (!ok) { expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow("cancel must be refused" + where()); MockVM.rollbackTransaction(); return; }
    queueCancel(E!.get_deal(new escrow.deal_id_args(ID)), PEOPLE[m.maker]); flush();
    E!.cancel(new escrow.deal_id_args(ID));
    MockVM.commitTransaction();
    if (m.maker == 3) feeToAsSide[m.give] += m.giveAmt;
  }
  m.state = 3;
  openOf[m.maker]--;
}

// AB-321: resuming a token ends the parking of its deals
function unparkAll(t: i32): void { for (let i = 0; i < deals.length; i++) if (deals[i].give == t) deals[i].parkedFor = 0; }

function doAdmin(): void {
  const r = below(7);
  if (r == 0) { const p = !paused; signer(p && chance(50) ? GUARD : OWNER); E!.set_paused(new escrow.pause_args(p)); paused = p; }
  else if (r == 1) { const t = i32(below(4)); const p = !tokenPaused[t]; signer(p && chance(50) ? GUARD : OWNER); E!.set_token_paused(new escrow.token_pause_args(TOKENS[t], p)); tokenPaused[t] = p; if (!p) unparkAll(t); }
  else if (r == 2) {
    signer(OWNER);
    effective();
    const bps = below(16); const capped = chance(70);
    E!.announce_settings(capped ? settings(FEE_TO, bps, [VUSDT, VUSDC], [30 * E8, 30 * E8]) : settings(FEE_TO, bps));
    pendBps = bps; pendFeeTo = 3; pendCapped = capped; pendAt = now + DAY;
  }
  else if (r == 3) { signer(OWNER); effective(); if (pendAt == 0) return; E!.cancel_settings(); pendAt = 0; }
  else if (r == 4) {
    signer(OWNER);
    if (upgradeOpen() || now < nextAnnounce()) { expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow("announce must be refused" + where()); MockVM.rollbackTransaction(); return; }
    E!.announce_upgrade(upgradeArgs()); upgradeAt = now; nextAnnounceAt = 0;
  }
  else if (r == 5) {
    signer(OWNER);
    if (!upgradeOpen()) { expect(() => { E!.cancel_upgrade(); }).toThrow("cancel_upgrade must be refused" + where()); MockVM.rollbackTransaction(); return; }
    E!.cancel_upgrade(); const waited = 2 * (now - upgradeAt); upgradeAt = 0; nextAnnounceAt = now + (waited > 7 * DAY ? waited : 7 * DAY); // AB-175
  }
  else { now += u64(below(36)) * HOUR + u64(below(3600000)); at(now); }
  MockVM.commitTransaction();
}

// AB-260: park two random deals (the guardian; the owner or a stranger must be refused)
function doPark(): void {
  if (deals.length == 0) return;
  const i = i32(below(u32(deals.length))), j = i32(below(u32(deals.length)));
  const who = below(5) < 3 ? 1 : below(2) * 2; // mostly the guardian
  signer(who == 0 ? OWNER : who == 1 ? GUARD : OWNER2);
  let ok = who == 1 && upgradeOpen() && now >= upgradeAt + DAY && now <= upgradeAt + 4 * DAY;
  const freeI = deals[i].state == 1 && !isParked(deals[i]), freeJ = deals[j].state == 1 && !isParked(deals[j]);
  if ((freeI && !tokenPaused[deals[i].give]) || (freeJ && !tokenPaused[deals[j].give]) || (!freeI && !freeJ)) ok = false;
  PA = new escrow.park_args([new escrow.deal_id_args(u64(i + 1)), new escrow.deal_id_args(u64(j + 1))]);
  if (!ok) { expect(() => { E!.park(PA!); }).toThrow("park must be refused" + where()); MockVM.rollbackTransaction(); return; }
  E!.park(PA!);
  MockVM.commitTransaction();
  lastPark = now;
  if (freeI) deals[i].parkedFor = upgradeAt;
  if (freeJ) deals[j].parkedFor = upgradeAt;
  parks++;
}
let PA: escrow.park_args | null = null;
let parks: i32 = 0;

export function runSeed(sd: u32): void {
    {
      seed = sd; rngState = seed;
      E = fresh();
      // the guardian, for pause steps
      at(T0 - 7 * DAY); signer(OWNER); E!.set_guardian(new escrow.address(GUARD)); MockVM.commitTransaction();
      deals = []; now = T0; at(now); paused = false; tokenPaused = [false, false, false, false]; upgradeAt = 0; nextAnnounceAt = 0; openOf = [0, 0, 0, 0];
      curBps = 15; curFeeTo = 3; curCapped = true; pendAt = 0;
      feesPaid = [0, 0, 0, 0]; feeToAsSide = [0, 0, 0, 0];
      startFee = [0, 0, 0, 0];
      for (step = 0; step < STEPS; step++) {
        const r = below(100);
        if (r < 35) doCreate();
        else if (r < 60) doTake();
        else if (r < 76) doCancel();
        else if (r < 82) doPark();
        else doAdmin();
        check();
      }
      // a tail that always parks: every step above is random, so some seeds may never reach a legal park
      signer(OWNER);
      if (paused) { E!.set_paused(new escrow.pause_args(false)); paused = false; MockVM.commitTransaction(); }
      if (now < nextAnnounce() || upgradeOpen()) { now = (upgradeOpen() ? upgradeAt + 24 * DAY : nextAnnounce()); at(now); }
      if (tokenPaused[0]) { E!.set_token_paused(new escrow.token_pause_args(TOKENS[0], false)); tokenPaused[0] = false; unparkAll(0); MockVM.commitTransaction(); }
      for (let i = 0; openOf[0] >= 20 && i < deals.length; i++) if (deals[i].state == 1 && deals[i].maker == 0) { // room for one more deal
        signer(PEOPLE[0]); queueCancel(E!.get_deal(new escrow.deal_id_args(u64(i + 1))), PEOPLE[0]); flush();
        E!.cancel(new escrow.deal_id_args(u64(i + 1))); MockVM.commitTransaction(); deals[i].state = 3; openOf[0]--;
      }
      signer(OWNER);
      const m = new MDeal(); m.give = 0; m.get = 1; m.giveAmt = 7; m.getAmt = 9; m.deadline = now + 100 * DAY;
      if (tokenPaused[1]) { E!.set_token_paused(new escrow.token_pause_args(TOKENS[1], false)); tokenPaused[1] = false; unparkAll(1); MockVM.commitTransaction(); }
      signer(PEOPLE[0]); setBal(TOKENS[0], PEOPLE[0], bal(TOKENS[0], PEOPLE[0]) + 7);
      queueCreate(TOKENS[0], PEOPLE[0], 7); flush();
      const d = E!.create(new escrow.create_args(PEOPLE[0], new Uint8Array(0), TOKENS[0], 7, TOKENS[1], 9, m.deadline, ""));
      MockVM.commitTransaction(); deals.push(m); openOf[0]++;
      signer(OWNER); E!.announce_upgrade(upgradeArgs()); upgradeAt = now; nextAnnounceAt = 0;
      E!.set_token_paused(new escrow.token_pause_args(TOKENS[0], true)); tokenPaused[0] = true; MockVM.commitTransaction();
      now += DAY; at(now); signer(GUARD);
      E!.park(new escrow.park_args([new escrow.deal_id_args(d.id)])); MockVM.commitTransaction(); m.parkedFor = upgradeAt; lastPark = now;
      expect(E!.get_parked_total().value).toBeGreaterThan(0, "the tail parked a deal" + where());
      check();
      // every other deal goes back to its maker, so that only the waiting after the park holds up the upload
      for (let i = 0; i < deals.length; i++) if (deals[i].state == 1 && !isParked(deals[i])) {
        nobody(); queueCancel(E!.get_deal(new escrow.deal_id_args(u64(i + 1))), PEOPLE[deals[i].maker]); flush();
        E!.cancel(new escrow.deal_id_args(u64(i + 1))); MockVM.commitTransaction();
        if (deals[i].maker == 3) feeToAsSide[deals[i].give] += deals[i].giveAmt;
        deals[i].state = 3; openOf[deals[i].maker]--;
      }
      uploadsOk = 0; uploadsWait = 0; check();
      expect(uploadsWait).toBe(1, "right after the park the upload waits" + where());
      now += 3 * DAY - 1; at(now); MockVM.commitTransaction(); check();
      expect(uploadsOk).toBe(0, "a moment before the 3 days are over" + where());
      now += 1; at(now); MockVM.commitTransaction(); check();
      expect(uploadsOk).toBe(1, "24 hours after the park it goes in" + where());
      // 60 more random steps with a deal parked, while time moves on
      for (; step < STEPS + 60; step++) { if (chance(20)) { now += u64(below(12)) * HOUR; at(now); MockVM.commitTransaction(); }
        if (chance(50)) doCancel(); else if (chance(50)) doPark(); else doTake(); check(); }
    }
}
