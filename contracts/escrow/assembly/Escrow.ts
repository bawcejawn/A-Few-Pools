// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools escrow {{ version }} (template "afp-escrow/1")
//
// Two people swap tokens without trusting each other (OTC and P2P deals):
//  - The MAKER puts tokens in (create) and says what they want for them, which wallet may take the deal (or anyone),
//    and until when.
//  - The TAKER pays exactly what the maker asked (take). In that same call the maker gets the taker's tokens and the
//    taker gets the maker's tokens. Both happen or neither does.
//  - Until it is taken, the maker can cancel and get their tokens back at any time. After the deadline the deal can
//    no longer be taken, and ANYONE can send the maker's tokens back to the maker (cancel). While an upgrade is
//    announced, anyone can do that too (AB-160), so an offline maker's deposit never sits under new code.
//  - At create the deposit must arrive exactly and be able to leave again: a small part (at most 10,000 units) goes back
//    to the maker and is pulled in again (AB-168, AB-323). At least 2 units must be given; one maker can have at most 20 open deals (AB-169).
//  - Tokens held for a deal only ever go to that deal's maker (cancel, cancel_to), its taker (take) or, at a take,
//    the fee wallet's share of the fee. No owner, guardian or contract-key call can move them.
//
// The deal logic is Koinos Tools escrow v2 (koinos-tools-escrow/2, audited 2026-12-08 and 2026-12-09: AB-101, AB-105,
// AB-106, AB-108, AB-111, AB-113, AB-114). This version adds (design: Carl, 2026-12-15):
//  - An owner (set by initialize, in the same transaction as the upload, signed by the contract key) and a two-step
//    owner handover (propose_owner, accept_owner). The owner is meant to be an owner-only wallet.
//  - Upgrades need TWO keys and a public 24-hour notice that can't be switched off: the owner announces
//    (announce_upgrade) naming the new code's sha256, and only between 24 hours and 8 days later can the contract key
//    upload exactly that code, with all three authorize flags on (AB-161), in a transaction the owner pays for AND
//    signs (AB-167). One announcement allows one upload. While an upgrade is announced, no NEW deal can be made (so
//    nobody deposits into code that is about to change); every maker has the full 24 hours to cancel, anyone may
//    return an open deal to its maker during an announcement, and the upload itself goes in only once NO deal is
//    open (AB-172), except deals that were parked (next point). An open announcement must be cancelled before another,
//    and after one ends the next must wait 7 days or twice as long as it was open, whichever is longer (AB-169,
//    AB-175): announcements can block new deals for at most a third of the time.
//  - Parking (AB-260, Carl 2026-12-21): a token that stops paying out makes its deals impossible to close, and one such
//    deal would block every upgrade for good. So once the 24 hours have passed, the GUARDIAN can park (park) a deal whose
//    give token is paused here (set_token_paused). The contract can't tell whether a token really refuses (a refusal
//    reverts the whole transaction), so this is a judgement, public in two events. AB-320: that is why it takes a third
//    wallet, the guardian, named at least 7 days before the announcement. The owner names it, so owner + contract key
//    can still get there, in 11 public days at the least; and the upload waits 3 days after the last park: anyone can
//    still return a deal parked by mistake. Resuming a token ends the parking of its deals (AB-321). A parked
//    deal keeps its tokens, its record and all its rights (cancel, cancel_to, take once resumed); it only stops
//    holding up THIS announcement's upload. Parking lapses when the announcement ends. NEW CODE MUST KEEP HONOURING
//    EVERY OPEN DEAL (spaces 0 to 3, 12 and 13 as they are here), parked ones included.
//  - A pause (guardian or owner, the guardian checked first; only the owner resumes) for the whole escrow or one token. A pause stops create and
//    take only. cancel and cancel_to always work.
//  - A fee charged by the contract itself at a take, to the fee wallet in the same call: fee_bps (at most 0.15%, rounded up to whole units) of
//    each side, each capped by that token's cap if it has one. The maker always gets exactly the price asked; the
//    taker pays the get-side fee on top and receives the give amount minus the give-side fee. The taker names both
//    fees in take() and the take is refused unless they match. A fee rounds UP (AB-169), so splitting a deal into
//    dust can't dodge it; a 0 bps setting charges nothing. A taker who is the fee wallet pays no fee.
//  - Fee settings change only after a public 24-hour notice (announce_settings), so a take is never charged a fee
//    nobody could see coming.
//  - Every owner, guardian and deal call must be called DIRECTLY by the signer's transaction, never from inside another
//    contract (AB-021/AB-065 pattern from the pool).
//
// Tokens are contracts: a deal's tokens run their own code inside the transaction of whoever takes or cancels it.
// The pages warn and need a tick for any token not on the verified list; anyone calling this contract directly must
// check the tokens themselves (AB-108).

import { System, Storage, Protobuf, Arrays, Crypto, authority, value, protocol, chain } from "@koinos/sdk-as";
import { escrow } from "./proto/escrow";

export const TEMPLATE = "afp-escrow/1";

const OPEN: u32 = 1;
const DONE: u32 = 2;
const CANCELLED: u32 = 3;

const MAX_DAYS: u32 = 366;
const HOUR_MS: u64 = 3600 * 1000;
const DAY_MS: u64 = 24 * HOUR_MS;
const MAX_LIST: u32 = 50;
const MAX_NOTE: i32 = 100;

const MAX_FEE_BPS: u32 = 15;  // 0.15% per side, the most the owner can ever set
const MAX_CAPS: i32 = 10;
const NOTICE_MS: u64 = DAY_MS; // fee settings take effect 24 hours after they are announced
const UPGRADE_DELAY_MS: u64 = DAY_MS;      // always on (Carl 2026-12-15: 24 hours)
const UPGRADE_WINDOW_MS: u64 = 7 * DAY_MS; // the upload must happen within 7 days after the delay
const ANNOUNCE_GAP_MS: u64 = 7 * DAY_MS;   // AB-169 + AB-175: after an announcement ends, at least 7 days before the next (new deals get that time)
const ANNOUNCE_GAP_TIMES: u64 = 2;         // AB-175: and at least twice as long as the announcement was open
const MAX_PARK: i32 = 50;                  // AB-260: deals parked in one call
const PARK_WAIT_MS: u64 = 3 * DAY_MS;      // AB-320: the upload waits this long after the last park
const GUARDIAN_AGE_MS: u64 = 7 * DAY_MS;  // AB-320: only a guardian named this long before the announcement can park for it
const PARK_UNTIL_MS: u64 = UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS - PARK_WAIT_MS - DAY_MS; // AB-321: a park leaves the upload at least a day
const PROBE: u64 = 10000;                  // AB-323: units sent back and in at create, so a tax of 0.01% shows too
const MAX_OPEN_PER_MAKER: u32 = 20;        // AB-169: open deals one maker can have at a time (keeps the deal list usable)
const MIN_GIVE: u64 = 2;                   // a fee rounds UP (AB-169), so the taker always receives at least 1 unit
// Reading an upload operation (it carries the whole new wasm) needs a bigger system-call return buffer than the
// default; 512 KB holds this escrow's upload transaction (about 116 KB of code plus the header) with room to spare.
const BIG_BUFFER: u32 = 512 * 1024;       // AB-174: the upload transaction (code + header) fits easily; sized like the pool

const BALANCE_OF: u32 = 0x5c721497;
const TRANSFER: u32 = 0x27f576ca;

const DEALS_SPACE_ID = 0;            // id (8 bytes, big endian) -> deal
const COUNT_SPACE_ID = 1;            // number of deals made
const ACCOUNT_SPACE_ID = 2;          // account (25 bytes) + id -> nothing (an index: deals an account made or took)
const LOCK_SPACE_ID = 3;             // the transaction changing a deal (no reentry; see txId)
const OWNER_SPACE_ID = 4;
const PENDING_OWNER_SPACE_ID = 5;
const GUARDIAN_SPACE_ID = 6;
const PAUSED_SPACE_ID = 7;
const TOKEN_PAUSED_SPACE_ID = 8;     // token -> bool_value
const UPGRADE_SPACE_ID = 9;
const SETTINGS_SPACE_ID = 10;
const PENDING_SETTINGS_SPACE_ID = 11;
const OPEN_COUNT_SPACE_ID = 12;      // maker -> number of open deals (AB-169)
const OPEN_TOTAL_SPACE_ID = 13;      // number of open deals, all makers (AB-172: no upload while any is open)
const PARKED_SPACE_ID = 14;          // deal id -> the announcement (its announced_at) the deal is parked for (AB-260)
const PARKED_TOTAL_SPACE_ID = 15;    // the announcement and how many open deals are parked for it (AB-260)
const PARKED_TOKEN_SPACE_ID = 16;    // give token -> its parked deals for the announcement, and its round (AB-321)
const GUARDIAN_SINCE_SPACE_ID = 17;  // when the guardian was named (AB-320)
const LAST_SPACE_ID: u32 = 17;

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

function keyId(k: Uint8Array, at: i32): u64 {
  let v: u64 = 0;
  for (let i = 0; i < 8; i++) v = (v << 8) | u64(k[at + i]);
  return v;
}

function accountKey(account: Uint8Array, id: u64): Uint8Array {
  const k = new Uint8Array(33);
  k.set(account, 0);
  k.set(idKey(id), 25);
  return k;
}

function validNote(n: string): bool {
  if (n.length > MAX_NOTE) return false;
  for (let i = 0; i < n.length; i++) {
    const c = n.charCodeAt(i);
    if (c < 32 || c > 126) return false;
  }
  return true;
}

// bps of an amount, rounded UP (AB-169: a fee never rounds to 0 on small amounts), without overflowing u64
// (amount * bps could)
function bpsOf(amount: u64, bps: u32): u64 {
  const rest = (amount % 10000) * u64(bps);
  return (amount / 10000) * u64(bps) + rest / 10000 + (rest % 10000 > 0 ? 1 : 0);
}

// sha256 digest of some bytes (the system call may answer a multihash 0x12 0x20 + digest: the prefix is dropped)
function sha256(data: Uint8Array): Uint8Array {
  const h = System.hash(Crypto.multicodec.sha2_256, data);
  if (!h) return new Uint8Array(0);
  if (h.length == 34 && h[0] == 0x12 && h[1] == 0x20) return h.slice(2);
  return h;
}

// every owner, guardian, pause, settings and upgrade event names the escrow and its owner (as the pool's AB-067), so
// the bot's upgrade watch (bot/src/bot.js LIVE_ESCROW, set by the PR that deploys and pins this escrow: AB-171) sees
// it in both accounts' histories. A plain function: the precompiler can't read a method
// that returns an array.
function roleImpacted(contractId: Uint8Array, owner: Uint8Array | null, extra: Uint8Array | null): Uint8Array[] {
  const list: Uint8Array[] = [contractId];
  if (owner && owner.length > 0) list.push(owner);
  if (extra && extra.length > 0 && !Arrays.equal(extra, contractId) && !(owner && Arrays.equal(extra, owner))) list.push(extra);
  return list;
}

// The busy lock holds the id of the transaction that took it (AB-113). Koinos keeps a called contract's storage writes
// when it ends in a failure its caller ignores, so a plain flag left on by such a failure would freeze every deal. A
// lock left by an earlier transaction never blocks; only a call back in during the same transaction is refused. Our
// own exits after the lock is taken are System.revert, never System.fail. Nothing but this lock is written before the
// authority check; keep it that way.
function txId(): Uint8Array {
  const v = System.getTransactionField("id");
  if (v == null || v.bytes_value.length == 0) fail("could not read this transaction's id");
  return v!.bytes_value;
}

export class Escrow {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  deals: Storage.Map<Uint8Array, escrow.deal> = new Storage.Map(
    this.contractId, DEALS_SPACE_ID, escrow.deal.decode, escrow.deal.encode, () => new escrow.deal()
  );
  count: Storage.Obj<escrow.uint64> = new Storage.Obj(
    this.contractId, COUNT_SPACE_ID, escrow.uint64.decode, escrow.uint64.encode, () => new escrow.uint64()
  );
  accounts: Storage.Map<Uint8Array, escrow.empty_object> = new Storage.Map(
    this.contractId, ACCOUNT_SPACE_ID, escrow.empty_object.decode, escrow.empty_object.encode, () => new escrow.empty_object()
  );
  lock: Storage.Obj<escrow.busy_lock> = new Storage.Obj(
    this.contractId, LOCK_SPACE_ID, escrow.busy_lock.decode, escrow.busy_lock.encode, () => new escrow.busy_lock()
  );
  owner: Storage.Obj<escrow.address> = new Storage.Obj(
    this.contractId, OWNER_SPACE_ID, escrow.address.decode, escrow.address.encode, () => new escrow.address()
  );
  pendingOwner: Storage.Obj<escrow.address> = new Storage.Obj(
    this.contractId, PENDING_OWNER_SPACE_ID, escrow.address.decode, escrow.address.encode, () => new escrow.address()
  );
  guardian: Storage.Obj<escrow.address> = new Storage.Obj(
    this.contractId, GUARDIAN_SPACE_ID, escrow.address.decode, escrow.address.encode, () => new escrow.address()
  );
  paused: Storage.Obj<escrow.bool_value> = new Storage.Obj(
    this.contractId, PAUSED_SPACE_ID, escrow.bool_value.decode, escrow.bool_value.encode, () => new escrow.bool_value()
  );
  tokenPaused: Storage.Map<Uint8Array, escrow.bool_value> = new Storage.Map(
    this.contractId, TOKEN_PAUSED_SPACE_ID, escrow.bool_value.decode, escrow.bool_value.encode, () => new escrow.bool_value()
  );
  upgrade: Storage.Obj<escrow.upgrade_state> = new Storage.Obj(
    this.contractId, UPGRADE_SPACE_ID, escrow.upgrade_state.decode, escrow.upgrade_state.encode, () => new escrow.upgrade_state()
  );
  settings: Storage.Obj<escrow.fee_settings> = new Storage.Obj(
    this.contractId, SETTINGS_SPACE_ID, escrow.fee_settings.decode, escrow.fee_settings.encode, () => new escrow.fee_settings()
  );
  pendingSettings: Storage.Obj<escrow.pending_settings> = new Storage.Obj(
    this.contractId, PENDING_SETTINGS_SPACE_ID, escrow.pending_settings.decode, escrow.pending_settings.encode, () => new escrow.pending_settings()
  );
  openCount: Storage.Map<Uint8Array, escrow.uint64> = new Storage.Map(
    this.contractId, OPEN_COUNT_SPACE_ID, escrow.uint64.decode, escrow.uint64.encode, () => new escrow.uint64()
  );
  openTotal: Storage.Obj<escrow.uint64> = new Storage.Obj(
    this.contractId, OPEN_TOTAL_SPACE_ID, escrow.uint64.decode, escrow.uint64.encode, () => new escrow.uint64()
  );
  parked: Storage.Map<Uint8Array, escrow.parked_deal> = new Storage.Map(
    this.contractId, PARKED_SPACE_ID, escrow.parked_deal.decode, escrow.parked_deal.encode, () => new escrow.parked_deal()
  );
  parkedToken: Storage.Map<Uint8Array, escrow.parked_token> = new Storage.Map(
    this.contractId, PARKED_TOKEN_SPACE_ID, escrow.parked_token.decode, escrow.parked_token.encode, () => new escrow.parked_token()
  );
  guardianSince: Storage.Obj<escrow.uint64> = new Storage.Obj(
    this.contractId, GUARDIAN_SINCE_SPACE_ID, escrow.uint64.decode, escrow.uint64.encode, () => new escrow.uint64()
  );
  parkedTotal: Storage.Obj<escrow.parked_state> = new Storage.Obj(
    this.contractId, PARKED_TOTAL_SPACE_ID, escrow.parked_state.decode, escrow.parked_state.encode, () => new escrow.parked_state()
  );

  // ---------- helpers ----------

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  _enter(): void {
    const id = txId();
    if (Arrays.equal(this.lock.get()!.transaction, id)) fail("busy: try again");
    const l = new escrow.busy_lock();
    l.transaction = id;
    this.lock.put(l);
  }

  _exit(): void {
    this.lock.remove();
  }

  _ownerOrNull(): Uint8Array | null {
    const o = this.owner.get()!.value;
    return o && o!.length > 0 ? o : null;
  }

  _requireInitialized(): Uint8Array {
    const o = this._ownerOrNull();
    if (!o) fail("not initialized");
    return o!;
  }

  // Every call that acts for someone must come straight from the signed transaction, never from inside another
  // contract: the chain's authority check passes for ANY contract running inside a transaction the account signed, so
  // a token or contract the person called for something else could otherwise act for them here.
  _requireDirect(): void {
    if (System.getCaller().caller.length > 0) fail("call this directly from your wallet, not through another contract");
  }

  _signedBy(account: Uint8Array, who: string): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not signed by the " + who);
  }

  _requireOwner(): Uint8Array {
    this._requireDirect();
    const o = this._requireInitialized();
    this._signedBy(o, "owner");
    return o;
  }

  _isGuardian(): bool {
    const g = this.guardian.get()!.value;
    return g != null && g!.length > 0 && System.checkAuthority(authority.authorization_type.contract_call, g!);
  }

  // pausing: the owner or the guardian; resuming: the owner only
  // (AB-169: for a pause the guardian is checked FIRST, so an owner wallet whose own authorize fails can't block it)
  _requirePauser(pause: bool): Uint8Array {
    this._requireDirect();
    const o = this._requireInitialized();
    if (pause && this._isGuardian()) return this.guardian.get()!.value!;
    if (System.checkAuthority(authority.authorization_type.contract_call, o)) return o;
    fail(pause ? "only the owner or the guardian can pause" : "only the owner can resume");
    return new Uint8Array(0);
  }

  // true if the transaction carries a signature by this contract's own key. Reads only the id and the signatures: an
  // upload's full transaction carries the whole new wasm, which is bigger than the system-call return buffer, so
  // System.getTransaction() would fail there (found on the pool's local-chain re-upload test).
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

  // the announcement as the event and get_upgrade show it (all zero when none is announced)
  _upgradeInfo(u: escrow.upgrade_state): escrow.upgrade_event {
    const a = u.announced_at;
    const next = this._nextAnnounce(u);
    if (a == 0) return new escrow.upgrade_event(0, 0, 0, false, null, false, false, false, next);
    return new escrow.upgrade_event(a, a + UPGRADE_DELAY_MS, a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS, false,
      u.code_sha256, u.authorizes_call_contract, u.authorizes_transaction_application, u.authorizes_upload_contract, next);
  }

  // AB-169: the earliest time a new announcement may be made (an open one must be cancelled first; one that ran out
  // counts as ended at the end of its window)
  _nextAnnounce(u: escrow.upgrade_state): u64 {
    const a = u.announced_at;
    if (a != 0) {
      const until = a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS;
      if (this._now() > until) return until + this._gap(until - a);
    }
    return u.next_announce_at;
  }

  // the wait after an announcement that was open for `open` ms (AB-175)
  _gap(open: u64): u64 {
    const g = open * ANNOUNCE_GAP_TIMES;
    return g > ANNOUNCE_GAP_MS ? g : ANNOUNCE_GAP_MS;
  }

  // An announcement ended (cancelled, handed over or used): no new one for a while, so new deals get that time.
  // Returns what was announced, with the next possible time, for the event (AB-265: a cancel names what it cancels).
  _endUpgrade(): escrow.upgrade_event {
    const st = this.upgrade.get()!;
    const e = this._upgradeInfo(st);
    const now = this._now();
    // one whose window already ran out (a handover long after) ended then, not now
    const next = this._upgradePending() ? now + this._gap(now - st.announced_at) : this._nextAnnounce(st);
    this.upgrade.put(new escrow.upgrade_state(0, null, false, false, false, next));
    e.next_announce_at = next;
    return e;
  }

  // when the announcement open now was made, or 0 (none, or its window ran out)
  _announcedNow(): u64 {
    return this._upgradePending() ? this.upgrade.get()!.announced_at : 0;
  }

  // AB-260: how many open deals are parked for the announcement open now (parking for an earlier one has lapsed)
  _parkedCount(): u64 {
    const a = this._announcedNow();
    const p = this.parkedTotal.get()!;
    return a != 0 && p.announced_at == a ? p.count : 0;
  }

  // parked for the announcement open now, and its give token was not resumed since
  _isParked(d: escrow.deal): bool {
    const a = this._announcedNow();
    if (a == 0) return false;
    const p = this.parked.get(idKey(d.id))!;
    return p.announced_at == a && p.round == this.parkedToken.get(d.give_token!)!.round;
  }

  // `n` fewer parked deals of this token (one closed, or all of them: the token was resumed)
  _unpark(token: Uint8Array, all: bool): void {
    const a = this._announcedNow();
    const t = this.parkedToken.get(token)!;
    const had: u64 = a != 0 && t.announced_at == a ? t.count : 0;
    const n: u64 = all ? had : (had > 0 ? 1 : 0);
    if (n > 0) {
      const c = this._parkedCount();
      this.parkedTotal.put(new escrow.parked_state(a, c > n ? c - n : 0, this.parkedTotal.get()!.last_at));
    }
    if (all || n > 0) this.parkedToken.put(token, new escrow.parked_token(a, had - n, all ? t.round + 1 : t.round));
  }

  // the open deals an upload still waits for: all of them except the parked ones
  _openUnparked(): u64 {
    const t = this.openTotal.get()!.value, p = this._parkedCount();
    return t > p ? t - p : 0;
  }

  // an upgrade is announced and its window has not run out
  _upgradePending(): bool {
    const a = this.upgrade.get()!.announced_at;
    return a != 0 && this._now() <= a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS;
  }

  // The one upload of this escrow's own code in the current transaction, or null (none, or more than one). Reads the
  // whole transaction: its upload carries the code, so the system buffer must be big.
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

  // AB-170: nothing at all is stored at this address yet (records written by earlier code would otherwise be honoured:
  // a planted deal, owner, guardian, setting or counter). Every storage space this contract uses, 0..LAST_SPACE_ID.
  _storageEmpty(): bool {
    const none = new Uint8Array(0);
    for (let i: u32 = 0; i <= LAST_SPACE_ID; i++) {
      const sp = new chain.object_space(false, this.contractId, i);
      if (System.getBytes(sp, none)) return false;
      if (System.getNextBytes(sp, none)) return false;
    }
    return true;
  }

  _validSettings(s: escrow.fee_settings | null): escrow.fee_settings {
    if (!s) fail("fee settings are missing");
    const v = s!;
    if (v.fee_bps > MAX_FEE_BPS) fail("the fee can be at most 15 bps (0.15%) per side");
    if (v.fee_to && v.fee_to!.length > 0) {
      if (!isAddress(v.fee_to)) fail("the fee wallet must be a Koinos address");
      if (Arrays.equal(v.fee_to!, this.contractId)) fail("the fee wallet can't be the escrow itself");
    } else if (v.fee_bps > 0) fail("a fee needs a fee wallet");
    if (v.caps.length > MAX_CAPS) fail("at most 10 fee caps");
    for (let i = 0; i < v.caps.length; i++) {
      const c = v.caps[i];
      if (!isAddress(c.token) || Arrays.equal(c.token!, this.contractId)) fail("a fee cap must name a token");
      if (c.cap == 0) fail("a fee cap must be more than 0 (leave the token out for no cap)");
      for (let j = 0; j < i; j++) if (Arrays.equal(v.caps[j].token!, c.token!)) fail("a token can have only one fee cap");
    }
    return v;
  }

  // the settings in force now: an announced change counts from its effective time on
  _settings(): escrow.fee_settings {
    const p = this.pendingSettings.get()!;
    if (p.effective_at != 0 && this._now() >= p.effective_at && p.settings) return p.settings!;
    return this.settings.get()!;
  }

  // the one place an announced change becomes the current settings (it already counts from its effective time)
  _foldSettings(): void {
    const p = this.pendingSettings.get()!;
    if (p.effective_at != 0 && this._now() >= p.effective_at && p.settings) {
      this.settings.put(p.settings!);
      this.pendingSettings.remove();
    }
  }

  _cap(s: escrow.fee_settings, token: Uint8Array): u64 {
    for (let i = 0; i < s.caps.length; i++) if (Arrays.equal(s.caps[i].token!, token)) return s.caps[i].cap;
    return 0;
  }

  _fee(s: escrow.fee_settings, token: Uint8Array, amount: u64): u64 {
    const f = bpsOf(amount, s.fee_bps);
    const cap = this._cap(s, token);
    return cap > 0 && f > cap ? cap : f;
  }

  // the fees a take of deal d by `taker` pays now: [give side, get side]
  _takeFees(d: escrow.deal, taker: Uint8Array | null): escrow.take_fees {
    const s = this._settings();
    const r = new escrow.take_fees();
    const to = s.fee_to;
    if (s.fee_bps == 0 || !to || to!.length == 0) return r;
    r.fee_to = to;
    if (taker && Arrays.equal(taker, to!)) return r; // the fee wallet pays itself nothing
    r.fee_give = this._fee(s, d.give_token!, d.give_amount);
    r.fee_get = this._fee(s, d.get_token!, d.get_amount);
    return r;
  }

  _isPaused(token: Uint8Array): bool {
    return this.tokenPaused.get(token)!.value;
  }

  _requireOpenForTrade(d: escrow.deal): void {
    if (this.paused.get()!.value) fail("the escrow is paused: no new deals or takes for now (cancel still works)");
    if (this._isPaused(d.give_token!) || this._isPaused(d.get_token!)) fail("one of this deal's tokens is paused: no new deals or takes with it for now (cancel still works)");
  }

  _balance(token: Uint8Array): u64 {
    return this._balanceOf(token, this.contractId);
  }

  _balanceOf(token: Uint8Array, owner: Uint8Array): u64 {
    const a = new escrow.balance_of_args();
    a.owner = owner;
    const res = System.call(token, BALANCE_OF, Protobuf.encode(a, escrow.balance_of_args.encode));
    if (res.code != 0 || res.res.object == null) fail("could not read a token balance: is it a token?");
    return Protobuf.decode<escrow.uint64>(res.res.object!, escrow.uint64.decode).value;
  }

  _send(token: Uint8Array, from: Uint8Array, to: Uint8Array, amount: u64): void {
    const t = new escrow.transfer_args();
    t.from = from;
    t.to = to;
    t.value = amount;
    const res = System.call(token, TRANSFER, Protobuf.encode(t, escrow.transfer_args.encode));
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message! : "refused";
      fail("token transfer failed: " + msg);
    }
  }

  // Tokens in: exactly `amount` must arrive (tokens that keep a fee are refused).
  _pull(token: Uint8Array, from: Uint8Array, amount: u64): void {
    const before = this._balance(token);
    this._send(token, from, this.contractId, amount);
    const after = this._balance(token);
    if (!(after >= before && after - before == amount)) fail("this token did not deliver the full amount (a fee or tax on transfers?): it can't be used here");
  }

  // Tokens out: exactly `amount` must leave this contract (protects every other deal in the same token). With `exact`,
  // the receiver must also get exactly `amount`. Giving a maker their own tokens back is not exact, so a deposit can
  // never be stuck by such a token.
  _push(token: Uint8Array, to: Uint8Array, amount: u64, exact: bool, who: string = "taker"): void {
    const before = this._balance(token);
    const toBefore = exact ? this._balanceOf(token, to) : 0;
    this._send(token, this.contractId, to, amount);
    const after = this._balance(token);
    if (!(before >= amount && after == before - amount)) fail("the token took more than the amount sent");
    if (exact) {
      const toAfter = this._balanceOf(token, to);
      if (!(toAfter >= toBefore && toAfter - toBefore == amount)) fail("the " + who + " would not receive the full amount (a tax on transfers?): this token can't be used here");
    }
  }

  // Only deal numbers 1..count are ever read or changed (AB-101).
  _get(id: u64): escrow.deal {
    if (!(id >= 1 && id <= this.count.get()!.value)) fail("no deal with that number");
    const d = this.deals.get(idKey(id))!;
    if (!(d.id != 0 && d.id == id)) fail("no deal with that number");
    return d;
  }

  _closed(d: escrow.deal): void {
    const maker = d.maker!;
    // AB-260: a parked deal that closes after all is no longer counted as parked (or it would hide another open deal)
    if (this._isParked(d)) {
      this._unpark(d.give_token!, false);
      this.parked.remove(idKey(d.id));
    }
    const n = this.openCount.get(maker)!.value;
    if (n <= 1) this.openCount.remove(maker); else this.openCount.put(maker, new escrow.uint64(n - 1));
    // AB-172: every close path (take, cancel, cancel_to) comes through here once. Any code uploaded to this address
    // later must keep space 13 equal to the number of open deals, or uploads stay blocked (never below 0: a revert
    // here would stop a maker from getting their deposit back).
    const t = this.openTotal.get()!.value;
    this.openTotal.put(new escrow.uint64(t > 0 ? t - 1 : 0));
  }

  _index(account: Uint8Array, id: u64): void {
    this.accounts.put(accountKey(account, id), new escrow.empty_object());
  }

  _dealEvent(name: string, d: escrow.deal): void {
    const impacted: Uint8Array[] = [d.maker!];
    if (d.taker && d.taker!.length > 0) impacted.push(d.taker!);
    if (d.taken_by && d.taken_by!.length > 0 && !(d.taker && Arrays.equal(d.taken_by!, d.taker!))) impacted.push(d.taken_by!);
    if (d.cancelled_to && d.cancelled_to!.length > 0 && !Arrays.equal(d.cancelled_to!, d.maker!)) impacted.push(d.cancelled_to!);
    // the fee wallet's history shows the fees it received
    if (d.fee_to && d.fee_to!.length > 0) {
      let seen = false;
      for (let i = 0; i < impacted.length; i++) if (Arrays.equal(impacted[i], d.fee_to!)) seen = true;
      if (!seen) impacted.push(d.fee_to!);
    }
    System.event(name, Protobuf.encode(d, escrow.deal.encode), impacted);
  }

  _roleEvent(name: string, data: Uint8Array, extra: Uint8Array | null): void {
    System.event(name, data, roleImpacted(this.contractId, this._ownerOrNull(), extra));
  }

  // ---------- setup and roles ----------

  /**
   * Once, in the same transaction as the upload, signed by the contract key: the owner and the first fee settings.
   * The owner is never taken from whoever pays.
   * @external
   * @event escrow.owner_event escrow.owner_event
   * @event escrow.settings_event escrow.settings_event
   */
  initialize(args: escrow.initialize_args): escrow.empty_object {
    this._requireDirect();
    if (this._ownerOrNull()) fail("already initialized: this can be done only once");
    if (!this._signedByContractKey()) fail("initialize must be signed with the escrow's own key, in its upload transaction");
    const up = this._ownUpload();
    if (!up) fail("initialize must be in the same transaction as the escrow's upload");
    // AB-170: uploaded with all three authorize flags on (else the contract key alone could re-upload or move tokens),
    // and only on empty storage
    if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract)
      fail("the escrow must be uploaded with all three authorize flags on");
    if (!this._storageEmpty()) fail("the escrow's storage is not empty: refused (records from earlier code)");
    if (!isAddress(args.owner)) fail("the owner must be a Koinos address");
    if (Arrays.equal(args.owner!, this.contractId)) fail("the escrow can't be its own owner");
    const s = this._validSettings(args.settings);
    this.owner.put(new escrow.address(args.owner));
    this.settings.put(s);
    this._roleEvent("escrow.owner_event", Protobuf.encode(new escrow.owner_event(args.owner, new Uint8Array(0)), escrow.owner_event.encode), null);
    this._roleEvent("escrow.settings_event", Protobuf.encode(new escrow.settings_event(s, 0, false), escrow.settings_event.encode), null);
    return new escrow.empty_object();
  }

  /**
   * Owner only, step 1 of 2: name the next owner. Nothing changes until that wallet accepts. The empty address
   * cancels a proposal.
   * @external
   * @event escrow.owner_event escrow.owner_event
   */
  propose_owner(args: escrow.address): escrow.empty_object {
    const o = this._requireOwner();
    const n = args.value;
    const none = !n || n!.length == 0;
    if (!none && !isAddress(n)) fail("the new owner must be a Koinos address");
    if (!none && Arrays.equal(n!, this.contractId)) fail("the escrow can't be its own owner");
    if (!none && Arrays.equal(n!, o)) fail("that wallet is already the owner");
    const pending = none ? new Uint8Array(0) : n!;
    this.pendingOwner.put(new escrow.address(pending));
    this._roleEvent("escrow.owner_event", Protobuf.encode(new escrow.owner_event(o, pending), escrow.owner_event.encode), pending);
    return new escrow.empty_object();
  }

  /**
   * Step 2 of 2: the proposed wallet takes over, signing directly. The old owner's guardian, any announced upgrade
   * and any announced fee change are cleared (the new owner sets its own).
   * @external
   * @event escrow.owner_event escrow.owner_event
   */
  accept_owner(): escrow.empty_object {
    this._requireDirect();
    const old = this._requireInitialized();
    const p = this.pendingOwner.get()!.value;
    if (!p || p!.length == 0) fail("no owner change is proposed");
    const n = p!;
    this._signedBy(n, "proposed owner");
    this.owner.put(new escrow.address(n));
    this.pendingOwner.remove();
    System.event("escrow.owner_event", Protobuf.encode(new escrow.owner_event(n, new Uint8Array(0)), escrow.owner_event.encode), [this.contractId, old, n]);
    if (this.upgrade.get()!.announced_at != 0) {
      const e = this._endUpgrade();
      e.cancelled = true;
      System.event("escrow.upgrade_event", Protobuf.encode(e, escrow.upgrade_event.encode), [this.contractId, old, n]);
    }
    const g = this.guardian.get()!.value;
    if (g && g!.length > 0) {
      this.guardian.remove();
      System.event("escrow.guardian_event", Protobuf.encode(new escrow.address(new Uint8Array(0)), escrow.address.encode), [this.contractId, old, n]);
    }
    this._foldSettings();
    if (this.pendingSettings.get()!.effective_at != 0) {
      this.pendingSettings.remove();
      System.event("escrow.settings_event", Protobuf.encode(new escrow.settings_event(this.settings.get()!, 0, true), escrow.settings_event.encode), [this.contractId, old, n]);
    }
    return new escrow.empty_object();
  }

  /**
   * Owner only: name the guardian, a wallet that can pause (everything or one token) but never resume, change a
   * setting or move tokens. The empty address removes it. Never the owner or the escrow itself.
   * @external
   * @event escrow.guardian_event escrow.address
   */
  set_guardian(args: escrow.address): escrow.empty_object {
    const o = this._requireOwner();
    const v = args.value;
    const g = v && v!.length > 0 ? v! : new Uint8Array(0);
    if (g.length > 0) {
      if (!isAddress(g)) fail("the guardian must be a Koinos address");
      if (Arrays.equal(g, this.contractId)) fail("the escrow can't be its own guardian");
      if (Arrays.equal(g, o)) fail("the guardian must be a different wallet from the owner");
    }
    // AB-320: a guardian named less than 7 days before an announcement can't park for it (naming the same wallet again
    // changes nothing)
    const was = this.guardian.get()!.value;
    if (!(was && Arrays.equal(was!, g))) this.guardianSince.put(new escrow.uint64(this._now()));
    this.guardian.put(new escrow.address(g));
    this._roleEvent("escrow.guardian_event", Protobuf.encode(new escrow.address(g), escrow.address.encode), g);
    return new escrow.empty_object();
  }

  // ---------- pause ----------

  /**
   * Pause (owner or guardian) or resume (owner only) the whole escrow. A pause stops create and take; cancel and
   * cancel_to always work.
   * @external
   * @event escrow.pause_event escrow.pause_event
   */
  set_paused(args: escrow.pause_args): escrow.empty_object {
    const by = this._requirePauser(args.value);
    this.paused.put(new escrow.bool_value(args.value));
    this._roleEvent("escrow.pause_event", Protobuf.encode(new escrow.pause_event(new Uint8Array(0), args.value, by), escrow.pause_event.encode), by);
    return new escrow.empty_object();
  }

  /**
   * Pause (owner or guardian) or resume (owner only) one token: no new deal or take with it on either side. Resuming
   * ends the parking of its deals.
   * @external
   * @event escrow.pause_event escrow.pause_event
   */
  set_token_paused(args: escrow.token_pause_args): escrow.empty_object {
    const by = this._requirePauser(args.value);
    if (!isAddress(args.token) || Arrays.equal(args.token!, this.contractId)) fail("name a token");
    if (args.value) this.tokenPaused.put(args.token!, new escrow.bool_value(true));
    else {
      this.tokenPaused.remove(args.token!);
      this._unpark(args.token!, true); // AB-321: a token that works again: its open deals hold the upload up again
    }
    this._roleEvent("escrow.pause_event", Protobuf.encode(new escrow.pause_event(args.token, args.value, by), escrow.pause_event.encode), by);
    return new escrow.empty_object();
  }

  // ---------- fee settings ----------

  /**
   * Owner only: announce new fee settings. They take effect 24 hours from now (a new announcement replaces an
   * earlier one that has not taken effect yet, and restarts the 24 hours).
   * @external
   * @event escrow.settings_event escrow.settings_event
   */
  announce_settings(args: escrow.fee_settings): escrow.empty_object {
    this._requireOwner();
    const s = this._validSettings(args);
    this._foldSettings();
    const p = new escrow.pending_settings(s, this._now() + NOTICE_MS);
    this.pendingSettings.put(p);
    this._roleEvent("escrow.settings_event", Protobuf.encode(new escrow.settings_event(s, p.effective_at, false), escrow.settings_event.encode), null);
    return new escrow.empty_object();
  }

  /**
   * Owner only: cancel an announced fee change that has not taken effect yet.
   * @external
   * @event escrow.settings_event escrow.settings_event
   */
  cancel_settings(): escrow.empty_object {
    this._requireOwner();
    this._foldSettings();
    if (this.pendingSettings.get()!.effective_at == 0) fail("no fee change is waiting");
    this.pendingSettings.remove();
    this._roleEvent("escrow.settings_event", Protobuf.encode(new escrow.settings_event(this.settings.get()!, 0, true), escrow.settings_event.encode), null);
    return new escrow.empty_object();
  }

  // ---------- upgrade ----------

  /**
   * Owner only: announce a code upgrade (public, on chain): the new code's sha256 and the authorize flags it will be
   * uploaded with (all three must be on). The contract key can upload exactly that code with exactly those flags only
   * between 24 hours and 8 days after this, in a transaction the owner pays for AND signs; one upload uses the
   * announcement up. No new deal can be made while an announcement is open, and anyone may send an open deal back to
   * its own maker (AB-160). An open announcement must be cancelled before another; after one ends (cancelled, used
   * or run out), the next can come only 7 days later, or twice as long as it was open if that is more (AB-169, AB-175).
   * @external
   * @event escrow.upgrade_event escrow.upgrade_event
   */
  announce_upgrade(args: escrow.announce_upgrade_args): escrow.empty_object {
    this._requireOwner();
    const now = this._now();
    const h = args.code_sha256;
    if (!h || h!.length != 32) fail("name the new code's sha256 (32 bytes)");
    if (!args.authorizes_call_contract || !args.authorizes_transaction_application || !args.authorizes_upload_contract)
      fail("the new code must be uploaded with all three authorize flags on");
    const u = this.upgrade.get()!;
    if (this._upgradePending()) fail("an upgrade is already announced: cancel it first");
    if (now < this._nextAnnounce(u)) fail("too soon: a new upgrade can be announced only 7 days after the last one ended (or twice as long as it was open)");
    const st = new escrow.upgrade_state(now, h, true, true, true, 0);
    this.upgrade.put(st);
    this._roleEvent("escrow.upgrade_event", Protobuf.encode(this._upgradeInfo(st), escrow.upgrade_event.encode), null);
    return new escrow.empty_object();
  }

  /**
   * Owner only: cancel an announced upgrade (parked deals count again). A new one starts the full 24 hours again.
   * @external
   * @event escrow.upgrade_event escrow.upgrade_event
   */
  cancel_upgrade(): escrow.empty_object {
    this._requireOwner();
    if (!this._upgradePending()) fail("no upgrade is announced");
    const e = this._endUpgrade();
    e.cancelled = true;
    this._roleEvent("escrow.upgrade_event", Protobuf.encode(e, escrow.upgrade_event.encode), null);
    return new escrow.empty_object();
  }

  /**
   * AB-260: guardian only (named at least 7 days before the announcement, AB-320), from 24 hours to 4 days after
   * the announcement: park open deals (1 to 50 numbers) whose give token is paused here, because the token no longer pays out and the deals
   * can't be closed. A parked deal keeps its tokens, its record and its maker's right to cancel; it only stops holding
   * up this one announcement's upload, which then waits 3 days more after the last park. Deals closed or parked meanwhile are skipped.
   * @external
   * @event escrow.parked_event escrow.parked_event
   */
  park(args: escrow.park_args): escrow.empty_object {
    this._enter();
    this._requireDirect();
    if (!this._isGuardian()) fail("only the guardian can park a deal");
    const by = this.guardian.get()!.value!;
    const a = this._announcedNow();
    if (a == 0) fail("no upgrade is announced: deals can be parked only for an announced upgrade");
    if (this._now() < a + UPGRADE_DELAY_MS) fail("the 24-hour notice is not over yet: makers can still cancel, park later");
    if (this.guardianSince.get()!.value + GUARDIAN_AGE_MS > a) fail("the guardian must be named at least 7 days before the announcement to park for it");
    // new code waits 3 days after a park, and must then still have a day to go in
    if (this._now() > a + PARK_UNTIL_MS) fail("too late to park for this announcement: only within 4 days of it");
    if (args.deals.length == 0 || args.deals.length > MAX_PARK) fail("name 1 to 50 deals");
    const done = new escrow.parked_event([], by, a, this._now() + PARK_WAIT_MS);
    const impacted = roleImpacted(this.contractId, this._ownerOrNull(), by);
    for (let i = 0; i < args.deals.length; i++) {
      const d = this._get(args.deals[i].id);
      if (d.state != OPEN || this._isParked(d)) continue;
      if (!this._isPaused(d.give_token!)) fail("pause the deal's give token first: only a deal whose give token is paused can be parked");
      const t = this.parkedToken.get(d.give_token!)!;
      this.parked.put(idKey(d.id), new escrow.parked_deal(a, t.round));
      this.parkedToken.put(d.give_token!, new escrow.parked_token(a, (t.announced_at == a ? t.count : 0) + 1, t.round));
      done.deals.push(new escrow.deal_id_args(d.id));
      let seen = false;
      for (let j = 0; j < impacted.length; j++) if (Arrays.equal(impacted[j], d.maker!)) seen = true;
      if (!seen) impacted.push(d.maker!);
    }
    if (done.deals.length == 0) fail("none of these deals is open and not parked yet");
    this.parkedTotal.put(new escrow.parked_state(a, this._parkedCount() + u64(done.deals.length), this._now()));
    this._exit();
    System.event("escrow.parked_event", Protobuf.encode(done, escrow.parked_event.encode), impacted);
    return new escrow.empty_object();
  }

  // ---------- reads ----------

  /**
   * @external
   * @readonly
   */
  get_info(): escrow.info {
    const r = new escrow.info();
    r.template = TEMPLATE;
    r.deal_count = this.count.get()!.value;
    r.max_days = MAX_DAYS;
    const o = this._ownerOrNull();
    r.owner = o ? o : new Uint8Array(0);
    r.paused = this.paused.get()!.value;
    r.max_open_per_maker = MAX_OPEN_PER_MAKER;
    return r;
  }

  /**
   * @external
   * @readonly
   */
  get_owner(): escrow.address {
    return this.owner.get()!;
  }

  /**
   * @external
   * @readonly
   */
  get_pending_owner(): escrow.address {
    return this.pendingOwner.get()!;
  }

  /**
   * @external
   * @readonly
   */
  get_guardian(): escrow.address {
    return this.guardian.get()!;
  }

  /**
   * @external
   * @readonly
   */
  get_paused(): escrow.bool_value {
    return this.paused.get()!;
  }

  /**
   * @external
   * @readonly
   */
  get_token_paused(args: escrow.address): escrow.bool_value {
    if (!isAddress(args.value)) return new escrow.bool_value(false);
    return this.tokenPaused.get(args.value!)!;
  }

  /**
   * The fee settings in force now, and an announced change with the time it takes effect (0 = none).
   * @external
   * @readonly
   */
  get_settings(): escrow.settings_info {
    const r = new escrow.settings_info();
    r.current = this._settings();
    const p = this.pendingSettings.get()!;
    if (p.effective_at != 0 && this._now() < p.effective_at) {
      r.pending = p.settings;
      r.effective_at = p.effective_at;
    }
    return r;
  }

  /**
   * @external
   * @readonly
   */
  get_upgrade(): escrow.upgrade_event {
    return this._upgradeInfo(this.upgrade.get()!);
  }

  /**
   * How many deals this maker has open now (at most max_open_per_maker).
   * @external
   * @readonly
   */
  get_open_count(args: escrow.address): escrow.uint64 {
    if (!isAddress(args.value)) return new escrow.uint64(0);
    return this.openCount.get(args.value!)!;
  }

  /**
   * How many open deals an upload still has to wait for, all makers together: every open deal except those parked for
   * the upgrade announced now (get_parked_total). AB-172: new code can be uploaded only when this is 0.
   * @external
   * @readonly
   */
  get_open_total(): escrow.uint64 {
    return new escrow.uint64(this._openUnparked());
  }

  /**
   * How many open deals are parked for the upgrade announced now (AB-260). 0 when none is announced.
   * @external
   * @readonly
   */
  get_parked_total(): escrow.uint64 {
    return new escrow.uint64(this._parkedCount());
  }

  /**
   * Is this deal parked for the upgrade announced now (AB-260)?
   * @external
   * @readonly
   */
  get_parked(args: escrow.deal_id_args): escrow.bool_value {
    return new escrow.bool_value(this._isParked(this._get(args.id)));
  }

  /**
   * The fees a take of this deal by `taker` would pay now (pass them to take).
   * @external
   * @readonly
   */
  get_take_fees(args: escrow.take_fees_args): escrow.take_fees {
    return this._takeFees(this._get(args.id), args.taker && args.taker!.length > 0 ? args.taker : null);
  }

  /**
   * @external
   * @readonly
   */
  get_deal(args: escrow.deal_id_args): escrow.deal {
    return this._get(args.id);
  }

  /**
   * @external
   * @readonly
   */
  get_deals(args: escrow.list_args): escrow.deals {
    const out = new escrow.deals();
    const limit = args.limit == 0 || args.limit > MAX_LIST ? MAX_LIST : args.limit;
    const count = this.count.get()!.value;
    if (count == 0) return out;
    let id: u64 = args.start;
    if (id == 0) id = args.descending ? count : 1;
    if (args.descending && id > count) id = count;
    while (id >= 1 && id <= count && u32(out.deals.length) < limit) {
      out.deals.push(this.deals.get(idKey(id))!);
      if (args.descending) id -= 1; else id += 1;
    }
    return out;
  }

  /**
   * @external
   * @readonly
   */
  get_account_deals(args: escrow.account_list_args): escrow.deals {
    if (!isAddress(args.account)) fail("account must be a Koinos address");
    const account = args.account!;
    const out = new escrow.deals();
    const limit = args.limit == 0 || args.limit > MAX_LIST ? MAX_LIST : args.limit;
    // start itself is included, so begin one place beyond it (0 = from the first or the newest)
    let key: Uint8Array;
    if (args.start == 0) key = accountKey(account, args.descending ? 0xffffffffffffffff : 0);
    else if (args.descending) key = accountKey(account, args.start == 0xffffffffffffffff ? args.start : args.start + 1);
    else key = accountKey(account, args.start - 1);
    while (u32(out.deals.length) < limit) {
      const next = args.descending ? this.accounts.getPrev(key) : this.accounts.getNext(key);
      if (!next || next.key!.length != 33 || !Arrays.equal(next.key!.slice(0, 25), account)) break;
      out.deals.push(this.deals.get(idKey(keyId(next.key!, 25)))!);
      key = next.key!;
    }
    return out;
  }

  // ---------- deals ----------
  // Every change takes the lock FIRST, before any read and before any authority check: checking a smart wallet's
  // authority runs its authorize(), which could otherwise call back in while a stale copy of a deal is held.

  /**
   * The maker deposits give_amount of give_token for get_amount of get_token. Refused while the escrow or either
   * token is paused, or while an upgrade is announced.
   * @external
   * @event escrow.created_event escrow.deal
   */
  create(args: escrow.create_args): escrow.deal {
    this._enter();
    this._requireDirect();
    this._requireInitialized();
    if (!isAddress(args.maker)) fail("maker must be a Koinos address");
    const maker = args.maker!;
    const taker = args.taker && args.taker!.length > 0 ? args.taker! : new Uint8Array(0);
    if (taker.length > 0 && !isAddress(taker)) fail("taker must be a Koinos address, or empty for anyone");
    if (Arrays.equal(maker, this.contractId) || Arrays.equal(taker, this.contractId)) fail("the escrow itself can't be a side");
    if (Arrays.equal(maker, taker)) fail("the taker must be someone else");
    if (!isAddress(args.give_token) || !isAddress(args.get_token)) fail("tokens must be contract addresses");
    const give = args.give_token!, get = args.get_token!;
    if (Arrays.equal(give, get)) fail("the two tokens must be different");
    if (Arrays.equal(give, this.contractId) || Arrays.equal(get, this.contractId)) fail("the escrow is not a token");
    if (args.give_amount < MIN_GIVE || args.get_amount == 0) fail("amounts must be more than 0 (and at least 2 units given)");
    const note = args.note ? args.note! : "";
    if (!validNote(note)) fail("note: at most 100 plain characters");
    const now = this._now();
    if (args.deadline <= now) fail("the deadline must be in the future");
    if (args.deadline - now > u64(MAX_DAYS) * DAY_MS) fail("the deadline can be at most 366 days away");
    this._signedBy(maker, "maker");

    const d = new escrow.deal();
    d.maker = maker;
    d.taker = taker;
    d.give_token = give;
    d.give_amount = args.give_amount;
    d.get_token = get;
    d.get_amount = args.get_amount;
    d.deadline = args.deadline;
    d.note = note;
    this._requireOpenForTrade(d);
    if (this._upgradePending()) fail("an upgrade of the escrow is announced: no new deals until it is done or cancelled");

    const open = this.openCount.get(maker)!.value;
    if (open >= u64(MAX_OPEN_PER_MAKER)) fail("this wallet already has 20 open deals: close one first");
    this.openCount.put(maker, new escrow.uint64(open + 1));
    this.openTotal.put(new escrow.uint64(this.openTotal.get()!.value + 1));

    const id = this.count.get()!.value + 1;
    this.count.put(new escrow.uint64(id));
    d.id = id;
    d.state = OPEN;
    d.created_at = now;
    this.deals.put(idKey(id), d);
    this._index(maker, id); // a named taker is listed only once they take it (AB-111)

    this._pull(give, maker, d.give_amount);
    // AB-168: the deposit must be able to leave again. A part of it (at most PROBE units: on 1 unit a percentage tax
    // rounds to nothing, AB-323) goes back to the maker (it must leave this contract exactly and arrive exactly) and is
    // pulled in again: a token that charges the sender, or keeps its balances somewhere that can't pay out, is refused
    // here instead of locking the deposit for good.
    const probe = d.give_amount < PROBE ? d.give_amount : PROBE;
    this._push(give, maker, probe, true, "maker");
    this._pull(give, maker, probe);
    this._exit();
    this._dealEvent("escrow.created_event", d);
    return d;
  }

  /**
   * The taker pays get_amount to the maker plus fee_get to the fee wallet, and receives give_amount minus fee_give.
   * The call names the terms and fees the taker reviewed and is refused unless they match.
   * @external
   * @event escrow.taken_event escrow.deal
   */
  take(args: escrow.take_args): escrow.deal {
    this._enter();
    this._requireDirect();
    this._requireInitialized();
    const d = this._get(args.id);
    if (d.state != OPEN) fail("this deal is already closed");
    if (this._now() >= d.deadline) fail("this deal's deadline has passed");
    if (!isAddress(args.taker)) fail("taker must be a Koinos address");
    const taker = args.taker!;
    if (Arrays.equal(taker, d.maker!)) fail("the maker can't take their own deal: cancel it instead");
    if (Arrays.equal(taker, this.contractId)) fail("the escrow itself can't be a side");
    if (d.taker && d.taker!.length > 0 && !Arrays.equal(taker, d.taker!)) fail("this deal is only for one wallet, and it is not this one");
    // the terms the taker reviewed must be the deal's terms (AB-114)
    if (!(
      args.maker != null && Arrays.equal(args.maker!, d.maker!) &&
      args.give_token != null && Arrays.equal(args.give_token!, d.give_token!) && args.give_amount == d.give_amount &&
      args.get_token != null && Arrays.equal(args.get_token!, d.get_token!) && args.get_amount == d.get_amount
    )) fail("the deal's terms are not the ones you reviewed: nothing was taken");
    this._requireOpenForTrade(d);
    const fees = this._takeFees(d, taker);
    if (args.fee_give != fees.fee_give || args.fee_get != fees.fee_get) fail("the fees are not the ones you reviewed: nothing was taken");
    this._signedBy(taker, "taker");

    d.state = DONE;
    d.taken_by = taker;
    d.closed_at = this._now();
    d.fee_give = fees.fee_give;
    d.fee_get = fees.fee_get;
    d.fee_to = fees.fee_give > 0 || fees.fee_get > 0 ? fees.fee_to : new Uint8Array(0);
    this.deals.put(idKey(d.id), d);
    this._closed(d);
    this._index(taker, d.id);

    // the taker pays the maker directly (the maker must receive the full amount) and the fee wallet its fee; the
    // escrow's own balance of that token must not move. Then the escrow releases the maker's tokens: the taker gets
    // exactly give_amount - fee_give, the fee wallet the rest.
    const getToken = d.get_token!, giveToken = d.give_token!;
    const held = this._balance(getToken);
    const makerBefore = this._balanceOf(getToken, d.maker!);
    this._send(getToken, taker, d.maker!, d.get_amount);
    const makerAfter = this._balanceOf(getToken, d.maker!);
    if (!(makerAfter >= makerBefore && makerAfter - makerBefore == d.get_amount)) fail("the maker would not receive the full amount (a fee or tax on transfers?): this token can't be used here");
    if (fees.fee_get > 0) this._send(getToken, taker, fees.fee_to!, fees.fee_get);
    if (this._balance(getToken) != held) fail("the token moved the escrow's balance: it can't be used here");
    this._push(giveToken, taker, d.give_amount - fees.fee_give, true);
    if (fees.fee_give > 0) this._push(giveToken, fees.fee_to!, fees.fee_give, false);
    this._exit();
    this._dealEvent("escrow.taken_event", d);
    return d;
  }

  /**
   * Before the deadline only the maker can cancel; after it, or while an upgrade is announced (AB-160), anyone can.
   * The tokens always go back to the maker. Works while paused and while an upgrade is announced.
   * @external
   * @event escrow.cancelled_event escrow.deal
   */
  cancel(args: escrow.deal_id_args): escrow.deal {
    this._enter();
    this._requireDirect();
    const d = this._get(args.id);
    if (d.state != OPEN) fail("this deal is already closed");
    // AB-160: while an upgrade is announced anyone may send a deal back to its maker, so an offline maker's deposit
    // is never left in code that is about to change
    if (this._now() < d.deadline && !this._upgradePending()) this._signedBy(d.maker!, "maker (before the deadline only the maker can cancel)");

    d.state = CANCELLED;
    d.closed_at = this._now();
    d.cancelled_to = d.maker;
    this.deals.put(idKey(d.id), d);
    this._closed(d);
    this._push(d.give_token!, d.maker!, d.give_amount, false);
    this._exit();
    this._dealEvent("escrow.cancelled_event", d);
    return d;
  }

  /**
   * The maker only (before or after the deadline): cancel and send the tokens to `to`, another wallet of theirs
   * (AB-106). Works while paused and while an upgrade is announced.
   * @external
   * @event escrow.cancelled_event escrow.deal
   */
  cancel_to(args: escrow.cancel_to_args): escrow.deal {
    this._enter();
    this._requireDirect();
    const d = this._get(args.id);
    if (d.state != OPEN) fail("this deal is already closed");
    if (!isAddress(args.to) || Arrays.equal(args.to!, this.contractId)) fail("send it to a Koinos address");
    this._signedBy(d.maker!, "maker");

    d.state = CANCELLED;
    d.closed_at = this._now();
    d.cancelled_to = args.to;
    this.deals.put(idKey(d.id), d);
    this._closed(d);
    this._push(d.give_token!, args.to!, d.give_amount, false);
    this._exit();
    this._dealEvent("escrow.cancelled_event", d);
    return d;
  }

  // ---------- authority ----------

  /**
   * Uploaded with authorizes_call_contract, authorizes_transaction_application and authorizes_upload_contract on:
   *  - contract_call: only this contract's own code may move its tokens (not the contract key, not another contract);
   *  - contract_upload: the contract key's signature AND an owner announcement 24 hours to 8 days old, in a transaction
   *    the owner pays for and signs (AB-167), uploading exactly the announced code (sha256) with all three authorize
   *    flags on (AB-161); one upload uses the announcement up;
   *  - anything else (transaction_application): refused.
   * Anyone can also call this entry point directly. Only a transaction the owner pays AND the contract key signs, in the
   * window, gets true here, and doing that by hand only uses up the owner's own announcement (no deal is affected).
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_call) {
      const ok = args.call != null && args.call!.caller.length > 0 && Arrays.equal(args.call!.caller, this.contractId);
      return new authority.authorize_result(ok);
    }
    if (args.type == authority.authorization_type.contract_upload) {
      const st = this.upgrade.get()!;
      const a = st.announced_at;
      if (a == 0) return new authority.authorize_result(false);
      const u = this._upgradeInfo(st), now = this._now();
      if (now < u.allowed_from || now > u.allowed_until) return new authority.authorize_result(false);
      const o = this._ownerOrNull();
      if (!o) return new authority.authorize_result(false);
      const payer = System.getTransactionField("header.payer");
      if (!payer || !Arrays.equal(payer.bytes_value, o!)) return new authority.authorize_result(false);
      if (!this._signedByContractKey()) return new authority.authorize_result(false);
      // AB-167: the owner's own authority too (a plain wallet: its signature), not only "the owner pays"
      if (!System.checkAuthority(authority.authorization_type.contract_call, o!)) return new authority.authorize_result(false);
      // AB-161: the upload must be exactly the announced code, with all three authorize flags on
      // (read from the whole transaction: get_operation has no compute bandwidth entry on Koinos chain v1.0.2, so
      // it can't be used; the transaction must hold exactly ONE upload of this contract)
      const up = this._ownUpload();
      if (!up) return new authority.authorize_result(false);
      if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) return new authority.authorize_result(false);
      if (!st.code_sha256 || !Arrays.equal(sha256(up!.bytecode), st.code_sha256!)) return new authority.authorize_result(false);
      // AB-172: only once every deal is closed (anyone may return an open deal to its maker while an upgrade is
      // announced), so no maker sits under code they never saw. AB-260: a deal parked for this announcement (its token
      // no longer pays out) does not hold the upload up; the new code must keep honouring it.
      if (this._openUnparked() > 0) return new authority.authorize_result(false);
      // ...and 3 days after the last park: pause, park and upload can never come in one go, so a maker (or anyone, for
      // them) still has time to return a deal that was parked although its token works
      if (this._parkedCount() > 0 && now < this.parkedTotal.get()!.last_at + PARK_WAIT_MS) return new authority.authorize_result(false);
      // AB-173: the event says the upgrade was APPLIED and names the code that went in
      const e = this._endUpgrade();
      e.applied = true;
      this._roleEvent("escrow.upgrade_event", Protobuf.encode(e, escrow.upgrade_event.encode), null);
      return new authority.authorize_result(true);
    }
    return new authority.authorize_result(false);
  }
}
