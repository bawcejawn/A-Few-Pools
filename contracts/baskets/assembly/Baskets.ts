// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools Baskets {{ version }}
//
// Two things, both used by the Rebalance page:
// 1. Baskets saved per wallet. Each wallet keeps up to 10 Baskets (a name plus 1 to 10 different tokens whose
//    shares add up to exactly 100%). Only that wallet can save or delete its own Baskets. Saving costs the wallet
//    a little mana; no fee.
// 2. Sponsored Baskets. Anyone can ask for a Basket to be shown on the page for 1, 2 or 4 weeks by paying
//    price_per_week per week in pay_token (vUSDT, fixed forever), plus a small request_fee that goes to fee_to at once
//    and is never refunded (it makes filling the waiting list with requests cost real money). The weekly payment
//    waits in this contract until the owner decides:
//      - approve: the payment goes to fee_to and the Basket is shown from now for the paid weeks;
//      - refuse:  the weekly payment goes back to the sponsor;
//      - the sponsor can also withdraw a request that is still waiting and get the weekly payment back.
//    At most max_active sponsored Baskets (an owner setting, 1 to 100) are shown at the same time; approve fails
//    while that many are running.
// - This contract never routes or swaps anything. It holds only sponsor payments that are waiting for a decision.
// - authorize(): tokens leave this contract only through its own code (a refund or an approval). New code needs
//   TWO keys: an owner announcement (announce_upgrade, naming the new code) and then, 24 hours to 8 days later, the
//   contract key's signature on an upload of exactly that code. Deploy order and why: docs/baskets-contract.md.
// - initialize is accepted only from a transaction signed by the contract key, so it works with the overrides on.
// - The owner can hand the owner role to another wallet (propose_owner, then accept_owner signed by that wallet).
// - Audit round 3 (v2 of this contract):
//   AB-041: owner actions and accept_owner must be called DIRECTLY by the signed transaction, never from inside another
//           contract (the pool's AB-021 rule): a token's code running in an owner-signed transaction can't act as owner.
//   AB-052: every settings or owner change, and every close of the upgrade window, is an event; accept_owner closes any
//           upgrade window the old owner opened.
//   AB-043: an upload must be paid by the owner wallet (as well as signed by the contract key, inside the announced
//           window), and one announcement allows ONE upload: the window closes as the upload is accepted.
//   AB-047: upgrade events name this contract and the owner (impacted), so a watcher keyed on either sees them.
// - Audit 2026-12-09 (v3 of this contract):
//   AB-052 (rest): accept_owner also points fee_to at the new owner, so sponsor payments never keep going to a
//           wallet chosen by the old owner; the new owner can set another fee_to afterwards.
//   The price sums in request_sponsor are checked (the pool's AB-064 rule: no plain u64 sum in a money path).
// - Audit 2026-12-11: AB-090: request_sponsor and withdraw_sponsor must be called directly (or by the sponsor's own
//   smart wallet), never from another contract inside a transaction the sponsor signed.
// - Audit 2026-12-18 (RUN 5, still v3: not uploaded yet): AB-116 every upload waits 24 hours after the announcement
//   (window 24 hours to 8 days; always on); AB-123 the announcement names the new code's sha256 and the upload must
//   carry exactly that code with all three authorize flags on; AB-144 the busy flag is keyed by transaction id.
// - Red team 2026-12-22 (still v3): request_sponsor refuses a payment that does not arrive in full.

import { System, Storage, Protobuf, authority, Arrays, StringBytes, Crypto, value, protocol } from "@koinos/sdk-as";
import { baskets } from "./proto/baskets";

const SETTINGS_SPACE_ID = 0;
const SAVED_SPACE_ID = 1;
const REQUESTS_SPACE_ID = 2;
const NEXT_ID_SPACE_ID = 3;
const LOCK_SPACE_ID = 4;    // v2's busy flag (block time); not read from v3 (AB-144)
const ACTIVE_SPACE_ID = 5;   // ids of approved requests (at most max_active still running)
const WAITING_SPACE_ID = 6;  // ids of requests waiting for the owner (at most 100)
const UPGRADE_SPACE_ID = 7;  // when the owner last announced an upgrade (v3: and the code it names)
const BUSY_SPACE_ID = 8;     // v3 (AB-144): the transaction inside the contract right now

const MAX_SAVED: u32 = 10;        // Baskets per wallet
const MAX_ENTRIES: i32 = 10;      // tokens per Basket
const MAX_NAME_BYTES: i32 = 40;
const MAX_ACTIVE_CAP: u32 = 100;  // the highest max_active the owner can set
const MAX_PRICE: u64 = 100000 * 100000000; // a typo guard: 100 000 pay tokens per week
const WEEK_MS: u64 = 7 * 24 * 3600 * 1000;
const MAX_WAITING: i32 = 100;     // requests waiting for a decision at the same time
const PAGE: u32 = 25;             // the most requests one read returns
const UPGRADE_DELAY_MS: u64 = 24 * 3600 * 1000;       // v3: no upload before 24 hours after the announcement
const UPGRADE_WINDOW_MS: u64 = 7 * 24 * 3600 * 1000;  // nor after 7 days more: announce again
const BIG_BUFFER: u32 = 512 * 1024;                   // reading a transaction that carries an upload (the whole new wasm)
const TRANSFER_ENTRY: u32 = 0x27f576ca;
const BALANCE_OF_ENTRY: u32 = 0x5c721497;

const WAITING: u32 = 0;
const APPROVED: u32 = 1;
const REFUSED: u32 = 2;
const WITHDRAWN: u32 = 3;

function fail(msg: string): void {
  System.revert(msg);
}

// the whole transaction, read with a system buffer big enough for an upload's wasm (set once: each set allocates)
function bigTransaction(): protocol.transaction {
  if (System.getSystemBufferSize() < BIG_BUFFER) System.setSystemBufferSize(BIG_BUFFER);
  return System.getTransaction();
}

// sha256 digest of some bytes (the system call may answer a multihash 0x12 0x20 + digest: the prefix is dropped)
function sha256(data: Uint8Array): Uint8Array {
  const h = System.hash(Crypto.multicodec.sha2_256, data);
  if (!h) return new Uint8Array(0);
  if (h.length == 34 && h[0] == 0x12 && h[1] == 0x20) return h.slice(2);
  return h;
}

function idKey(id: u64): Uint8Array {
  const k = new Uint8Array(8);
  for (let i = 0; i < 8; i++) k[i] = u8((id >> (8 * (7 - i))) & 0xff);
  return k;
}

function slotKey(owner: Uint8Array, slot: u32): Uint8Array {
  const k = new Uint8Array(owner.length + 1);
  k.set(owner, 0);
  k[owner.length] = u8(slot);
  return k;
}

export class Baskets {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  settings: Storage.Obj<baskets.settings> = new Storage.Obj(
    this.contractId,
    SETTINGS_SPACE_ID,
    baskets.settings.decode,
    baskets.settings.encode,
    () => new baskets.settings()
  );

  saved: Storage.Map<Uint8Array, baskets.basket> = new Storage.Map(
    this.contractId,
    SAVED_SPACE_ID,
    baskets.basket.decode,
    baskets.basket.encode,
    () => new baskets.basket()
  );

  requests: Storage.Map<Uint8Array, baskets.sponsor_request> = new Storage.Map(
    this.contractId,
    REQUESTS_SPACE_ID,
    baskets.sponsor_request.decode,
    baskets.sponsor_request.encode,
    () => new baskets.sponsor_request()
  );

  nextId: Storage.Obj<baskets.uint64> = new Storage.Obj(
    this.contractId,
    NEXT_ID_SPACE_ID,
    baskets.uint64.decode,
    baskets.uint64.encode,
    () => new baskets.uint64(1)
  );

  active: Storage.Obj<baskets.id_list> = new Storage.Obj(
    this.contractId,
    ACTIVE_SPACE_ID,
    baskets.id_list.decode,
    baskets.id_list.encode,
    () => new baskets.id_list()
  );

  waiting: Storage.Obj<baskets.id_list> = new Storage.Obj(
    this.contractId,
    WAITING_SPACE_ID,
    baskets.id_list.decode,
    baskets.id_list.encode,
    () => new baskets.id_list()
  );

  upgrade: Storage.Obj<baskets.upgrade_state> = new Storage.Obj(
    this.contractId,
    UPGRADE_SPACE_ID,
    baskets.upgrade_state.decode,
    baskets.upgrade_state.encode,
    () => new baskets.upgrade_state(0, new Uint8Array(0))
  );

  busy: Storage.Obj<baskets.busy_state> = new Storage.Obj(
    this.contractId,
    BUSY_SPACE_ID,
    baskets.busy_state.decode,
    baskets.busy_state.encode,
    () => new baskets.busy_state(new Uint8Array(0))
  );


  // ---------- helpers ----------

  _address(a: Uint8Array | null, what: string): Uint8Array {
    if (!a || a.length != 25) fail("invalid " + what);
    return a!;
  }

  // approved payments must leave the contract: never to the contract itself
  _feeTo(a: Uint8Array | null): Uint8Array {
    const to = this._address(a, "fee_to");
    if (Arrays.equal(to, this.contractId)) fail("fee_to can't be this contract");
    return to;
  }

  _without(list: Storage.Obj<baskets.id_list>, id: u64): void {
    const ids = list.get()!.ids, out: u64[] = [];
    for (let i = 0; i < ids.length; i++) if (ids[i] != id) out.push(ids[i]);
    const l = new baskets.id_list();
    l.ids = out;
    list.put(l);
  }

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  _requireAuthority(account: Uint8Array): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not authorized");
  }

  _settings(): baskets.settings {
    const s = this.settings.get()!;
    if (!s.owner || s.owner!.length == 0) fail("not initialized");
    return s;
  }

  // AB-041: called directly by the transaction (a top-level operation), not from inside another contract
  _requireDirect(): void {
    const c = System.getCaller();
    if (c.caller.length > 0) fail("owner actions must be called directly, not from another contract");
  }

  // AB-090 + AB-104: a sponsor action, save_basket or delete_basket must come from the signed transaction itself, or from the sponsor's own smart wallet;
  // never from another contract running inside a transaction the sponsor signed (Share lock v2's AB-065 rule)
  _requireDirectFor(account: Uint8Array): void {
    const caller = System.getCaller().caller;
    if (caller.length != 0 && !Arrays.equal(caller, account)) fail("call this directly from your wallet, not through another contract");
  }

  _requireOwner(): baskets.settings {
    this._requireDirect();
    const s = this._settings();
    this._requireAuthority(s.owner!);
    return s;
  }

  // AB-052: settings and owner changes are public events (impacted: who receives payments, the owner and the offer)
  // (also: a withdrawn owner offer names the wallet it was made to)
  _settingsEvent(s: baskets.settings, also: Uint8Array = new Uint8Array(0)): void {
    const imp: Uint8Array[] = [s.owner!];
    if (s.fee_to && s.fee_to!.length > 0 && !Arrays.equal(s.fee_to!, s.owner!)) imp.push(s.fee_to!);
    if (s.pending_owner && s.pending_owner!.length > 0) imp.push(s.pending_owner!);
    else if (also.length > 0) imp.push(also);
    System.event("baskets.settings_event", Protobuf.encode(s, baskets.settings.encode), imp);
  }

  // AB-047: every change of the upgrade window is an event naming this contract and the owner
  _upgradeEvent(info: baskets.upgrade_info, owner: Uint8Array): void {
    System.event("baskets.upgrade_event", Protobuf.encode(info, baskets.upgrade_info.encode), [this.contractId, owner]);
  }

  // AB-094 + v3 AB-144: the busy flag holds the id of the transaction inside the contract (as the escrow and the swap
  // lock do): a call is refused while a call of this same transaction is still inside, and a flag left by another
  // transaction can never block the contract (no path leaves one set today; this makes sure no future one can).
  // Space 4 (v2's block-time flag) is no longer read.
  _txId(): Uint8Array {
    const f = System.getTransactionField("id");
    if (!f || f.bytes_value.length == 0) fail("no transaction id");
    return f!.bytes_value;
  }

  _enter(): void {
    const me = this._txId();
    const b = this.busy.get()!.txid;
    if (b && b!.length > 0 && Arrays.equal(b!, me)) fail("reentrancy");
    this.busy.put(new baskets.busy_state(me));
  }

  _exit(): void {
    this.busy.put(new baskets.busy_state(new Uint8Array(0)));
  }

  // the upgrade view for an announcement made at `a` naming code `h` (a == 0: none)
  _upgradeInfo(a: u64, h: Uint8Array | null): baskets.upgrade_info {
    if (a == 0) return new baskets.upgrade_info(0, 0, 0, new Uint8Array(0));
    return new baskets.upgrade_info(a, a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS, a + UPGRADE_DELAY_MS, h ? h! : new Uint8Array(0));
  }

  _noUpgrade(): baskets.upgrade_info {
    return new baskets.upgrade_info(0, 0, 0, new Uint8Array(0));
  }

  // v3 AB-123 (as the pool's and the escrow's AB-161): the one upload of this contract's own code in the current
  // transaction, or null (none, or more than one)
  _ownUpload(): protocol.upload_contract_operation | null {
    const ops = bigTransaction().operations;
    let found: protocol.upload_contract_operation | null = null;
    for (let i = 0; i < ops.length; i++) {
      const up = ops[i].upload_contract;
      if (up && Arrays.equal(up.contract_id, this.contractId)) {
        if (found) return null;
        found = up;
      }
    }
    return found;
  }

  _transfer(token: Uint8Array, from: Uint8Array, to: Uint8Array, v: u64): void {
    if (v == 0) return;
    const args = Protobuf.encode(new baskets.token_transfer_arguments(from, to, v), baskets.token_transfer_arguments.encode);
    const res = System.call(token, TRANSFER_ENTRY, args);
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message : "unknown error";
      fail("token transfer failed: " + msg);
    }
  }

  // this contract's own balance (balance_of takes one address and answers one uint64: the same bytes as these messages)
  _balance(token: Uint8Array): u64 {
    const res = System.call(token, BALANCE_OF_ENTRY, Protobuf.encode(new baskets.address(this.contractId), baskets.address.encode));
    if (res.code != 0 || res.res.object == null) fail("could not read the pay token's balance");
    return Protobuf.decode<baskets.uint64>(res.res.object!, baskets.uint64.decode).value;
  }

  // a payment this contract will hold: exactly `v` must arrive, as in the escrow and the swap lock. A token that keeps
  // part of a transfer would leave the contract owing its waiting sponsors more than it holds.
  _pull(token: Uint8Array, from: Uint8Array, v: u64): void {
    const before = this._balance(token);
    this._transfer(token, from, this.contractId, v);
    const after = this._balance(token);
    if (after < before || after - before != v) fail("the pay token did not deliver the full payment");
  }

  // a payment out of this contract (approve, refuse, withdraw): exactly `v` must leave, the same rule as the escrow.
  // Otherwise nothing happens: the request stays waiting, with its payment still held, and can be tried again.
  _push(token: Uint8Array, to: Uint8Array, v: u64): void {
    if (v == 0) return;
    const before = this._balance(token);
    this._transfer(token, this.contractId, to, v);
    const after = this._balance(token);
    if (before < after || before - after != v) fail("the pay token took more or less than the amount sent");
  }

  // a Basket is well-formed: a name of 1 to 40 bytes, 1 to 10 different 25-byte tokens, each share > 0, total 10000
  _checkBasket(b: baskets.basket | null): baskets.basket {
    if (!b) fail("missing basket");
    const n = b!.name ? StringBytes.stringToBytes(b!.name!).length : 0;
    if (n == 0 || n > MAX_NAME_BYTES) fail("name must be 1 to 40 bytes");
    const e = b!.entries;
    if (e.length == 0 || e.length > MAX_ENTRIES) fail("a basket has 1 to 10 tokens");
    let total: u64 = 0;
    for (let i = 0; i < e.length; i++) {
      this._address(e[i].token, "token");
      if (e[i].bps == 0 || e[i].bps > 10000) fail("each share must be 1 to 10000 bps");
      total += u64(e[i].bps);
      for (let j = 0; j < i; j++) if (Arrays.equal(e[i].token, e[j].token)) fail("a token is listed twice");
    }
    if (total != 10000) fail("shares must add up to 10000 bps");
    return b!;
  }

  _event(name: string, r: baskets.sponsor_request): void {
    System.event(
      name,
      Protobuf.encode(new baskets.sponsor_event(r.id, r.sponsor, r.status, r.paid, r.fee), baskets.sponsor_event.encode),
      [r.sponsor!]
    );
  }

  // ids of approved requests whose time has not run out yet (expired ones dropped)
  _running(now: u64): u64[] {
    const ids = this.active.get()!.ids, out: u64[] = [];
    for (let i = 0; i < ids.length; i++) {
      const r = this.requests.get(idKey(ids[i]))!;
      if (r.id == ids[i] && r.status == APPROVED && r.end > now) out.push(ids[i]);
    }
    return out;
  }

  _checkLimits(price: u64, maxActive: u32, fee: u64): void {
    if (price == 0 || price > MAX_PRICE) fail("invalid price");
    if (maxActive == 0 || maxActive > MAX_ACTIVE_CAP) fail("max_active must be 1 to 100");
    if (fee > MAX_PRICE) fail("invalid request fee");
  }

  _request(id: u64): baskets.sponsor_request {
    const r = this.requests.get(idKey(id))!;
    if (r.id != id || id == 0) fail("no such request");
    return r;
  }

  // ---------- owner and settings ----------

  /**
   * Set the owner, the pay token, where payments go, the weekly price, max_active and the request fee. Once, signed
   * by the contract key.
   * @external
   */
  initialize(args: baskets.initialize_arguments): baskets.empty_object {
    const s = this.settings.get()!;
    if (s.owner && s.owner!.length > 0) fail("already initialized");
    if (!this._signedByContractKey()) fail("initialize needs the contract key's signature");
    const owner = this._address(args.owner, "owner");
    const pay = this._address(args.pay_token, "pay token");
    const to = this._feeTo(args.fee_to);
    if (Arrays.equal(owner, this.contractId)) fail("the contract can't own itself");
    this._checkLimits(args.price_per_week, args.max_active, args.request_fee);
    this.settings.put(new baskets.settings(owner, pay, to, args.price_per_week, new Uint8Array(0), args.max_active, args.request_fee));
    return new baskets.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_settings(): baskets.settings {
    return this.settings.get()!;
  }

  /**
   * Change where payments go, the weekly price, how many sponsored Baskets can run at once and the request fee.
   * Requests already made keep what they paid; Baskets already running keep running if max_active is lowered.
   * @external
   * @event baskets.settings_event baskets.settings
   */
  set_settings(args: baskets.set_settings_arguments): baskets.empty_object {
    const s = this._requireOwner();
    s.fee_to = this._feeTo(args.fee_to);
    this._checkLimits(args.price_per_week, args.max_active, args.request_fee);
    s.price_per_week = args.price_per_week;
    s.max_active = args.max_active;
    s.request_fee = args.request_fee;
    this.settings.put(s);
    this._settingsEvent(s);
    return new baskets.empty_object();
  }

  /**
   * Offer the owner role to another wallet; it becomes owner only when that wallet signs accept_owner.
   * An empty address cancels the offer.
   * @external
   * @event baskets.settings_event baskets.settings
   */
  propose_owner(args: baskets.address): baskets.empty_object {
    const s = this._requireOwner();
    const prev = s.pending_owner && s.pending_owner!.length > 0 ? s.pending_owner! : new Uint8Array(0);
    if (args.value && args.value!.length > 0) {
      this._address(args.value, "owner");
      if (Arrays.equal(args.value!, this.contractId)) fail("the contract can't own itself");
      s.pending_owner = args.value;
    } else s.pending_owner = new Uint8Array(0);
    this.settings.put(s);
    this._settingsEvent(s, prev);
    return new baskets.empty_object();
  }

  /**
   * @external
   * @event baskets.settings_event baskets.settings
   * @event baskets.upgrade_event baskets.upgrade_info
   */
  accept_owner(): baskets.empty_object {
    this._requireDirect();
    const s = this._settings();
    if (!s.pending_owner || s.pending_owner!.length == 0) fail("no owner offer");
    this._requireAuthority(s.pending_owner!);
    const old = s.owner!;
    s.owner = s.pending_owner;
    s.pending_owner = new Uint8Array(0);
    // AB-052: the old owner's fee destination goes with it; payments go to the new owner until it sets another
    s.fee_to = s.owner;
    this.settings.put(s);
    this._settingsEvent(s, old);
    // the old owner's announcement must not stay usable by the new owner's contract key (AB-052)
    if (this.upgrade.get()!.announced_at != 0) {
      this.upgrade.put(new baskets.upgrade_state(0, new Uint8Array(0)));
      System.event("baskets.upgrade_event", Protobuf.encode(this._noUpgrade(), baskets.upgrade_info.encode), [this.contractId, old, s.owner!]);
    }
    return new baskets.empty_object();
  }

  /**
   * Owner: announce new code (public, on-chain). The contract key may upload exactly that code, with all three
   * authorize flags on, between 24 hours and 8 days after this. One upload closes the window.
   * @external
   * @event baskets.upgrade_event baskets.upgrade_info
   */
  announce_upgrade(args: baskets.announce_upgrade_arguments): baskets.empty_object {
    this._requireOwner();
    const h = args.code_sha256;
    if (!h || h!.length != 32) fail("name the new code's sha256 (32 bytes)");
    if (!args.authorizes_call_contract || !args.authorizes_transaction_application || !args.authorizes_upload_contract)
      fail("the new code must be uploaded with all three authorize flags on");
    const now = this._now();
    this.upgrade.put(new baskets.upgrade_state(now, h));
    this._upgradeEvent(this._upgradeInfo(now, h), this._settings().owner!);
    return new baskets.empty_object();
  }

  /**
   * @external
   * @event baskets.upgrade_event baskets.upgrade_info
   */
  cancel_upgrade(): baskets.empty_object {
    const s = this._requireOwner();
    this.upgrade.put(new baskets.upgrade_state(0, new Uint8Array(0)));
    this._upgradeEvent(this._noUpgrade(), s.owner!);
    return new baskets.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_upgrade(): baskets.upgrade_info {
    const u = this.upgrade.get()!;
    return this._upgradeInfo(u.announced_at, u.code_sha256);
  }

  /**
   * Tokens leave this contract only through its own code (refunds and approvals). An upload needs an owner
   * announcement made 24 hours to 8 days earlier, the contract key's signature AND the owner wallet as the payer, and
   * must carry exactly the announced code with all three authorize flags on; the announcement is used up by that
   * upload (one announcement, one upload).
   * @external
   * @event baskets.upgrade_event baskets.upgrade_info
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_call) {
      const ok = args.call != null && args.call!.caller.length > 0 && Arrays.equal(args.call!.caller, this.contractId);
      return new authority.authorize_result(ok);
    }
    if (args.type == authority.authorization_type.contract_upload) {
      const st = this.upgrade.get()!, a = st.announced_at, now = this._now();
      if (a == 0 || now < a + UPGRADE_DELAY_MS || now > a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS) return new authority.authorize_result(false);
      const s = this.settings.get()!;
      if (!s.owner || s.owner!.length == 0) return new authority.authorize_result(false);
      // AB-043: the owner wallet pays (and so signs) the upload; a stolen contract key alone can't choose new code
      const payer = System.getTransactionField("header.payer");
      if (!payer || !Arrays.equal(payer.bytes_value, s.owner!)) return new authority.authorize_result(false);
      if (!this._signedByContractKey()) return new authority.authorize_result(false);
      // v3 AB-123: the upload must be exactly the announced code, with all three authorize flags on (one upload of
      // this contract in the transaction)
      const h = st.code_sha256;
      const up = this._ownUpload();
      if (!up || !h || h!.length != 32) return new authority.authorize_result(false);
      if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) return new authority.authorize_result(false);
      if (!Arrays.equal(sha256(up!.bytecode), h!)) return new authority.authorize_result(false);
      // AB-043: one announcement allows one upload; the window closes now
      this.upgrade.put(new baskets.upgrade_state(0, new Uint8Array(0)));
      this._upgradeEvent(this._noUpgrade(), s.owner!);
      return new authority.authorize_result(true);
    }
    return new authority.authorize_result(false);
  }

  // true if the transaction carries a signature by this contract's own key (same reading as the pool contract:
  // id and signatures only, since an upload's full transaction is too big for the return buffer)
  _signedByContractKey(): bool {
    const idField = System.getTransactionField("id");
    if (!idField || idField.bytes_value.length == 0) return false;
    const id = idField.bytes_value;
    const sigField = System.getTransactionField("signatures");
    if (!sigField || !sigField.message_value || !sigField.message_value!.value) return false;
    const sigs = Protobuf.decode<value.list_type>(sigField.message_value!.value!, value.list_type.decode);
    for (let i = 0; i < sigs.values.length; i++) {
      const sig = sigs.values[i].bytes_value;
      if (sig.length == 0) continue;
      const pub = System.recoverPublicKey(sig, id);
      if (pub && Arrays.equal(Crypto.addressFromPublicKey(pub), this.contractId)) return true;
    }
    return false;
  }

  // ---------- Baskets saved per wallet ----------

  /**
   * Save (or replace) one of the wallet's own Baskets in slot 0 to 9. Signed by that wallet.
   * @external
   */
  save_basket(args: baskets.save_basket_arguments): baskets.empty_object {
    const owner = this._address(args.owner, "owner");
    if (args.slot >= MAX_SAVED) fail("slot must be 0 to 9");
    const b = this._checkBasket(args.basket);
    this._requireAuthority(owner);
    this._requireDirectFor(owner); // AB-104
    this.saved.put(slotKey(owner, args.slot), b);
    return new baskets.empty_object();
  }

  /**
   * @external
   */
  delete_basket(args: baskets.slot_arguments): baskets.empty_object {
    const owner = this._address(args.owner, "owner");
    if (args.slot >= MAX_SAVED) fail("slot must be 0 to 9");
    this._requireAuthority(owner);
    this._requireDirectFor(owner); // AB-104
    this.saved.remove(slotKey(owner, args.slot));
    return new baskets.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_baskets(args: baskets.address): baskets.saved_baskets {
    const owner = this._address(args.value, "owner");
    const out = new baskets.saved_baskets();
    for (let i: u32 = 0; i < MAX_SAVED; i++) {
      const b = this.saved.get(slotKey(owner, i))!;
      if (b.entries.length > 0) out.baskets.push(new baskets.saved_basket(i, b));
    }
    return out;
  }

  // ---------- sponsored Baskets ----------

  /**
   * Ask for a Basket to be shown for 1, 2 or 4 weeks. Pays the request fee to fee_to (never refunded) and
   * price_per_week x weeks into this contract now; that payment waits here until the owner approves (it goes to
   * fee_to) or refuses (it comes back), or the sponsor withdraws (it comes back).
   * @external
   * @event baskets.sponsor_event baskets.sponsor_event
   */
  request_sponsor(args: baskets.request_sponsor_arguments): baskets.uint64 {
    const sponsor = this._address(args.sponsor, "sponsor");
    if (args.weeks != 1 && args.weeks != 2 && args.weeks != 4) fail("weeks must be 1, 2 or 4");
    const b = this._checkBasket(args.basket);
    const s = this._settings();
    const pay = s.price_per_week * u64(args.weeks); // can't wrap: price <= MAX_PRICE and weeks <= 4
    const fee = s.request_fee;
    // the first test can't trigger under _checkLimits: defence in depth
    if (pay > u64.MAX_VALUE - fee || pay + fee > args.max_pay) fail("the price is higher than you agreed to");
    this._requireDirectFor(sponsor); // AB-090
    this._requireAuthority(sponsor);
    const w = this.waiting.get()!;
    if (w.ids.length >= MAX_WAITING) fail("too many requests are waiting; try again later");
    this._enter();
    const id = this.nextId.get()!.value;
    this.nextId.put(new baskets.uint64(id + 1));
    const r = new baskets.sponsor_request(id, sponsor, b, args.weeks, pay, WAITING, this._now(), 0, 0, fee);
    this.requests.put(idKey(id), r);
    w.ids.push(id);
    this.waiting.put(w);
    this._pull(s.pay_token!, sponsor, pay);
    if (fee > 0) this._transfer(s.pay_token!, sponsor, s.fee_to!, fee);
    this._exit();
    this._event("baskets.sponsor_event", r);
    return new baskets.uint64(id);
  }

  /**
   * Owner: show a waiting request from now for its weeks; its payment goes to fee_to. Fails while max_active run.
   * @external
   * @event baskets.sponsor_event baskets.sponsor_event
   */
  approve_sponsor(args: baskets.id_arguments): baskets.empty_object {
    const s = this._requireOwner();
    const r = this._request(args.id);
    if (r.status != WAITING) fail("this request is not waiting");
    const now = this._now();
    const running = this._running(now);
    if (u32(running.length) >= s.max_active) fail("all sponsored places are taken");
    this._enter();
    running.push(r.id);
    const list = new baskets.id_list();
    list.ids = running;
    this.active.put(list);
    this._without(this.waiting, r.id);
    r.status = APPROVED;
    r.start = now;
    r.end = now + u64(r.weeks) * WEEK_MS;
    this.requests.put(idKey(r.id), r);
    this._push(s.pay_token!, s.fee_to!, r.paid);
    this._exit();
    this._event("baskets.sponsor_event", r);
    return new baskets.empty_object();
  }

  /**
   * Owner: refuse a waiting request; the weekly payment goes back to the sponsor (the request fee does not).
   * @external
   * @event baskets.sponsor_event baskets.sponsor_event
   */
  refuse_sponsor(args: baskets.id_arguments): baskets.empty_object {
    const s = this._requireOwner();
    this._refund(s, args.id, REFUSED);
    return new baskets.empty_object();
  }

  /**
   * Sponsor: withdraw your own request while it is still waiting; the weekly payment comes back (the fee does not).
   * @external
   * @event baskets.sponsor_event baskets.sponsor_event
   */
  withdraw_sponsor(args: baskets.id_arguments): baskets.empty_object {
    const s = this._settings();
    const r = this._request(args.id);
    this._requireDirectFor(r.sponsor!); // AB-090
    this._requireAuthority(r.sponsor!);
    this._refund(s, args.id, WITHDRAWN);
    return new baskets.empty_object();
  }

  _refund(s: baskets.settings, id: u64, status: u32): void {
    const r = this._request(id);
    if (r.status != WAITING) fail("this request is not waiting");
    this._enter();
    r.status = status;
    this.requests.put(idKey(r.id), r);
    this._without(this.waiting, r.id);
    this._push(s.pay_token!, r.sponsor!, r.paid);
    this._exit();
    this._event("baskets.sponsor_event", r);
  }

  /**
   * The sponsored Baskets to show right now (approved, time not run out), up to 25 per page.
   * @external
   * @readonly
   */
  get_sponsored(args: baskets.page_arguments): baskets.sponsor_requests {
    return this._page(this._running(this._now()), args);
  }

  /**
   * Requests waiting for the owner's decision, up to 25 per page.
   * @external
   * @readonly
   */
  get_waiting(args: baskets.page_arguments): baskets.sponsor_requests {
    return this._page(this.waiting.get()!.ids, args);
  }

  // up to 25 full records per read (a read stays small with 100 in a list); total says how many there are
  _page(ids: u64[], args: baskets.page_arguments): baskets.sponsor_requests {
    const out = new baskets.sponsor_requests();
    out.total = u32(ids.length);
    const limit = args.limit == 0 || args.limit > PAGE ? PAGE : args.limit;
    for (let i = args.offset; i < u32(ids.length) && i < args.offset + limit; i++) out.requests.push(this.requests.get(idKey(ids[i]))!);
    return out;
  }

  /**
   * @external
   * @readonly
   */
  get_request(args: baskets.id_arguments): baskets.sponsor_request {
    return this._request(args.id);
  }
}
