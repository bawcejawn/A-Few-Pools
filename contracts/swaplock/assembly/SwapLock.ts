// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools cross-chain swap lock {{ version }} (template "afp-htlc/1"). SEALED: no owner, no upgrades.
//
// The Koinos half of a swap between Koinos and another chain (an "atomic swap"):
//  - The SENDER locks tokens (lock) for one RECEIVER, with a hashlock: the SHA-256 of a 32-byte secret that only the
//    person who started the swap knows, and a deadline (1 hour to 7 days away; the pages use about 48 hours for the
//    first lock and 24 hours for the answering one).
//  - Before the deadline, anyone who shows the secret (claim) sends the tokens to the receiver, and the secret becomes
//    public on this chain. The receiver can instead claim into another wallet of theirs (claim_to).
//  - From the deadline on, anyone can send the tokens back to the sender (refund), or the sender can send them to
//    another wallet of theirs (refund_to). They can never go anywhere else.
//  - A claim keeps the A Few Pools fee: fee_bps (at most 0.15%) of the amount, capped for the tokens that have a cap
//    (amounts too small for one unit of fee pay none). The receiver gets the rest, in ONE transfer. A refund pays no
//    fee (fee on success only). The fees wait in the contract, counted per token, until anyone sends them to the fee
//    wallet (withdraw_fees). So the fee wallet never takes part in a claim: a token that refuses transfers to the fee
//    wallet can never block a claim. A claim to the fee wallet itself pays no fee. What this can NOT prevent (AB-187):
//    a token whose issuer pauses ALL transfers makes the claim itself revert, and the secret is then already public
//    in that failed transaction; the receiver can only claim once transfers work again, before the deadline. That is
//    why only KOIN (which can't be paused) is listed on mainnet (contracts/swaplock/deploy.js refuses anything else).
//  - The fee wallet, fee, caps and the list of tokens lock accepts (AB-181) are set ONCE by initialize, signed by the
//    contract key, and can never change. initialize must ride in the very transaction that uploads this code (AB-185)
//    and refuses unless the contract's storage is empty (AB-180: no lock, fee or record can be planted at this address
//    by earlier code). authorize() refuses every upload (the code can never change) and every transaction this
//    contract would pay for; only this contract's own code moves the tokens it holds. (A transaction someone else pays
//    for may still carry the key's signature: after initialize nothing here listens to it.)
//  - Only the listed tokens can be locked (KOIN and the main stablecoins on upload day), so no unknown token code runs
//    in a claim or refund, and a token that later refuses transfers can't strand locks of a token nobody vetted
//    (AB-184). Tokens that keep a fee on transfers are refused at lock, so every lock is fully backed.
//  - The contract keeps a per-token total of what it owes (open locks + kept fees): payouts can only lower it by
//    what they pay, and a new lock is refused unless the contract then holds at least that much (AB-180).
//  - A sender locks with a hashlock only once (AB-149): one secret can never open two locks of the same sender.
//  - Every call that changes something must come straight from the signer's transaction, never from another contract.
//
// The lock logic is Koinos Tools koinos-tools-htlc/3 (audited 2026-12-08 to 12-10: AB-101, AB-113, AB-115, AB-136,
// AB-149), built on the ideas of Koinos Atomic Swaps by fbslo (github.com/fbslo/koinos-atomic-swaps, MIT).

import { System, Storage, Protobuf, Arrays, Crypto, authority, value, protocol } from "@koinos/sdk-as";
import { swaplock } from "./proto/swaplock";

export const TEMPLATE = "afp-htlc/1";

const LOCKED: u32 = 1;
const CLAIMED: u32 = 2;
const REFUNDED: u32 = 3;

const MAX_DAYS: u32 = 7;
const DAY_MS: u64 = 24 * 3600 * 1000;
const MIN_MS: u64 = 3600 * 1000; // at least this far ahead, so the other side has time to check and lock
const MAX_FEE_BPS: u32 = 15;
const MAX_CAPS: i32 = 10;
const MAX_TOKENS: i32 = 10;
const BIG_BUFFER: u32 = 2 * 1024 * 1024; // reading the upload transaction (it carries the code)

const BALANCE_OF: u32 = 0x5c721497;
const TRANSFER: u32 = 0x27f576ca;

const LOCKS_SPACE_ID = 0;    // id (8 bytes, big endian) -> lock
const COUNT_SPACE_ID = 1;    // number of locks made
const BUSY_SPACE_ID = 2;     // the transaction changing a lock (no reentry; see txId)
const USED_SPACE_ID = 3;     // sender (25 bytes) + hashlock (32 bytes) -> the lock id that used it (AB-149)
const SETTINGS_SPACE_ID = 4; // the fee settings (set once)
const FEES_SPACE_ID = 5;     // token (25 bytes) -> fees kept from claims, not yet sent to the fee wallet
const OWED_SPACE_ID = 6;     // token (25 bytes) -> open locks + kept fees in that token (AB-180)

function fail(msg: string): void {
  System.revert(msg);
}

function isAddress(a: Uint8Array | null): bool {
  return a != null && a.length == 25 && a[0] == 0;
}

function idKey(id: u64): Uint8Array {
  const k = new Uint8Array(8);
  for (let i = 0; i < 8; i++) k[i] = u8((id >> (u64(56) - u64(i) * 8)) & 0xff);
  return k;
}

// bps of an amount, rounded down, without overflowing u64
function bpsOf(amount: u64, bps: u32): u64 {
  return (amount / 10000) * u64(bps) + ((amount % 10000) * u64(bps)) / 10000;
}

// The busy lock holds the id of the transaction that took it (AB-113): a lock left by an earlier transaction never
// blocks; only a call back in during the same transaction is refused. Nothing but this lock is written before the
// authority checks.
function txId(): Uint8Array {
  const v = System.getTransactionField("id");
  if (v == null || v.bytes_value.length == 0) fail("could not read this transaction's id");
  return v!.bytes_value;
}

export class SwapLock {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  locks: Storage.Map<Uint8Array, swaplock.lock> = new Storage.Map(
    this.contractId, LOCKS_SPACE_ID, swaplock.lock.decode, swaplock.lock.encode, () => new swaplock.lock()
  );
  count: Storage.Obj<swaplock.uint64> = new Storage.Obj(
    this.contractId, COUNT_SPACE_ID, swaplock.uint64.decode, swaplock.uint64.encode, () => new swaplock.uint64()
  );
  busy: Storage.Obj<swaplock.busy_lock> = new Storage.Obj(
    this.contractId, BUSY_SPACE_ID, swaplock.busy_lock.decode, swaplock.busy_lock.encode, () => new swaplock.busy_lock()
  );
  used: Storage.Map<Uint8Array, swaplock.uint64> = new Storage.Map(
    this.contractId, USED_SPACE_ID, swaplock.uint64.decode, swaplock.uint64.encode, null
  );
  settings: Storage.Obj<swaplock.fee_settings> = new Storage.Obj(
    this.contractId, SETTINGS_SPACE_ID, swaplock.fee_settings.decode, swaplock.fee_settings.encode, null
  );
  fees: Storage.Map<Uint8Array, swaplock.uint64> = new Storage.Map(
    this.contractId, FEES_SPACE_ID, swaplock.uint64.decode, swaplock.uint64.encode, () => new swaplock.uint64()
  );
  owed: Storage.Map<Uint8Array, swaplock.uint64> = new Storage.Map(
    this.contractId, OWED_SPACE_ID, swaplock.uint64.decode, swaplock.uint64.encode, () => new swaplock.uint64()
  );

  // ---------- helpers ----------

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  _enter(): void {
    const id = txId();
    if (Arrays.equal(this.busy.get()!.transaction, id)) fail("busy: try again");
    const l = new swaplock.busy_lock();
    l.transaction = id;
    this.busy.put(l);
  }

  _exit(): void {
    this.busy.remove();
  }

  _requireDirect(): void {
    if (System.getCaller().caller.length > 0) fail("call this directly from your wallet, not through another contract");
  }

  _signedBy(account: Uint8Array, who: string): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not signed by the " + who);
  }

  _settings(): swaplock.fee_settings {
    const s = this.settings.get();
    if (!s) fail("not initialized");
    // AB-180: settings are only ever written by initialize, which checks them; re-check anyway
    if (s!.fee_bps > MAX_FEE_BPS || s!.tokens.length == 0) fail("the lock's settings are not valid");
    return s!;
  }

  _allowed(token: Uint8Array): bool {
    const t = this._settings().tokens;
    for (let i = 0; i < t.length; i++) if (Arrays.equal(t[i], token)) return true;
    return false;
  }

  // AB-180: what the contract owes in a token (open locks + kept fees) goes up at lock and down at every payout
  _owedUp(token: Uint8Array, amount: u64): void {
    const o = this.owed.get(token)!;
    if (o.value > u64.MAX_VALUE - amount) fail("too much locked in this token");
    o.value += amount;
    this.owed.put(token, o);
  }

  _owedDown(token: Uint8Array, amount: u64): void {
    const o = this.owed.get(token)!;
    if (o.value < amount) fail("the lock's records don't match what it owes: nothing can be paid out");
    o.value -= amount;
    if (o.value == 0) this.owed.remove(token); else this.owed.put(token, o);
  }

  // after every lock the contract must still hold at least what it owes in that token. (Not after payouts: _payOut
  // already demands the balance drop by exactly the amount paid, so a payout can't create a shortfall; and if a listed
  // token ever loses balance some other way, freezing every claim and refund of that token in a sealed contract would
  // hurt users more. New locks of a short token are refused instead.)
  _checkBacked(token: Uint8Array): void {
    if (this._balance(token) < this.owed.get(token)!.value) fail("the lock would hold less than it owes in this token: refused");
  }

  // The one upload of this contract's own code in the current transaction, or null (none, or more than one). Reads
  // the whole transaction (its upload carries the code, so the system buffer must be big).
  _ownUpload(): protocol.upload_contract_operation | null {
    System.setSystemBufferSize(BIG_BUFFER);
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

  // AB-180: nothing at all stored yet (records written at this address by earlier code would otherwise be honoured)
  _storageEmpty(): bool {
    const none = new Uint8Array(0);
    if (this.count.get()!.value != 0) return false;
    if (this.locks.getNext(none) != null) return false;
    if (this.used.getNext(none) != null) return false;
    if (this.fees.getNext(none) != null) return false;
    if (this.owed.getNext(none) != null) return false;
    return true;
  }

  // true if the transaction carries a signature by this contract's own key (reads only the id and the signatures)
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

  _fee(token: Uint8Array, amount: u64): u64 {
    const s = this._settings();
    if (s.fee_bps == 0 || !s.fee_to || s.fee_to!.length == 0) return 0;
    let f = bpsOf(amount, s.fee_bps);
    for (let i = 0; i < s.caps.length; i++) {
      if (Arrays.equal(s.caps[i].token!, token) && f > s.caps[i].cap) f = s.caps[i].cap;
    }
    return f;
  }

  _balance(token: Uint8Array): u64 {
    return this._balanceOf(token, this.contractId);
  }

  _balanceOf(token: Uint8Array, owner: Uint8Array): u64 {
    const a = new swaplock.balance_of_args();
    a.owner = owner;
    const res = System.call(token, BALANCE_OF, Protobuf.encode(a, swaplock.balance_of_args.encode));
    if (res.code != 0 || res.res.object == null) fail("could not read a token balance: is it a token?");
    return Protobuf.decode<swaplock.uint64>(res.res.object!, swaplock.uint64.decode).value;
  }

  _send(token: Uint8Array, from: Uint8Array, to: Uint8Array, amount: u64): void {
    const t = new swaplock.transfer_args();
    t.from = from;
    t.to = to;
    t.value = amount;
    const res = System.call(token, TRANSFER, Protobuf.encode(t, swaplock.transfer_args.encode));
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message! : "refused";
      fail("token transfer failed: " + msg);
    }
  }

  // Tokens in: exactly `amount` must arrive.
  _pull(token: Uint8Array, from: Uint8Array, amount: u64): void {
    const before = this._balance(token);
    this._send(token, from, this.contractId, amount);
    const after = this._balance(token);
    if (!(after >= before && after - before == amount)) fail("this token did not deliver the full amount (a fee or tax on transfers?): it can't be used here");
  }

  // Tokens out: exactly `amount` leaves the contract, to `to`; answers what `to`'s balance really went up by
  // (AB-115: a token that delivers less is recorded, not refused, because a failed claim after the secret is public
  // would cost the receiver. A token that REFUSES the transfer reverts the whole transaction on Koinos: nothing here
  // can stop that (AB-187: a paused token blocks claim AND refund until it is unpaused), so only tokens that can't
  // be paused belong on the list; claim_to helps when only the receiver's address is refused.)
  _payOut(token: Uint8Array, to: Uint8Array, amount: u64): u64 {
    const before = this._balance(token);
    const toBefore = this._balanceOf(token, to);
    this._send(token, this.contractId, to, amount);
    const after = this._balance(token);
    if (!(before >= amount && after == before - amount)) fail("the token took more or less than the amount sent");
    const toAfter = this._balanceOf(token, to);
    return toAfter > toBefore ? toAfter - toBefore : 0;
  }

  // Only lock numbers 1..count are ever read or changed (AB-101).
  _get(id: u64): swaplock.lock {
    if (!(id >= 1 && id <= this.count.get()!.value)) fail("no lock with that number");
    const l = this.locks.get(idKey(id))!;
    if (!(l.id != 0 && l.id == id)) fail("no lock with that number");
    return l;
  }

  _event(name: string, l: swaplock.lock): void {
    const impacted: Uint8Array[] = [l.receiver!, l.sender!];
    if (l.claimed_to && l.claimed_to!.length > 0 && !Arrays.equal(l.claimed_to!, l.receiver!)) impacted.push(l.claimed_to!);
    if (l.refunded_to && l.refunded_to!.length > 0 && !Arrays.equal(l.refunded_to!, l.sender!)) impacted.push(l.refunded_to!);
    if (l.fee > 0) {
      const s = this.settings.get();
      if (s && s.fee_to && s.fee_to!.length > 0) impacted.push(s.fee_to!);
    }
    System.event(name, Protobuf.encode(l, swaplock.lock.encode), impacted);
  }

  // ---------- setup ----------

  /**
   * Once, inside the transaction that uploads this lock (all three flags on), signed by the contract key, only while
   * nothing is stored yet: the fee wallet, fee, caps and the tokens that can be locked, for good.
   * @external
   */
  initialize(args: swaplock.fee_settings): swaplock.empty_object {
    this._requireDirect();
    if (this.settings.get()) fail("already initialized: this can be done only once");
    if (!this._signedByContractKey()) fail("initialize must be signed with the lock contract's own key (in its upload transaction)");
    const up = this._ownUpload();
    if (!up) fail("initialize must be in the same transaction as the lock's upload");
    if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) fail("the lock must be uploaded with all three authorize flags on");
    if (!this._storageEmpty()) fail("the lock's storage is not empty: refused (records from earlier code)");
    if (args.fee_bps > MAX_FEE_BPS) fail("the fee can be at most 15 bps (0.15%)");
    if (args.fee_to && args.fee_to!.length > 0) {
      if (!isAddress(args.fee_to)) fail("the fee wallet must be a Koinos address");
      if (Arrays.equal(args.fee_to!, this.contractId)) fail("the fee wallet can't be the lock contract itself");
    } else if (args.fee_bps > 0) fail("a fee needs a fee wallet");
    if (args.caps.length > MAX_CAPS) fail("at most 10 fee caps");
    for (let i = 0; i < args.caps.length; i++) {
      const c = args.caps[i];
      if (!isAddress(c.token) || Arrays.equal(c.token!, this.contractId)) fail("a fee cap must name a token");
      if (c.cap == 0) fail("a fee cap must be more than 0 (leave the token out for no cap)");
      for (let j = 0; j < i; j++) if (Arrays.equal(args.caps[j].token!, c.token!)) fail("a token can have only one fee cap");
    }
    if (args.tokens.length == 0 || args.tokens.length > MAX_TOKENS) fail("list 1 to 10 tokens that can be locked");
    for (let i = 0; i < args.tokens.length; i++) {
      const t = args.tokens[i];
      if (!isAddress(t) || Arrays.equal(t, this.contractId)) fail("a listed token must be a token contract address");
      for (let j = 0; j < i; j++) if (Arrays.equal(args.tokens[j], t)) fail("a token is listed twice");
    }
    this.settings.put(args);
    return new swaplock.empty_object();
  }

  // ---------- reads ----------

  /**
   * @external
   * @readonly
   */
  get_info(): swaplock.info {
    const r = new swaplock.info();
    r.template = TEMPLATE;
    r.lock_count = this.count.get()!.value;
    r.max_days = MAX_DAYS;
    r.settings = this.settings.get();
    return r;
  }

  /**
   * @external
   * @readonly
   */
  get_lock(args: swaplock.lock_id_args): swaplock.lock {
    return this._get(args.id);
  }

  /**
   * The fee a claim of `amount` of `token` pays (the receiver gets the rest).
   * @external
   * @readonly
   */
  get_fee(args: swaplock.fee_quote_args): swaplock.uint64 {
    if (!isAddress(args.token)) fail("name a token");
    return new swaplock.uint64(this._fee(args.token!, args.amount));
  }

  /**
   * The fees kept in one token, waiting for withdraw_fees.
   * @external
   * @readonly
   */
  get_kept_fees(args: swaplock.fee_token_args): swaplock.uint64 {
    if (!isAddress(args.token)) fail("name a token");
    return new swaplock.uint64(this.fees.get(args.token!)!.value);
  }

  /**
   * What the contract owes in one token: open locks plus kept fees (it always holds at least this much).
   * @external
   * @readonly
   */
  get_owed(args: swaplock.fee_token_args): swaplock.uint64 {
    if (!isAddress(args.token)) fail("name a token");
    return new swaplock.uint64(this.owed.get(args.token!)!.value);
  }

  // ---------- actions ----------

  /**
   * @external
   * @event swaplock.locked_event swaplock.lock
   */
  lock(args: swaplock.lock_args): swaplock.lock {
    this._enter();
    this._requireDirect();
    this._settings();
    if (!isAddress(args.sender) || !isAddress(args.receiver)) fail("sender and receiver must be Koinos addresses");
    const sender = args.sender!, receiver = args.receiver!;
    if (Arrays.equal(sender, receiver)) fail("the receiver must be someone else");
    if (Arrays.equal(sender, this.contractId) || Arrays.equal(receiver, this.contractId)) fail("the lock contract itself can't be a side");
    if (!isAddress(args.token) || Arrays.equal(args.token!, this.contractId)) fail("token must be a token contract address");
    if (!this._allowed(args.token!)) fail("this token can't be locked here (only the listed tokens: see get_info)");
    if (args.amount == 0) fail("the amount must be more than 0");
    if (!args.hashlock || args.hashlock!.length != 32) fail("hashlock must be 32 bytes (a SHA-256)");
    const now = this._now();
    if (args.deadline < now + MIN_MS) fail("the deadline must be at least 1 hour away");
    if (args.deadline - now > u64(MAX_DAYS) * DAY_MS) fail("the deadline can be at most 7 days away");
    this._signedBy(sender, "sender");
    const usedKey = new Uint8Array(57);
    usedKey.set(sender, 0);
    usedKey.set(args.hashlock!, 25);
    if (this.used.get(usedKey) != null) fail("you locked with this hashlock before: one lock per secret");

    const id = this.count.get()!.value + 1;
    this.count.put(new swaplock.uint64(id));
    const l = new swaplock.lock();
    l.id = id;
    l.sender = sender;
    l.receiver = receiver;
    l.token = args.token;
    l.amount = args.amount;
    l.hashlock = args.hashlock;
    l.deadline = args.deadline;
    l.state = LOCKED;
    l.created_at = now;
    this.locks.put(idKey(id), l);
    this.used.put(usedKey, new swaplock.uint64(id));

    this._pull(args.token!, sender, args.amount);
    this._owedUp(args.token!, args.amount);
    this._checkBacked(args.token!);
    this._exit();
    this._event("swaplock.locked_event", l);
    return l;
  }

  _checkClaim(l: swaplock.lock, secret: Uint8Array | null): Uint8Array {
    if (l.state != LOCKED) fail("this lock is already closed");
    if (this._now() >= l.deadline) fail("the deadline has passed: this lock can only be refunded now");
    if (!secret || secret.length != 32) fail("the secret must be 32 bytes");
    const digest = System.hash(Crypto.multicodec.sha2_256, secret!)!;
    if (!(digest.length == 34 && digest[0] == 0x12 && digest[1] == 0x20)) fail("unexpected hash from the chain");
    if (!Arrays.equal(digest.slice(2), l.hashlock!)) fail("wrong secret");
    return secret!;
  }

  _claimTo(l: swaplock.lock, secret: Uint8Array, to: Uint8Array): swaplock.lock {
    const feeTo = this._settings().fee_to;
    let fee = feeTo && Arrays.equal(feeTo!, to) ? 0 : this._fee(l.token!, l.amount);
    if (fee > 0) {
      const kept = this.fees.get(l.token!)!;
      // can't happen while owed (which includes kept fees) stays within u64; kept as a guard: keep no fee rather than
      // overflow the count
      if (kept.value <= u64.MAX_VALUE - fee) {
        kept.value += fee;
        this.fees.put(l.token!, kept);
      } else fee = 0;
    }
    l.state = CLAIMED;
    l.secret = secret;
    l.closed_at = this._now();
    l.fee = fee;
    this.locks.put(idKey(l.id), l);
    this._owedDown(l.token!, l.amount - fee); // the fee stays owed (to the fee wallet) until withdraw_fees
    l.received = this._payOut(l.token!, to, l.amount - fee);
    this.locks.put(idKey(l.id), l);
    this._exit();
    this._event("swaplock.claimed_event", l);
    return l;
  }

  /**
   * Anyone with the secret, before the deadline: the tokens go to the receiver (minus the fee).
   * @external
   * @event swaplock.claimed_event swaplock.lock
   */
  claim(args: swaplock.claim_args): swaplock.lock {
    this._enter();
    this._requireDirect();
    const l = this._get(args.id);
    const secret = this._checkClaim(l, args.secret);
    return this._claimTo(l, secret, l.receiver!);
  }

  /**
   * The receiver only, before the deadline: claim into another wallet of theirs (AB-136).
   * @external
   * @event swaplock.claimed_event swaplock.lock
   */
  claim_to(args: swaplock.claim_to_args): swaplock.lock {
    this._enter();
    this._requireDirect();
    const l = this._get(args.id);
    const secret = this._checkClaim(l, args.secret);
    if (!isAddress(args.to) || Arrays.equal(args.to!, this.contractId)) fail("send it to a Koinos address");
    this._signedBy(l.receiver!, "receiver");
    l.claimed_to = args.to;
    return this._claimTo(l, secret, args.to!);
  }

  /**
   * Anyone, from the deadline on: the tokens go back to the sender (no fee).
   * @external
   * @event swaplock.refunded_event swaplock.lock
   */
  refund(args: swaplock.lock_id_args): swaplock.lock {
    this._enter();
    this._requireDirect();
    const l = this._get(args.id);
    if (l.state != LOCKED) fail("this lock is already closed");
    if (this._now() < l.deadline) fail("not yet: refunds open at the deadline");
    l.state = REFUNDED;
    l.closed_at = this._now();
    this.locks.put(idKey(l.id), l); // closed before any token call
    this._owedDown(l.token!, l.amount);
    l.received = this._payOut(l.token!, l.sender!, l.amount);
    this.locks.put(idKey(l.id), l);
    this._exit();
    this._event("swaplock.refunded_event", l);
    return l;
  }

  /**
   * The sender only, from the deadline on: refund to another wallet of theirs (AB-115).
   * @external
   * @event swaplock.refunded_event swaplock.lock
   */
  refund_to(args: swaplock.refund_to_args): swaplock.lock {
    this._enter();
    this._requireDirect();
    const l = this._get(args.id);
    if (l.state != LOCKED) fail("this lock is already closed");
    if (this._now() < l.deadline) fail("not yet: refunds open at the deadline");
    if (!isAddress(args.to) || Arrays.equal(args.to!, this.contractId)) fail("send it to a Koinos address");
    this._signedBy(l.sender!, "sender");
    l.state = REFUNDED;
    l.closed_at = this._now();
    l.refunded_to = args.to;
    this.locks.put(idKey(l.id), l); // closed before any token call
    this._owedDown(l.token!, l.amount);
    l.received = this._payOut(l.token!, args.to!, l.amount);
    this.locks.put(idKey(l.id), l);
    this._exit();
    this._event("swaplock.refunded_event", l);
    return l;
  }

  /**
   * Anyone: send the fees kept in one token to the fee wallet (all of them). Never touches a lock's tokens.
   * @external
   * @event swaplock.fees_withdrawn_event swaplock.fees_event
   */
  withdraw_fees(args: swaplock.fee_token_args): swaplock.fees_event {
    this._enter();
    this._requireDirect();
    const s = this._settings();
    if (!isAddress(args.token)) fail("name a token");
    if (!s.fee_to || s.fee_to!.length == 0) fail("there is no fee wallet");
    const kept = this.fees.get(args.token!)!;
    const amount = kept.value;
    if (amount == 0) fail("no fees kept in this token");
    this.fees.remove(args.token!);
    this._owedDown(args.token!, amount);
    this._payOut(args.token!, s.fee_to!, amount);
    this._exit();
    const e = new swaplock.fees_event(args.token, s.fee_to, amount);
    System.event("swaplock.fees_withdrawn_event", Protobuf.encode(e, swaplock.fees_event.encode), [s.fee_to!]);
    return e;
  }

  // ---------- authority ----------

  /**
   * Uploaded with all three authorize flags on:
   *  - contract_call: only this contract's own code may move its tokens;
   *  - contract_upload: always refused (sealed: the code can never change);
   *  - transaction_application: always refused (this contract never pays for a transaction).
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_call) {
      const ok = args.call != null && args.call!.caller.length > 0 && Arrays.equal(args.call!.caller, this.contractId);
      return new authority.authorize_result(ok);
    }
    return new authority.authorize_result(false);
  }
}
