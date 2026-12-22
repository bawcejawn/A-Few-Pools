// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// Koin-chart Pool {{ version }}
//
// Constant-product (x*y=k) pools on Koinos.
// - Only the owner can create pools. Each pool has a trading fee (max 3%).
// - The owner keeps owner_share_bps of every fee (10% of the fee at creation); the rest stays in the pool for
//   liquidity providers.
// - Anyone can trade, add liquidity and remove their own liquidity. No function lets anyone take other people's deposits.
//   NOTE: this version has no authorize override, so the key of this contract's own address (the contract key) can
//   still replace the code and sign token transfers out of the contract directly. The next version closes that.
// - Users approve this contract on the token first (exact amount), like on KoinDX.
// v2 (audit fixes):
// - authorize(): the contract key can no longer move the pool's tokens. A transfer out of the pool is only accepted
//   when this contract's own code makes it (swaps, withdrawals, fee claims). (AB-005)
// - Code upgrades need TWO keys: an owner announcement (announce_upgrade, public: pool.upgrade_event) AND the
//   contract key's signature on the upload. The 24-hour (48 before v5) delay is built in but OFF at first: while it is off, the
//   upload may follow the announcement at once, within 24 hours. The owner can switch the delay on once
//   (enable_upgrade_delay) and it can never be switched off again; then the upload must wait 24 hours after the
//   announcement and happen within the 7 days after that. (AB-005)
// - The owner can change each pool's fee (1 to 300 bps = up to 3%) and the owner's cut of it (0 to 2000 bps of the
//   fee = up to 20%), up or down, at any time, whether the delay is on or off. Both caps are fixed in this code; only
//   a code upgrade could change them. Every change emits pool.pool_fees_event. Traders are protected by min_out.
// - swap_exact_out: buy EXACTLY amount_out, paying at most max_in (quote with get_quote_in).
// - Price oracle: every pool keeps running time-weighted price totals (get_oracle), updated before each swap,
//   deposit or withdrawal, so anyone can read an average price over a period that one trade cannot fake.
//   Written from scratch from the public idea of cumulative prices; no third-party code.
// - The owner can pause swaps and deposits, never withdrawals. (AB-015)
// - Every token argument is checked (25 bytes) before the reentrancy lock is taken; swaps move the pool's own
//   token ids. (AB-008, AB-014)
// v3 (round-2 audit fixes):
// - Owner actions must be called directly by the owner's transaction, not from inside another contract. (AB-021)
// - set_fee_settings checks both addresses and emits pool.fee_settings_event. (AB-033)
// - Emergency single-sided exit: if one token of a pool can't be moved (for example its admin froze it),
//   the provider can withdraw with exit_liquidity: the other token is paid and the frozen one stays claimable for
//   them (claim_balance). (AB-031)
// - Owner handover in two steps: the owner proposes a wallet (propose_owner), and only that wallet can accept
//   (accept_owner). The old owner then has no owner rights: its fee collector is switched off and any announced
//   upgrade is cancelled.
// v4:
// - transfer_shares: a liquidity provider can move pool shares to another wallet without taking the liquidity out
//   first. Only the shares' owner can sign it; the tokens in the pool do not move, so reserves and share value stay
//   the same. Works while paused (like withdrawals). The 1,000 shares locked at the first deposit belong to nobody,
//   so nobody can move them.
// - Upgrades (audit round 3, AB-043): the upload must be paid by the owner wallet (its signature covers the exact
//   code and permission flags) and signed by the contract key; one announcement allows ONE upload, then the window
//   closes by itself.
// - get_version: returns 4, so the website and tools can tell which code runs without reading the code fingerprint.
// - This contract's own address is refused wherever a call names who receives something (swap receiver, shares_to,
//   claim_owner_fees `to`, claim_balance `to`, fee_to/collector, transfer_shares `to`): anything sent there would
//   be stuck in the pool for good, because no function can pay out more than the books say.
// v5 (audit 2026-12-09, in-place upload over v4, storage kept):
// - AB-064: swap refuses an amount_in that can't fit beside the pool's reserve BEFORE the lock, and the quote adds
//   with a checked sum, so a crafted amount can't wrap to 0 and trap.
// - AB-067: every upgrade event (announce, cancel, the upload that closes the window, delay on, owner change) names
//   [this contract, the owner] as impacted, so both accounts' histories show it to the upgrade alert.
// - AB-065: transfer_shares and claim_balance must be called directly (or by the account's own smart wallet), never
//   from another contract inside a transaction the account signed. One exception: the Share lock the owner names
//   (set_share_lock, new storage space 11) may move shares to itself.
// - AB-094 + AB-219: the busy flag names the transaction that holds it, so only a call back in during the same
//   transaction is refused; a flag some earlier transaction could have left never blocks.
// - AB-050: claim_owner_fees takes an optional hold_token (one of the pair, for example a frozen token): its fees stay
//   owed for a later claim and the other token's fees are paid, so one frozen token never blocks the owner's fees.
// - v5 security switches (Carl 2026-12-15), every one OFF until the owner turns it on:
//   * set_token_paused: pause swaps and deposits in every pool holding one token (never withdrawals).
//   * set_guardian: a pause-only wallet. It may pause (everything or one token) but never resume, move tokens or
//     change a setting. Pausing stays the owner's too; resuming is the owner's only. An owner handover removes it.
//   * set_limits: an outflow limit (a swap may not leave either side of a pool more than X% below where it stood at
//     the start of the window) and a price-move limit (not more than Y% from the window-start price). Each 0 (off) or
//     5% to 90%; window 5 min to 24 h (default 1 h). Liquidity added or removed never counts. New spaces 12 to 15.
//   * claim_owner_fees: the owner's own claim goes only to the owner or fee_to. A new fee_to or collector waits
//     24 hours (set_fee_settings announces it, accept_fee_settings switches it on), whether the upgrade delay is on or
//     off, so a wrong or hostile fee wallet shows on chain a day before any fee can go there. Switching it off is
//     instant. (AB-211) This does not protect against a stolen owner key: that key can always claim to the owner wallet
//     itself and send the tokens on from there.
//   * every Share lock ever named, waiting, switched off or replaced stays on a list that is never cleared: the pool
//     refuses to send it shares, tokens or fees, because it could never give them back. (AB-213)
//     Only a Share lock contract made for this pool can be named, so no wallet can end up on that list.
//   * every transfer in or out must move exactly the booked amount (balance before and after), else the call is
//     refused, so the pool never owes more than it holds.
//   * pausing what is already paused (or resuming what runs) changes nothing and emits no event. (AB-101)
//   * the one-way upgrade delay is 24 hours (was 48), window 7 days after it.
// - get_version: returns 5.

import { udiv } from "./udiv";
import { System, Storage, Protobuf, authority, u128, Arrays, StringBytes, Crypto, value, protocol } from "@koinos/sdk-as";
import { pool } from "./proto/pool";

const OWNER_SPACE_ID = 0;
const POOLS_SPACE_ID = 1;
const SHARES_SPACE_ID = 2;
const LOCK_SPACE_ID = 3;
const FEES_SPACE_ID = 4;
const PAUSE_SPACE_ID = 5;   // v2
const UPGRADE_SPACE_ID = 6; // v2
const DELAY_ON_SPACE_ID = 7; // v2: one-way switch for the upgrade delay
const ORACLE_SPACE_ID = 8;   // v2: price oracle totals per pool
const CLAIMABLE_SPACE_ID = 9; // v3: per token + account amounts a withdrawal could not pay out (AB-031)
const PENDING_OWNER_SPACE_ID = 10; // v3: the proposed next owner (two-step handover)
const SHARE_LOCK_SPACE_ID = 11; // v5: the Share lock contract the owner named (AB-065); a new space, the others unchanged
const LIMITS_SPACE_ID = 12;      // v5 switches: outflow and price-move limits (all 0 = off)
const LIMIT_STATE_SPACE_ID = 13; // v5 switches: per pool, the reserves and total shares at the start of the limit window
const TOKEN_PAUSE_SPACE_ID = 14; // v5 switches: tokens paused one by one
const GUARDIAN_SPACE_ID = 15;    // v5 switches: the pause-only guardian (empty = none)
const PENDING_SHARE_LOCK_SPACE_ID = 16; // v5 (AB-115): a Share lock named while the delay is on, waiting 24 hours
const PENDING_FEES_SPACE_ID = 18; // v5 (AB-211): fee settings waiting 24 hours
const SHARE_LOCKS_SPACE_ID = 19;  // v5 (AB-213): every Share lock ever named or waiting (never cleared)
const LOCK_MOVES_SPACE_ID = 17;  // v5 (AB-115): per transaction + account + pair + amount, the Share lock moves already made

const UPGRADE_DELAY_MS: u64 = 24 * 3600 * 1000;      // delay ON: an announced upgrade can't happen sooner than this (Carl 2026-12-15: 24 h)
const UPGRADE_WINDOW_MS: u64 = 7 * 24 * 3600 * 1000; // ...and must happen within this window after the delay
const NO_DELAY_WINDOW_MS: u64 = 24 * 3600 * 1000;    // delay OFF: the upload must happen within 24 hours of the announcement

const MAX_FEE_BPS: u32 = 300; // 3%
const VERSION: u64 = 5;
const OWNER_SHARE_BPS: u32 = 1000; // 10% of the fee: the owner's cut when a pool is created
const MAX_OWNER_SHARE_BPS: u32 = 2000; // v2: the owner's cut can be changed, but never above 20% of the fee
const BPS: u64 = 10000;
// v5 switches: the owner may set each limit to 0 (off) or to a value inside these bounds, so a typo can never freeze
// trading (too small) or make a limit meaningless (too big)
const MIN_LIMIT_BPS: u32 = 500;   // 5%
const MAX_LIMIT_BPS: u32 = 9000;  // 90%
const DEFAULT_WINDOW_S: u64 = 3600;
const MIN_WINDOW_S: u64 = 300;
const MAX_WINDOW_S: u64 = 86400;
const MINIMUM_SHARES: u64 = 1000; // locked forever on the first deposit (prevents share-price manipulation)
const TRANSFER_ENTRY: u32 = 0x27f576ca;
const BALANCE_OF_ENTRY: u32 = 0x5c721497;
const SHARE_LOCK_SETTINGS_ENTRY: u32 = 0xf2dddcff; // the Share lock's get_settings(): the pool it was made for
const SHARE_LOCK_LOCK_ENTRY: u32 = 0x0c030586; // the Share lock's lock() (sharelock.lock_arguments)
const BIG_BUFFER: u32 = 512 * 1024;          // reading a transaction that carries an upload (the whole new wasm, ~140 KB)

// the whole transaction, read with a system buffer big enough for an upload's wasm (set once: each set allocates a
// new buffer)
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

function fail(msg: string): void {
  System.revert(msg);
}

function lt(a: Uint8Array, b: Uint8Array): bool {
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) {
    if (a[i] != b[i]) return a[i] < b[i];
  }
  return a.length < b.length;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function addChecked(a: u64, b: u64): u64 {
  const r = a + b;
  if (r < a) fail("overflow");
  return r;
}

export function mulDiv(a: u64, b: u64, c: u64): u64 { // exported for its boundary spec (AB-147)
  const r = udiv(u128.mul(u128.fromU64(a), u128.fromU64(b)), u128.fromU64(c));
  if (r > u128.fromU64(u64.MAX_VALUE)) fail("overflow");
  return r.toU64();
}

// a*b/c rounded up
function mulDivUp(a: u64, b: u64, c: u64): u64 {
  const n = u128.mul(u128.fromU64(a), u128.fromU64(b));
  const r = udiv(u128.add(n, u128.fromU64(c - 1)), u128.fromU64(c));
  if (r > u128.fromU64(u64.MAX_VALUE)) fail("overflow");
  return r.toU64();
}

function sqrt128(x: u128): u64 {
  if (x.isZero()) return 0;
  // integer Newton iteration
  let z = x;
  let y = u128.add(udiv(x, u128.fromU64(2)), u128.One);
  while (y < z) {
    z = y;
    y = udiv(u128.add(udiv(x, y), y), u128.fromU64(2));
  }
  return z.toU64();
}

// AB-067: every upgrade event names the pool and its owner, so both accounts' histories show it.
// A plain function, not a class method: the precompiler can't read a method that returns an array.
function upgradeImpacted(contractId: Uint8Array, owner: Uint8Array | null): Uint8Array[] {
  const list: Uint8Array[] = [contractId];
  if (owner && owner.length > 0) list.push(owner);
  return list;
}

export class Pool {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  owner: Storage.Obj<pool.address> = new Storage.Obj(
    this.contractId,
    OWNER_SPACE_ID,
    pool.address.decode,
    pool.address.encode,
    () => new pool.address()
  );

  pendingOwner: Storage.Obj<pool.address> = new Storage.Obj(
    this.contractId,
    PENDING_OWNER_SPACE_ID,
    pool.address.decode,
    pool.address.encode,
    () => new pool.address()
  );

  shareLock: Storage.Obj<pool.address> = new Storage.Obj(
    this.contractId,
    SHARE_LOCK_SPACE_ID,
    pool.address.decode,
    pool.address.encode,
    () => new pool.address()
  );

  pools: Storage.Map<Uint8Array, pool.pool_object> = new Storage.Map(
    this.contractId,
    POOLS_SPACE_ID,
    pool.pool_object.decode,
    pool.pool_object.encode,
    () => new pool.pool_object()
  );

  shares: Storage.Map<Uint8Array, pool.uint64> = new Storage.Map(
    this.contractId,
    SHARES_SPACE_ID,
    pool.uint64.decode,
    pool.uint64.encode,
    () => new pool.uint64(0)
  );

  lock: Storage.Obj<pool.uint64> = new Storage.Obj(
    this.contractId,
    LOCK_SPACE_ID,
    pool.uint64.decode,
    pool.uint64.encode,
    () => new pool.uint64(0)
  );

  feeSettings: Storage.Obj<pool.fee_settings> = new Storage.Obj(
    this.contractId,
    FEES_SPACE_ID,
    pool.fee_settings.decode,
    pool.fee_settings.encode,
    () => new pool.fee_settings()
  );

  pendingFees: Storage.Obj<pool.fee_settings_state> = new Storage.Obj(
    this.contractId,
    PENDING_FEES_SPACE_ID,
    pool.fee_settings_state.decode,
    pool.fee_settings_state.encode,
    () => new pool.fee_settings_state(new Uint8Array(0), new Uint8Array(0), 0, 0)
  );

  shareLocks: Storage.Map<Uint8Array, pool.bool_value> = new Storage.Map(
    this.contractId,
    SHARE_LOCKS_SPACE_ID,
    pool.bool_value.decode,
    pool.bool_value.encode,
    () => new pool.bool_value(false)
  );

  pausedFlag: Storage.Obj<pool.bool_value> = new Storage.Obj(
    this.contractId,
    PAUSE_SPACE_ID,
    pool.bool_value.decode,
    pool.bool_value.encode,
    () => new pool.bool_value(false)
  );

  upgrade: Storage.Obj<pool.upgrade_state> = new Storage.Obj(
    this.contractId,
    UPGRADE_SPACE_ID,
    pool.upgrade_state.decode,
    pool.upgrade_state.encode,
    () => new pool.upgrade_state(0)
  );

  delayOn: Storage.Obj<pool.bool_value> = new Storage.Obj(
    this.contractId,
    DELAY_ON_SPACE_ID,
    pool.bool_value.decode,
    pool.bool_value.encode,
    () => new pool.bool_value(false)
  );

  oracle: Storage.Map<Uint8Array, pool.oracle_object> = new Storage.Map(
    this.contractId,
    ORACLE_SPACE_ID,
    pool.oracle_object.decode,
    pool.oracle_object.encode,
    () => new pool.oracle_object()
  );

  claimable: Storage.Map<Uint8Array, pool.uint64> = new Storage.Map(
    this.contractId,
    CLAIMABLE_SPACE_ID,
    pool.uint64.decode,
    pool.uint64.encode,
    () => new pool.uint64(0)
  );

  limits: Storage.Obj<pool.limits> = new Storage.Obj(
    this.contractId,
    LIMITS_SPACE_ID,
    pool.limits.decode,
    pool.limits.encode,
    () => new pool.limits(0, 0, 0, 0)
  );

  limitState: Storage.Map<Uint8Array, pool.limit_state> = new Storage.Map(
    this.contractId,
    LIMIT_STATE_SPACE_ID,
    pool.limit_state.decode,
    pool.limit_state.encode,
    () => new pool.limit_state(0, 0, 0, 0)
  );

  tokenPaused: Storage.Map<Uint8Array, pool.bool_value> = new Storage.Map(
    this.contractId,
    TOKEN_PAUSE_SPACE_ID,
    pool.bool_value.decode,
    pool.bool_value.encode,
    () => new pool.bool_value(false)
  );

  guardian: Storage.Obj<pool.address> = new Storage.Obj(
    this.contractId,
    GUARDIAN_SPACE_ID,
    pool.address.decode,
    pool.address.encode,
    () => new pool.address(new Uint8Array(0))
  );

  lockMoves: Storage.Map<Uint8Array, pool.uint64> = new Storage.Map(
    this.contractId,
    LOCK_MOVES_SPACE_ID,
    pool.uint64.decode,
    pool.uint64.encode,
    () => new pool.uint64(0)
  );

  pendingShareLock: Storage.Obj<pool.share_lock_state> = new Storage.Obj(
    this.contractId,
    PENDING_SHARE_LOCK_SPACE_ID,
    pool.share_lock_state.decode,
    pool.share_lock_state.encode,
    () => new pool.share_lock_state(new Uint8Array(0), 0, 0)
  );

  // ---------- helpers ----------

  // a token id must be a 25-byte Koinos address (checked before anything is stored or locked)
  _token(t: Uint8Array | null): Uint8Array {
    if (!t || t.length != 25) fail("invalid token");
    return t!;
  }

  _address(a: Uint8Array | null, what: string): Uint8Array {
    if (!a || a.length != 25) fail("invalid " + what);
    return a!;
  }

  // v4: an address that receives something (tokens, shares, fees). Never this contract itself: whatever it "received"
  // would sit in the pool outside the books, and no function could ever pay it out.
  _recipient(a: Uint8Array | null, what: string): Uint8Array {
    const r = this._address(a, what);
    if (Arrays.equal(r, this.contractId)) fail(what + " can not be the pool contract itself");
    return r;
  }

  // AB-213: anything sent to a Share lock outside its own lock() is lost (it has no record of it), and that stays true
  // after the owner names another one. So every address ever named, or waiting, is refused as somebody's destination.
  _notShareLock(a: Uint8Array, what: string): void {
    if (this.shareLocks.get(a)!.value) fail(what + " can not be a Share lock (now or earlier): it could never give this back");
  }

  // Only a Share lock contract that was set up for this very pool can be named. An address on the list above is refused as
  // a destination for good, so without this a slip or a stolen owner key could put a provider's own wallet there, and a
  // Share lock the pool was never told about could then not give that provider's shares back. A wallet has no code to
  // answer with.
  _servesThisPool(a: Uint8Array): void {
    const res = System.call(a, SHARE_LOCK_SETTINGS_ENTRY, new Uint8Array(0));
    const made = res.code == 0 && res.res.object ? Protobuf.decode<pool.share_lock_settings>(res.res.object!, pool.share_lock_settings.decode).pool : null;
    if (!made || !Arrays.equal(made!, this.contractId)) fail("only a Share lock contract made for this pool can be named");
  }

  _notPaused(): void {
    if (this.pausedFlag.get()!.value) fail("paused: swaps and deposits are stopped (withdrawals still work)");
  }

  // v5 switches: the whole platform, then each of the two tokens
  _notPausedPair(ta: Uint8Array, tb: Uint8Array): void {
    this._notPaused();
    if (this.tokenPaused.get(ta)!.value || this.tokenPaused.get(tb)!.value) fail("paused: this token is paused (withdrawals still work)");
  }

  _limitsOn(l: pool.limits): bool {
    return l.outflow_bps > 0 || l.price_bps > 0;
  }

  // v5 switches: check the outflow and price-move limits for a swap that leaves pool p at (newA, newB).
  // Off (both 0) = nothing read or written, so trading costs the same as before.
  _checkLimits(key: Uint8Array, p: pool.pool_object, newA: u64, newB: u64): void {
    const l = this.limits.get()!;
    if (!this._limitsOn(l)) return;
    const now = this._now() / 1000;
    const w = l.window_s > 0 ? l.window_s : DEFAULT_WINDOW_S;
    let st = this.limitState.get(key)!;
    // a new window starts from where the pool stands before this swap
    // (a window that began before the owner last saved the limits is stale too: review finding 3)
    const fresh = st.ref_a == 0 || st.ref_b == 0 || st.ref_shares == 0 || now < st.start_s || now - st.start_s >= w || st.start_s < l.set_at_s;
    if (fresh) st = new pool.limit_state(now, p.reserve_a, p.reserve_b, p.total_shares);
    if (l.outflow_bps > 0) {
      const keep = (BPS - (l.outflow_bps as u64));
      // newX * BPS < startX * keep  <=>  more than outflow_bps of startX has left since the window start
      if (u128.lt(u128.mul(u128.fromU64(newA), u128.fromU64(BPS)), u128.mul(this._start(st.ref_a, p, st), u128.fromU64(keep))) ||
          u128.lt(u128.mul(u128.fromU64(newB), u128.fromU64(BPS)), u128.mul(this._start(st.ref_b, p, st), u128.fromU64(keep))))
        fail("limit: this swap would take more out of the pool than the owner's outflow limit allows right now");
    }
    if (l.price_bps > 0) {
      // price as B per A: newB/newA against refB/refA, compared by cross products (shares coming or going scale both
      // sides of the start alike, so they cancel out here). u128 math wraps silently, so both
      // products are shifted right together until each is below 2^113 (then * up to 19000 < 2^15 fits); the
      // comparison keeps 113 bits of precision (review finding 1)
      let now128 = u128.mul(u128.fromU64(newB), u128.fromU64(st.ref_a));
      let ref128 = u128.mul(u128.fromU64(st.ref_b), u128.fromU64(newA));
      while (now128.hi >= (1 << 49) || ref128.hi >= (1 << 49)) { now128 = u128.shr_u(now128, 1); ref128 = u128.shr_u(ref128, 1); }
      const hi = u128.mul(ref128, u128.fromU64(BPS + (l.price_bps as u64)));
      const lo = u128.mul(ref128, u128.fromU64(BPS - (l.price_bps as u64)));
      const x = u128.mul(now128, u128.fromU64(BPS));
      if (u128.gt(x, hi) || u128.lt(x, lo)) fail("limit: this swap would move the price more than the owner's price limit allows right now");
    }
    if (fresh) this.limitState.put(key, st);
  }

  // v5 switches: one side of the window start, for the pool's size now. Liquidity added or removed scales it by the
  // change in total shares, so a provider leaving never counts as outflow and a deposit never opens extra room. Worked
  // out new for every check from the stored start, which nothing rewrites until the next window: a saved rounded value
  // would drift with every tiny withdrawal. Rounded up, never in the swap's favour. Kept as u128: it can pass 64 bits.
  // Both products with it fit: shares coming or going never lower a side's units per share, and every swap leaves at
  // least a tenth of the start (MAX_LIMIT_BPS), so the start stays below about 10 x 2^64.
  _start(ref: u64, p: pool.pool_object, st: pool.limit_state): u128 {
    const n = u128.mul(u128.fromU64(ref), u128.fromU64(p.total_shares));
    return udiv(u128.add(n, u128.fromU64(st.ref_shares - 1)), u128.fromU64(st.ref_shares));
  }

  // v5 switches: the guardian, if one is named and has signed this transaction (called directly)
  _isGuardian(): bool {
    const g = this.guardian.get()!.value;
    if (!g || g!.length == 0) return false;
    return System.checkAuthority(authority.authorization_type.contract_call, g!);
  }

  // pausing: the owner or the guardian; resuming: the owner only
  _requirePauser(value: bool): Uint8Array {
    this._requireDirect();
    const o = this.owner.get()!;
    if (!o.value || o.value!.length == 0) fail("not initialized");
    // AB-125 (as the escrow's AB-169): for a pause the guardian is checked FIRST, so an owner smart wallet whose own
    // authorize fails can't block a guardian pause
    if (value && this._isGuardian()) return this.guardian.get()!.value!;
    if (System.checkAuthority(authority.authorization_type.contract_call, o.value!)) return o.value!;
    fail(value ? "only the owner or the guardian can pause" : "only the owner can resume");
    return new Uint8Array(0);
  }

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  // the upgrade gate's timing: [delay, window] in ms, depending on the one-way switch
  _delayMs(): u64 {
    return this.delayOn.get()!.value ? UPGRADE_DELAY_MS : 0;
  }

  _windowMs(): u64 {
    return this.delayOn.get()!.value ? UPGRADE_WINDOW_MS : NO_DELAY_WINDOW_MS;
  }

  _upgradeInfo(a: u64): pool.upgrade_event {
    if (a == 0) return new pool.upgrade_event(0, 0, 0, false, new Uint8Array(0));
    const d = this._delayMs();
    const h = this.upgrade.get()!.code_sha256;
    return new pool.upgrade_event(a, a + d, a + d + this._windowMs(), false, h ? h : new Uint8Array(0));
  }

  // AB-123 (as the escrow's AB-161): the one upload of this pool's own code in the current transaction, or null (none,
  // or more than one). Reads the whole transaction: get_operation has no compute bandwidth entry on Koinos chain
  // v1.0.2, and the upload carries the new wasm, so the system buffer is made big first.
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

  // AB-115: when the named Share lock moves `shares` of the pair ta/tb from `from` to itself, the transaction must
  // hold a top-level call of that Share lock's lock() signed for exactly that: from, this pair (either order), shares.
  // Returns how many such calls the transaction holds; each allows ONE move (counted in lockMoves), so a Share lock can
  // never move more than the account asked it to lock in this very transaction.
  _lockCallsInTx(sl: Uint8Array, from: Uint8Array, ta: Uint8Array, tb: Uint8Array, shares: u64): u64 {
    let n: u64 = 0;
    const ops = bigTransaction().operations;
    for (let i = 0; i < ops.length; i++) {
      const c = ops[i].call_contract;
      if (!c || !Arrays.equal(c.contract_id, sl) || c.entry_point != SHARE_LOCK_LOCK_ENTRY) continue;
      const a = Protobuf.decode<pool.share_lock_lock_arguments>(c.args, pool.share_lock_lock_arguments.decode);
      if (!a.from || !Arrays.equal(a.from!, from) || a.shares != shares || !a.token_a || !a.token_b) continue;
      if ((Arrays.equal(a.token_a!, ta) && Arrays.equal(a.token_b!, tb)) || (Arrays.equal(a.token_a!, tb) && Arrays.equal(a.token_b!, ta))) n++;
    }
    return n;
  }

  // true if the transaction carries a signature by this contract's own key.
  // Reads only the id and the signatures: an upload's full transaction carries the whole new wasm (~80 KB), which is
  // bigger than the system-call return buffer, so System.getTransaction() fails there ("return buffer is not large
  // enough") and would make every upload impossible. Found by the local-chain re-upload test.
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

  // AB-094 + AB-219: the busy flag names the transaction this call runs in: the first 8 bytes of its id (a sha256; never
  // 0). A nested call in the same transaction finds its own value and is refused. A flag another transaction could have
  // left behind (no known path does; v4's flag was 1) is simply taken over, so a left-over flag can never brick the pool,
  // not even for the rest of its block. The stored type stays a number, as in v2 to v4. The chain gives every
  // transaction's calls an id (an empty one, never seen, would fall back to the block time).
  _lockToken(): u64 {
    const f = System.getTransactionField("id");
    let t: u64 = 0;
    if (f != null) {
      const id = f!.bytes_value;
      for (let i = id.length == 34 ? 2 : 0, n = 0; i < id.length && n < 8; i++, n++) t = (t << 8) | <u64>id[i];
    }
    if (t == 0) t = System.getHeadInfo().head_block_time;
    return t == 0 ? 1 : t;
  }

  _enter(): void {
    const me = this._lockToken();
    if (this.lock.get()!.value == me) fail("reentrancy");
    this.lock.put(new pool.uint64(me));
  }

  _exit(): void {
    this.lock.put(new pool.uint64(0));
  }

  _requireAuthority(account: Uint8Array): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not authorized by " + "account");
  }

  // AB-021: owner actions must be called DIRECTLY by the owner's transaction, never from inside another contract
  // (a token or contract running in a transaction the owner signed would otherwise act as the owner). The website
  // and the bot always call them as top-level operations.
  _requireDirect(): void {
    const c = System.getCaller();
    if (c.caller.length > 0) fail("owner actions must be called directly, not from another contract");
  }

  // AB-065 + AB-095: every user action that spends a position or tokens (swap, swap_exact_out, add_liquidity,
  // remove_liquidity, exit_liquidity, transfer_shares, claim_balance) must come from the signed transaction itself, or from the account's own smart
  // wallet; never from another contract running inside a transaction the account signed (a token hook or a router
  // leg would otherwise move the account's shares or claimable balance to itself)
  // One exception, for transfer_shares only: the Share lock contract the owner named (set_share_lock) may move shares
  // to ITSELF; it only does so from its own lock(), which must itself be called directly by the account (its AB-065).
  _requireDirectFor(account: Uint8Array, to: Uint8Array | null = null): void {
    const caller = System.getCaller().caller;
    if (caller.length == 0 || Arrays.equal(caller, account)) return;
    if (to) {
      const sl = this.shareLock.get()!.value;
      if (sl && sl!.length > 0 && Arrays.equal(caller, sl!) && Arrays.equal(to!, sl!)) return;
    }
    fail("call this directly from your wallet, not through another contract");
  }

  _requireOwner(): void {
    this._requireDirect();
    const o = this.owner.get()!;
    if (!o.value || o.value!.length == 0) fail("not initialized");
    this._requireAuthority(o.value!);
  }

  // key for a pair, independent of argument order
  _key(t0: Uint8Array, t1: Uint8Array): Uint8Array {
    if (t0.length != 25 || t1.length != 25) fail("invalid token");
    if (Arrays.equal(t0, t1)) fail("identical tokens");
    return lt(t0, t1) ? concat(t0, t1) : concat(t1, t0);
  }

  _getPool(t0: Uint8Array, t1: Uint8Array): pool.pool_object {
    const p = this.pools.get(this._key(t0, t1))!;
    if (!p.exists) fail("pool does not exist");
    return p;
  }

  _transfer(token: Uint8Array, from: Uint8Array, to: Uint8Array, value: u64): void {
    if (value == 0) return;
    const args = Protobuf.encode(new pool.token_transfer_arguments(from, to, value), pool.token_transfer_arguments.encode);
    const res = System.call(token, TRANSFER_ENTRY, args);
    if (res.code != 0) {
      const msg = res.res.error && res.res.error!.message ? res.res.error!.message : "unknown error";
      fail("token transfer failed: " + msg);
    }
  }

  _balanceOf(token: Uint8Array): u64 {
    const res = System.call(token, BALANCE_OF_ENTRY, Protobuf.encode(new pool.address(this.contractId), pool.address.encode));
    if (res.code != 0 || !res.res.object) fail("could not read the token balance");
    return Protobuf.decode<pool.uint64>(res.res.object!, pool.uint64.decode).value;
  }

  // Take `value` of `token` from `from` into the pool. The books credit exactly `value`, so exactly that must arrive: a
  // token that keeps a part of every transfer (or says yes and moves nothing) would leave the pool owing more than it
  // holds.
  _pull(token: Uint8Array, from: Uint8Array, value: u64): void {
    if (value == 0) return;
    const before = this._balanceOf(token);
    this._transfer(token, from, this.contractId, value);
    const after = this._balanceOf(token);
    if (after < before || after - before != value) fail("this token did not deliver the full amount, so the pool can not take it");
  }

  // Pay `value` of `token` from the pool to `to`. The books write off exactly `value`, so exactly that must leave: every
  // payout goes through here. A provider whose pair has one token that fails this still leaves with exit_liquidity:
  // the token held back is not called at all, not even for its balance. (Both tokens failing it leaves nothing to pay with.)
  _pay(token: Uint8Array, to: Uint8Array, value: u64): void {
    if (value == 0) return;
    const before = this._balanceOf(token);
    this._transfer(token, this.contractId, to, value);
    const after = this._balanceOf(token);
    if (after > before || before - after != value) fail("this token did not move exactly the amount to pay, so the pool can not send it");
  }

  // keep `amount` of `token` for `account` to collect later with claim_balance
  _credit(token: Uint8Array, account: Uint8Array, amount: u64): void {
    if (amount == 0) return;
    const k = concat(token, account);
    const c = this.claimable.get(k)!;
    c.value = addChecked(c.value, amount);
    this.claimable.put(k, c);
    System.event(
      "pool.claimable_event",
      Protobuf.encode(new pool.claimable_event(account, token, amount, true, new Uint8Array(0)), pool.claimable_event.encode),
      [account]
    );
  }

  _sync(p: pool.pool_object): void {
    System.event(
      "pool.sync_event",
      Protobuf.encode(new pool.sync_event(p.token_a, p.token_b, p.reserve_a, p.reserve_b), pool.sync_event.encode),
      [p.token_a!, p.token_b!]
    );
  }

  // ---------- owner ----------

  /**
   * Set the owner once. Must be signed by the contract's own key (at deployment).
   * @external
   */
  initialize(args: pool.initialize_arguments): pool.empty_object {
    const o = this.owner.get()!;
    if (o.value && o.value!.length > 0) fail("already initialized");
    if (!args.owner || args.owner!.length != 25) fail("invalid owner");
    this._requireAuthority(this.contractId);
    this.owner.put(new pool.address(args.owner));
    return new pool.empty_object();
  }

  /**
   * Get the owner
   * @external
   * @readonly
   */
  get_owner(): pool.address {
    return this.owner.get()!;
  }

  /**
   * v5 (AB-065): owner only. Name the Share lock contract, the one contract that may call transfer_shares inside
   * a liquidity provider's transaction, and only to move shares to itself (its lock). The empty address turns that
   * off. Never this contract's own address. Every address named here is refused as a destination of shares, tokens and
   * fees from then on, also after it is replaced (AB-213), and only a Share lock contract that
   * names this pool in its own settings is accepted, never a wallet.
   * @external
   * @event pool.share_lock_event pool.address
   * @event pool.share_lock_announce_event pool.share_lock_state
   */
  set_share_lock(args: pool.address): pool.empty_object {
    this._requireOwner();
    const v = args.value;
    const named: bool = v != null && v!.length > 0;
    if (named) {
      this._recipient(v, "share lock");
      // a slip here would be for good (AB-213), so the two wallets the pool itself pays are refused
      const fees = this.feeSettings.get()!.fee_to;
      if (Arrays.equal(v!, this.owner.get()!.value!) || (fees && Arrays.equal(v!, fees!))) fail("the Share lock can not be the owner or the fee wallet");
      this._servesThisPool(v!);
      this.shareLocks.put(v!, new pool.bool_value(true)); // AB-213: from now on, for good
    }
    // AB-115: while the upgrade delay is on, a new Share lock waits like an upgrade: it is announced now (public) and
    // takes effect only when the owner accepts it 24 hours to 8 days later. Clearing it (the empty address) stays instant.
    if (named && this.delayOn.get()!.value) {
      const now = this._now();
      const st = new pool.share_lock_state(v!, now + UPGRADE_DELAY_MS, now + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS);
      this.pendingShareLock.put(st);
      System.event("pool.share_lock_announce_event", Protobuf.encode(st, pool.share_lock_state.encode), [this.contractId, this.owner.get()!.value!]);
      return new pool.empty_object();
    }
    this.pendingShareLock.put(new pool.share_lock_state(new Uint8Array(0), 0, 0));
    this.shareLock.put(new pool.address(named ? v! : new Uint8Array(0)));
    // impacts the contract and the owner, like the upgrade events (AB-067): the bot's upgrade watch reads both histories
    System.event("pool.share_lock_event", Protobuf.encode(new pool.address(named ? v! : new Uint8Array(0)), pool.address.encode), [this.contractId, this.owner.get()!.value!]);
    return new pool.empty_object();
  }

  /**
   * v5 (AB-115), owner only: the Share lock named while the upgrade delay was on takes effect now, 24 hours to 8 days
   * after it was named.
   * @external
   * @event pool.share_lock_event pool.address
   */
  accept_share_lock(): pool.empty_object {
    this._requireOwner();
    const st = this.pendingShareLock.get()!;
    if (!st.value || st.value!.length == 0) fail("no Share lock is waiting");
    const now = this._now();
    if (now < st.allowed_from) fail("the Share lock can take effect only 24 hours after it was named");
    if (now > st.allowed_until) fail("the Share lock waited too long: name it again");
    this.shareLock.put(new pool.address(st.value));
    this.pendingShareLock.put(new pool.share_lock_state(new Uint8Array(0), 0, 0));
    System.event("pool.share_lock_event", Protobuf.encode(new pool.address(st.value), pool.address.encode), [this.contractId, this.owner.get()!.value!]);
    return new pool.empty_object();
  }

  /**
   * v5 (AB-115): the Share lock waiting to take effect (empty if none)
   * @external
   * @readonly
   */
  get_pending_share_lock(): pool.share_lock_state {
    return this.pendingShareLock.get()!;
  }

  /**
   * v5: the Share lock contract named with set_share_lock (empty if none).
   * @external
   * @readonly
   */
  get_share_lock(): pool.address {
    return this.shareLock.get()!;
  }

  /**
   * Owner only, step 1 of 2 of an owner handover (v3): name the next owner. Nothing changes until that address
   * accepts (accept_owner), and accepting needs that address's own signature on a direct call, so a typo can never
   * hand the pool to an address nobody controls. Proposing the empty address cancels a proposal; a new proposal
   * replaces the old one. Never this contract's own address (its key must never act as the owner).
   * (Koinos wallet and contract addresses look the same, so this code can't tell them apart; propose a wallet.)
   * @external
   * @event pool.owner_event pool.owner_event
   */
  propose_owner(args: pool.propose_owner_arguments): pool.empty_object {
    this._requireOwner();
    const n = args.owner;
    const none = !n || n!.length == 0;
    if (!none && (n!.length != 25 || n![0] != 0)) fail("invalid owner"); // 25 bytes, version byte 0 (every Koinos address)
    if (!none && Arrays.equal(n!, this.contractId)) fail("the pool contract can not be its own owner");
    if (!none && Arrays.equal(n!, this.owner.get()!.value!)) fail("that address is already the owner");
    const pending = none ? new Uint8Array(0) : n!;
    this.pendingOwner.put(new pool.address(pending));
    const o = this.owner.get()!.value!;
    System.event("pool.owner_event", Protobuf.encode(new pool.owner_event(o, pending), pool.owner_event.encode), none ? [o] : [o, pending]);
    return new pool.empty_object();
  }

  /**
   * Step 2 of 2: the proposed address takes over as owner. Must be signed by that address and called directly.
   * The old owner loses every owner right at once: the fee collector and fee destination it set (or that wait) are switched off, any
   * announced upgrade is cancelled, and its guardian, named Share lock and safety limits are cleared (the new owner sets
   * them again if it wants them). Pauses stay as they are.
   * @external
   * @event pool.owner_event pool.owner_event
   * @event pool.fee_settings_event pool.fee_settings
   * @event pool.fee_settings_announce_event pool.fee_settings_state
   * @event pool.upgrade_event pool.upgrade_event
   * @event pool.guardian_event pool.address
   * @event pool.share_lock_event pool.address
   * @event pool.share_lock_announce_event pool.share_lock_state
   * @event pool.limits_event pool.limits
   */
  accept_owner(): pool.empty_object {
    this._requireDirect();
    const p = this.pendingOwner.get()!;
    if (!p.value || p.value!.length == 0) fail("no owner change is proposed");
    const n = p.value!;
    this._requireAuthority(n);
    const old = this.owner.get()!.value!;
    this.owner.put(new pool.address(n));
    this.pendingOwner.put(new pool.address(new Uint8Array(0)));
    System.event("pool.owner_event", Protobuf.encode(new pool.owner_event(n, new Uint8Array(0)), pool.owner_event.encode), [old, n]);
    // the old owner's fee collector and fee destination go with it: fee collection is off until the new owner sets it
    const fs = this.feeSettings.get()!;
    if ((fs.collector && fs.collector!.length > 0) || (fs.fee_to && fs.fee_to!.length > 0)) {
      const offSettings = new pool.fee_settings(new Uint8Array(0), new Uint8Array(0));
      this.feeSettings.put(offSettings);
      System.event("pool.fee_settings_event", Protobuf.encode(offSettings, pool.fee_settings.encode), [this.contractId, old, n]); // AB-113: named
    }
    this._dropPendingFees([this.contractId, old, n]); // AB-211: and fee settings the old owner left waiting
    if (this.upgrade.get()!.announced_at != 0) {
      this.upgrade.put(new pool.upgrade_state(0, new Uint8Array(0)));
      // AB-067: named under the pool, the old owner (whose announcement this cancels) and the new one
      System.event("pool.upgrade_event", Protobuf.encode(new pool.upgrade_event(0, 0, 0, true, new Uint8Array(0)), pool.upgrade_event.encode), [this.contractId, old, n]);
    }
    // v5: the old owner's guardian goes with it too (review finding 2): the new owner names its own
    const g = this.guardian.get()!.value;
    if (g && g!.length > 0) {
      this.guardian.put(new pool.address(new Uint8Array(0)));
      System.event("pool.guardian_event", Protobuf.encode(new pool.address(new Uint8Array(0)), pool.address.encode), [this.contractId, old, n]);
    }
    // AB-113 (AFP-P-03): and so do the old owner's named Share lock and safety limits; the new owner names and sets its own.
    // Pauses stay as they are (a pause only ever protects; the new owner resumes).
    const sl = this.shareLock.get()!.value;
    if (sl && sl!.length > 0) {
      this.shareLock.put(new pool.address(new Uint8Array(0)));
      System.event("pool.share_lock_event", Protobuf.encode(new pool.address(new Uint8Array(0)), pool.address.encode), [this.contractId, old, n]);
    }
    const psl = this.pendingShareLock.get()!.value;
    if (psl && psl!.length > 0) { // AB-115: a waiting Share lock goes too, and the history says so
      const off = new pool.share_lock_state(new Uint8Array(0), 0, 0);
      this.pendingShareLock.put(off);
      System.event("pool.share_lock_announce_event", Protobuf.encode(off, pool.share_lock_state.encode), [this.contractId, old, n]);
    }
    const lim = this.limits.get()!;
    if (lim.outflow_bps != 0 || lim.price_bps != 0 || lim.window_s != 0) {
      const offLimits = new pool.limits(0, 0, 0, this._now() / 1000);
      this.limits.put(offLimits);
      System.event("pool.limits_event", Protobuf.encode(offLimits, pool.limits.encode), [this.contractId, old, n]);
    }
    return new pool.empty_object();
  }

  /**
   * The proposed next owner (empty when none)
   * @external
   * @readonly
   */
  get_pending_owner(): pool.address {
    return this.pendingOwner.get()!;
  }

  /**
   * Create a pool. Owner only. Fee 1 to 300 bps (3%); the owner's cut starts at 10% of the fee.
   * @external
   * @event pool.pool_created_event pool.pool_created_event
   */
  create_pool(args: pool.create_pool_arguments): pool.empty_object {
    this._requireOwner();
    if (args.fee_bps == 0 || args.fee_bps > MAX_FEE_BPS) fail("fee must be between 1 and 300 bps");
    this._token(args.token_a); this._token(args.token_b);
    const key = this._key(args.token_a!, args.token_b!);
    const existing = this.pools.get(key)!;
    if (existing.exists) fail("pool already exists");
    const a = lt(args.token_a!, args.token_b!) ? args.token_a! : args.token_b!;
    const b = lt(args.token_a!, args.token_b!) ? args.token_b! : args.token_a!;
    const p = new pool.pool_object(true, a, b, 0, 0, args.fee_bps, OWNER_SHARE_BPS, 0, 0, 0);
    this.pools.put(key, p);
    System.event(
      "pool.pool_created_event",
      Protobuf.encode(new pool.pool_created_event(a, b, args.fee_bps, OWNER_SHARE_BPS), pool.pool_created_event.encode),
      [a, b]
    );
    return new pool.empty_object();
  }

  // AB-211: forget fee settings that wait, and say so (an announce event with empty addresses)
  _dropPendingFees(impacted: Uint8Array[]): void {
    const w = this.pendingFees.get()!;
    if (w.allowed_from == 0) return;
    const none = new pool.fee_settings_state(new Uint8Array(0), new Uint8Array(0), 0, 0);
    this.pendingFees.put(none);
    System.event("pool.fee_settings_announce_event", Protobuf.encode(none, pool.fee_settings_state.encode), impacted);
  }

  /**
   * Owner only: who besides the owner may collect fees (collector), and where collected fees go (fee_to).
   * Both must be real addresses (25 bytes), or both empty to switch the collector off. Every change is an event.
   * v5 (AB-211): new settings are only announced here; the settings in use keep working until the owner calls
   * accept_fee_settings 24 hours to 8 days later. Switching off is instant and also drops settings that wait. Naming the
   * settings already in use drops the ones that wait and changes nothing else.
   * @external
   * @event pool.fee_settings_event pool.fee_settings
   * @event pool.fee_settings_announce_event pool.fee_settings_state
   */
  set_fee_settings(args: pool.fee_settings): pool.empty_object {
    this._requireOwner();
    const owner = this.owner.get()!.value!;
    const off = (!args.fee_to || args.fee_to!.length == 0) && (!args.collector || args.collector!.length == 0);
    if (off) {
      this._dropPendingFees([this.contractId, owner]);
      this.feeSettings.put(args);
      // AB-113 (AFP-P-04): every fee change names the pool contract and the owner, so a watcher of either sees it
      System.event("pool.fee_settings_event", Protobuf.encode(args, pool.fee_settings.encode), [this.contractId, owner]);
      return new pool.empty_object();
    }
    const to = this._recipient(args.fee_to, "fee_to"), collector = this._recipient(args.collector, "collector");
    const now = this.feeSettings.get()!;
    if (now.fee_to && now.collector && Arrays.equal(now.fee_to!, to) && Arrays.equal(now.collector!, collector)) {
      this._dropPendingFees([this.contractId, owner]);
      return new pool.empty_object();
    }
    this._notShareLock(to, "fee_to");
    const t = this._now();
    const st = new pool.fee_settings_state(to, collector, t + UPGRADE_DELAY_MS, t + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS);
    this.pendingFees.put(st);
    System.event("pool.fee_settings_announce_event", Protobuf.encode(st, pool.fee_settings_state.encode), [this.contractId, owner, to, collector]);
    return new pool.empty_object();
  }

  /**
   * v5 (AB-211), owner only: the fee settings named with set_fee_settings take effect now, 24 hours to 8 days after
   * they were named.
   * @external
   * @event pool.fee_settings_event pool.fee_settings
   */
  accept_fee_settings(): pool.empty_object {
    this._requireOwner();
    const st = this.pendingFees.get()!;
    if (st.allowed_from == 0) fail("no fee settings are waiting");
    const now = this._now();
    if (now < st.allowed_from) fail("the fee settings can take effect only 24 hours after they were named");
    if (now > st.allowed_until) fail("the fee settings waited too long: name them again");
    this._notShareLock(st.fee_to!, "fee_to"); // named as a Share lock while it waited
    const fs = new pool.fee_settings(st.fee_to, st.collector);
    this.feeSettings.put(fs);
    this.pendingFees.put(new pool.fee_settings_state(new Uint8Array(0), new Uint8Array(0), 0, 0));
    System.event("pool.fee_settings_event", Protobuf.encode(fs, pool.fee_settings.encode), [this.contractId, this.owner.get()!.value!, st.fee_to!, st.collector!]);
    return new pool.empty_object();
  }

  /**
   * v5 (AB-211): the fee settings waiting to take effect (allowed_from 0 if none)
   * @external
   * @readonly
   */
  get_pending_fee_settings(): pool.fee_settings_state {
    return this.pendingFees.get()!;
  }

  /**
   * @external
   * @readonly
   */
  get_fee_settings(): pool.fee_settings {
    return this.feeSettings.get()!;
  }

  /**
   * Owner fees: the owner, or the fee collector (fees then go to fee_to).
   * @external
   */
  claim_owner_fees(args: pool.claim_arguments): pool.empty_object {
    // The owner claims to the owner's own address or to fee_to (v5: never a third address; a new fee_to waits 24 hours,
    // AB-211). The collector (if set) may claim too, but the fees then always go to fee_to, which only the owner can set.
    const o = this.owner.get()!;
    if (!o.value || o.value!.length == 0) fail("not initialized");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    let to = this._recipient(args.to, "to");
    const fs = this.feeSettings.get()!;
    // AB-021: the owner branch needs a direct call; called from a contract, only the collector rule applies
    const direct = System.getCaller().caller.length == 0;
    // AB-125: the collector is checked FIRST (its claim always goes to fee_to), so an owner smart wallet whose own
    // authorize fails can't block the collector's claims
    const hasCollector: bool = fs.collector != null && fs.collector!.length > 0 && fs.fee_to != null && fs.fee_to!.length > 0;
    if (hasCollector && System.checkAuthority(authority.authorization_type.contract_call, fs.collector!)) {
      to = fs.fee_to!;
    } else if (!direct || !System.checkAuthority(authority.authorization_type.contract_call, o.value!)) {
      fail("not authorized");
    } else if (!Arrays.equal(to, o.value!) && !(fs.fee_to && fs.fee_to!.length > 0 && Arrays.equal(to, fs.fee_to!))) {
      fail("owner fees can only go to the owner or the fee wallet");
    }
    // AB-050: which side (if any) is held back; checked before the lock (AB-008)
    let hold = 0;
    if (args.hold_token && args.hold_token!.length > 0) {
      const h = this._token(args.hold_token);
      if (Arrays.equal(h, ta) || Arrays.equal(h, tb)) hold = -1; else fail("hold_token must be one of the pair");
    }
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    if (hold == -1) hold = Arrays.equal(args.hold_token!, p.token_a!) ? 1 : 2;
    // AB-050 (AFP-C-07): the held side (a token that refuses transfers, for example frozen by its admin) stays owed in
    // the pool for a later claim; the other side is paid. One frozen token never blocks the owner's fees. (A failed
    // token call is never caught and carried on from: the caller names the frozen token, as with exit_liquidity.)
    const fa = hold == 1 ? 0 : p.owner_fees_a, fb = hold == 2 ? 0 : p.owner_fees_b;
    p.owner_fees_a -= fa;
    p.owner_fees_b -= fb;
    this.pools.put(key, p);
    this._pay(p.token_a!, to, fa);
    this._pay(p.token_b!, to, fb);
    this._exit();
    return new pool.empty_object();
  }

  // ---------- v2: fee controls ----------

  /**
   * Owner only: change one pool's trading fee (1 to 300 bps = up to 3%) and the owner's cut of that fee
   * (0 to 2000 bps of the fee = up to 20%). Works the same whether the upgrade delay is on or off.
   * @external
   * @event pool.pool_fees_event pool.pool_fees_event
   */
  set_pool_fees(args: pool.set_pool_fees_arguments): pool.empty_object {
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    this._requireOwner();
    if (args.fee_bps == 0 || args.fee_bps > MAX_FEE_BPS) fail("fee must be between 1 and 300 bps");
    if (args.owner_share_bps > MAX_OWNER_SHARE_BPS) fail("owner share must be between 0 and 2000 bps of the fee");
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    this._enter();
    const oldFee = p.fee_bps, oldShare = p.owner_share_bps;
    p.fee_bps = args.fee_bps;
    p.owner_share_bps = args.owner_share_bps;
    this.pools.put(key, p);
    System.event(
      "pool.pool_fees_event",
      Protobuf.encode(new pool.pool_fees_event(p.token_a, p.token_b, oldFee, args.fee_bps, oldShare, args.owner_share_bps), pool.pool_fees_event.encode),
      [this.contractId, this.owner.get()!.value!, p.token_a!, p.token_b!] // AB-113 (AFP-P-04): the pool and the owner too
    );
    this._exit();
    return new pool.empty_object();
  }

  // ---------- v2: pause and upgrade delay ----------

  /**
   * Pause (true) or resume (false) swaps and deposits in every pool. Withdrawals are never paused.
   * v5: the owner can pause and resume; the guardian (if the owner named one) can only pause.
   * @external
   * @event pool.paused_event pool.paused_event
   */
  set_paused(args: pool.bool_value): pool.empty_object {
    this._requirePauser(args.value);
    if (this.pausedFlag.get()!.value == args.value) return new pool.empty_object(); // AB-101: nothing changes, no event
    this.pausedFlag.put(new pool.bool_value(args.value));
    // v5: impacts the contract and the owner, so the bot's watch sees every pause and resume in their histories
    System.event("pool.paused_event", Protobuf.encode(new pool.paused_event(args.value), pool.paused_event.encode), [this.contractId, this.owner.get()!.value!]);
    return new pool.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_paused(): pool.bool_value {
    return this.pausedFlag.get()!;
  }

  /**
   * v5: pause (true) or resume (false) swaps and deposits in every pool that holds `token`. Withdrawals always work.
   * The owner can pause and resume; the guardian can only pause.
   * @external
   * @event pool.token_paused_event pool.token_paused_event
   */
  set_token_paused(args: pool.token_pause_arguments): pool.empty_object {
    const t = this._token(args.token);
    const by = this._requirePauser(args.value);
    if (this.tokenPaused.get(t)!.value == args.value) return new pool.empty_object(); // AB-101: nothing changes, no event
    this.tokenPaused.put(t, new pool.bool_value(args.value));
    System.event("pool.token_paused_event", Protobuf.encode(new pool.token_paused_event(t, args.value, by), pool.token_paused_event.encode), [this.contractId, this.owner.get()!.value!, t]);
    return new pool.empty_object();
  }

  /**
   * v5: is this token paused?
   * @external
   * @readonly
   */
  get_token_paused(args: pool.token_arguments): pool.bool_value {
    return this.tokenPaused.get(this._token(args.token))!;
  }

  /**
   * v5, owner only: name the guardian, a wallet that can pause (everything or one token) but never resume, move
   * tokens or change any setting. The empty address removes it. Never this contract or the owner.
   * @external
   * @event pool.guardian_event pool.address
   */
  set_guardian(args: pool.address): pool.empty_object {
    this._requireOwner();
    const v = args.value;
    const g = v && v!.length > 0 ? this._recipient(v, "guardian") : new Uint8Array(0);
    if (g.length > 0 && Arrays.equal(g, this.owner.get()!.value!)) fail("the guardian must be a different wallet from the owner");
    this.guardian.put(new pool.address(g));
    System.event("pool.guardian_event", Protobuf.encode(new pool.address(g), pool.address.encode), [this.contractId, this.owner.get()!.value!]);
    return new pool.empty_object();
  }

  /**
   * v5: the guardian (empty if none)
   * @external
   * @readonly
   */
  get_guardian(): pool.address {
    return this.guardian.get()!;
  }

  /**
   * v5, owner only: the outflow and price-move limits. Each is 0 (off, the default) or 5% to 90% (500 to 9000 bps).
   * window_s: 0 (one hour) or 300 to 86400 seconds.
   * @external
   * @event pool.limits_event pool.limits
   */
  set_limits(args: pool.limits): pool.empty_object {
    this._requireOwner();
    if (args.outflow_bps != 0 && (args.outflow_bps < MIN_LIMIT_BPS || args.outflow_bps > MAX_LIMIT_BPS)) fail("outflow limit must be 0 (off) or 500 to 9000 bps");
    if (args.price_bps != 0 && (args.price_bps < MIN_LIMIT_BPS || args.price_bps > MAX_LIMIT_BPS)) fail("price limit must be 0 (off) or 500 to 9000 bps");
    if (args.window_s != 0 && (args.window_s < MIN_WINDOW_S || args.window_s > MAX_WINDOW_S)) fail("window must be 0 (one hour) or 300 to 86400 seconds");
    const saved = new pool.limits(args.outflow_bps, args.price_bps, args.window_s, this._now() / 1000);
    this.limits.put(saved);
    System.event("pool.limits_event", Protobuf.encode(saved, pool.limits.encode), [this.contractId, this.owner.get()!.value!]);
    return new pool.empty_object();
  }

  /**
   * v5: the outflow and price-move limits (0 = off)
   * @external
   * @readonly
   */
  get_limits(): pool.limits {
    return this.limits.get()!;
  }

  /**
   * v5: where a pool stood at the start of its current limit window, with its total shares then (all 0 while no limit has been checked)
   * @external
   * @readonly
   */
  get_limit_state(args: pool.pair_arguments): pool.limit_state {
    return this.limitState.get(this._key(this._token(args.token_a), this._token(args.token_b)))!;
  }

  /**
   * Owner only, ONE WAY: switch the 24-hour announced-upgrade delay on. It can never be switched off again.
   * Any announcement made before this is cleared, so the first upload after it always needs a fresh one.
   * @external
   * @event pool.upgrade_delay_event pool.upgrade_delay_event
   */
  enable_upgrade_delay(): pool.empty_object {
    this._requireOwner();
    if (this.delayOn.get()!.value) fail("the upgrade delay is already on");
    this.delayOn.put(new pool.bool_value(true));
    this.upgrade.put(new pool.upgrade_state(0, new Uint8Array(0)));
    System.event("pool.upgrade_delay_event", Protobuf.encode(new pool.upgrade_delay_event(true), pool.upgrade_delay_event.encode), upgradeImpacted(this.contractId, this.owner.get()!.value));
    return new pool.empty_object();
  }

  /**
   * Is the 24-hour upgrade delay on?
   * @external
   * @readonly
   */
  get_upgrade_delay(): pool.bool_value {
    return this.delayOn.get()!;
  }

  /**
   * Owner only: announce a code upgrade (public, on-chain). Delay off: the contract key can upload new code within
   * the next 24 hours. Delay on: only between 24 hours and 8 days after this. One upload closes the window (AB-043).
   * @external
   * @event pool.upgrade_event pool.upgrade_event
   */
  announce_upgrade(args: pool.announce_upgrade_arguments): pool.empty_object {
    this._requireOwner();
    // AB-123 (as the escrow's AB-161): name the new code and the authorize flags it will be uploaded with
    const h = args.code_sha256;
    if (!h || h!.length != 32) fail("name the new code's sha256 (32 bytes)");
    if (!args.authorizes_call_contract || !args.authorizes_transaction_application || !args.authorizes_upload_contract)
      fail("the new code must be uploaded with all three authorize flags on");
    const now = this._now();
    this.upgrade.put(new pool.upgrade_state(now, h));
    System.event("pool.upgrade_event", Protobuf.encode(this._upgradeInfo(now), pool.upgrade_event.encode), upgradeImpacted(this.contractId, this.owner.get()!.value));
    return new pool.empty_object();
  }

  /**
   * Owner only: cancel an announced upgrade.
   * @external
   * @event pool.upgrade_event pool.upgrade_event
   */
  cancel_upgrade(): pool.empty_object {
    this._requireOwner();
    this.upgrade.put(new pool.upgrade_state(0, new Uint8Array(0)));
    System.event("pool.upgrade_event", Protobuf.encode(new pool.upgrade_event(0, 0, 0, true, new Uint8Array(0)), pool.upgrade_event.encode), upgradeImpacted(this.contractId, this.owner.get()!.value));
    return new pool.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_upgrade(): pool.upgrade_event {
    return this._upgradeInfo(this.upgrade.get()!.announced_at);
  }

  /**
   * Who may act for this contract's own address (uploaded with authorizes_call_contract and
   * authorizes_upload_contract on).
   * - contract_call: only this contract's own code (it pays out swaps, withdrawals and fee claims). A transfer
   *   signed with the contract key, or started by any other contract, is refused.
   * - upload_contract: the contract key's signature AND an owner announcement: within 24 hours of it while the
   *   upgrade delay is off; 24 hours to 8 days after it once the owner has switched the delay on. The owner wallet
   *   must pay for the upload, and one announcement allows one upload (AB-043).
   * - anything else: refused.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_call) {
      const ok = args.call != null && args.call!.caller.length > 0 && Arrays.equal(args.call!.caller, this.contractId);
      return new authority.authorize_result(ok);
    }
    if (args.type == authority.authorization_type.contract_upload) {
      const a = this.upgrade.get()!.announced_at;
      if (a == 0) return new authority.authorize_result(false);
      const u = this._upgradeInfo(a), now = this._now();
      if (now < u.allowed_from || now > u.allowed_until) return new authority.authorize_result(false);
      // AB-043: the owner wallet pays (and so signs) the upload, so a stolen contract key alone can't choose the code
      const o = this.owner.get()!;
      if (!o.value || o.value!.length == 0) return new authority.authorize_result(false);
      const payer = System.getTransactionField("header.payer");
      if (!payer || !Arrays.equal(payer.bytes_value, o.value!)) return new authority.authorize_result(false);
      if (!this._signedByContractKey()) return new authority.authorize_result(false);
      // AB-123: the upload must be exactly the announced code, with all three authorize flags on (one upload of this
      // contract in the transaction)
      const h = this.upgrade.get()!.code_sha256;
      const up = this._ownUpload();
      if (!up || !h || h!.length != 32) return new authority.authorize_result(false);
      if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) return new authority.authorize_result(false);
      if (!Arrays.equal(sha256(up!.bytecode), h!)) return new authority.authorize_result(false);
      // AB-043: one announcement allows one upload; the window closes now (pool.upgrade_event: cancelled)
      this.upgrade.put(new pool.upgrade_state(0, new Uint8Array(0)));
      System.event("pool.upgrade_event", Protobuf.encode(new pool.upgrade_event(0, 0, 0, true, new Uint8Array(0)), pool.upgrade_event.encode), upgradeImpacted(this.contractId, this.owner.get()!.value));
      return new authority.authorize_result(true);
    }
    return new authority.authorize_result(false);
  }

  // ---------- liquidity ----------

  /**
   * Add liquidity. Amounts are used in the pool's current ratio; any excess of one token is not taken.
   * @external
   * @event pool.liquidity_event pool.liquidity_event
   */
  add_liquidity(args: pool.add_liquidity_arguments): pool.add_liquidity_result {
    const from = this._address(args.from, "from");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    if (args.shares_to && args.shares_to!.length > 0) {
      this._recipient(args.shares_to, "shares_to");
      // AB-141: shares added straight to the Share lock would be lost (it credits only what its own lock() moves)
      const sl = this.shareLock.get()!.value;
      if (sl && sl!.length > 0 && Arrays.equal(args.shares_to!, sl!)) fail("shares_to can not be the Share lock: lock shares with its lock()");
      if (!Arrays.equal(args.shares_to!, from)) this._notShareLock(args.shares_to!, "shares_to"); // AB-213
    }
    this._notPausedPair(ta, tb);
    this._requireDirectFor(from); // AB-095
    this._requireAuthority(from);
    if (args.amount_a == 0 || args.amount_b == 0) fail("amounts must be positive"); // AB-008: before the lock
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    this._updateOracle(key, p);
    // map caller's a/b to the pool's sorted a/b
    const sameOrder = Arrays.equal(ta, p.token_a!);
    let amountA = sameOrder ? args.amount_a : args.amount_b;
    let amountB = sameOrder ? args.amount_b : args.amount_a;
    if (amountA == 0 || amountB == 0) fail("amounts must be positive");

    let minted: u64 = 0;
    if (p.total_shares == 0) {
      const root = sqrt128(u128.mul(u128.fromU64(amountA), u128.fromU64(amountB)));
      if (root <= MINIMUM_SHARES) fail("first deposit too small");
      minted = root - MINIMUM_SHARES;
      p.total_shares = MINIMUM_SHARES; // locked, owned by nobody
    } else {
      const bOptimal = mulDiv(amountA, p.reserve_b, p.reserve_a);
      if (bOptimal <= amountB) {
        amountB = bOptimal;
      } else {
        amountA = mulDiv(amountB, p.reserve_a, p.reserve_b);
      }
      const sA = mulDiv(amountA, p.total_shares, p.reserve_a);
      const sB = mulDiv(amountB, p.total_shares, p.reserve_b);
      minted = sA < sB ? sA : sB;
    }
    if (minted == 0 || minted < args.min_shares) fail("not enough shares minted");

    this._pull(p.token_a!, from, amountA);
    this._pull(p.token_b!, from, amountB);

    p.reserve_a = addChecked(p.reserve_a, amountA);
    p.reserve_b = addChecked(p.reserve_b, amountB);
    p.total_shares = addChecked(p.total_shares, minted);
    this.pools.put(key, p);
    const holder = args.shares_to && args.shares_to!.length > 0 ? args.shares_to! : args.from!;
    const skey = concat(key, holder);
    const s = this.shares.get(skey)!;
    s.value = addChecked(s.value, minted);
    this.shares.put(skey, s);

    System.event(
      "pool.liquidity_event",
      Protobuf.encode(new pool.liquidity_event(args.from, p.token_a, p.token_b, amountA, amountB, minted, true), pool.liquidity_event.encode),
      [args.from!, holder]
    );
    this._sync(p);
    this._exit();
    return new pool.add_liquidity_result(minted, sameOrder ? amountA : amountB, sameOrder ? amountB : amountA);
  }

  /**
   * Remove liquidity: burn shares and receive both tokens (fees included).
   * @external
   * @event pool.liquidity_event pool.liquidity_event
   */
  remove_liquidity(args: pool.remove_liquidity_arguments): pool.remove_liquidity_result {
    return this._remove(args, null);
  }

  /**
   * AB-031, emergency single-sided exit: like remove_liquidity, but the amount of `hold_token` (one of the pair) is
   * not sent now. It is kept for `from` as a claimable balance (claim_balance, get_claimable), and only the other
   * token is paid. For when one token can't be moved (for example its admin froze it): the other token never waits.
   * The held token is not called at all. (A refused token transfer can't be caught safely on Koinos, so the
   * provider chooses which side to hold back.)
   * @external
   * @event pool.liquidity_event pool.liquidity_event
   * @event pool.claimable_event pool.claimable_event
   */
  exit_liquidity(args: pool.exit_liquidity_arguments): pool.remove_liquidity_result {
    const hold = this._token(args.hold_token);
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    if (!Arrays.equal(hold, ta) && !Arrays.equal(hold, tb)) fail("hold_token must be one of the pair");
    return this._remove(new pool.remove_liquidity_arguments(args.from, ta, tb, args.shares, args.min_a, args.min_b), hold);
  }

  _remove(args: pool.remove_liquidity_arguments, hold: Uint8Array | null): pool.remove_liquidity_result {
    // never paused: liquidity providers can always leave
    const from = this._address(args.from, "from");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    this._requireDirectFor(from); // AB-095 (remove_liquidity and exit_liquidity)
    this._requireAuthority(from);
    if (args.shares == 0) fail("not enough shares"); // AB-008: before the lock
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    const skey = concat(key, from);
    const s = this.shares.get(skey)!;
    if (args.shares > s.value) fail("not enough shares");
    this._updateOracle(key, p);
    const outA = mulDiv(args.shares, p.reserve_a, p.total_shares);
    const outB = mulDiv(args.shares, p.reserve_b, p.total_shares);
    const sameOrder = Arrays.equal(ta, p.token_a!);
    const minA = sameOrder ? args.min_a : args.min_b;
    const minB = sameOrder ? args.min_b : args.min_a;
    if (outA < minA || outB < minB) fail("below minimum amounts");

    s.value -= args.shares;
    this.shares.put(skey, s);
    p.total_shares -= args.shares;
    p.reserve_a -= outA;
    p.reserve_b -= outB;
    this.pools.put(key, p);

    const holdA = hold != null && Arrays.equal(hold!, p.token_a!);
    const holdB = hold != null && Arrays.equal(hold!, p.token_b!);
    if (holdA) this._credit(p.token_a!, from, outA); else this._pay(p.token_a!, from, outA);
    if (holdB) this._credit(p.token_b!, from, outB); else this._pay(p.token_b!, from, outB);

    System.event(
      "pool.liquidity_event",
      Protobuf.encode(new pool.liquidity_event(args.from, p.token_a, p.token_b, outA, outB, args.shares, false), pool.liquidity_event.encode),
      [args.from!]
    );
    this._sync(p);
    this._exit();
    return new pool.remove_liquidity_result(sameOrder ? outA : outB, sameOrder ? outB : outA);
  }

  /**
   * v4: move `shares` of a pool from `from` to `to` (another wallet), without taking the liquidity out. Signed by
   * `from`. The pool's tokens do not move, so the reserves, the total shares and the value of every share stay the
   * same; `to` can then withdraw them like any other shares. Works while paused (like withdrawals).
   * @external
   * @event pool.shares_transfer_event pool.shares_transfer_event
   */
  transfer_shares(args: pool.transfer_shares_arguments): pool.empty_object {
    const from = this._address(args.from, "from");
    const to = this._recipient(args.to, "to");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    if (Arrays.equal(from, this.contractId)) fail("from can not be the pool contract itself");
    if (Arrays.equal(from, to)) fail("from and to are the same wallet");
    this._requireDirectFor(from, to); // AB-065 (the named Share lock may move shares to itself)
    this._requireAuthority(from);
    if (args.shares == 0) fail("shares must be positive"); // AB-008: before the lock
    const sl = this.shareLock.get()!.value;
    const caller = System.getCaller().caller;
    // AB-213: a Share lock contract (now or earlier) moving its own shares is unlock(): it must always be able to give
    // locked shares back, also to a wallet that was named as Share lock by mistake or by a stolen owner key
    const givesBack: bool = Arrays.equal(caller, from) && this.shareLocks.get(from)!.value;
    if (!givesBack && sl != null && sl!.length > 0 && Arrays.equal(to, sl!)) {
      // AB-141: shares sent straight to the Share lock are never credited to anyone (it counts only what its own
      // lock() moves), so only the Share lock itself may move shares there
      if (!Arrays.equal(caller, sl!)) fail("lock shares with the Share lock's lock(), never by sending them to it");
      // AB-115: and only the shares of the lock() call the account signed in this transaction
      const calls = this._lockCallsInTx(sl!, from, ta, tb, args.shares);
      const idf = System.getTransactionField("id");
      if (calls == 0 || !idf || idf.bytes_value.length == 0) fail("the Share lock can move only the shares of your own lock call");
      const amt = new Uint8Array(8);
      for (let i = 0; i < 8; i++) amt[i] = <u8>((args.shares >> (<u64>(8 * i))) & 0xff);
      const mk = concat(concat(idf!.bytes_value, from), concat(this._key(ta, tb), amt));
      const done = this.lockMoves.get(mk)!;
      if (done.value >= calls) fail("the Share lock can move only the shares of your own lock call");
      done.value += 1;
      this.lockMoves.put(mk, done);
    } else if (!givesBack) this._notShareLock(to, "to"); // AB-213: a Share lock that waits, or was replaced or switched off
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    const fkey = concat(key, from);
    const fromShares = this.shares.get(fkey)!;
    if (args.shares > fromShares.value) fail("not enough shares");
    const tkey = concat(key, to);
    const toShares = this.shares.get(tkey)!;
    toShares.value = addChecked(toShares.value, args.shares); // can't overflow (all shares fit in total_shares); checked anyway
    fromShares.value -= args.shares;
    this.shares.put(fkey, fromShares);
    this.shares.put(tkey, toShares);
    System.event(
      "pool.shares_transfer_event",
      Protobuf.encode(new pool.shares_transfer_event(from, to, p.token_a, p.token_b, args.shares), pool.shares_transfer_event.encode),
      [from, to, this.contractId] // the pool too, so its own history lists every wallet that can hold shares
    );
    this._exit();
    return new pool.empty_object();
  }

  /**
   * v4: which version of the pool code runs (5 from v5). Older versions don't have this read.
   * @external
   * @readonly
   */
  get_version(): pool.uint64 {
    return new pool.uint64(VERSION);
  }

  /**
   * AB-031: collect an amount that exit_liquidity held back. Signed by `account`; paid to `to` (any
   * address, for example when `account` itself is blocked by the token). Works even while paused. If the token
   * still refuses, nothing changes and the balance stays claimable.
   * @external
   * @event pool.claimable_event pool.claimable_event
   */
  claim_balance(args: pool.claim_balance_arguments): pool.uint64 {
    const token = this._token(args.token);
    const account = this._address(args.account, "account");
    const to = this._recipient(args.to, "to");
    this._requireDirectFor(account); // AB-065
    this._requireAuthority(account);
    if (!Arrays.equal(to, account)) this._notShareLock(to, "to"); // AB-213
    const k = concat(token, account);
    const c = this.claimable.get(k)!;
    if (c.value == 0) fail("nothing to claim");
    this._enter();
    const amount = c.value;
    this.claimable.remove(k);
    this._pay(token, to, amount);
    System.event(
      "pool.claimable_event",
      Protobuf.encode(new pool.claimable_event(account, token, amount, false, to), pool.claimable_event.encode),
      [account, to]
    );
    this._exit();
    return new pool.uint64(amount);
  }

  /**
   * AB-031: the amount of `token` waiting for `account` (see claim_balance).
   * @external
   * @readonly
   */
  get_claimable(args: pool.claimable_arguments): pool.uint64 {
    const token = this._token(args.token);
    const account = this._address(args.account, "account");
    return new pool.uint64(this.claimable.get(concat(token, account))!.value);
  }

  // ---------- v2: price oracle ----------

  // The oracle totals as of nowS (seconds), given the reserves that held since the last update. Pure.
  // Totals wrap at 2^128 on purpose (readers subtract two readings modulo 2^128).
  _oracleAt(o: pool.oracle_object, p: pool.pool_object, nowS: u64): pool.oracle_object {
    if (o.time_s != 0 && nowS <= o.time_s) return o;
    const r = new pool.oracle_object(o.price_a_hi, o.price_a_lo, o.price_b_hi, o.price_b_lo, nowS);
    if (o.time_s == 0 || p.reserve_a == 0 || p.reserve_b == 0) return r; // first reading, or no price: only start the clock
    const dt = u128.fromU64(nowS - o.time_s);
    const pa = udiv(new u128(0, p.reserve_b), u128.fromU64(p.reserve_a)); // Q64.64, < 2^128 since reserve_b < 2^64
    const pb = udiv(new u128(0, p.reserve_a), u128.fromU64(p.reserve_b));
    const ca = u128.add(new u128(o.price_a_lo, o.price_a_hi), u128.mul(pa, dt));
    const cb = u128.add(new u128(o.price_b_lo, o.price_b_hi), u128.mul(pb, dt));
    r.price_a_hi = ca.hi; r.price_a_lo = ca.lo;
    r.price_b_hi = cb.hi; r.price_b_lo = cb.lo;
    return r;
  }

  // call with the pool's reserves BEFORE they change
  _updateOracle(key: Uint8Array, p: pool.pool_object): void {
    const o = this.oracle.get(key)!;
    const n = this._oracleAt(o, p, this._now() / 1000);
    if (n.time_s != o.time_s) this.oracle.put(key, n);
  }

  /**
   * Price oracle totals for a pool, as of the current block (includes the time since the last trade).
   * Average price of token_a in token_b between two readings = ((a2 - a1) mod 2^128) / (t2 - t1) / 2^64,
   * where a = price_a_hi * 2^64 + price_a_lo. time_s = 0 means no trade or deposit has happened since v2.
   * @external
   * @readonly
   */
  get_oracle(args: pool.pair_arguments): pool.oracle_object {
    const key = this._key(this._token(args.token_a), this._token(args.token_b));
    const p = this.pools.get(key)!;
    if (!p.exists) fail("pool does not exist");
    const o = this.oracle.get(key)!;
    return o.time_s == 0 ? o : this._oracleAt(o, p, this._now() / 1000);
  }

  // ---------- trading ----------

  // amount out for amount in, plus the fee split (pure)
  _quote(p: pool.pool_object, inIsA: bool, amountIn: u64): u64[] {
    const rin = inIsA ? p.reserve_a : p.reserve_b;
    const rout = inIsA ? p.reserve_b : p.reserve_a;
    if (rin == 0 || rout == 0) fail("pool has no liquidity");
    // fee rounded up so the pool never loses to rounding
    const fee = mulDivUp(amountIn, p.fee_bps as u64, BPS);
    const ownerFee = mulDiv(fee, p.owner_share_bps as u64, BPS);
    const inAfterFee = amountIn - fee;
    // AB-064: a checked sum, so a crafted amount_in refuses instead of wrapping to 0 (a trap in mulDiv)
    const out = mulDiv(inAfterFee, rout, addChecked(rin, inAfterFee));
    return [out, fee, ownerFee];
  }

  /**
   * Quote: how much you would get for amount_in
   * @external
   * @readonly
   */
  get_quote(args: pool.quote_arguments): pool.uint64 {
    const p = this._getPool(args.token_in!, args.token_out!);
    const inIsA = Arrays.equal(args.token_in!, p.token_a!);
    return new pool.uint64(this._quote(p, inIsA, args.amount_in)[0]);
  }

  /**
   * Swap an exact amount in for at least min_out.
   * @external
   * @event pool.swap_event pool.swap_event
   */
  swap(args: pool.swap_arguments): pool.uint64 {
    const from = this._address(args.from, "from");
    const tin = this._token(args.token_in), tout = this._token(args.token_out);
    if (args.receiver && args.receiver!.length > 0) this._recipient(args.receiver, "receiver");
    this._notPausedPair(tin, tout);
    this._requireDirectFor(from); // AB-095
    this._requireAuthority(from);
    if (args.receiver && args.receiver!.length > 0 && !Arrays.equal(args.receiver!, from)) this._notShareLock(args.receiver!, "receiver"); // AB-213
    if (args.amount_in == 0) fail("amount_in must be positive"); // AB-008: every plain refusal before the lock
    // AB-064: an amount_in that can't fit beside the reserve is refused before the lock, not deep in the quote
    const p0 = this._getPool(tin, tout);
    if (args.amount_in > u64.MAX_VALUE - (Arrays.equal(tin, p0.token_a!) ? p0.reserve_a : p0.reserve_b)) fail("amount_in too large");
    this._enter();
    const receiver = args.receiver && args.receiver!.length > 0 ? args.receiver! : from;
    const out = this._swapCore(from, tin, tout, args.amount_in, args.min_out, 0, receiver);
    this._exit();
    return new pool.uint64(out);
  }

  /**
   * Swap for EXACTLY amount_out, paying at most max_in. Returns the amount paid in.
   * @external
   * @event pool.swap_event pool.swap_event
   */
  swap_exact_out(args: pool.swap_exact_out_arguments): pool.uint64 {
    const from = this._address(args.from, "from");
    const tin = this._token(args.token_in), tout = this._token(args.token_out);
    if (args.receiver && args.receiver!.length > 0) this._recipient(args.receiver, "receiver");
    this._notPausedPair(tin, tout);
    this._requireDirectFor(from); // AB-095
    this._requireAuthority(from);
    if (args.receiver && args.receiver!.length > 0 && !Arrays.equal(args.receiver!, from)) this._notShareLock(args.receiver!, "receiver"); // AB-213
    if (args.amount_out == 0) fail("amount_out must be positive"); // AB-008: before the lock
    this._enter();
    const p = this._getPool(tin, tout);
    const amountIn = this._amountInFor(p, Arrays.equal(tin, p.token_a!), args.amount_out);
    if (amountIn > args.max_in) fail("above max_in");
    const receiver = args.receiver && args.receiver!.length > 0 ? args.receiver! : from;
    this._swapCore(from, tin, tout, amountIn, args.amount_out, args.amount_out, receiver);
    this._exit();
    return new pool.uint64(amountIn);
  }

  /**
   * Quote: how much you would pay in to get exactly amount_out
   * @external
   * @readonly
   */
  get_quote_in(args: pool.quote_in_arguments): pool.uint64 {
    const p = this._getPool(this._token(args.token_in), this._token(args.token_out));
    if (args.amount_out == 0) fail("amount_out must be positive");
    return new pool.uint64(this._amountInFor(p, Arrays.equal(args.token_in!, p.token_a!), args.amount_out));
  }

  // the smallest amount in (within a unit or two) whose quote gives at least amountOut
  _amountInFor(p: pool.pool_object, inIsA: bool, amountOut: u64): u64 {
    const rin = inIsA ? p.reserve_a : p.reserve_b;
    const rout = inIsA ? p.reserve_b : p.reserve_a;
    if (rin == 0 || rout == 0) fail("pool has no liquidity");
    if (amountOut >= rout) fail("not enough liquidity");
    // input after the fee that makes floor(x * rout / (rin + x)) >= amountOut
    const need = mulDivUp(amountOut, rin, rout - amountOut);
    // gross it up for the fee (fee_bps <= 300, so BPS - fee_bps >= 9700); the fee is rounded up, so check and nudge
    let amountIn = mulDivUp(need, BPS, BPS - (p.fee_bps as u64));
    for (let i = 0; i < 3 && this._quote(p, inIsA, amountIn)[0] < amountOut; i++) amountIn = addChecked(amountIn, 1);
    if (this._quote(p, inIsA, amountIn)[0] < amountOut) fail("cannot price this amount");
    return amountIn;
  }

  // The swap itself, shared by swap and swap_exact_out. Call inside the lock, after the argument checks.
  // payOut == 0: pay the quoted amount (at least minOut). payOut > 0: pay exactly payOut (the quote must cover it;
  // any rounding extra stays in the pool for liquidity providers).
  _swapCore(from: Uint8Array, tin: Uint8Array, tout: Uint8Array, amountIn: u64, minOut: u64, payOut: u64, receiver: Uint8Array): u64 {
    const key = this._key(tin, tout);
    const p = this._getPool(tin, tout);
    this._updateOracle(key, p);
    const inIsA = Arrays.equal(tin, p.token_a!);
    // the tokens moved are always the pool's own, in the direction the caller asked for
    const tokenIn = inIsA ? p.token_a! : p.token_b!, tokenOut = inIsA ? p.token_b! : p.token_a!;
    const q = this._quote(p, inIsA, amountIn);
    const quoted = q[0], fee = q[1], ownerFee = q[2];
    if (payOut > 0 && quoted < payOut) fail("below amount_out");
    const out = payOut > 0 ? payOut : quoted;
    if (out == 0) fail("amount too small");
    if (out >= (inIsA ? p.reserve_b : p.reserve_a)) fail("not enough liquidity");
    if (out < minOut) fail("below min_out");
    // v5 switches: the reserves this swap would leave, against the owner's limits (off by default)
    if (inIsA) this._checkLimits(key, p, addChecked(p.reserve_a, amountIn - ownerFee), p.reserve_b - out);
    else this._checkLimits(key, p, p.reserve_a - out, addChecked(p.reserve_b, amountIn - ownerFee));

    this._pull(tokenIn, from, amountIn);

    // the LP part of the fee stays in the reserves; the owner part is set aside
    if (inIsA) {
      p.reserve_a = addChecked(p.reserve_a, amountIn - ownerFee);
      p.reserve_b -= out;
      p.owner_fees_a = addChecked(p.owner_fees_a, ownerFee);
    } else {
      p.reserve_b = addChecked(p.reserve_b, amountIn - ownerFee);
      p.reserve_a -= out;
      p.owner_fees_b = addChecked(p.owner_fees_b, ownerFee);
    }
    this.pools.put(key, p);

    this._pay(tokenOut, receiver, out);

    System.event(
      "pool.swap_event",
      Protobuf.encode(new pool.swap_event(from, tokenIn, tokenOut, amountIn, out, fee, ownerFee), pool.swap_event.encode),
      [from, receiver]
    );
    this._sync(p);
    return out;
  }

  // ---------- reads ----------

  /**
   * Get a pool
   * @external
   * @readonly
   */
  get_pool(args: pool.pair_arguments): pool.pool_object {
    return this.pools.get(this._key(args.token_a!, args.token_b!))!;
  }

  /**
   * Get an account's shares in a pool
   * @external
   * @readonly
   */
  get_shares(args: pool.shares_arguments): pool.uint64 {
    return this.shares.get(concat(this._key(args.token_a!, args.token_b!), args.account!))!;
  }
}
