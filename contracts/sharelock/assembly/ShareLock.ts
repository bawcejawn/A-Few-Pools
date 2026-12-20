// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools liquidity lock {{ version }}
//
// Holds A Few Pools pool shares until a date, or for good (Carl, 2026-12-06: a launcher who adds less than 10,000 KOIN
// worth must lock their first liquidity, longer the less they add; 1,000 KOIN needs a lifetime lock).
// - lock: moves `shares` of one pool from `from` into this contract (the pool's transfer_shares, pool v4 or later) and
//   records who may take them back and when. Signed by `from`. The tokens never leave the pool: the shares keep earning
//   trading fees, and their value can be read any time.
// - unlock: after the date, the lock's owner takes the shares back (to the owner's own wallet only). A lifetime lock
//   (unlock_ms 0) never unlocks.
// - extend: the lock's owner may only push the date later, or make it a lifetime lock. Never earlier.
// - Nobody can cancel or shorten a lock: not the person who locked, not A Few Pools. There is no owner and no admin.
//   (This contract's promise rests on the pool contract too: the pool's code can still be upgraded by its owner's
//   public announcement plus the pool key, see pool.upgrade_event. Shares sent straight here with the pool's
//   transfer_shares, not through lock, belong to no lock and can never leave.)
// - The code can never be replaced: it is uploaded with all three permission flags on, and authorize refuses every
//   upload and every transaction; for contract calls it says yes only to this contract's own code (so the pool lets
//   this contract move the shares it holds, and nobody else can).
// - One setting, set once in the upload transaction with the contract key's signature: which pool contract it works
//   with. Every lock checks that the pool really moved the shares here (its get_shares before and after).
// v2 (audit 2026-12-09, a NEW contract: the v1 Share lock is sealed and stays only for its existing locks):
// - AB-065: lock, extend and unlock must be called directly by the signed transaction (or by the lock owner's own
//   smart wallet), never from inside another contract: a token or router running in a transaction the person signs
//   could otherwise lock all of their shares for life. A lifetime lock also needs confirm_lifetime = true.
// - The busy lock holds the id of the transaction that took it (the Koinos Tools AB-113 pattern), so a failure a
//   caller catches and ignores can never leave the contract busy for later transactions.

import { System, Storage, Protobuf, authority, Arrays, Crypto, value, protocol, chain } from "@koinos/sdk-as";
import { sharelock } from "./proto/sharelock";

const SETTINGS_SPACE_ID = 0; // pool contract and the next lock id
const LOCKS_SPACE_ID = 1;    // lock id (8 bytes, big-endian) -> lock
const TOTALS_SPACE_ID = 2;   // pair (sorted token_a + token_b) -> shares locked now
const STATE_SPACE_ID = 3;    // reentrancy flag

const POOL_TRANSFER_SHARES: u32 = 0xc27dbe06;
const POOL_GET_SHARES: u32 = 0xa4fdc16e;
const MAX_LIST: u32 = 50;
const BIG_BUFFER: u32 = 512 * 1024; // reading the upload transaction (it carries the whole wasm)
const MAX_LOCK_MS: u64 = 100 * 365 * 24 * 3600 * 1000; // a dated lock ends within 100 years; longer = lifetime

function fail(msg: string): void {
  System.revert(msg);
}

function isAddress(a: Uint8Array | null): bool {
  return a != null && a.length == 25 && a[0] == 0;
}

// a < b, byte by byte (the same order the pool contract uses for a pair)
function lt(a: Uint8Array, b: Uint8Array): bool {
  for (let i = 0; i < a.length && i < b.length; i++) {
    if (a[i] != b[i]) return a[i] < b[i];
  }
  return a.length < b.length;
}

function idKey(id: u64): Uint8Array {
  const k = new Uint8Array(8);
  for (let i = 0; i < 8; i++) k[i] = <u8>((id >> (<u64>(56 - 8 * i))) & 0xff);
  return k;
}

export class ShareLock {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  settings: Storage.Obj<sharelock.settings> = new Storage.Obj(
    this.contractId,
    SETTINGS_SPACE_ID,
    sharelock.settings.decode,
    sharelock.settings.encode,
    () => new sharelock.settings(new Uint8Array(0), 1)
  );

  locks: Storage.Map<Uint8Array, sharelock.lock_object> = new Storage.Map(
    this.contractId,
    LOCKS_SPACE_ID,
    sharelock.lock_object.decode,
    sharelock.lock_object.encode,
    () => new sharelock.lock_object(0, new Uint8Array(0), new Uint8Array(0), new Uint8Array(0), 0, 0, 0, false, false)
  );

  totals: Storage.Map<Uint8Array, sharelock.pair_total> = new Storage.Map(
    this.contractId,
    TOTALS_SPACE_ID,
    sharelock.pair_total.decode,
    sharelock.pair_total.encode,
    () => new sharelock.pair_total(0, 0, 0)
  );

  state: Storage.Obj<sharelock.busy_lock> = new Storage.Obj(
    this.contractId,
    STATE_SPACE_ID,
    sharelock.busy_lock.decode,
    sharelock.busy_lock.encode,
    () => new sharelock.busy_lock(new Uint8Array(0))
  );

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  // the busy lock is the current transaction's id: only a call back in during the same transaction is refused
  _enter(): void {
    const f = System.getTransactionField("id");
    if (f == null || f!.bytes_value.length == 0) fail("no transaction id");
    const id = f!.bytes_value;
    const held = this.state.get()!;
    if (held.transaction && Arrays.equal(held.transaction!, id)) fail("reentrancy");
    this.state.put(new sharelock.busy_lock(id));
  }

  _exit(): void {
    this.state.remove();
  }

  // AB-065: only the signed transaction itself, or the account's own smart wallet, may call this
  _requireDirect(account: Uint8Array): void {
    const caller = System.getCaller().caller;
    if (caller.length != 0 && !Arrays.equal(caller, account)) fail("call this directly from your wallet, not through another contract");
  }

  _pool(): Uint8Array {
    const s = this.settings.get()!;
    if (!isAddress(s.pool)) fail("not initialized");
    return s.pool!;
  }

  _pairKey(a: Uint8Array, b: Uint8Array): Uint8Array {
    const k = new Uint8Array(50);
    if (lt(a, b)) { k.set(a, 0); k.set(b, 25); } else { k.set(b, 0); k.set(a, 25); }
    return k;
  }

  _shares(pool: Uint8Array, a: Uint8Array, b: Uint8Array, account: Uint8Array): u64 {
    const args = Protobuf.encode(new sharelock.pool_shares_arguments(a, b, account), sharelock.pool_shares_arguments.encode);
    const res = System.call(pool, POOL_GET_SHARES, args);
    if (res.code != 0 || !res.res.object) fail("could not read pool shares");
    return Protobuf.decode<sharelock.uint64>(res.res.object!, sharelock.uint64.decode).value;
  }

  _move(pool: Uint8Array, from: Uint8Array, to: Uint8Array, a: Uint8Array, b: Uint8Array, shares: u64): void {
    const args = Protobuf.encode(new sharelock.pool_transfer_shares_arguments(from, to, a, b, shares), sharelock.pool_transfer_shares_arguments.encode);
    const res = System.call(pool, POOL_TRANSFER_SHARES, args);
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message : "unknown error";
      fail("the pool refused to move the shares: " + msg);
    }
  }

  _event(name: string, l: sharelock.lock_object): void {
    System.event(name, Protobuf.encode(l, sharelock.lock_object.encode), [l.owner!, this.contractId]);
  }

  // RUN 5 AB-126 (as the swap lock's AB-180): the one upload of this contract's own code in the current transaction, or
  // null (none, or more than one). Reads the whole transaction, so the system buffer is made big first (set once).
  _ownUpload(): protocol.upload_contract_operation | null {
    if (System.getSystemBufferSize() < BIG_BUFFER) System.setSystemBufferSize(BIG_BUFFER);
    const ops = System.getTransaction().operations;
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

  // RUN 5 AB-126: nothing at all stored yet (settings, locks, pair totals or the busy flag written at this address by
  // earlier code would otherwise be honoured: a planted near-u64 total blocks every lock of that pair)
  _storageEmpty(): bool {
    const none = new Uint8Array(0);
    if (System.getBytes(new chain.object_space(false, this.contractId, SETTINGS_SPACE_ID), none)) return false;
    if (System.getBytes(new chain.object_space(false, this.contractId, STATE_SPACE_ID), none)) return false;
    if (this.locks.getNext(none) != null) return false;
    if (this.totals.getNext(none) != null) return false;
    return true;
  }

  /**
   * Set once, in the upload transaction, signed by this contract's own key: the pool contract whose shares it holds.
   * RUN 5 AB-126: only in the same transaction as this contract's one upload, with all three authorize flags on, and
   * only while its storage is still empty.
   * @external
   */
  initialize(args: sharelock.initialize_arguments): sharelock.empty_object {
    const s = this.settings.get()!;
    if (s.pool && s.pool!.length > 0) fail("already initialized");
    if (!this._signedByContractKey()) fail("initialize needs the contract key's signature");
    const up = this._ownUpload();
    if (!up) fail("initialize must be in the same transaction as the Share lock's upload");
    if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) fail("the Share lock must be uploaded with all three authorize flags on");
    if (!this._storageEmpty()) fail("the Share lock's storage is not empty: refused (records from earlier code)");
    if (!isAddress(args.pool)) fail("pool must be a Koinos address");
    if (Arrays.equal(args.pool!, this.contractId)) fail("pool can't be this contract");
    this.settings.put(new sharelock.settings(args.pool, 1));
    return new sharelock.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_settings(): sharelock.settings {
    return this.settings.get()!;
  }

  /**
   * Lock `shares` of the pool token_a/token_b held by `from` until unlock_ms (milliseconds since 1970, later than now),
   * or for good when unlock_ms is 0 (then confirm_lifetime must be true). Signed by `from`, called directly from
   * from's own wallet (not through another contract). Returns the new lock id.
   * @external
   * @event sharelock.lock_event sharelock.lock_object
   */
  lock(args: sharelock.lock_arguments): sharelock.uint64 {
    this._enter(); // first: an authorize() run by checkAuthority below must not be able to call back in
    const from = args.from, a = args.token_a, b = args.token_b;
    if (!isAddress(from)) fail("from must be a Koinos address");
    if (!isAddress(a) || !isAddress(b) || Arrays.equal(a!, b!)) fail("token_a and token_b must be two different token addresses");
    if (Arrays.equal(from!, this.contractId)) fail("from can't be this contract");
    if (args.shares == 0) fail("shares must be positive");
    const now = this._now();
    const lifetime = args.unlock_ms == 0;
    if (!lifetime && args.unlock_ms <= now) fail("unlock time must be in the future");
    if (!lifetime && args.unlock_ms - now > MAX_LOCK_MS) fail("unlock time too far away: use a lifetime lock (unlock_ms 0)");
    if (lifetime && !args.confirm_lifetime) fail("a lifetime lock can never be undone: confirm it (confirm_lifetime)");
    this._requireDirect(from!);
    if (!System.checkAuthority(authority.authorization_type.contract_call, from!)) fail("not authorized by from");
    const pool = this._pool();
    const before = this._shares(pool, a!, b!, this.contractId);
    this._move(pool, from!, this.contractId, a!, b!, args.shares);
    const after = this._shares(pool, a!, b!, this.contractId);
    if (after < before || after - before != args.shares) fail("the pool did not move exactly that many shares here");
    const s = this.settings.get()!;
    const id = s.next_id;
    s.next_id = id + 1;
    this.settings.put(s);
    const l = new sharelock.lock_object(id, from, a, b, args.shares, now, lifetime ? 0 : args.unlock_ms, lifetime, false);
    this.locks.put(idKey(id), l);
    const pk = this._pairKey(a!, b!);
    const t = this.totals.get(pk)!;
    if (t.shares + args.shares < t.shares) fail("total too large");
    t.shares += args.shares;
    t.locks += 1;
    if (lifetime) t.lifetime_shares += args.shares;
    this.totals.put(pk, t);
    this._event("sharelock.lock_event", l);
    this._exit();
    return new sharelock.uint64(id);
  }

  /**
   * After its date, the lock's owner takes the shares back (to the owner's own wallet). Signed by the owner,
   * called directly from the owner's own wallet.
   * A lifetime lock never unlocks.
   * @external
   * @event sharelock.unlock_event sharelock.lock_object
   */
  unlock(args: sharelock.id_arguments): sharelock.empty_object {
    this._enter(); // before the lock is read and before checkAuthority (an owner's authorize() can't call back in)
    // AB-105: only an id this contract handed out (1 <= id < next_id) whose record carries that same id; a record
    // written into storage before set-up (by whoever held the key) is never a lock
    if (args.id == 0 || args.id >= this.settings.get()!.next_id) fail("no such lock");
    const k = idKey(args.id);
    const l = this.locks.get(k)!;
    if (l.id == 0 || l.id != args.id) fail("no such lock");
    if (l.withdrawn) fail("already unlocked");
    if (l.lifetime) fail("a lifetime lock never unlocks");
    if (this._now() < l.unlock_ms) fail("still locked");
    this._requireDirect(l.owner!);
    if (!System.checkAuthority(authority.authorization_type.contract_call, l.owner!)) fail("not authorized by the lock's owner");
    const pool = this._pool();
    l.withdrawn = true;
    this.locks.put(k, l);
    const pk = this._pairKey(l.token_a!, l.token_b!);
    const t = this.totals.get(pk)!;
    if (t.shares < l.shares || t.locks == 0) fail("totals out of step");
    t.shares -= l.shares;
    t.locks -= 1;
    this.totals.put(pk, t);
    this._move(pool, this.contractId, l.owner!, l.token_a!, l.token_b!, l.shares);
    this._event("sharelock.unlock_event", l);
    this._exit();
    return new sharelock.empty_object();
  }

  /**
   * The lock's owner pushes the date later, or makes it a lifetime lock (unlock_ms 0, then confirm_lifetime must be
   * true). Never earlier. Called directly from the owner's own wallet.
   * @external
   * @event sharelock.extend_event sharelock.lock_object
   */
  extend(args: sharelock.extend_arguments): sharelock.empty_object {
    this._enter(); // before the lock is read and before checkAuthority (an owner's authorize() can't call back in)
    // AB-105: only an id this contract handed out (1 <= id < next_id) whose record carries that same id; a record
    // written into storage before set-up (by whoever held the key) is never a lock
    if (args.id == 0 || args.id >= this.settings.get()!.next_id) fail("no such lock");
    const k = idKey(args.id);
    const l = this.locks.get(k)!;
    if (l.id == 0 || l.id != args.id) fail("no such lock");
    if (l.withdrawn) fail("already unlocked");
    if (l.lifetime) fail("already a lifetime lock");
    if (args.unlock_ms == 0 && !args.confirm_lifetime) fail("a lifetime lock can never be undone: confirm it (confirm_lifetime)");
    this._requireDirect(l.owner!);
    if (!System.checkAuthority(authority.authorization_type.contract_call, l.owner!)) fail("not authorized by the lock's owner");
    if (args.unlock_ms == 0) {
      l.lifetime = true;
      l.unlock_ms = 0;
      const pk = this._pairKey(l.token_a!, l.token_b!);
      const t = this.totals.get(pk)!;
      if (t.lifetime_shares + l.shares < t.lifetime_shares) fail("total too large"); // RUN 5 AB-126: no wrap
      t.lifetime_shares += l.shares;
      this.totals.put(pk, t);
    } else {
      if (args.unlock_ms <= l.unlock_ms) fail("the new unlock time must be later");
      if (args.unlock_ms <= this._now()) fail("unlock time must be in the future");
      if (args.unlock_ms - this._now() > MAX_LOCK_MS) fail("unlock time too far away: use a lifetime lock (unlock_ms 0)");
      l.unlock_ms = args.unlock_ms;
    }
    this.locks.put(k, l);
    this._event("sharelock.extend_event", l);
    this._exit();
    return new sharelock.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_lock(args: sharelock.id_arguments): sharelock.lock_object {
    // AB-105: an id this contract never handed out reads as no lock
    if (args.id == 0 || args.id >= this.settings.get()!.next_id) return new sharelock.lock_object();
    return this.locks.get(idKey(args.id))!;
  }

  /**
   * Shares still locked in one pool (either token order).
   * @external
   * @readonly
   */
  get_pair_total(args: sharelock.pair_arguments): sharelock.pair_total {
    if (!isAddress(args.token_a) || !isAddress(args.token_b)) fail("token_a and token_b must be token addresses");
    return this.totals.get(this._pairKey(args.token_a!, args.token_b!))!;
  }

  /**
   * Locks by id, from `start` (1 = the first), at most 50 per call.
   * @external
   * @readonly
   */
  get_locks(args: sharelock.list_arguments): sharelock.lock_list {
    const out = new sharelock.lock_list();
    const next = this.settings.get()!.next_id;
    const limit = args.limit == 0 || args.limit > MAX_LIST ? MAX_LIST : args.limit;
    let id = args.start == 0 ? 1 : args.start;
    while (id < next && <u32>out.locks.length < limit) {
      out.locks.push(this.locks.get(idKey(id))!);
      id++;
    }
    return out;
  }

  /**
   * Nobody can upload new code or send transactions as this contract. Contract calls: only this contract's own code.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_call) {
      const c = args.call;
      return new authority.authorize_result(c != null && c.caller.length > 0 && Arrays.equal(c.caller, this.contractId));
    }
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
