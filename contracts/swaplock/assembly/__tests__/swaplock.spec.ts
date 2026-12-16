// The swap lock: lock, claim, claim_to, refund, refund_to (the Koinos Tools htlc/3 rules: AB-101, AB-113, AB-115,
// AB-136, AB-149) plus the fee at claim (0.15%, capped per token, skipped if the token refuses it), the set-once
// settings and the sealed authorize.
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";
import {
  CONTRACT_ID, SENDER, RECEIVER, OTHER, OTHER2, FEE_TO, KOIN, VUSDT, VUSDC, VETH, E8, HOUR, DAY, T0, TXID, TXID2,
  SIG_CONTRACT, SIG_OTHER, bytes, at, now, tx, signer, signers, nobody, direct, viaContract, reset, secretOf, hashOf,
  okAnswer, refuseAnswer, balAnswer, flush, transfersMade, xfer, clearLedger, bal, setBal, settings, stdSettings, fresh,
  lockArgs, queueLock, makeLock, queuePayOut, queueSend, because, upTx,
} from "./helpers";

// closures in AssemblyScript can't capture locals: calls that must be refused go through these
let C: SwapLock | null = null;
let A: swaplock.lock_args | null = null;
let S: swaplock.fee_settings | null = null;
let ID: u64 = 0;
let SEC: Uint8Array = new Uint8Array(0);
let TO: Uint8Array = new Uint8Array(0);

function claim(c: SwapLock, l: swaplock.lock, secret: Uint8Array, fee: u64): swaplock.lock {
  nobody(); // anyone may claim with the secret
  queuePayOut(l.token!, l.receiver!, l.amount, fee);
  flush();
  const r = c.claim(new swaplock.claim_args(l.id, secret));
  MockVM.commitTransaction();
  return r;
}

describe("swap lock: setup", () => {
  it("initialize needs the contract key, once, direct", () => {
    reset();
    C = new SwapLock();
    upTx(SENDER, null);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("no signature"); because("own key");
    upTx(SENDER, SIG_OTHER);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("other key"); because("own key");
    upTx(SENDER, SIG_CONTRACT);
    viaContract(OTHER);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("via contract"); because("another contract");
    direct();
    C!.initialize(stdSettings());
    MockVM.commitTransaction();
    expect(() => { C!.initialize(stdSettings()); }).toThrow("twice"); because("only once");
    const i = C!.get_info();
    expect(i.template).toBe("afp-htlc/1");
    expect(i.max_days).toBe(7);
    expect(i.settings!.fee_bps).toBe(15);
    expect(Base58.encode(i.settings!.fee_to!)).toBe(Base58.encode(FEE_TO));
    expect(i.settings!.caps.length).toBe(2);
  });

  it("initialize refuses bad settings", () => {
    reset();
    C = new SwapLock();
    upTx(SENDER, SIG_CONTRACT);
    S = settings(FEE_TO, 16);
    expect(() => { C!.initialize(S!); }).toThrow("bps 16"); because("at most 15");
    S = settings(null, 15);
    expect(() => { C!.initialize(S!); }).toThrow("fee no wallet"); because("needs a fee wallet");
    S = settings(new Uint8Array(3), 15);
    expect(() => { C!.initialize(S!); }).toThrow("bad wallet"); because("Koinos address");
    S = settings(CONTRACT_ID, 15);
    expect(() => { C!.initialize(S!); }).toThrow("self wallet"); because("lock contract itself");
    S = settings(FEE_TO, 15, [VUSDT], [0]);
    expect(() => { C!.initialize(S!); }).toThrow("zero cap"); because("more than 0");
    S = settings(FEE_TO, 15, [VUSDT, VUSDT], [1, 2]);
    expect(() => { C!.initialize(S!); }).toThrow("dup cap"); because("only one fee cap");
    S = settings(FEE_TO, 15, [CONTRACT_ID], [1]);
    expect(() => { C!.initialize(S!); }).toThrow("self cap"); because("name a token");
    S = settings(FEE_TO, 15, [new Uint8Array(5)], [1]);
    expect(() => { C!.initialize(S!); }).toThrow("bad cap token"); because("name a token");
    S = settings(FEE_TO, 15);
    for (let i = 0; i < 11; i++) { const t = new Uint8Array(25); t[1] = u8(i + 1); S!.caps.push(new swaplock.fee_cap(t, 1)); }
    expect(() => { C!.initialize(S!); }).toThrow("11 caps"); because("at most 10");
    S = settings(FEE_TO, 15, [], [], []);
    expect(() => { C!.initialize(S!); }).toThrow("no tokens"); because("1 to 10 tokens");
    S = settings(FEE_TO, 15, [], [], [KOIN, KOIN]);
    expect(() => { C!.initialize(S!); }).toThrow("dup token"); because("listed twice");
    S = settings(FEE_TO, 15, [], [], [CONTRACT_ID]);
    expect(() => { C!.initialize(S!); }).toThrow("self token"); because("token contract address");
    S = settings(FEE_TO, 15);
    for (let i = 0; i < 8; i++) { const t = new Uint8Array(25); t[1] = u8(i + 1); S!.tokens.push(t); }
    expect(() => { C!.initialize(S!); }).toThrow("11 tokens"); because("1 to 10 tokens");
    // nothing was stored by the refusals; zero fee with no wallet is fine
    expect(C!.get_info().settings).toBeNull();
    C!.initialize(settings(null, 0));
    expect(C!.get_info().settings!.fee_bps).toBe(0);
  });

  it("nothing works before initialize", () => {
    reset();
    C = new SwapLock();
    signer(SENDER);
    A = lockArgs(KOIN, E8, secretOf(1));
    expect(() => { C!.lock(A!); }).toThrow("uninitialized"); because("not initialized");
    expect(() => { C!.get_fee(new swaplock.fee_quote_args(KOIN, E8)); }).toThrow("fee quote"); because("not initialized");
  });

  it("authorize: sealed (no uploads, no key-signed transactions), only own calls move tokens", () => {
    const c = fresh();
    const up = new authority.authorize_arguments(authority.authorization_type.contract_upload);
    expect(c.authorize(up).value).toBe(false);
    const ta = new authority.authorize_arguments(authority.authorization_type.transaction_application);
    expect(c.authorize(ta).value).toBe(false);
    const own = new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(KOIN, 0x27f576ca, CONTRACT_ID));
    expect(c.authorize(own).value).toBe(true);
    const other = new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(KOIN, 0x27f576ca, OTHER));
    expect(c.authorize(other).value).toBe(false);
    const none = new authority.authorize_arguments(authority.authorization_type.contract_call, new authority.call_data(KOIN, 0x27f576ca, new Uint8Array(0)));
    expect(c.authorize(none).value).toBe(false);
    const nocall = new authority.authorize_arguments(authority.authorization_type.contract_call);
    expect(c.authorize(nocall).value).toBe(false);
    // even a transaction signed with the contract key can't upload
    tx(SENDER, SIG_CONTRACT);
    expect(c.authorize(up).value).toBe(false);
  });
});

describe("swap lock: fees", () => {
  it("0.15%, capped at 30 on stablecoins, uncapped on other tokens", () => {
    const c = fresh();
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 1000 * E8)).value).toBe(15 * E8 / 10);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 1000000 * E8)).value).toBe(1500 * E8);
    expect(c.get_fee(new swaplock.fee_quote_args(VUSDT, 1000 * E8)).value).toBe(15 * E8 / 10);
    expect(c.get_fee(new swaplock.fee_quote_args(VUSDT, 20000 * E8)).value).toBe(30 * E8);
    expect(c.get_fee(new swaplock.fee_quote_args(VUSDC, 100000 * E8)).value).toBe(30 * E8);
    expect(c.get_fee(new swaplock.fee_quote_args(VETH, 100 * E8)).value).toBe(15 * E8 / 100);
    // just above the cap: capped exactly (fee before the cap 30.0000051)
    expect(c.get_fee(new swaplock.fee_quote_args(VUSDT, 2000000340000)).value).toBe(30 * E8);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 2000000340000)).value).toBe(3000000510);
    // just below it: not capped
    expect(c.get_fee(new swaplock.fee_quote_args(VUSDT, 1999999990000)).value).toBe(2999999985);
    // rounds down; tiny amounts pay nothing
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 666)).value).toBe(0);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 667)).value).toBe(1);
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 10001)).value).toBe(15);
    // the largest amount does not overflow
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, u64.MAX_VALUE)).value).toBe(u64.MAX_VALUE / 10000 * 15 + (u64.MAX_VALUE % 10000) * 15 / 10000);
    C = c;
    expect(() => { C!.get_fee(new swaplock.fee_quote_args(new Uint8Array(2), 1)); }).toThrow("bad token"); because("name a token");
  });

  it("zero fee settings: no fee at all", () => {
    const c = fresh(settings(null, 0));
    expect(c.get_fee(new swaplock.fee_quote_args(KOIN, 1000 * E8)).value).toBe(0);
    const c2 = fresh(settings(FEE_TO, 0));
    expect(c2.get_fee(new swaplock.fee_quote_args(KOIN, 1000 * E8)).value).toBe(0);
  });
});

describe("swap lock: lock", () => {
  it("pulls exactly the amount and records the lock", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(1)));
    expect(l.id).toBe(1);
    expect(l.state).toBe(1);
    expect(l.created_at).toBe(T0);
    expect(l.deadline).toBe(T0 + 48 * HOUR);
    expect(bal(KOIN, CONTRACT_ID)).toBe(100 * E8);
    const t = transfersMade();
    expect(t.length).toBe(1);
    expect(t[0]).toBe(xfer(KOIN, SENDER, CONTRACT_ID, 100 * E8));
    expect(c.get_info().lock_count).toBe(1);
    const g = c.get_lock(new swaplock.lock_id_args(1));
    expect(g.amount).toBe(100 * E8);
    expect(Base58.encode(g.receiver!)).toBe(Base58.encode(RECEIVER));
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("swaplock.locked_event");
    expect(ev[0].impacted.length).toBe(2);
  });

  it("refuses bad input", () => {
    C = fresh();
    signer(SENDER);
    A = lockArgs(KOIN, E8, secretOf(1)); A!.sender = new Uint8Array(3);
    expect(() => { C!.lock(A!); }).toThrow("bad sender"); because("Koinos addresses");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.receiver = new Uint8Array(0);
    expect(() => { C!.lock(A!); }).toThrow("no receiver"); because("Koinos addresses");
    A = lockArgs(KOIN, E8, secretOf(1), 48, SENDER, SENDER);
    expect(() => { C!.lock(A!); }).toThrow("self receiver"); because("someone else");
    A = lockArgs(KOIN, E8, secretOf(1), 48, SENDER, CONTRACT_ID);
    expect(() => { C!.lock(A!); }).toThrow("contract receiver"); because("can't be a side");
    A = lockArgs(KOIN, E8, secretOf(1), 48, CONTRACT_ID, RECEIVER);
    expect(() => { C!.lock(A!); }).toThrow("contract sender"); because("can't be a side");
    A = lockArgs(CONTRACT_ID, E8, secretOf(1));
    expect(() => { C!.lock(A!); }).toThrow("self token"); because("token contract");
    A = lockArgs(new Uint8Array(4), E8, secretOf(1));
    expect(() => { C!.lock(A!); }).toThrow("bad token"); because("token contract");
    A = lockArgs(KOIN, 0, secretOf(1));
    expect(() => { C!.lock(A!); }).toThrow("zero"); because("more than 0");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.hashlock = new Uint8Array(31);
    expect(() => { C!.lock(A!); }).toThrow("short hash"); because("32 bytes");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.hashlock = null;
    expect(() => { C!.lock(A!); }).toThrow("no hash"); because("32 bytes");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.deadline = T0 + HOUR - 1;
    expect(() => { C!.lock(A!); }).toThrow("deadline < 1h"); because("at least 1 hour");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.deadline = T0 - 1;
    expect(() => { C!.lock(A!); }).toThrow("deadline past"); because("at least 1 hour");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.deadline = T0 + 7 * DAY + 1;
    expect(() => { C!.lock(A!); }).toThrow("deadline > 7d"); because("at most 7 days");
    A = lockArgs(KOIN, E8, secretOf(1)); A!.deadline = u64.MAX_VALUE;
    expect(() => { C!.lock(A!); }).toThrow("deadline max"); because("at most 7 days");
    nobody();
    A = lockArgs(KOIN, E8, secretOf(1));
    expect(() => { C!.lock(A!); }).toThrow("unsigned"); because("not signed by the sender");
    signer(RECEIVER);
    expect(() => { C!.lock(A!); }).toThrow("signed by receiver"); because("not signed by the sender");
    signer(SENDER);
    viaContract(OTHER);
    expect(() => { C!.lock(A!); }).toThrow("via contract"); because("another contract");
    direct();
    expect(C!.get_info().lock_count).toBe(0);
  });

  it("the deadline edges: exactly 1 hour and exactly 7 days are fine", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 10 * E8);
    A = lockArgs(KOIN, E8, secretOf(1)); A!.deadline = T0 + HOUR;
    expect(makeLock(c, A!).deadline).toBe(T0 + HOUR);
    A = lockArgs(KOIN, E8, secretOf(2)); A!.deadline = T0 + 7 * DAY;
    expect(makeLock(c, A!).deadline).toBe(T0 + 7 * DAY);
  });

  it("refuses a token that keeps a fee on transfers (short delivery) and a token with no balance read", () => {
    C = fresh();
    signer(SENDER);
    A = lockArgs(KOIN, 100, secretOf(1));
    balAnswer(0); okAnswer(); balAnswer(99);
    flush();
    expect(() => { C!.lock(A!); }).toThrow("short"); because("did not deliver the full amount");
    balAnswer(0); okAnswer(); balAnswer(101);
    flush();
    expect(() => { C!.lock(A!); }).toThrow("over"); because("did not deliver the full amount");
    refuseAnswer("not a token");
    flush();
    expect(() => { C!.lock(A!); }).toThrow("no balance"); because("could not read a token balance");
    balAnswer(0); refuseAnswer("insufficient balance");
    flush();
    expect(() => { C!.lock(A!); }).toThrow("transfer refused"); because("insufficient balance");
  });

  it("one lock per sender and hashlock (AB-149); other senders may reuse it", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 10 * E8);
    setBal(KOIN, OTHER, 10 * E8);
    makeLock(c, lockArgs(KOIN, E8, secretOf(7)));
    C = c;
    signer(SENDER);
    A = lockArgs(KOIN, E8, secretOf(7), 24, SENDER, OTHER2);
    expect(() => { C!.lock(A!); }).toThrow("reuse"); because("one lock per secret");
    // still refused after the first lock was closed
    at(T0 + 49 * HOUR);
    nobody();
    queuePayOut(KOIN, SENDER, E8, 0);
    flush();
    c.refund(new swaplock.lock_id_args(1));
    MockVM.commitTransaction();
    signer(SENDER);
    A = lockArgs(KOIN, E8, secretOf(7));
    expect(() => { C!.lock(A!); }).toThrow("reuse after refund"); because("one lock per secret");
    const l = makeLock(c, lockArgs(KOIN, E8, secretOf(7), 24, OTHER, RECEIVER));
    expect(l.id).toBe(2);
  });

  it("busy lock (AB-113): a call back in during the same transaction is refused; a stale lock never blocks", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 10 * E8);
    C = c;
    signer(SENDER);
    // the token calls back into lock during the pull: same transaction id -> busy
    A = lockArgs(KOIN, E8, secretOf(1));
    balAnswer(0);
    flush();
    // simulate: the first lock is in the middle (busy written), a second lock call comes in the same tx
    c.busy.put(new swaplock.busy_lock(bytes(TXID)));
    expect(() => { C!.lock(A!); }).toThrow("reentry"); because("busy");
    // a busy lock left by another transaction does not block
    tx(null, null, TXID2);
    queueLock(KOIN, SENDER, E8);
    flush();
    const l = c.lock(A!);
    expect(l.id).toBe(1);
    const bl = c.busy.get()!; expect(bl.transaction == null || bl.transaction!.length == 0).toBe(true);
  });
});

describe("swap lock: claim", () => {
  it("anyone with the secret: receiver gets amount minus fee in one transfer, the fee is kept, secret is public", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(3)));
    MockVM.clearEvents();
    at(T0 + 10 * HOUR);
    const r = claim(c, l, secretOf(3), 15 * E8 / 10);
    expect(r.state).toBe(2);
    expect(r.fee).toBe(15 * E8 / 10);
    expect(r.received).toBe(1000 * E8 - 15 * E8 / 10);
    expect(r.closed_at).toBe(T0 + 10 * HOUR);
    expect(bal(KOIN, RECEIVER)).toBe(1000 * E8 - 15 * E8 / 10);
    expect(bal(KOIN, FEE_TO)).toBe(0);
    expect(bal(KOIN, CONTRACT_ID)).toBe(15 * E8 / 10);
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(15 * E8 / 10);
    const t = transfersMade();
    expect(t.length).toBe(1);
    expect(t[0]).toBe(xfer(KOIN, CONTRACT_ID, RECEIVER, 1000 * E8 - 15 * E8 / 10));
    const g = c.get_lock(new swaplock.lock_id_args(1));
    expect(g.state).toBe(2);
    expect(Base58.encode(g.secret!)).toBe(Base58.encode(secretOf(3)));
    expect(g.fee).toBe(15 * E8 / 10);
    const ev = MockVM.getEvents();
    expect(ev.length).toBe(1);
    expect(ev[0].name).toBe("swaplock.claimed_event");
  });

  it("stablecoin fee is capped at 30", () => {
    const c = fresh();
    setBal(VUSDT, SENDER, 50000 * E8);
    const l = makeLock(c, lockArgs(VUSDT, 50000 * E8, secretOf(4)));
    const r = claim(c, l, secretOf(4), 30 * E8);
    expect(r.fee).toBe(30 * E8);
    expect(bal(VUSDT, RECEIVER)).toBe(49970 * E8);
    expect(c.get_kept_fees(new swaplock.fee_token_args(VUSDT)).value).toBe(30 * E8);
  });

  it("withdraw_fees: anyone sends the kept fees of one token to the fee wallet; never a lock's tokens", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 3000 * E8);
    const a = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(50)));
    const b = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(51)));
    makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(52)));
    claim(c, a, secretOf(50), 15 * E8 / 10);
    claim(c, b, secretOf(51), 15 * E8 / 10);
    expect(bal(KOIN, CONTRACT_ID)).toBe(1000 * E8 + 3 * E8);
    C = c;
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(VUSDT)); }).toThrow("none kept"); because("no fees kept");
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(new Uint8Array(3))); }).toThrow("bad token"); because("name a token");
    viaContract(OTHER);
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("via"); because("another contract");
    direct();
    nobody();
    queueSend(KOIN, FEE_TO, 3 * E8);
    flush();
    MockVM.clearEvents();
    const e = c.withdraw_fees(new swaplock.fee_token_args(KOIN));
    MockVM.commitTransaction();
    expect(e.amount).toBe(3 * E8);
    expect(Base58.encode(e.fee_to!)).toBe(Base58.encode(FEE_TO));
    expect(bal(KOIN, FEE_TO)).toBe(3 * E8);
    expect(bal(KOIN, CONTRACT_ID)).toBe(1000 * E8);
    expect(transfersMade()[0]).toBe(xfer(KOIN, CONTRACT_ID, FEE_TO, 3 * E8));
    expect(MockVM.getEvents()[0].name).toBe("swaplock.fees_withdrawn_event");
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(0);
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("twice"); because("no fees kept");
    // a token that takes more than the fees is refused (the open lock stays backed)
    setBal(KOIN, SENDER, 1000 * E8);
    claim(c, makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(53))), secretOf(53), 15 * E8 / 10);
    balAnswer(bal(KOIN, CONTRACT_ID)); balAnswer(0); okAnswer(); balAnswer(bal(KOIN, CONTRACT_ID) - 5 * E8); balAnswer(5 * E8);
    flush();
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("takes more"); because("more or less than the amount");
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(15 * E8 / 10);
  });

  it("a fee count near the top (only a lying token): the claim keeps no fee rather than over-count", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(60)));
    c.fees.put(KOIN, new swaplock.uint64(u64.MAX_VALUE - 10));
    const r = claim(c, l, secretOf(60), 0);
    expect(r.fee).toBe(0);
    expect(r.received).toBe(1000 * E8);
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(u64.MAX_VALUE - 10);
    expect(c.get_lock(new swaplock.lock_id_args(l.id)).fee).toBe(0);
  });

  it("withdraw_fees and claim refuse a call back in during the same transaction (busy); the count stays", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 2000 * E8);
    const a = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(61)));
    makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(62)));
    claim(c, a, secretOf(61), 15 * E8 / 10);
    C = c; SEC = secretOf(62); ID = 2;
    // (a refused call rolls the mock's storage back, so the busy mark is written and committed before each try)
    c.busy.put(new swaplock.busy_lock(bytes(TXID))); MockVM.commitTransaction();
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("busy withdraw"); because("busy");
    c.busy.put(new swaplock.busy_lock(bytes(TXID))); MockVM.commitTransaction();
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("busy claim"); because("busy");
    at(T0 + 49 * HOUR);
    c.busy.put(new swaplock.busy_lock(bytes(TXID))); MockVM.commitTransaction();
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("busy refund"); because("busy");
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(15 * E8 / 10);
    expect(c.get_lock(new swaplock.lock_id_args(2)).state).toBe(1);
  });

  it("before initialize and with no fee wallet: nothing to withdraw", () => {
    reset();
    C = new SwapLock();
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("uninit"); because("not initialized");
    C = fresh(settings(null, 0));
    expect(() => { C!.withdraw_fees(new swaplock.fee_token_args(KOIN)); }).toThrow("no wallet"); because("no fee wallet");
  });

  it("the fee wallet as receiver pays no fee (one transfer of everything)", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 100 * E8);
    const l = makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(6), 48, SENDER, FEE_TO));
    nobody();
    queuePayOut(KOIN, FEE_TO, 100 * E8, 15 * E8 / 100);
    flush();
    const r = c.claim(new swaplock.claim_args(l.id, secretOf(6)));
    expect(r.fee).toBe(0);
    expect(r.received).toBe(100 * E8);
    expect(transfersMade().length).toBe(1);
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(0);
  });

  it("an amount too small for a fee: no fee transfer", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 600);
    const l = makeLock(c, lockArgs(KOIN, 600, secretOf(8)));
    const r = claim(c, l, secretOf(8), 0);
    expect(r.fee).toBe(0);
    expect(r.received).toBe(600);
    expect(transfersMade().length).toBe(1);
  });

  it("refuses the wrong secret, a short secret, a closed lock, after the deadline, unknown ids, via contract", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 100 * E8);
    const l = makeLock(c, lockArgs(KOIN, 10 * E8, secretOf(9)));
    C = c; ID = l.id;
    SEC = secretOf(10);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("wrong"); because("wrong secret");
    SEC = new Uint8Array(31);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("short"); because("32 bytes");
    expect(() => { C!.claim(new swaplock.claim_args(ID, null)); }).toThrow("none"); because("32 bytes");
    // the hashlock itself is not the secret
    SEC = hashOf(secretOf(9));
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("hash as secret"); because("wrong secret");
    SEC = secretOf(9);
    expect(() => { C!.claim(new swaplock.claim_args(0, SEC)); }).toThrow("id 0"); because("no lock with that number");
    expect(() => { C!.claim(new swaplock.claim_args(2, SEC)); }).toThrow("id 2"); because("no lock with that number");
    expect(() => { C!.claim(new swaplock.claim_args(u64.MAX_VALUE, SEC)); }).toThrow("id max"); because("no lock with that number");
    viaContract(OTHER);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("via contract"); because("another contract");
    direct();
    at(l.deadline);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("at deadline"); because("deadline has passed");
    at(l.deadline - 1);
    const r = claim(c, l, secretOf(9), 15 * E8 / 1000);
    expect(r.state).toBe(2);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("twice"); because("already closed");
    at(l.deadline + DAY);
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("refund after claim"); because("already closed");
    signer(SENDER);
    TO = OTHER2;
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("refund_to after claim"); because("already closed");
  });

  it("refuses a payout where the token takes more than the amount", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 100 * E8);
    setBal(KOIN, OTHER, 100 * E8);
    const l = makeLock(c, lockArgs(KOIN, 10 * E8, secretOf(11)));
    makeLock(c, lockArgs(KOIN, 10 * E8, secretOf(12), 48, OTHER, RECEIVER));
    C = c; ID = l.id; SEC = secretOf(11);
    nobody();
    // contract held 20; the payout is 10 minus the 0.015 fee; the token says 5 left (15 left the contract)
    balAnswer(20 * E8); balAnswer(0); okAnswer(); balAnswer(5 * E8); balAnswer(10 * E8);
    flush();
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("took more"); because("more or less than the amount");
    // and one where less left
    balAnswer(20 * E8); balAnswer(0); okAnswer(); balAnswer(15 * E8); balAnswer(5 * E8);
    flush();
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("took less"); because("more or less than the amount");
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(0);
  });

  it("records what the receiver really got when the token delivers less (AB-115), without failing", () => {
    const c = fresh(settings(null, 0));
    setBal(KOIN, SENDER, 100 * E8);
    const l = makeLock(c, lockArgs(KOIN, 10 * E8, secretOf(13)));
    nobody();
    balAnswer(10 * E8); balAnswer(0); okAnswer(); balAnswer(0); balAnswer(9 * E8);
    flush();
    const r = c.claim(new swaplock.claim_args(l.id, secretOf(13)));
    expect(r.state).toBe(2);
    expect(r.received).toBe(9 * E8);
  });
});

describe("swap lock: claim_to", () => {
  it("the receiver only, into another wallet of theirs, with the fee", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(20)));
    C = c; ID = l.id; SEC = secretOf(20);
    TO = OTHER2;
    signer(SENDER);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("sender"); because("not signed by the receiver");
    nobody();
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("nobody"); because("not signed by the receiver");
    signer(RECEIVER);
    TO = CONTRACT_ID;
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("to self"); because("Koinos address");
    TO = new Uint8Array(0);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("to none"); because("Koinos address");
    TO = OTHER2;
    SEC = secretOf(21);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("wrong"); because("wrong secret");
    viaContract(OTHER);
    SEC = secretOf(20);
    expect(() => { C!.claim_to(new swaplock.claim_to_args(ID, SEC, TO)); }).toThrow("via"); because("another contract");
    direct();
    queuePayOut(KOIN, OTHER2, 1000 * E8, 15 * E8 / 10);
    flush();
    const r = c.claim_to(new swaplock.claim_to_args(ID, SEC, TO));
    MockVM.commitTransaction();
    expect(r.state).toBe(2);
    expect(Base58.encode(r.claimed_to!)).toBe(Base58.encode(OTHER2));
    expect(bal(KOIN, OTHER2)).toBe(1000 * E8 - 15 * E8 / 10);
    expect(bal(KOIN, RECEIVER)).toBe(0);
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(15 * E8 / 10);
    const ev = MockVM.getEvents();
    expect(ev[ev.length - 1].impacted.length).toBe(4); // receiver, sender, claimed_to, fee wallet
  });

  it("claim_to the fee wallet pays no fee", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 100 * E8);
    const l = makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(22)));
    signer(RECEIVER);
    queuePayOut(KOIN, FEE_TO, 100 * E8, 15 * E8 / 100);
    flush();
    const r = c.claim_to(new swaplock.claim_to_args(l.id, secretOf(22), FEE_TO));
    expect(r.fee).toBe(0);
    expect(r.received).toBe(100 * E8);
  });
});

describe("swap lock: refund", () => {
  it("anyone from the deadline on, back to the sender, no fee", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(30)));
    C = c; ID = l.id;
    at(l.deadline - 1);
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("early"); because("not yet");
    at(l.deadline);
    viaContract(OTHER);
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("via"); because("another contract");
    direct();
    nobody();
    queuePayOut(KOIN, SENDER, 1000 * E8, 0);
    flush();
    MockVM.clearEvents();
    const r = c.refund(new swaplock.lock_id_args(ID));
    MockVM.commitTransaction();
    expect(r.state).toBe(3);
    expect(r.fee).toBe(0);
    expect(r.received).toBe(1000 * E8);
    expect(c.get_lock(new swaplock.lock_id_args(ID)).received).toBe(1000 * E8);
    expect(bal(KOIN, SENDER)).toBe(1000 * E8);
    expect(bal(KOIN, FEE_TO)).toBe(0);
    const t = transfersMade();
    expect(t.length).toBe(1);
    expect(t[0]).toBe(xfer(KOIN, CONTRACT_ID, SENDER, 1000 * E8));
    expect(MockVM.getEvents()[0].name).toBe("swaplock.refunded_event");
    expect(() => { C!.refund(new swaplock.lock_id_args(ID)); }).toThrow("twice"); because("already closed");
    SEC = secretOf(30);
    expect(() => { C!.claim(new swaplock.claim_args(ID, SEC)); }).toThrow("claim after refund"); because("already closed");
  });

  it("refund_to: the sender only, from the deadline on, to another wallet of theirs", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    const l = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(31)));
    C = c; ID = l.id; TO = OTHER2;
    signer(SENDER);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("early"); because("not yet");
    at(l.deadline);
    signer(RECEIVER);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("receiver"); because("not signed by the sender");
    signer(SENDER);
    TO = CONTRACT_ID;
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("self"); because("Koinos address");
    TO = new Uint8Array(24);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("bad"); because("Koinos address");
    TO = OTHER2;
    viaContract(OTHER);
    expect(() => { C!.refund_to(new swaplock.refund_to_args(ID, TO)); }).toThrow("via"); because("another contract");
    direct();
    queuePayOut(KOIN, OTHER2, 1000 * E8, 0);
    flush();
    const r = c.refund_to(new swaplock.refund_to_args(ID, TO));
    expect(r.state).toBe(3);
    expect(Base58.encode(r.refunded_to!)).toBe(Base58.encode(OTHER2));
    expect(c.get_lock(new swaplock.lock_id_args(ID)).received).toBe(1000 * E8);
    expect(bal(KOIN, OTHER2)).toBe(1000 * E8);
    expect(transfersMade().length).toBe(1);
  });

  it("a refund to the fee wallet as sender pays everything back (no fee)", () => {
    const c = fresh();
    setBal(KOIN, FEE_TO, 10 * E8);
    const l = makeLock(c, lockArgs(KOIN, 10 * E8, secretOf(32), 48, FEE_TO, RECEIVER));
    at(l.deadline);
    queuePayOut(KOIN, FEE_TO, 10 * E8, 0);
    flush();
    const r = c.refund(new swaplock.lock_id_args(l.id));
    expect(r.state).toBe(3);
    expect(bal(KOIN, FEE_TO)).toBe(10 * E8);
  });
});

describe("swap lock: many locks", () => {
  it("each lock pays from its own amount; the contract keeps backing the open ones", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 1000 * E8);
    setBal(KOIN, OTHER, 1000 * E8);
    const a = makeLock(c, lockArgs(KOIN, 300 * E8, secretOf(40)));
    const b = makeLock(c, lockArgs(KOIN, 200 * E8, secretOf(41), 24, OTHER, RECEIVER));
    const d = makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(42), 2, SENDER, OTHER));
    expect(bal(KOIN, CONTRACT_ID)).toBe(600 * E8);
    claim(c, b, secretOf(41), 3 * E8 / 10);
    expect(bal(KOIN, CONTRACT_ID)).toBe(400 * E8 + 3 * E8 / 10);
    at(T0 + 2 * HOUR);
    nobody();
    queuePayOut(KOIN, SENDER, 100 * E8, 0);
    flush();
    c.refund(new swaplock.lock_id_args(d.id));
    MockVM.commitTransaction();
    expect(bal(KOIN, CONTRACT_ID)).toBe(300 * E8 + 3 * E8 / 10);
    claim(c, a, secretOf(40), 45 * E8 / 100);
    expect(bal(KOIN, CONTRACT_ID)).toBe(3 * E8 / 10 + 45 * E8 / 100);
    expect(c.get_kept_fees(new swaplock.fee_token_args(KOIN)).value).toBe(3 * E8 / 10 + 45 * E8 / 100);
    expect(c.get_info().lock_count).toBe(3);
  });
});

describe("swap lock: 15 Dec audit (AB-180, AB-181, AB-185)", () => {
  it("AB-185: initialize only in the transaction that uploads exactly this lock, once, with all three flags", () => {
    reset();
    C = new SwapLock();
    tx(SENDER, SIG_CONTRACT); // signed by the key, but no upload in it
    expect(() => { C!.initialize(stdSettings()); }).toThrow("no upload"); because("same transaction as the lock's upload");
    upTx(SENDER, SIG_CONTRACT, true, OTHER); // uploads another contract
    expect(() => { C!.initialize(stdSettings()); }).toThrow("other upload"); because("same transaction as the lock's upload");
    upTx(SENDER, SIG_CONTRACT, true, CONTRACT_ID, 2); // two uploads of this lock
    expect(() => { C!.initialize(stdSettings()); }).toThrow("two uploads"); because("same transaction as the lock's upload");
    upTx(SENDER, SIG_CONTRACT, false); // flags off
    expect(() => { C!.initialize(stdSettings()); }).toThrow("flags off"); because("all three authorize flags");
    expect(C!.get_info().settings).toBeNull();
    upTx(SENDER, SIG_CONTRACT);
    C!.initialize(stdSettings());
    expect(C!.get_info().settings!.tokens.length).toBe(3);
  });

  it("AB-180: initialize refuses when anything is already stored at the lock's address", () => {
    reset();
    C = new SwapLock();
    C!.count.put(new swaplock.uint64(1)); // as if earlier code had written a lock count
    upTx(SENDER, SIG_CONTRACT);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("planted count"); because("storage is not empty");
    reset();
    C = new SwapLock();
    C!.fees.put(KOIN, new swaplock.uint64(5)); // planted kept fees
    upTx(SENDER, SIG_CONTRACT);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("planted fees"); because("storage is not empty");
    reset();
    C = new SwapLock();
    const k = new Uint8Array(57); k[0] = 1;
    C!.used.put(k, new swaplock.uint64(1)); // planted hashlock record
    upTx(SENDER, SIG_CONTRACT);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("planted used"); because("storage is not empty");
    reset();
    C = new SwapLock();
    const kk = new Uint8Array(8); kk[7] = 1;
    C!.locks.put(kk, new swaplock.lock()); // planted lock (count still 0)
    upTx(SENDER, SIG_CONTRACT);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("planted lock"); because("storage is not empty");
    reset();
    C = new SwapLock();
    C!.owed.put(KOIN, new swaplock.uint64(1)); // planted owed total
    upTx(SENDER, SIG_CONTRACT);
    expect(() => { C!.initialize(stdSettings()); }).toThrow("planted owed"); because("storage is not empty");
  });

  it("AB-181: only the listed tokens can be locked", () => {
    const c = fresh();
    C = c;
    setBal(VETH, SENDER, 10 * E8);
    signer(SENDER);
    A = lockArgs(VETH, E8, secretOf(70));
    expect(() => { C!.lock(A!); }).toThrow("vETH"); because("only the listed tokens");
    expect(c.get_info().lock_count).toBe(0);
  });

  it("AB-180: owed per token follows locks, claims (fee stays owed), withdrawals and refunds", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 3000 * E8);
    const a = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(71)));
    const b = makeLock(c, lockArgs(KOIN, 2000 * E8, secretOf(72)));
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(3000 * E8);
    const fee: u64 = 1000 * E8 * 15 / 10000;
    nobody();
    queuePayOut(KOIN, RECEIVER, 1000 * E8, fee); flush();
    c.claim(new swaplock.claim_args(a.id, secretOf(71)));
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(2000 * E8 + fee);
    queueSend(KOIN, FEE_TO, fee); flush();
    c.withdraw_fees(new swaplock.fee_token_args(KOIN));
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(2000 * E8);
    at(b.deadline);
    queuePayOut(KOIN, SENDER, 2000 * E8, 0); flush();
    c.refund(new swaplock.lock_id_args(b.id));
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(0);
    expect(bal(KOIN, CONTRACT_ID)).toBe(0);
  });

  it("AB-180: after a shortfall, claims and refunds still pay while the balance lasts; new locks are refused", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 300 * E8);
    const a = makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(73)));
    makeLock(c, lockArgs(KOIN, 100 * E8, secretOf(74)));
    setBal(KOIN, CONTRACT_ID, 150 * E8); // the token "lost" 50 of the locks' KOIN (an admin burn, say)
    at(a.deadline);
    nobody();
    queuePayOut(KOIN, SENDER, 100 * E8, 0); flush();
    expect(c.refund(new swaplock.lock_id_args(a.id)).state).toBe(3);
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(100 * E8);
    C = c;
    signer(SENDER);
    queueLock(KOIN, SENDER, 10 * E8); flush();
    A = lockArgs(KOIN, 10 * E8, secretOf(75));
    expect(() => { C!.lock(A!); }).toThrow("short token"); because("less than it owes");
  });

  it("AB-180: owed after claim_to and a claim to the fee wallet (no fee)", () => {
    const c = fresh();
    setBal(KOIN, SENDER, 3000 * E8);
    const a = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(76)));
    const b = makeLock(c, lockArgs(KOIN, 1000 * E8, secretOf(77), 48, SENDER, FEE_TO));
    const fee: u64 = 1000 * E8 * 15 / 10000;
    signer(RECEIVER);
    queuePayOut(KOIN, OTHER2, 1000 * E8, fee); flush();
    c.claim_to(new swaplock.claim_to_args(a.id, secretOf(76), OTHER2));
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(1000 * E8 + fee);
    nobody();
    queuePayOut(KOIN, FEE_TO, 1000 * E8, 0); flush();
    expect(c.claim(new swaplock.claim_args(b.id, secretOf(77))).fee).toBe(0);
    MockVM.commitTransaction();
    expect(c.get_owed(new swaplock.fee_token_args(KOIN)).value).toBe(fee);
    expect(bal(KOIN, CONTRACT_ID)).toBe(fee);
  });
});
