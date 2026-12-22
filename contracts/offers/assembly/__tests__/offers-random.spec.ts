// Offer board: a seeded random run (posts, messages, cancels, refused fee payments, wrong signers, clock jumps)
// checked step by step against a simple model of the rules: the next id, each listing's state, every wallet's open
// listings (at most 10), and that the fee was charged exactly once per paid listing that went through. TEST ONLY;
// the contract key and signatures are the same throwaway test values as offers.spec.ts.
import { Offers } from "../Offers";
import { offers } from "../proto/offers";
import { Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const ANN = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const BOB = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const CAT = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const FEE_TO = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
const ESCROW = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const FEE: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
const DAY: u64 = 24 * HOUR;
const STEPS = 400;

// mulberry32, seeded: the run is the same every time
let seed: u32 = 20261206;
function rnd(): u32 {
  seed += 0x6d2b79f5;
  let t: u32 = seed;
  t = (t ^ (t >> 15)) * (t | 1);
  t ^= t + (t ^ (t >> 7)) * (t | 61);
  return t ^ (t >> 14);
}
function below(n: u32): u32 { return rnd() % n; }
function chance(pct: u32): bool { return below(100) < pct; }

const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
function auth(account: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true)]);
}
function transfers(code: i32): void {
  MockVM.setCallContractResults([new system_calls.exit_arguments(code, code == 0 ? new chain.result(new Uint8Array(0)) : new chain.result(new Uint8Array(0), new chain.error_data("refused")))]);
}

// the model
class M { lister: i32 = 0; kind: u32 = 0; ref: u64 = 0; expires: u64 = 0; cancelled: bool = false; }
let model: M[] = [];
let now: u64 = 1000 * HOUR;
let fees: i32 = 0;
// closures in AssemblyScript can't capture locals: the call that must be refused goes through these
let B: Offers | null = null;
let ARGS: offers.post_arguments | null = null;
let CID: u64 = 0;

const who = (i: i32): Uint8Array => (i == 0 ? ANN : i == 1 ? BOB : CAT);
function openFor(i: i32): i32 {
  let n = 0;
  for (let k = 0; k < model.length; k++) if (model[k].lister == i && !model[k].cancelled && now < model[k].expires) n++;
  return n;
}
function isOpen(id: u64): bool {
  if (id < 1 || id > u64(model.length)) return false;
  const m = model[i32(id - 1)];
  return !m.cancelled && now < m.expires;
}
function msgsOn(i: i32, ref: u64): i32 {
  let n = 0;
  for (let k = 0; k < model.length; k++) {
    const m = model[k];
    if (m.lister == i && m.kind == 3 && m.ref == ref && !m.cancelled && now < m.expires) n++;
  }
  return n;
}
// reads a whole open list (the paid list when ref is 0, else the messages that answer ref) in pages of 20, checking
// the total, that no id shows twice and nothing cancelled is there
function readList(ref: u64, step: i32): u64[] {
  const ids: u64[] = [];
  let total: u64 = 0;
  for (let skip: u64 = 0; skip == 0 || skip < total; skip += 20) {
    const r = ref == 0 ? B!.get_listings(new offers.list_arguments(skip, 20)) : B!.get_replies(new offers.replies_arguments(ref, skip, 20));
    total = r.total;
    for (let i = 0; i < r.listings.length; i++) {
      const l = r.listings[i];
      expect(ids.includes(l.id)).toBe(false, `step ${step}: id ${l.id} twice in list ${ref}`);
      expect(l.cancelled).toBe(false, `step ${step}: cancelled ${l.id} left list ${ref}`);
      expect(ref == 0 ? l.kind != 3 : l.kind == 3 && l.ref_id == ref).toBe(true, `step ${step}: ${l.id} belongs in list ${ref}`);
      ids.push(l.id);
    }
    if (total == 0) break;
  }
  expect(u64(ids.length)).toBe(total, `step ${step}: list ${ref} total`);
  return ids;
}
function dealListed(i: i32, ref: u64): bool {
  for (let k = 0; k < model.length; k++) {
    const m = model[k];
    if (m.lister == i && m.kind == 1 && m.ref == ref && !m.cancelled && now < m.expires) return true;
  }
  return false;
}

describe("offer board, random run", () => {
  it(`${STEPS} random steps agree with the model`, () => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, now, 1));
    B = new Offers();
    const tx = new protocol.transaction(bytes(TXID));
    tx.signatures.push(bytes(SIG_CONTRACT));
    MockVM.setTransaction(tx);
    B!.initialize(new offers.settings(VUSDT, FEE_TO, FEE));
    MockVM.commitTransaction();
    MockVM.setTransaction(new protocol.transaction(bytes(TXID)));

    let ok = 0;
    let refused = 0;
    for (let step = 0; step < STEPS; step++) {
      const roll = below(100);
      // mock-vm compares storage keys as UTF-8 text, so listing ids 128 to 255 (key byte 0x80+) collide in the mock
      // only (a real chain compares bytes): the run stays below 128 listings.
      if (roll < 55 && model.length < 125) {
        // post: a deal, a cross-chain offer or a message, sometimes wrong
        const lister = i32(below(3));
        const signer = chance(8) ? i32((lister + 1 + below(2)) % 3) : lister;
        const kindRoll = below(10);
        const kind: u32 = kindRoll < 4 ? 1 : kindRoll < 8 ? 2 : 3;
        const days: u32 = chance(10) ? (chance(50) ? 0 : 31 + below(5)) : 1 + below(30);
        let ref: u64 = 0;
        if (kind == 1) ref = u64(1 + below(6));
        if (kind == 3) ref = u64(below(u32(model.length) + 3));
        const note = kind == 1 ? "" : chance(5) ? "" : "offer " + step.toString();
        const feeFails = kind != 3 && chance(10);
        // the stackable fee: 0 (= the minimum), a random amount from the minimum to 1000x, or a bad one either side
        const feeRoll = below(10);
        const fee: u64 = feeRoll < 4 ? 0 : feeRoll < 8 ? FEE + u64(below(999)) * FEE + u64(below(1000)) : feeRoll == 8 ? u64(below(u32(FEE))) : 1000 * FEE + 1 + u64(below(1000));
        const pays: u64 = kind == 3 ? 0 : fee == 0 ? FEE : fee;
        const feeOk = kind == 3 ? fee == 0 : fee == 0 || (fee >= FEE && fee <= 1000 * FEE);
        ARGS = new offers.post_arguments(who(lister), kind, kind == 1 ? ESCROW : new Uint8Array(0), ref, note, days, fee);
        let expect_ok = signer == lister && days >= 1 && days <= 30 && openFor(lister) < 10 && !feeFails && feeOk;
        if (kind == 1) expect_ok = expect_ok && !dealListed(lister, ref);
        if (kind == 2) expect_ok = expect_ok && note.length > 0;
        if (kind == 3) expect_ok = expect_ok && note.length > 0 && isOpen(ref) && msgsOn(lister, ref) < 3;
        auth(who(signer));
        transfers(feeFails ? 1 : 0);
        if (expect_ok) {
          const l = B!.post(ARGS!);
          // the fee: exactly one transfer of FEE from the lister to the fee wallet, in the fee token; messages are free
          const calls = MockVM.getCallContractArguments();
          expect(calls.length).toBe(kind == 3 ? 0 : 1, `step ${step}: fee calls`);
          if (kind != 3) {
            const t = Protobuf.decode<offers.token_transfer_arguments>(calls[0].args!, offers.token_transfer_arguments.decode);
            expect(Base58.encode(calls[0].contract_id!)).toBe(Base58.encode(VUSDT));
            expect(Base58.encode(t.from!)).toBe(Base58.encode(who(lister)));
            expect(Base58.encode(t.to!)).toBe(Base58.encode(FEE_TO));
            expect(t.value).toBe(pays, `step ${step}: fee paid`);
          }
          expect(l.paid).toBe(pays, `step ${step}: paid kept`);
          MockVM.clearCallContractArguments();
          MockVM.commitTransaction();
          const m = new M();
          m.lister = lister; m.kind = kind; m.ref = ref; m.expires = now + u64(days) * DAY;
          model.push(m);
          if (kind != 3) fees++;
          expect(l.id).toBe(u64(model.length), "next id");
          ok++;
        } else {
          expect(() => { B!.post(ARGS!); }).toThrow(`step ${step}: post must be refused`);
          refused++;
        }
      } else if (roll < 80 && model.length > 0) {
        // cancel: by the lister, by someone else, or a made-up number
        CID = u64(1 + below(u32(model.length) + 2));
        const known = CID <= u64(model.length);
        const signer = i32(below(3));
        const m = known ? model[i32(CID - 1)] : null;
        const canceller = m != null && chance(70) ? m.lister : signer;
        auth(who(canceller));
        const asLister = m != null && canceller == m.lister;
        if (m != null && !m.cancelled && asLister) {
          B!.cancel(new offers.id_arguments(CID));
          MockVM.commitTransaction();
          m.cancelled = true;
          ok++;
        } else {
          expect(() => { B!.cancel(new offers.id_arguments(CID)); }).toThrow(`step ${step}: cancel must be refused`);
          refused++;
        }
      } else if (roll < 86 && model.length > 0) {
        // anyone prunes a few random ids (open, closed or made up): open ones must stay in their lists
        const p = new offers.prune_arguments();
        const n: u32 = 1 + below(8);
        for (let k: u32 = 0; k < n; k++) p.ids.push(new offers.id_arguments(u64(1 + below(u32(model.length) + 2))));
        auth(who(i32(below(3))));
        B!.prune(p);
        MockVM.commitTransaction();
        ok++;
      } else {
        now += chance(50) ? u64(below(48)) * HOUR : u64(below(12)) * DAY;
        MockVM.setHeadInfo(new chain.head_info(null, now, 1));
      }

      MockVM.clearEvents();
      MockVM.clearLogs();
      MockVM.clearCallContractArguments();
      MockVM.commitTransaction();

      // after every step: each wallet's open listings, and every listing, as the model says
      for (let i = 0; i < 3; i++) {
        const open = B!.get_open_by_lister(new offers.lister_arguments(who(i))).listings;
        expect(open.length).toBe(openFor(i), `step ${step}: open listings of wallet ${i}`);
        expect(open.length <= 10).toBe(true, "never more than 10 open");
      }
      if (step % 20 == 19 || step == STEPS - 1) {
        for (let k = 0; k < model.length; k++) {
          const l = B!.get_listing(new offers.id_arguments(u64(k + 1)));
          expect(Base58.encode(l.lister!)).toBe(Base58.encode(who(model[k].lister)), `step ${step}: listing ${k + 1} lister (id ${l.id}, of ${model.length})`);
          expect(l.kind).toBe(model[k].kind);
          expect(l.cancelled).toBe(model[k].cancelled, `listing ${k + 1} cancelled`);
          expect(l.expires).toBe(model[k].expires);
        }
        expect(B!.get_listing(new offers.id_arguments(u64(model.length + 1))).id).toBe(0, "nothing past the last id");
        // the open lists: every open entry is in its list (expired ones may wait for a sweep or prune)
        const paid = readList(0, step);
        for (let k = 0; k < model.length; k++) {
          const id = u64(k + 1);
          if (model[k].kind != 3 && isOpen(id)) expect(paid.includes(id)).toBe(true, `step ${step}: open listing ${id} is in the paid list`);
        }
        for (let r = 0; r < model.length; r++) {
          const ref = u64(r + 1);
          const replies = readList(ref, step);
          for (let k = 0; k < model.length; k++) {
            if (model[k].kind == 3 && model[k].ref == ref && isOpen(u64(k + 1))) expect(replies.includes(u64(k + 1))).toBe(true, `step ${step}: open message ${k + 1} is on ${ref}`);
          }
        }
      }
    }
    log(`random run: ${ok} went through, ${refused} refused as the model said, ${model.length} listings, ${fees} fees`);
    expect(ok > 50 && refused > 20).toBe(true, "the run reached both kinds of step");
  });
});
