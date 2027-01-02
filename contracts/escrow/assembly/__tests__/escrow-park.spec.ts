// RUN 6 audit AB-260: one deal whose give token refuses to pay out could never be closed, so it blocked every upgrade for
// good. During an announced upgrade, once the 24 hours are over, the guardian can park such a deal (its give token must be
// paused here): it keeps its tokens, its record and its maker's rights and stops holding up that one upload.
// RUN 7 AB-320: not the owner, and only a guardian named 7 days before the announcement; the upload then waits 3 days.
// AB-321: resuming the token ends the parking; the last moment to park leaves the upload a day. AB-323: the probe at create.
// Also AB-175 (announcements can block new deals at most a third of the time) and AB-265 (a cancel names what it cancels).
import { Arrays, MockVM, Protobuf, authority } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, OWNER, OWNER2, GUARD, MAKER, TAKER, OTHER, FEE_TO, KOIN, VUSDT, VETH, E8, HOUR, DAY, T0, SIG_CONTRACT, TXID2,
  at, tx, signer, viaContract, direct, fresh, createArgs, makeDeal, queueCancel, queueTake, takeArgs, flush, setBal, bal,
  okAnswer, balAnswer, refuseAnswer, b58, because, upgradeArgs, uploadOp, codeSha, NEW_CODE, nobody,
} from "./helpers";

let E: Escrow | null = null;
let D: escrow.deal | null = null;
let D2: escrow.deal | null = null;
let IDS: u64[] = [];

const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
function uploadOk(e: Escrow): bool { signer(OWNER); tx(OWNER, SIG_CONTRACT); uploadOp(); const ok = e.authorize(upload()).value; tx(); return ok; }
function parkArgs(ids: u64[]): escrow.park_args {
  const a = new escrow.park_args();
  for (let i = 0; i < ids.length; i++) a.deals.push(new escrow.deal_id_args(ids[i]));
  return a;
}
// a guardian named long before the announcement
function guarded(): Escrow { const e = fresh(); at(T0 - 7 * DAY); signer(OWNER); e.set_guardian(new escrow.address(GUARD)); at(T0); MockVM.commitTransaction(); MockVM.clearEvents(); return e; }
function park(e: Escrow, ids: u64[], who: Uint8Array = GUARD): void { signer(who); e.park(parkArgs(ids)); MockVM.commitTransaction(); }
const WAIT: u64 = 3 * DAY; // new code waits this long after the last park
function uploadAfterWait(e: Escrow, parkedAt: u64): bool { at(parkedAt + WAIT - 1); expect(uploadOk(e)).toBe(false); at(parkedAt + WAIT); return uploadOk(e); }
function announce(e: Escrow): void { signer(OWNER); e.announce_upgrade(upgradeArgs()); MockVM.commitTransaction(); }
function pauseToken(e: Escrow, t: Uint8Array, on: bool = true): void { signer(OWNER); e.set_token_paused(new escrow.token_pause_args(t, on)); MockVM.commitTransaction(); }
// VETH stands for the attacker's own token; the maker makes one deal of the minimum size in it, as in the audit's attack
function stuck(e: Escrow): escrow.deal { setBal(VETH, MAKER, 10 * E8); return makeDeal(e, createArgs(VETH, 2, KOIN, 1, null, 366)); }
function queueFrozen(): void { balAnswer(bal(VETH, CONTRACT_ID)); refuseAnswer("token is frozen"); flush(); }

describe("AB-260: a deal in a token that refuses to pay out can't veto upgrades", () => {
  it("every way to close it fails, the upload waits; once parked the announced upload goes in, and the deal is kept", () => {
    E = guarded();
    D = stuck(E!);
    announce(E!);
    at(T0 + DAY);
    signer(OTHER); queueFrozen();
    expect(() => { E!.cancel(new escrow.deal_id_args(D!.id)); }).toThrow(); because("token is frozen");
    signer(MAKER); queueFrozen();
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(D!.id, OTHER)); }).toThrow(); because("token is frozen");
    expect(uploadOk(E!)).toBe(false);
    pauseToken(E!, VETH);
    expect(uploadOk(E!)).toBe(false); // a paused token alone frees nothing: the deal must be parked
    MockVM.clearEvents();
    park(E!, [D!.id]);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("escrow.parked_event");
    const p = Protobuf.decode<escrow.parked_event>(ev[0].data!, escrow.parked_event.decode);
    expect(p.deals.length).toBe(1); expect(p.deals[0].id).toBe(D!.id);
    expect(p.announced_at).toBe(T0); expect(p.upload_from).toBe(T0 + DAY + WAIT); expect(b58(p.by)).toBe(b58(GUARD));
    expect(ev[0].impacted.length).toBe(4);
    expect(b58(ev[0].impacted[0])).toBe(b58(CONTRACT_ID)); expect(b58(ev[0].impacted[1])).toBe(b58(OWNER)); expect(b58(ev[0].impacted[2])).toBe(b58(GUARD)); expect(b58(ev[0].impacted[3])).toBe(b58(MAKER));
    expect(E!.get_open_total().value).toBe(0);
    expect(E!.get_parked_total().value).toBe(1);
    expect(E!.get_parked(new escrow.deal_id_args(D!.id)).value).toBe(true);
    // the record is untouched and still counts for its maker
    expect(Arrays.equal(Protobuf.encode(E!.get_deal(new escrow.deal_id_args(D!.id)), escrow.deal.encode), Protobuf.encode(D!, escrow.deal.encode))).toBe(true);
    expect(E!.get_open_count(new escrow.address(MAKER)).value).toBe(1);
    expect(uploadAfterWait(E!, T0 + DAY)).toBe(true);
    MockVM.commitTransaction();
    // parking lapsed with the announcement: the deal is open and counted, and its maker gets the tokens once it can pay
    expect(E!.get_parked_total().value).toBe(0);
    expect(E!.get_open_total().value).toBe(1);
    signer(MAKER); queueCancel(D!, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(D!.id)).state).toBe(3);
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(0);
    expect(bal(VETH, MAKER)).toBe(10 * E8);
  });

  it("only the guardian can park: not the owner, a stranger, a maker or another contract", () => {
    E = guarded();
    D = stuck(E!);
    announce(E!); pauseToken(E!, VETH); at(T0 + DAY);
    nobody();
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("only the guardian can park");
    signer(MAKER);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("only the guardian can park");
    signer(OWNER);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("only the guardian can park");
    signer(GUARD); viaContract(OTHER);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("directly");
    direct();
    expect(uploadOk(E!)).toBe(false);
    park(E!, [D!.id], GUARD);
    expect(uploadAfterWait(E!, T0 + DAY)).toBe(true);
  });

  it("only from 24 hours to 4 days after an announcement (both edges: the upload keeps a day), and never without one", () => {
    E = guarded();
    D = stuck(E!);
    pauseToken(E!, VETH);
    signer(GUARD);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("no upgrade is announced");
    announce(E!); signer(GUARD);
    at(T0 + DAY - 1);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("24-hour notice");
    at(T0 + 8 * DAY + 1);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("no upgrade is announced");
    at(T0 + 4 * DAY + 1);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("too late to park");
    at(T0 + 4 * DAY);
    park(E!, [D!.id]);
    at(T0 + 7 * DAY - 1); expect(uploadOk(E!)).toBe(false);
    at(T0 + 7 * DAY); expect(uploadOk(E!)).toBe(true); MockVM.rollbackTransaction();
    at(T0 + 8 * DAY); expect(uploadOk(E!)).toBe(true); // still a whole day later, the last moment of the window
  });

  it("a deal whose GIVE token is not paused can't be parked, also inside a list; a paused get token is not enough", () => {
    E = guarded();
    D = stuck(E!);
    setBal(KOIN, MAKER, 10 * E8);
    D2 = makeDeal(E!, createArgs(KOIN, 5, VETH, 1));
    pauseToken(E!, VETH); announce(E!); at(T0 + DAY);
    signer(GUARD);
    expect(() => { E!.park(parkArgs([D2!.id])); }).toThrow(); because("give token is paused");
    expect(() => { E!.park(parkArgs([D!.id, D2!.id])); }).toThrow(); because("give token is paused");
    expect(E!.get_parked_total().value).toBe(0);
    park(E!, [D!.id]);
    expect(E!.get_open_total().value).toBe(1);
    expect(uploadOk(E!)).toBe(false); // the healthy deal still holds the upload up
    signer(OTHER); queueCancel(D2!, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(D2!.id)); MockVM.commitTransaction();
    expect(uploadAfterWait(E!, T0 + DAY)).toBe(true);
  });

  it("1 to 50 deals; repeated, closed and already parked ones count once or not at all; unknown numbers are refused", () => {
    E = guarded();
    D = stuck(E!); D2 = stuck(E!);
    const d3 = stuck(E!);
    signer(MAKER); queueCancel(d3, MAKER); flush(); E!.cancel(new escrow.deal_id_args(d3.id)); MockVM.commitTransaction();
    setBal(KOIN, MAKER, 10 * E8);
    makeDeal(E!, createArgs(KOIN, 5, VUSDT, 1)); // a healthy deal a double count would hide
    pauseToken(E!, VETH); announce(E!); at(T0 + DAY);
    signer(GUARD);
    expect(() => { E!.park(parkArgs([])); }).toThrow(); because("1 to 50");
    IDS = []; for (let i = 0; i < 51; i++) IDS.push(1);
    expect(() => { E!.park(parkArgs(IDS)); }).toThrow(); because("1 to 50");
    expect(() => { E!.park(parkArgs([1, 5])); }).toThrow(); because("no deal with that number");
    expect(() => { E!.park(parkArgs([0])); }).toThrow(); because("no deal with that number");
    expect(() => { E!.park(parkArgs([3])); }).toThrow(); because("none of these deals");
    IDS.pop(); // 50 times deal 1
    park(E!, IDS);
    expect(E!.get_parked_total().value).toBe(1);
    tx(null, null, TXID2);
    park(E!, [1, 2, 3, 2]);
    expect(E!.get_parked_total().value).toBe(2);
    expect(E!.get_open_total().value).toBe(1);
    signer(GUARD);
    expect(() => { E!.park(parkArgs([1, 2])); }).toThrow(); because("none of these deals");
    expect(uploadOk(E!)).toBe(false);
  });

  it("a parked deal can still be cancelled and sent elsewhere, and taken once resumed; each one that closes is no longer counted as parked", () => {
    E = guarded();
    D = stuck(E!); D2 = stuck(E!);
    const d3 = stuck(E!);
    setBal(KOIN, MAKER, 10 * E8);
    const healthy = makeDeal(E!, createArgs(KOIN, 5, VUSDT, 1));
    pauseToken(E!, VETH); announce(E!); at(T0 + DAY);
    park(E!, [1, 2, 3]);
    expect(E!.get_open_total().value).toBe(1);
    // anyone may send it back while the upgrade is announced (AB-160)
    signer(OTHER); queueCancel(D!, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(D!.id)); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(2); expect(E!.get_open_total().value).toBe(1);
    signer(MAKER); queueCancel(D2!, OTHER); flush();
    E!.cancel_to(new escrow.cancel_to_args(D2!.id, OTHER)); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(1); expect(E!.get_open_total().value).toBe(1);
    pauseToken(E!, VETH, false); // AB-321: resumed, so it is not parked any more
    expect(E!.get_parked_total().value).toBe(0); expect(E!.get_open_total().value).toBe(2);
    setBal(KOIN, TAKER, 10 * E8);
    const f = E!.get_take_fees(new escrow.take_fees_args(d3.id, TAKER));
    signer(TAKER); queueTake(d3, TAKER, f.fee_give, f.fee_get, FEE_TO); flush();
    E!.take(takeArgs(d3, TAKER, f.fee_give, f.fee_get)); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(0); expect(E!.get_open_total().value).toBe(1);
    expect(uploadOk(E!)).toBe(false); // the healthy deal is not hidden by the closed parked ones
    signer(OTHER); queueCancel(healthy, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(healthy.id)); MockVM.commitTransaction();
    expect(uploadOk(E!)).toBe(true); // no parked deal is left: nothing to wait for
  });

  it("parking lapses when the announcement is cancelled or runs out: the next upgrade waits for the deal again", () => {
    E = guarded();
    D = stuck(E!);
    pauseToken(E!, VETH); announce(E!); at(T0 + DAY);
    park(E!, [D!.id]);
    signer(OWNER); E!.cancel_upgrade(); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(0); expect(E!.get_open_total().value).toBe(1);
    expect(E!.get_parked(new escrow.deal_id_args(D!.id)).value).toBe(false);
    const next = E!.get_upgrade().next_announce_at;
    at(next); announce(E!); at(next + DAY);
    expect(E!.get_open_total().value).toBe(1);
    park(E!, [D!.id]);
    at(next + 8 * DAY); expect(E!.get_parked_total().value).toBe(1);
    at(next + 8 * DAY + 1); // the window ran out
    expect(E!.get_parked_total().value).toBe(0); expect(E!.get_open_total().value).toBe(1);
    const third = next + 24 * DAY;
    at(third); announce(E!); at(third + DAY);
    expect(E!.get_open_total().value).toBe(1);
    expect(uploadOk(E!)).toBe(false);
    park(E!, [D!.id]);
    expect(uploadAfterWait(E!, third + DAY)).toBe(true);
  });

  it("pause, park and upload can't come in one go: every park restarts the 3 days, closing the parked deals ends the wait", () => {
    E = guarded();
    setBal(KOIN, MAKER, 10 * E8);
    D = makeDeal(E!, createArgs(KOIN, 5, VUSDT, 1)); // KOIN works fine: parking it is the guardian's misjudgement (or worse)
    D2 = makeDeal(E!, createArgs(KOIN, 6, VUSDT, 1));
    announce(E!); at(T0 + DAY);
    pauseToken(E!, KOIN);
    park(E!, [D!.id, D2!.id]);
    expect(uploadOk(E!)).toBe(false);
    // the maker, or anyone for them, still gets the deposit out during those days
    at(T0 + 3 * DAY + 23 * HOUR);
    signer(OTHER); queueCancel(D!, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(D!.id)); MockVM.commitTransaction();
    expect(uploadOk(E!)).toBe(false); // closing one deal does not shorten the wait for the other
    signer(OTHER); queueCancel(D2!, MAKER); flush();
    E!.cancel(new escrow.deal_id_args(D2!.id)); MockVM.commitTransaction();
    expect(uploadOk(E!)).toBe(true); // nobody is left under the new code: nothing to wait for
  });

  it("a second park restarts the 3 days", () => {
    E = guarded();
    D = stuck(E!); D2 = stuck(E!);
    announce(E!); pauseToken(E!, VETH); at(T0 + DAY);
    park(E!, [D!.id]);
    at(T0 + DAY + 20 * HOUR);
    park(E!, [D2!.id]);
    at(T0 + DAY + WAIT);
    expect(uploadOk(E!)).toBe(false);
    expect(uploadAfterWait(E!, T0 + DAY + 20 * HOUR)).toBe(true);
  });
});

describe("RUN 7 AB-320, AB-321, AB-323", () => {
  it("the owner and the contract key together can't put working deposits under new code: a guardian named now can't park", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    D = makeDeal(E!, createArgs(KOIN, 500 * E8, VUSDT, 100 * E8, null, 30));
    signer(OWNER); E!.set_guardian(new escrow.address(GUARD)); MockVM.commitTransaction(); // the thief's own wallet
    at(T0 + 7 * DAY - 1); announce(E!); pauseToken(E!, KOIN);
    at(T0 + 8 * DAY);
    signer(OWNER); expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("only the guardian can park");
    signer(GUARD); expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("named at least 7 days before");
    expect(uploadOk(E!)).toBe(false);
  });

  it("naming the same guardian again keeps its age; another one, or removed and named again, starts at 0", () => {
    E = guarded(); D = stuck(E!); pauseToken(E!, VETH);
    signer(OWNER); E!.set_guardian(new escrow.address(GUARD)); MockVM.commitTransaction();
    announce(E!); at(T0 + DAY);
    park(E!, [D!.id]);
    expect(E!.get_parked_total().value).toBe(1);
    E = guarded(); D = stuck(E!); pauseToken(E!, VETH);
    signer(OWNER); E!.set_guardian(new escrow.address(new Uint8Array(0))); E!.set_guardian(new escrow.address(GUARD)); MockVM.commitTransaction();
    announce(E!); at(T0 + DAY); signer(GUARD);
    expect(() => { E!.park(parkArgs([D!.id])); }).toThrow(); because("named at least 7 days before");
  });

  it("resuming a token ends the parking of its deals only; paused again they can be parked again, and nothing is counted twice", () => {
    E = guarded(); D = stuck(E!); D2 = stuck(E!);
    setBal(KOIN, MAKER, 10 * E8);
    const k = makeDeal(E!, createArgs(KOIN, 5, VUSDT, 1));
    pauseToken(E!, VETH); pauseToken(E!, KOIN); announce(E!); at(T0 + DAY);
    park(E!, [1, 2, 3]);
    expect(E!.get_open_total().value).toBe(0);
    pauseToken(E!, VETH, false);
    expect(E!.get_parked_total().value).toBe(1); expect(E!.get_open_total().value).toBe(2);
    expect(E!.get_parked(new escrow.deal_id_args(1)).value).toBe(false);
    expect(E!.get_parked(new escrow.deal_id_args(k.id)).value).toBe(true);
    at(T0 + DAY + WAIT); expect(uploadOk(E!)).toBe(false);
    pauseToken(E!, VETH, false); // resumed twice changes nothing
    expect(E!.get_parked_total().value).toBe(1);
    // closing one that is not parked any more takes nothing from the parked count
    signer(OTHER); queueCancel(D!, MAKER); flush(); E!.cancel(new escrow.deal_id_args(1)); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(1); expect(E!.get_open_total().value).toBe(1);
    pauseToken(E!, VETH); at(T0 + 4 * DAY); tx(null, null, TXID2);
    park(E!, [2]);
    expect(E!.get_parked_total().value).toBe(2); expect(E!.get_open_total().value).toBe(0);
    signer(OTHER); queueCancel(D2!, MAKER); flush(); E!.cancel(new escrow.deal_id_args(2)); MockVM.commitTransaction();
    expect(E!.get_parked_total().value).toBe(1); expect(E!.get_open_total().value).toBe(0);
    expect(uploadAfterWait(E!, T0 + 4 * DAY)).toBe(true);
  });

  it("a token with a 1% tax is refused at create: 10,000 units go back and in, not 1", () => {
    E = fresh();
    signer(MAKER); setBal(VETH, MAKER, 10 * E8);
    const before = bal(VETH, CONTRACT_ID), mk = bal(VETH, MAKER);
    // the pull arrives whole (its maker pays the tax on top); the way back does not
    balAnswer(before); okAnswer(); balAnswer(before + E8);
    balAnswer(before + E8); balAnswer(mk - E8); okAnswer(); balAnswer(before + E8 - 10000); balAnswer(mk - E8 + 9900);
    flush();
    expect(() => { E!.create(createArgs(VETH, E8, KOIN, 1)); }).toThrow(); because("maker");
  });
});

describe("AB-175 + AB-265: the wait after an announcement, and what a cancel's event says", () => {
  it("the wait is 7 days, or twice as long as the announcement was open: new deals are blocked at most a third of the time", () => {
    E = fresh();
    announce(E!);
    at(T0 + 3 * DAY + 12 * HOUR); // the turning point: 2 x 3.5 days = 7 days
    signer(OWNER); E!.cancel_upgrade(); MockVM.commitTransaction();
    let t: u64 = T0 + 3 * DAY + 12 * HOUR + 7 * DAY;
    expect(E!.get_upgrade().next_announce_at).toBe(t);
    at(t); announce(E!);
    at(t + 8 * DAY); // the last moment of the window
    signer(OWNER); E!.cancel_upgrade(); MockVM.commitTransaction();
    expect(E!.get_upgrade().next_announce_at).toBe(t + 24 * DAY);
    at(t + 24 * DAY - 1); signer(OWNER);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("too soon");
    at(t + 24 * DAY); announce(E!);
    // a handover long after the window ran out does not restart the wait
    const t3: u64 = t + 24 * DAY;
    at(t3 + 20 * DAY);
    signer(OWNER); E!.propose_owner(new escrow.address(OWNER2)); MockVM.commitTransaction();
    signer(OWNER2); E!.accept_owner(); MockVM.commitTransaction();
    expect(E!.get_upgrade().next_announce_at).toBe(t3 + 24 * DAY);
  });

  it("the cancelled event names the announcement it cancels and its code", () => {
    E = fresh();
    announce(E!);
    at(T0 + 2 * HOUR);
    MockVM.clearEvents();
    signer(OWNER); E!.cancel_upgrade();
    const ev = MockVM.getEvents();
    const e = Protobuf.decode<escrow.upgrade_event>(ev[0].data!, escrow.upgrade_event.decode);
    expect(e.cancelled).toBe(true); expect(e.applied).toBe(false);
    expect(e.announced_at).toBe(T0);
    expect(b58(e.code_sha256)).toBe(b58(codeSha(NEW_CODE)));
    expect(e.next_announce_at).toBe(T0 + 2 * HOUR + 7 * DAY);
    expect(E!.get_upgrade().announced_at).toBe(0);
  });
});
