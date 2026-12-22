// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools offer board {{ version }}
//
// A public list of open offers for the Escrow swap (escrow.html) and Cross-chain swap (cross-chain.html) pages.
// - A lister posts a listing and pays the listing fee (Carl, 2026-12-06: 1 vUSDT minimum) in the same call. The fee goes
//   straight from the lister to the fee wallet: this contract never holds or moves anyone else's tokens.
// - The fee is stackable (Carl, 2026-12-08): a lister may pay more than the minimum (up to 1000 times it) to rank
//   higher. The amount paid is kept on the listing (paid); pages show the highest paid first, equal ones oldest first.
// - Only OPEN entries are kept in the lists pages read (audit RUN 2 lead, same fix as the EVM board's AB-103/AB-104):
//   open paid listings (kinds 1 and 2, get_listings) and, per listing, its open messages (get_replies). A cancelled
//   entry leaves its list at once; an expired one leaves when its lister next posts or cancels, when anyone calls
//   prune, or when a post sweeps past it (every post checks 3 paid listings; every message also checks 3 earlier
//   messages on the same listing). So cancelled or expired spam can never push open
//   listings out of view, and free messages never mix with paid listings. Pages read at most 20 entries a call, so an
//   answer stays small (notes are up to 1000 bytes each).
// - kind 1 points to an escrow deal (escrow contract + deal number); kind 2 holds a cross-chain offer's terms.
//   kind 3 is a FREE message to an open listing or message (ref_id): how the two sides of a cross-chain swap hand
//   each other their swap links (a lock names its receiver, so a cross-chain offer can't be locked "for anyone").
//   The contract does not judge any of it: the pages check every deal, lock and link on chain before using it.
// - A listing lasts 1 to 30 days. A wallet may have at most 10 open entries, listings and messages together (spam
//   limit), may list one escrow deal only once at a time, and may have at most 3 open messages on one listing. Only
//   the lister can cancel; the fee is not returned.
// - No owner. The fee settings are set once in the deploy transaction (signed by the contract key) and can never
//   change. Nobody can act as this contract and new code can never be uploaded (authorize always refuses).
// - post and cancel must be the lister's own direct call (not made by another contract inside a transaction the
//   lister signed), the same rule as the votes and Baskets contracts (AB-041).

import { System, Storage, Protobuf, authority, Arrays, StringBytes, Crypto, value } from "@koinos/sdk-as";
import { offers } from "./proto/offers";

// A listing with a 1000-byte note is more than the SDK's default 1024-byte system call buffer, so every read of it
// (and a post's own arguments) would fail with "return buffer is not large enough". 16 KB holds either many times over.
System.setSystemBufferSize(16384);

const SETTINGS_SPACE_ID = 0; // fee settings, set once
const NEXT_SPACE_ID = 1;     // the next listing number
const LISTING_SPACE_ID = 2;  // id -> listing
const LISTER_SPACE_ID = 3;   // lister -> open listing ids (at most MAX_OPEN)
const PAID_COUNT_SPACE_ID = 4; // how many paid listings (kinds 1 and 2) are in the open list
const PAID_SPACE_ID = 5;     // place n (0-based) in the open list -> listing id
const REPLY_COUNT_SPACE_ID = 6; // listing or message id -> how many open messages answer it
const REPLY_SPACE_ID = 7;    // listing id ++ place n -> message id
const POS_SPACE_ID = 8;      // id -> its place in its open list + 1 (0 = in no list)
const SWEEP_SPACE_ID = 9;    // where the next post's sweep of the open paid list starts
const REPLY_SWEEP_SPACE_ID = 10; // listing or message id -> where the next message's sweep of its message list starts

const ESCROW_DEAL: u32 = 1;
const CROSS_CHAIN: u32 = 2;
const MESSAGE: u32 = 3;
const MAX_OPEN: i32 = 10;
const MAX_DAYS: u32 = 30;
const MAX_NOTE_BYTES: i32 = 1000;
const MAX_READ: u32 = 20; // entries per read call (20 notes of 1000 bytes stay well inside a node's read limits)
const MAX_PRUNE: i32 = 50;
const MAX_MESSAGES_PER_LISTING: i32 = 3; // open messages one wallet may have on one listing
const SWEEP: i32 = 3; // open paid entries a post checks for expiry
const MAX_FEE_TIMES: u64 = 1000; // the most a lister can pay for one listing, in minimums (a typo guard)
const DAY_MS: u64 = 24 * 3600 * 1000;
const TRANSFER_ENTRY: u32 = 0x27f576ca; // the standard token transfer

function fail(msg: string): void {
  System.revert(msg);
}

function isAddress(a: Uint8Array | null): bool {
  return a != null && a.length == 25 && a[0] == 0;
}

function pairKey(a: u64, b: u64): Uint8Array {
  const k = new Uint8Array(16);
  k.set(idKey(a), 0);
  k.set(idKey(b), 8);
  return k;
}

function idKey(id: u64): Uint8Array {
  const k = new Uint8Array(8);
  for (let i = 0; i < 8; i++) k[i] = u8((id >> (56 - 8 * i)) & 0xff);
  return k;
}

export class Offers {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  settings: Storage.Obj<offers.settings> = new Storage.Obj(
    this.contractId,
    SETTINGS_SPACE_ID,
    offers.settings.decode,
    offers.settings.encode,
    () => new offers.settings(new Uint8Array(0), new Uint8Array(0), 0)
  );

  next: Storage.Obj<offers.uint64> = new Storage.Obj(
    this.contractId,
    NEXT_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(1)
  );

  listings: Storage.Map<Uint8Array, offers.listing> = new Storage.Map(
    this.contractId,
    LISTING_SPACE_ID,
    offers.listing.decode,
    offers.listing.encode,
    () => new offers.listing(0)
  );

  open: Storage.Map<Uint8Array, offers.id_list> = new Storage.Map(
    this.contractId,
    LISTER_SPACE_ID,
    offers.id_list.decode,
    offers.id_list.encode,
    () => new offers.id_list()
  );

  paidCount: Storage.Obj<offers.uint64> = new Storage.Obj(
    this.contractId,
    PAID_COUNT_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  paidIds: Storage.Map<Uint8Array, offers.uint64> = new Storage.Map(
    this.contractId,
    PAID_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  replyCount: Storage.Map<Uint8Array, offers.uint64> = new Storage.Map(
    this.contractId,
    REPLY_COUNT_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  replyIds: Storage.Map<Uint8Array, offers.uint64> = new Storage.Map(
    this.contractId,
    REPLY_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  pos: Storage.Map<Uint8Array, offers.uint64> = new Storage.Map(
    this.contractId,
    POS_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  sweepAt: Storage.Obj<offers.uint64> = new Storage.Obj(
    this.contractId,
    SWEEP_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  replySweepAt: Storage.Map<Uint8Array, offers.uint64> = new Storage.Map(
    this.contractId,
    REPLY_SWEEP_SPACE_ID,
    offers.uint64.decode,
    offers.uint64.encode,
    () => new offers.uint64(0)
  );

  // --- the open lists: the paid list, or the message list of the entry a message answers ---
  _count(l: offers.listing): u64 {
    return l.kind == MESSAGE ? this.replyCount.get(idKey(l.ref_id))!.value : this.paidCount.get()!.value;
  }

  _setCount(l: offers.listing, n: u64): void {
    if (l.kind == MESSAGE) {
      if (n == 0) this.replyCount.remove(idKey(l.ref_id));
      else this.replyCount.put(idKey(l.ref_id), new offers.uint64(n));
    } else this.paidCount.put(new offers.uint64(n));
  }

  _slot(l: offers.listing, n: u64): Uint8Array {
    return l.kind == MESSAGE ? pairKey(l.ref_id, n) : idKey(n);
  }

  _at(l: offers.listing, n: u64): u64 {
    return l.kind == MESSAGE ? this.replyIds.get(this._slot(l, n))!.value : this.paidIds.get(this._slot(l, n))!.value;
  }

  _putAt(l: offers.listing, n: u64, id: u64): void {
    if (l.kind == MESSAGE) this.replyIds.put(this._slot(l, n), new offers.uint64(id));
    else this.paidIds.put(this._slot(l, n), new offers.uint64(id));
  }

  _removeAt(l: offers.listing, n: u64): void {
    if (l.kind == MESSAGE) this.replyIds.remove(this._slot(l, n));
    else this.paidIds.remove(this._slot(l, n));
  }

  // a new entry goes to the end of its open list
  _add(l: offers.listing): void {
    const n = this._count(l);
    this._putAt(l, n, l.id);
    this.pos.put(idKey(l.id), new offers.uint64(n + 1));
    this._setCount(l, n + 1);
  }

  // takes a closed entry out of its open list (the last one moves into its place); nothing if it is in no list
  _drop(id: u64): void {
    const p = this.pos.get(idKey(id))!.value;
    if (p == 0) return;
    const l = this.listings.get(idKey(id))!;
    const n = this._count(l);
    const last = this._at(l, n - 1);
    this._putAt(l, p - 1, last);
    this.pos.put(idKey(last), new offers.uint64(p));
    this._removeAt(l, n - 1);
    this._setCount(l, n - 1);
    this.pos.remove(idKey(id));
  }

  // the lister's open ids, with closed ones dropped from storage and from the open lists (post and cancel)
  _cleanMine(lister: Uint8Array, now: u64): offers.id_list {
    const list = this.open.get(lister)!;
    const out = new offers.id_list();
    for (let i = 0; i < list.ids.length; i++) {
      if (this._isOpen(this.listings.get(idKey(list.ids[i]))!, now)) out.ids.push(list.ids[i]);
      else this._drop(list.ids[i]);
    }
    return out;
  }

  // checks up to SWEEP entries of the open paid list for expiry, so expired listings of wallets that never come back
  // still leave it
  _sweep(now: u64): void {
    let i = this.sweepAt.get()!.value;
    for (let k = 0; k < SWEEP; k++) {
      const n = this.paidCount.get()!.value;
      if (n == 0) break;
      if (i >= n) i = 0;
      const id = this.paidIds.get(idKey(i))!.value;
      if (this._isOpen(this.listings.get(idKey(id))!, now)) i++;
      else this._drop(id); // the last entry moved to i: check it next
    }
    this.sweepAt.put(new offers.uint64(i));
  }

  // the same for the message list of entry `ref`: each new message checks SWEEP of its earlier ones, so expired
  // messages from wallets that never come back still leave (free messages can't pile up on a listing)
  _sweepReplies(ref: u64, now: u64): void {
    let i = this.replySweepAt.get(idKey(ref))!.value;
    for (let k = 0; k < SWEEP; k++) {
      const n = this.replyCount.get(idKey(ref))!.value;
      if (n == 0) break;
      if (i >= n) i = 0;
      const id = this.replyIds.get(pairKey(ref, i))!.value;
      if (this._isOpen(this.listings.get(idKey(id))!, now)) i++;
      else this._drop(id);
    }
    if (i == 0) this.replySweepAt.remove(idKey(ref));
    else this.replySweepAt.put(idKey(ref), new offers.uint64(i));
  }

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  _settings(): offers.settings {
    const s = this.settings.get()!;
    if (!s.fee_token || s.fee_token!.length == 0) fail("not initialized");
    return s;
  }

  _requireDirect(): void {
    const c = System.getCaller();
    if (c.caller.length > 0) fail("must be called directly, not from another contract");
  }

  _requireAuthority(account: Uint8Array): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not authorized");
  }

  _isOpen(l: offers.listing, now: u64): bool {
    return l.id != 0 && !l.cancelled && now < l.expires;
  }

  // the lister's ids that are still open (cancelled and expired ones dropped)
  _openIds(lister: Uint8Array, now: u64): offers.id_list {
    const list = this.open.get(lister)!;
    const out = new offers.id_list();
    for (let i = 0; i < list.ids.length; i++) {
      if (this._isOpen(this.listings.get(idKey(list.ids[i]))!, now)) out.ids.push(list.ids[i]);
    }
    return out;
  }

  /**
   * Set the fee settings. Once, in a transaction signed by the contract key (the deploy transaction).
   * @external
   */
  initialize(args: offers.settings): offers.empty_object {
    const s = this.settings.get()!;
    if (s.fee_token && s.fee_token!.length > 0) fail("already initialized");
    if (!this._signedByContractKey()) fail("initialize needs the contract key's signature");
    if (!isAddress(args.fee_token) || Arrays.equal(args.fee_token, this.contractId)) fail("fee_token must be a token contract address");
    if (!isAddress(args.fee_to) || Arrays.equal(args.fee_to, this.contractId)) fail("fee_to must be a Koinos address");
    if (args.fee_amount == 0) fail("fee_amount must be more than 0");
    this.settings.put(new offers.settings(args.fee_token, args.fee_to, args.fee_amount));
    return new offers.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_settings(): offers.settings {
    return this.settings.get()!;
  }

  /**
   * List an offer for 1 to 30 days. Signed by the lister, who pays the listing fee to the fee wallet in this call.
 * A message (kind 3) answers an open listing or message and is free.
   * @external
   * @event offers.listing_event offers.listing
   */
  post(args: offers.post_arguments): offers.listing {
    this._requireDirect();
    const s = this._settings();
    if (!isAddress(args.lister)) fail("lister must be a Koinos address");
    const lister = args.lister!;
    if (Arrays.equal(lister, this.contractId)) fail("the board can't list");
    const noteBytes = args.note ? StringBytes.stringToBytes(args.note!).length : 0;
    if (noteBytes > MAX_NOTE_BYTES) fail("note must be at most 1000 bytes");
    if (args.days < 1 || args.days > MAX_DAYS) fail("days must be 1 to 30");
    let ref = new Uint8Array(0);
    let refId: u64 = 0;
    if (args.kind == ESCROW_DEAL) {
      if (!isAddress(args.ref_contract) || Arrays.equal(args.ref_contract, this.contractId)) fail("ref_contract must be the escrow contract");
      if (args.ref_id == 0) fail("ref_id must be the deal number");
      ref = args.ref_contract!;
      refId = args.ref_id;
    } else if (args.kind == CROSS_CHAIN) {
      if (args.ref_contract && args.ref_contract!.length > 0) fail("a cross-chain offer has no ref_contract");
      if (args.ref_id != 0) fail("a cross-chain offer has no ref_id");
      if (noteBytes == 0) fail("a cross-chain offer needs its terms in note");
    } else if (args.kind == MESSAGE) {
      if (args.ref_contract && args.ref_contract!.length > 0) fail("a message has no ref_contract");
      if (noteBytes == 0) fail("a message needs its text in note");
      const to = this.listings.get(idKey(args.ref_id))!;
      if (!this._isOpen(to, this._now())) fail("a message must answer an open listing or message");
      refId = args.ref_id;
    } else fail("kind must be 1 (escrow deal), 2 (cross-chain offer) or 3 (message)");
    let fee: u64 = 0;
    if (args.kind == MESSAGE) {
      if (args.fee != 0) fail("a message is free: fee must be 0");
    } else {
      fee = args.fee == 0 ? s.fee_amount : args.fee;
      if (fee < s.fee_amount) fail("fee must be at least the listing fee");
      const cap: u64 = s.fee_amount > u64.MAX_VALUE / MAX_FEE_TIMES ? u64.MAX_VALUE : s.fee_amount * MAX_FEE_TIMES;
      if (fee > cap) fail("fee must be at most 1000 times the listing fee");
    }
    this._requireAuthority(lister);

    const now = this._now();
    this._sweep(now);
    if (args.kind == MESSAGE) this._sweepReplies(refId, now);
    const mine = this._cleanMine(lister, now);
    if (mine.ids.length >= MAX_OPEN) fail("at most 10 open listings and messages per wallet: cancel one first");
    let onThis = 0;
    for (let i = 0; i < mine.ids.length; i++) {
      const o = this.listings.get(idKey(mine.ids[i]))!;
      if (args.kind == ESCROW_DEAL && o.kind == ESCROW_DEAL && o.ref_id == refId && Arrays.equal(o.ref_contract, ref)) fail("this deal is already listed");
      if (args.kind == MESSAGE && o.kind == MESSAGE && o.ref_id == refId) onThis++;
    }
    if (onThis >= MAX_MESSAGES_PER_LISTING) fail("at most 3 open messages per wallet on one listing");

    const id = this.next.get()!.value;
    if (id == u64.MAX_VALUE) fail("the board is full");
    this.next.put(new offers.uint64(id + 1));
    const l = new offers.listing(id, lister, args.kind, ref, refId, args.note ? args.note! : "", now, now + u64(args.days) * DAY_MS, false, fee);
    this.listings.put(idKey(id), l);
    mine.ids.push(id);
    this.open.put(lister, mine);
    this._add(l);
    System.event("offers.listing_event", Protobuf.encode(l, offers.listing.encode), [lister, s.fee_to!]);

    // the fee, last (the token can't call back in: post refuses calls from contracts); messages are free
    if (args.kind == MESSAGE) return l;
    const res = System.call(s.fee_token!, TRANSFER_ENTRY, Protobuf.encode(new offers.token_transfer_arguments(lister, s.fee_to!, fee), offers.token_transfer_arguments.encode));
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message : "unknown error";
      fail("listing fee payment failed: " + msg);
    }
    return l;
  }

  /**
   * The lister takes a listing down (the fee is not returned).
   * @external
   * @event offers.listing_event offers.listing
   */
  cancel(args: offers.id_arguments): offers.listing {
    this._requireDirect();
    const l = this.listings.get(idKey(args.id))!;
    if (l.id == 0) fail("no listing with that number");
    if (l.cancelled) fail("already cancelled");
    this._requireAuthority(l.lister!);
    l.cancelled = true;
    this.listings.put(idKey(l.id), l);
    this._drop(l.id);
    this.open.put(l.lister!, this._cleanMine(l.lister!, this._now()));
    System.event("offers.listing_event", Protobuf.encode(l, offers.listing.encode), [l.lister!]);
    return l;
  }

  /**
   * One listing (id 0 in the answer = no such listing).
   * @external
   * @readonly
   */
  get_listing(args: offers.id_arguments): offers.listing {
    return this.listings.get(idKey(args.id))!;
  }

  /**
   * Anyone: take closed (cancelled or expired) entries out of the open lists (up to 50 ids; open ones are left alone).
   * Pages pass the closed ids they saw in a read.
   * @external
   */
  prune(args: offers.prune_arguments): offers.empty_object {
    if (args.ids.length > MAX_PRUNE) fail("at most 50 at a time");
    const now = this._now();
    for (let i = 0; i < args.ids.length; i++) {
      const id = args.ids[i].id;
      if (!this._isOpen(this.listings.get(idKey(id))!, now)) this._drop(id);
    }
    return new offers.empty_object();
  }

  /**
   * Up to 20 entries of the open paid list (kinds 1 and 2), from place `skip`, and how many it holds (total). The list
   * keeps only open listings, plus expired ones not swept out yet: pages show only open ones (and may prune the rest).
   * Its order is not meaningful (a cancel moves the last entry into the gap): pages rank by paid, then age. Messages
   * are not here (get_replies).
   * @external
   * @readonly
   */
  get_listings(args: offers.list_arguments): offers.listings {
    if (args.limit > MAX_READ) fail("at most 20 at a time");
    const out = new offers.listings();
    const count = this.paidCount.get()!.value;
    out.total = count;
    for (let n = args.skip; n < count && u32(out.listings.length) < args.limit; n++) {
      out.listings.push(this.listings.get(idKey(this.paidIds.get(idKey(n))!.value))!);
    }
    return out;
  }

  /**
   * Up to 20 of the open messages that answer listing (or message) `id`, from place `skip`, and how many there are.
   * @external
   * @readonly
   */
  get_replies(args: offers.replies_arguments): offers.listings {
    if (args.limit > MAX_READ) fail("at most 20 at a time");
    const out = new offers.listings();
    const count = this.replyCount.get(idKey(args.id))!.value;
    out.total = count;
    for (let n = args.skip; n < count && u32(out.listings.length) < args.limit; n++) {
      out.listings.push(this.listings.get(idKey(this.replyIds.get(pairKey(args.id, n))!.value))!);
    }
    return out;
  }

  /**
   * A wallet's open listings.
   * @external
   * @readonly
   */
  get_open_by_lister(args: offers.lister_arguments): offers.listings {
    if (!isAddress(args.lister)) fail("lister must be a Koinos address");
    const ids = this._openIds(args.lister!, this._now());
    const out = new offers.listings();
    for (let i = 0; i < ids.ids.length; i++) out.listings.push(this.listings.get(idKey(ids.ids[i]))!);
    return out;
  }

  /**
   * Nobody can act as this contract, and its code can never change.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    return new authority.authorize_result(false);
  }

  // true if the transaction carries a signature by this contract's own key (same reading as the votes contract)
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
}
