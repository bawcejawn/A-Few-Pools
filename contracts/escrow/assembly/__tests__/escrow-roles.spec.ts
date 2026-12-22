// Owner, guardian, pause, fee-settings notice and the upgrade gate. None of these can move, freeze or redirect a
// deal's tokens: cancel and cancel_to always work, and the contract key can never sign a transfer.
import { Base58, MockVM, authority, chain, protocol } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";
import {
  CONTRACT_ID, OWNER, OWNER2, GUARD, MAKER, TAKER, OTHER, FEE_TO, KOIN, VUSDT, VUSDC, VETH, E8, DAY, HOUR, T0,
  SIG_CONTRACT, SIG_OTHER, at, tx, signer, signers, nobody, direct, viaContract, reset, fresh, settings, stdSettings,
  createArgs, makeDeal, queueTake, queueCancel, takeArgs, flush, transfersMade, xfer, bal, setBal, b58, because,
  uploadTx, upgradeArgs, uploadOp, twoUploads, NEW_CODE, codeSha,
} from "./helpers";

let E: Escrow | null = null;
let S: escrow.fee_settings | null = null;
let A: escrow.address | null = null;
let ID: u64 = 0;
let TO: Uint8Array = new Uint8Array(0);
let T: escrow.take_args | null = null;

const upload = (): authority.authorize_arguments => new authority.authorize_arguments(authority.authorization_type.contract_upload, null);
// the upload being applied is the announced code with all three flags, and the owner signed (AB-161, AB-167), unless
// a test says otherwise
function uploadOk(e: Escrow, ownerSigns: bool = true): bool {
  if (ownerSigns) signer(OWNER); else nobody();
  return e.authorize(upload()).value;
}
function events(): string[] {
  const ev = MockVM.getEvents();
  const out: string[] = [];
  for (let i = 0; i < ev.length; i++) {
    let line = ev[i].name + ":";
    for (let j = 0; j < ev[i].impacted.length; j++) line += " " + b58(ev[i].impacted[j]);
    out.push(line);
  }
  return out;
}

describe("setup", () => {
  it("initialize: once, only signed by the contract key, never taking the owner from the payer, sane settings", () => {
    reset();
    E = new Escrow();
    tx(OWNER, SIG_OTHER);
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, stdSettings())); }).toThrow(); because("escrow's own key");
    tx(OWNER, null);
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, stdSettings())); }).toThrow(); because("escrow's own key");
    tx(OWNER, SIG_CONTRACT); // signed by the key, but not in the upload transaction (AB-169)
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, stdSettings())); }).toThrow(); because("same transaction as the escrow's upload");
    uploadTx(OWNER, SIG_CONTRACT, OTHER); // a transaction uploading some other contract
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, stdSettings())); }).toThrow(); because("same transaction as the escrow's upload");
    uploadTx(OWNER, SIG_CONTRACT);
    expect(() => { E!.initialize(new escrow.initialize_args(new Uint8Array(0), stdSettings())); }).toThrow(); because("owner must be");
    expect(() => { E!.initialize(new escrow.initialize_args(CONTRACT_ID, stdSettings())); }).toThrow(); because("its own owner");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(FEE_TO, 16))); }).toThrow(); because("at most 15 bps");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(null, 15))); }).toThrow(); because("needs a fee wallet");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(CONTRACT_ID, 15))); }).toThrow(); because("escrow itself");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(FEE_TO, 15, [VUSDT], [0]))); }).toThrow(); because("more than 0");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(FEE_TO, 15, [VUSDT, VUSDT], [1, 2]))); }).toThrow(); because("only one fee cap");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, settings(FEE_TO, 15, [CONTRACT_ID], [1]))); }).toThrow(); because("name a token");
    const many: Uint8Array[] = []; const caps: u64[] = [];
    for (let i = 0; i < 11; i++) { const t = new Uint8Array(25); t[1] = u8(i + 1); many.push(t); caps.push(1); }
    S = settings(FEE_TO, 15, many, caps);
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, S!)); }).toThrow(); because("at most 10");
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, null)); }).toThrow(); because("missing");
    viaContract(OTHER);
    expect(() => { E!.initialize(new escrow.initialize_args(OWNER, stdSettings())); }).toThrow(); because("directly");
    direct();
    E!.initialize(new escrow.initialize_args(OWNER, stdSettings()));
    MockVM.commitTransaction();
    expect(b58(E!.get_owner().value)).toBe(b58(OWNER));
    expect(E!.get_settings().current!.fee_bps).toBe(15);
    expect(E!.get_settings().current!.caps.length).toBe(2);
    expect(() => { E!.initialize(new escrow.initialize_args(OTHER, stdSettings())); }).toThrow(); because("only once");
    expect(b58(E!.get_info().owner)).toBe(b58(OWNER));
    expect(E!.get_info().template).toBe("afp-escrow/1");
  });

  it("a 0 bps setting may leave the fee wallet empty", () => {
    const e = fresh(settings(null, 0));
    expect(e.get_settings().current!.fee_bps).toBe(0);
  });
});

describe("owner handover", () => {
  it("two steps; only the proposed wallet accepts; the old owner's guardian, upgrade and fee change are cleared", () => {
    E = fresh();
    signer(OTHER);
    expect(() => { E!.propose_owner(new escrow.address(OWNER2)); }).toThrow(); because("not signed by the owner");
    signer(OWNER);
    expect(() => { E!.propose_owner(new escrow.address(CONTRACT_ID)); }).toThrow(); because("its own owner");
    expect(() => { E!.propose_owner(new escrow.address(OWNER)); }).toThrow(); because("already the owner");
    expect(() => { E!.accept_owner(); }).toThrow(); because("no owner change");
    viaContract(OTHER);
    expect(() => { E!.propose_owner(new escrow.address(OWNER2)); }).toThrow(); because("directly");
    direct();
    E!.propose_owner(new escrow.address(OWNER2));
    E!.set_guardian(new escrow.address(GUARD));
    E!.announce_upgrade(upgradeArgs());
    E!.announce_settings(settings(OTHER, 15));
    MockVM.commitTransaction();
    expect(b58(E!.get_pending_owner().value)).toBe(b58(OWNER2));
    signer(OWNER); // the old owner can't accept for the new one
    expect(() => { E!.accept_owner(); }).toThrow(); because("not signed by the proposed owner");
    signer(OWNER2);
    viaContract(OTHER);
    expect(() => { E!.accept_owner(); }).toThrow(); because("directly");
    direct();
    MockVM.clearEvents();
    E!.accept_owner();
    MockVM.commitTransaction();
    expect(b58(E!.get_owner().value)).toBe(b58(OWNER2));
    expect(b58(E!.get_pending_owner().value)).toBe("");
    expect(b58(E!.get_guardian().value)).toBe("");
    expect(E!.get_upgrade().announced_at).toBe(0);
    expect(E!.get_settings().effective_at).toBe(0);
    at(T0 + 2 * DAY);
    expect(b58(E!.get_settings().current!.fee_to)).toBe(b58(FEE_TO)); // the old owner's fee change never takes effect
    const ev = events();
    expect(ev.length).toBe(4);
    const names = OWNER2;
    expect(ev[0]).toBe("escrow.owner_event: " + b58(CONTRACT_ID) + " " + b58(OWNER) + " " + b58(names));
    signer(OWNER); // the old owner has no rights left
    expect(() => { E!.set_paused(new escrow.pause_args(true)); }).toThrow(); because("only the owner or the guardian");
  });

  it("proposing the empty address cancels a proposal", () => {
    E = fresh();
    signer(OWNER);
    E!.propose_owner(new escrow.address(OWNER2));
    E!.propose_owner(new escrow.address(new Uint8Array(0)));
    MockVM.commitTransaction();
    signer(OWNER2);
    expect(() => { E!.accept_owner(); }).toThrow(); because("no owner change");
  });
});

describe("guardian and pause", () => {
  it("set_guardian: owner only, never the owner or the escrow; the guardian pauses but never resumes", () => {
    E = fresh();
    signer(GUARD);
    expect(() => { E!.set_guardian(new escrow.address(GUARD)); }).toThrow(); because("not signed by the owner");
    signer(OWNER);
    expect(() => { E!.set_guardian(new escrow.address(OWNER)); }).toThrow(); because("different wallet");
    expect(() => { E!.set_guardian(new escrow.address(CONTRACT_ID)); }).toThrow(); because("its own guardian");
    MockVM.clearEvents();
    E!.set_guardian(new escrow.address(GUARD));
    MockVM.commitTransaction();
    expect(events()[0]).toBe("escrow.guardian_event: " + b58(CONTRACT_ID) + " " + b58(OWNER) + " " + b58(GUARD));
    signer(GUARD);
    E!.set_paused(new escrow.pause_args(true));
    E!.set_token_paused(new escrow.token_pause_args(KOIN, true));
    MockVM.commitTransaction();
    expect(E!.get_paused().value).toBe(true);
    expect(E!.get_token_paused(new escrow.address(KOIN)).value).toBe(true);
    expect(() => { E!.set_paused(new escrow.pause_args(false)); }).toThrow(); because("only the owner can resume");
    expect(() => { E!.set_token_paused(new escrow.token_pause_args(KOIN, false)); }).toThrow(); because("only the owner can resume");
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("not signed by the owner");
    expect(() => { E!.announce_settings(stdSettings()); }).toThrow(); because("not signed by the owner");
    expect(() => { E!.set_guardian(new escrow.address(OTHER)); }).toThrow(); because("not signed by the owner");
    expect(() => { E!.propose_owner(new escrow.address(GUARD)); }).toThrow(); because("not signed by the owner");
    viaContract(OTHER);
    expect(() => { E!.set_paused(new escrow.pause_args(true)); }).toThrow(); because("directly");
    direct();
    signer(OTHER);
    expect(() => { E!.set_paused(new escrow.pause_args(true)); }).toThrow(); because("only the owner or the guardian");
    signer(OWNER);
    E!.set_paused(new escrow.pause_args(false));
    E!.set_token_paused(new escrow.token_pause_args(KOIN, false));
    expect(E!.get_paused().value).toBe(false);
    expect(E!.get_token_paused(new escrow.address(KOIN)).value).toBe(false);
    E!.set_guardian(new escrow.address(new Uint8Array(0)));
    MockVM.commitTransaction();
    signer(GUARD);
    expect(() => { E!.set_paused(new escrow.pause_args(true)); }).toThrow(); because("only the owner or the guardian");
    signer(OWNER);
    expect(() => { E!.set_token_paused(new escrow.token_pause_args(CONTRACT_ID, true)); }).toThrow(); because("name a token");
  });

  it("a pause (whole or one token) stops create and take, never cancel or cancel_to", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, TAKER, 1000 * E8);
    const d1 = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    const d2 = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    const d3 = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    signer(OWNER);
    E!.set_paused(new escrow.pause_args(true));
    MockVM.commitTransaction();
    signer(MAKER);
    expect(() => { E!.create(createArgs(KOIN, 2, VETH, 1)); }).toThrow(); because("escrow is paused");
    const f = E!.get_take_fees(new escrow.take_fees_args(d1.id, TAKER));
    signer(TAKER);
    T = takeArgs(d1, TAKER, f.fee_give, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow(); because("escrow is paused");
    signer(MAKER);
    queueCancel(d1, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(d1.id)).state).toBe(3);
    MockVM.commitTransaction();
    queueCancel(d2, OTHER); flush();
    expect(E!.cancel_to(new escrow.cancel_to_args(d2.id, OTHER)).state).toBe(3);
    MockVM.commitTransaction();
    // one token paused: the escrow is open, but nothing new with that token on either side
    signer(OWNER);
    E!.set_paused(new escrow.pause_args(false));
    E!.set_token_paused(new escrow.token_pause_args(VUSDT, true));
    MockVM.commitTransaction();
    signer(MAKER);
    expect(() => { E!.create(createArgs(VUSDT, 2, VETH, 1)); }).toThrow(); because("tokens is paused");
    expect(() => { E!.create(createArgs(KOIN, 2, VUSDT, 1)); }).toThrow(); because("tokens is paused");
    signer(TAKER);
    T = takeArgs(d3, TAKER, f.fee_give, f.fee_get);
    expect(() => { E!.take(T!); }).toThrow(); because("tokens is paused");
    // after the deadline anyone can still send the maker's tokens home
    at(d3.deadline);
    nobody();
    queueCancel(d3, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(d3.id)).state).toBe(3);
    MockVM.commitTransaction();
    expect(bal(KOIN, CONTRACT_ID)).toBe(0);
  });
});

describe("fee settings notice", () => {
  it("a change takes effect exactly 24 hours after it is announced; until then takes pay the old fee", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 1000 * E8, VETH, 1 * E8));
    signer(MAKER);
    expect(() => { E!.announce_settings(settings(OTHER, 10)); }).toThrow(); because("not signed by the owner");
    signer(OWNER);
    expect(() => { E!.announce_settings(settings(OTHER, 16)); }).toThrow(); because("at most 15 bps");
    expect(() => { E!.cancel_settings(); }).toThrow(); because("no fee change");
    MockVM.clearEvents();
    E!.announce_settings(settings(OTHER, 10, [KOIN], [1 * E8]));
    MockVM.commitTransaction();
    expect(events()[0]).toBe("escrow.settings_event: " + b58(CONTRACT_ID) + " " + b58(OWNER));
    const info = E!.get_settings();
    expect(info.effective_at).toBe(T0 + DAY);
    expect(info.pending!.fee_bps).toBe(10);
    at(T0 + DAY - 1);
    let f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(150000000);
    expect(b58(f.fee_to)).toBe(b58(FEE_TO));
    at(T0 + DAY);
    f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    expect(f.fee_give).toBe(1 * E8); // 0.10% of 1000 = 1 KOIN, capped at 1 anyway
    expect(b58(f.fee_to)).toBe(b58(OTHER));
    expect(E!.get_settings().effective_at).toBe(0);
    expect(E!.get_settings().current!.fee_bps).toBe(10);
    // a later announcement folds the matured one in first, then waits 24 hours again
    signer(OWNER);
    E!.announce_settings(settings(FEE_TO, 15));
    MockVM.commitTransaction();
    at(T0 + 2 * DAY - 1);
    expect(E!.get_settings().current!.fee_bps).toBe(10);
    // cancel keeps the settings in force
    E!.cancel_settings();
    MockVM.commitTransaction();
    at(T0 + 5 * DAY);
    expect(E!.get_settings().current!.fee_bps).toBe(10);
    expect(b58(E!.get_settings().current!.fee_to)).toBe(b58(OTHER));
  });

  it("re-announcing restarts the 24 hours", () => {
    E = fresh();
    signer(OWNER);
    E!.announce_settings(settings(OTHER, 5));
    MockVM.commitTransaction();
    at(T0 + 20 * HOUR);
    E!.announce_settings(settings(OTHER, 6));
    MockVM.commitTransaction();
    at(T0 + DAY + 1);
    expect(E!.get_settings().current!.fee_bps).toBe(15);
    at(T0 + 20 * HOUR + DAY);
    expect(E!.get_settings().current!.fee_bps).toBe(6);
  });
});

describe("upgrade gate", () => {
  it("only between 24 hours and 8 days after an announcement, owner pays, contract key signs, once", () => {
    E = fresh();
    tx(OWNER, SIG_CONTRACT);
    expect(uploadOk(E!)).toBe(false); // nothing announced
    signer(MAKER);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("not signed by the owner");
    signer(OWNER);
    viaContract(OTHER);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("directly");
    direct();
    MockVM.clearEvents();
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    expect(events()[0]).toBe("escrow.upgrade_event: " + b58(CONTRACT_ID) + " " + b58(OWNER));
    const u = E!.get_upgrade();
    expect(u.allowed_from).toBe(T0 + DAY);
    expect(u.allowed_until).toBe(T0 + 8 * DAY);
    at(T0 + DAY - 1); // 23:59:59.999
    expect(uploadOk(E!)).toBe(false);
    at(T0 + 8 * DAY + 1);
    expect(uploadOk(E!)).toBe(false);
    at(T0 + DAY);
    uploadOp();
    tx(OTHER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false); // a stranger pays
    tx(OWNER, SIG_OTHER); uploadOp();
    expect(uploadOk(E!)).toBe(false); // no contract key
    tx(OWNER, null); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    expect(E!.get_upgrade().announced_at).toBe(T0); // refusals change nothing
    tx(OWNER, SIG_CONTRACT); uploadOp();
    MockVM.clearEvents();
    expect(uploadOk(E!)).toBe(true);
    MockVM.commitTransaction();
    expect(events()[0]).toBe("escrow.upgrade_event: " + b58(CONTRACT_ID) + " " + b58(OWNER));
    expect(E!.get_upgrade().announced_at).toBe(0);
    expect(uploadOk(E!)).toBe(false); // one announcement, one upload
  });

  it("8 days exactly is still allowed", () => {
    E = fresh();
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    at(T0 + 8 * DAY);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(true);
  });

  it("AB-169 + AB-175: no re-announcing over an open one; after a cancel, 7 days of normal deals first; then the full 24 hours again", () => {
    E = fresh();
    signer(OWNER);
    expect(() => { E!.cancel_upgrade(); }).toThrow(); because("no upgrade");
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    at(T0 + 10 * HOUR);
    signer(OWNER);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("already announced");
    at(T0 + 23 * HOUR);
    E!.cancel_upgrade();
    MockVM.commitTransaction();
    expect(E!.get_upgrade().next_announce_at).toBe(T0 + 23 * HOUR + 7 * DAY);
    at(T0 + DAY);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    signer(OWNER);
    at(T0 + 23 * HOUR + 7 * DAY - 1);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("7 days after the last one ended");
    setBal(KOIN, MAKER, 10 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 2, VUSDT, 1)); // new deals work in between
    at(T0 + 23 * HOUR + 7 * DAY);
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    at(T0 + 23 * HOUR + 8 * DAY - 1);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    at(T0 + 23 * HOUR + 8 * DAY);
    // AB-172: one deal is still open: the upload waits until it is closed
    expect(E!.get_open_total().value).toBe(1);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(false);
    signer(MAKER);
    queueCancel(d, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(d.id)).state).toBe(3);
    MockVM.commitTransaction();
    expect(E!.get_open_total().value).toBe(0);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!)).toBe(true);
  });

  it("AB-169 + AB-175: a window that ran out unused (8 days open) needs 16 days before the next announcement", () => {
    E = fresh();
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    at(T0 + 24 * DAY - 1);
    signer(OWNER);
    expect(() => { E!.announce_upgrade(upgradeArgs()); }).toThrow(); because("7 days after the last one ended");
    expect(E!.get_upgrade().next_announce_at).toBe(T0 + 24 * DAY);
    at(T0 + 24 * DAY);
    E!.announce_upgrade(upgradeArgs());
    expect(E!.get_upgrade().announced_at).toBe(T0 + 24 * DAY);
  });

  it("AB-161: announce names the code sha256 and all three flags; only that exact upload passes", () => {
    E = fresh();
    signer(OWNER);
    expect(() => { E!.announce_upgrade(new escrow.announce_upgrade_args(new Uint8Array(31), true, true, true)); }).toThrow(); because("sha256");
    expect(() => { E!.announce_upgrade(new escrow.announce_upgrade_args(codeSha(NEW_CODE), false, true, true)); }).toThrow(); because("all three authorize flags");
    expect(() => { E!.announce_upgrade(new escrow.announce_upgrade_args(codeSha(NEW_CODE), true, false, true)); }).toThrow(); because("all three authorize flags");
    expect(() => { E!.announce_upgrade(new escrow.announce_upgrade_args(codeSha(NEW_CODE), true, true, false)); }).toThrow(); because("all three authorize flags");
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    const u = E!.get_upgrade();
    expect(b58(u.code_sha256)).toBe(b58(codeSha(NEW_CODE)));
    expect(u.authorizes_call_contract && u.authorizes_transaction_application && u.authorizes_upload_contract).toBe(true);
    at(T0 + DAY);
    tx(OWNER, SIG_CONTRACT);
    const other: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 9];
    uploadOp(other); expect(uploadOk(E!)).toBe(false);                       // other code
    uploadOp(NEW_CODE, false, true, true); expect(uploadOk(E!)).toBe(false); // call flag off
    uploadOp(NEW_CODE, true, false, true); expect(uploadOk(E!)).toBe(false); // application flag off
    uploadOp(NEW_CODE, true, true, false); expect(uploadOk(E!)).toBe(false); // upload flag off
    uploadOp(NEW_CODE, true, true, true, OTHER); expect(uploadOk(E!)).toBe(false); // another contract's upload
    twoUploads(other); expect(uploadOk(E!)).toBe(false);                    // the announced code plus a second upload of this escrow
    expect(E!.get_upgrade().announced_at).toBe(T0); // refusals use nothing up
    uploadOp(); expect(uploadOk(E!)).toBe(true);
  });

  it("AB-167: the owner must also sign the upload (paying alone is not enough)", () => {
    E = fresh();
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    at(T0 + DAY);
    tx(OWNER, SIG_CONTRACT); uploadOp();
    expect(uploadOk(E!, false)).toBe(false);
    expect(uploadOk(E!, true)).toBe(true);
  });

  it("no new deal while an upgrade is announced; makers can still cancel and takes still work; open again after", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, TAKER, 1000 * E8);
    const d1 = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    const d2 = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    at(T0 + HOUR);
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    signer(MAKER);
    expect(() => { E!.create(createArgs(KOIN, 2, VUSDT, 1)); }).toThrow(); because("upgrade of the escrow is announced");
    queueCancel(d1, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(d1.id)).state).toBe(3);
    MockVM.commitTransaction();
    const f = E!.get_take_fees(new escrow.take_fees_args(d2.id, TAKER));
    signer(TAKER);
    queueTake(d2, TAKER, f.fee_give, f.fee_get, FEE_TO); flush();
    expect(E!.take(takeArgs(d2, TAKER, f.fee_give, f.fee_get)).state).toBe(2);
    MockVM.commitTransaction();
    // after the window runs out unused, new deals are allowed again
    at(T0 + HOUR + 8 * DAY + 1);
    makeDeal(E!, createArgs(KOIN, 1 * E8, VUSDT, 1));
    expect(E!.get_info().deal_count).toBe(3);
  });

  it("AB-160: while an upgrade is announced anyone can send an open deal back to its maker (never elsewhere)", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8, null, 300)); // deadline far away
    ID = d.id;
    signer(OTHER);
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow(); because("only the maker");
    signer(OWNER);
    E!.announce_upgrade(upgradeArgs());
    MockVM.commitTransaction();
    signer(OTHER);
    TO = OTHER;
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, TO)); }).toThrow(); because("maker");
    queueCancel(d, MAKER); flush();
    expect(E!.cancel(new escrow.deal_id_args(ID)).state).toBe(3);
    MockVM.commitTransaction();
    expect(bal(KOIN, MAKER)).toBe(1000 * E8);
    expect(bal(KOIN, OTHER)).toBe(0);
    expect(E!.get_open_count(new escrow.address(MAKER)).value).toBe(0);
  });

  it("the contract key can never sign a transfer, nor can any other contract; only the escrow's own code", () => {
    E = fresh();
    const call = new authority.call_data(KOIN, 0x27f576ca, new Uint8Array(0), new Uint8Array(0));
    tx(OWNER, SIG_CONTRACT);
    expect(E!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, call)).value).toBe(false);
    const call2 = new authority.call_data(KOIN, 0x27f576ca, OTHER, new Uint8Array(0));
    expect(E!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, call2)).value).toBe(false);
    const own = new authority.call_data(KOIN, 0x27f576ca, CONTRACT_ID, new Uint8Array(0));
    expect(E!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, own)).value).toBe(true);
    expect(E!.authorize(new authority.authorize_arguments(authority.authorization_type.transaction_application, null)).value).toBe(false);
    expect(E!.authorize(new authority.authorize_arguments(authority.authorization_type.contract_call, null)).value).toBe(false);
  });

  it("no owner or guardian call sends any token", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    flush();
    signer(OWNER);
    E!.set_guardian(new escrow.address(GUARD));
    E!.set_paused(new escrow.pause_args(true));
    E!.set_token_paused(new escrow.token_pause_args(KOIN, true));
    E!.announce_settings(settings(OTHER, 15));
    E!.cancel_settings();
    E!.announce_upgrade(upgradeArgs());
    E!.cancel_upgrade();
    E!.propose_owner(new escrow.address(OWNER2));
    signer(OWNER2);
    E!.accept_owner();
    expect(MockVM.getCallContractArguments().length).toBe(0);
    expect(E!.get_deal(new escrow.deal_id_args(1)).state).toBe(1);
  });
});

describe("direct calls only", () => {
  it("every owner, guardian and deal call is refused from inside another contract", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    ID = d.id;
    TO = OTHER;
    viaContract(OTHER);
    signers([MAKER, OWNER, GUARD, OWNER2]);
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow(); because("directly");
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, TO)); }).toThrow(); because("directly");
    expect(() => { E!.set_guardian(new escrow.address(GUARD)); }).toThrow(); because("directly");
    expect(() => { E!.set_token_paused(new escrow.token_pause_args(KOIN, true)); }).toThrow(); because("directly");
    expect(() => { E!.announce_settings(stdSettings()); }).toThrow(); because("directly");
    expect(() => { E!.cancel_settings(); }).toThrow(); because("directly");
    expect(() => { E!.cancel_upgrade(); }).toThrow(); because("directly");
    // even after the deadline, when anyone may cancel
    at(d.deadline + 1);
    expect(() => { E!.cancel(new escrow.deal_id_args(ID)); }).toThrow(); because("directly");
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, TO)); }).toThrow(); because("directly");
    // the maker's own wallet contract calling in is not direct either
    viaContract(MAKER);
    expect(() => { E!.cancel_to(new escrow.cancel_to_args(ID, TO)); }).toThrow(); because("directly");
    direct();
    expect(E!.get_deal(new escrow.deal_id_args(ID)).state).toBe(1);
  });

  it("a fee change that has already taken effect survives an owner handover", () => {
    E = fresh();
    signer(OWNER);
    E!.announce_settings(settings(OTHER, 7));
    E!.propose_owner(new escrow.address(OWNER2));
    MockVM.commitTransaction();
    at(T0 + DAY);
    signer(OWNER2);
    E!.accept_owner();
    MockVM.commitTransaction();
    at(T0 + 10 * DAY);
    expect(E!.get_settings().current!.fee_bps).toBe(7);
    expect(b58(E!.get_settings().current!.fee_to)).toBe(b58(OTHER));
  });

  it("the taken event names the fee wallet", () => {
    E = fresh();
    setBal(KOIN, MAKER, 1000 * E8);
    setBal(VUSDT, TAKER, 1000 * E8);
    const d = makeDeal(E!, createArgs(KOIN, 100 * E8, VUSDT, 10 * E8));
    const f = E!.get_take_fees(new escrow.take_fees_args(d.id, TAKER));
    signer(TAKER);
    queueTake(d, TAKER, f.fee_give, f.fee_get, FEE_TO); flush();
    MockVM.clearEvents();
    E!.take(takeArgs(d, TAKER, f.fee_give, f.fee_get));
    expect(events()[0]).toBe("escrow.taken_event: " + b58(MAKER) + " " + b58(TAKER) + " " + b58(FEE_TO));
  });
});
