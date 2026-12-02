// SPDX-License-Identifier: MIT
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
//   contract key's signature on the upload. The 48-hour delay is built in but OFF at first: while it is off, the
//   upload may follow the announcement at once, within 24 hours. The owner can switch the delay on once
//   (enable_upgrade_delay) and it can never be switched off again; then the upload must wait 48 hours after the
//   announcement and happen within the 7 days after that. (AB-005)
// - The owner can change each pool's fee (1 to 300 bps = up to 3%) and the owner's cut of it (0 to 2000 bps of the
//   fee = up to 20%), up or down, at any time, whether the delay is on or off. Both caps are fixed in this code; only
//   a code upgrade could change them. Every change emits pool.pool_fees_event. Traders are protected by min_out.
// - The owner can pause swaps and deposits; remove_liquidity always works. (AB-015)
// - Every token argument is checked (25 bytes) before the reentrancy lock is taken; swaps move the pool's own
//   token ids. (AB-008, AB-014)

import { System, Storage, Protobuf, authority, u128, Arrays, StringBytes, Crypto, value } from "@koinos/sdk-as";
import { pool } from "./proto/pool";

const OWNER_SPACE_ID = 0;
const POOLS_SPACE_ID = 1;
const SHARES_SPACE_ID = 2;
const LOCK_SPACE_ID = 3;
const FEES_SPACE_ID = 4;
const PAUSE_SPACE_ID = 5;   // v2
const UPGRADE_SPACE_ID = 6; // v2
const DELAY_ON_SPACE_ID = 7; // v2: one-way switch for the upgrade delay

const UPGRADE_DELAY_MS: u64 = 48 * 3600 * 1000;      // delay ON: an announced upgrade can't happen sooner than this
const UPGRADE_WINDOW_MS: u64 = 7 * 24 * 3600 * 1000; // ...and must happen within this window after the delay
const NO_DELAY_WINDOW_MS: u64 = 24 * 3600 * 1000;    // delay OFF: the upload must happen within 24 hours of the announcement

const MAX_FEE_BPS: u32 = 300; // 3%
const OWNER_SHARE_BPS: u32 = 1000; // 10% of the fee: the owner's cut when a pool is created
const MAX_OWNER_SHARE_BPS: u32 = 2000; // v2: the owner's cut can be changed, but never above 20% of the fee
const BPS: u64 = 10000;
const MINIMUM_SHARES: u64 = 1000; // locked forever on the first deposit (prevents share-price manipulation)
const TRANSFER_ENTRY: u32 = 0x27f576ca;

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

function mulDiv(a: u64, b: u64, c: u64): u64 {
  const r = u128.div(u128.mul(u128.fromU64(a), u128.fromU64(b)), u128.fromU64(c));
  if (r > u128.fromU64(u64.MAX_VALUE)) fail("overflow");
  return r.toU64();
}

// a*b/c rounded up
function mulDivUp(a: u64, b: u64, c: u64): u64 {
  const n = u128.mul(u128.fromU64(a), u128.fromU64(b));
  const r = u128.div(u128.add(n, u128.fromU64(c - 1)), u128.fromU64(c));
  if (r > u128.fromU64(u64.MAX_VALUE)) fail("overflow");
  return r.toU64();
}

function sqrt128(x: u128): u64 {
  if (x.isZero()) return 0;
  // integer Newton iteration
  let z = x;
  let y = u128.add(u128.div(x, u128.fromU64(2)), u128.One);
  while (y < z) {
    z = y;
    y = u128.div(u128.add(u128.div(x, y), y), u128.fromU64(2));
  }
  return z.toU64();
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

  _notPaused(): void {
    if (this.pausedFlag.get()!.value) fail("paused: swaps and deposits are stopped (withdrawals still work)");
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
    if (a == 0) return new pool.upgrade_event(0, 0, 0, false);
    const d = this._delayMs();
    return new pool.upgrade_event(a, a + d, a + d + this._windowMs(), false);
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

  _enter(): void {
    if (this.lock.get()!.value != 0) fail("reentrancy");
    this.lock.put(new pool.uint64(1));
  }

  _exit(): void {
    this.lock.put(new pool.uint64(0));
  }

  _requireAuthority(account: Uint8Array): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not authorized by " + "account");
  }

  _requireOwner(): void {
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

  /**
   * Owner only: who besides the owner may collect fees (collector), and where collected fees go (fee_to).
   * @external
   */
  set_fee_settings(args: pool.fee_settings): pool.empty_object {
    this._requireOwner();
    this.feeSettings.put(args);
    return new pool.empty_object();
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
    // The owner claims to any address. The collector (if set) may claim too, but the fees then
    // always go to fee_to, which only the owner can set.
    const o = this.owner.get()!;
    if (!o.value || o.value!.length == 0) fail("not initialized");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    let to = this._address(args.to, "to");
    if (!System.checkAuthority(authority.authorization_type.contract_call, o.value!)) {
      const fs = this.feeSettings.get()!;
      if (!fs.collector || fs.collector!.length == 0 || !fs.fee_to || fs.fee_to!.length == 0) fail("not authorized");
      this._requireAuthority(fs.collector!);
      to = fs.fee_to!;
    }
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    const fa = p.owner_fees_a, fb = p.owner_fees_b;
    p.owner_fees_a = 0;
    p.owner_fees_b = 0;
    this.pools.put(key, p);
    this._transfer(p.token_a!, this.contractId, to, fa);
    this._transfer(p.token_b!, this.contractId, to, fb);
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
      [p.token_a!, p.token_b!]
    );
    this._exit();
    return new pool.empty_object();
  }

  // ---------- v2: pause and upgrade delay ----------

  /**
   * Owner only: pause (true) or resume (false) swaps and deposits. Withdrawals always work.
   * @external
   * @event pool.paused_event pool.paused_event
   */
  set_paused(args: pool.bool_value): pool.empty_object {
    this._requireOwner();
    this.pausedFlag.put(new pool.bool_value(args.value));
    System.event("pool.paused_event", Protobuf.encode(new pool.paused_event(args.value), pool.paused_event.encode), []);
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
   * Owner only, ONE WAY: switch the 48-hour announced-upgrade delay on. It can never be switched off again.
   * Any announcement made before this is cleared, so the first upload after it always needs a fresh one.
   * @external
   * @event pool.upgrade_delay_event pool.upgrade_delay_event
   */
  enable_upgrade_delay(): pool.empty_object {
    this._requireOwner();
    if (this.delayOn.get()!.value) fail("the upgrade delay is already on");
    this.delayOn.put(new pool.bool_value(true));
    this.upgrade.put(new pool.upgrade_state(0));
    System.event("pool.upgrade_delay_event", Protobuf.encode(new pool.upgrade_delay_event(true), pool.upgrade_delay_event.encode), []);
    return new pool.empty_object();
  }

  /**
   * Is the 48-hour upgrade delay on?
   * @external
   * @readonly
   */
  get_upgrade_delay(): pool.bool_value {
    return this.delayOn.get()!;
  }

  /**
   * Owner only: announce a code upgrade (public, on-chain). Delay off: the contract key can upload new code within
   * the next 24 hours. Delay on: only between 48 hours and 9 days after this. Run cancel_upgrade after the upload.
   * @external
   * @event pool.upgrade_event pool.upgrade_event
   */
  announce_upgrade(): pool.empty_object {
    this._requireOwner();
    const now = this._now();
    this.upgrade.put(new pool.upgrade_state(now));
    System.event("pool.upgrade_event", Protobuf.encode(this._upgradeInfo(now), pool.upgrade_event.encode), []);
    return new pool.empty_object();
  }

  /**
   * Owner only: cancel an announced upgrade.
   * @external
   * @event pool.upgrade_event pool.upgrade_event
   */
  cancel_upgrade(): pool.empty_object {
    this._requireOwner();
    this.upgrade.put(new pool.upgrade_state(0));
    System.event("pool.upgrade_event", Protobuf.encode(new pool.upgrade_event(0, 0, 0, true), pool.upgrade_event.encode), []);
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
   *   upgrade delay is off; 48 hours to 9 days after it once the owner has switched the delay on.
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
      return new authority.authorize_result(this._signedByContractKey());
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
    if (args.shares_to && args.shares_to!.length > 0 && args.shares_to!.length != 25) fail("invalid shares_to");
    this._notPaused();
    this._requireAuthority(from);
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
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

    this._transfer(p.token_a!, from, this.contractId, amountA);
    this._transfer(p.token_b!, from, this.contractId, amountB);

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
    // never paused: liquidity providers can always leave
    const from = this._address(args.from, "from");
    const ta = this._token(args.token_a), tb = this._token(args.token_b);
    this._requireAuthority(from);
    this._enter();
    const key = this._key(ta, tb);
    const p = this._getPool(ta, tb);
    const skey = concat(key, from);
    const s = this.shares.get(skey)!;
    if (args.shares == 0 || args.shares > s.value) fail("not enough shares");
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

    this._transfer(p.token_a!, this.contractId, from, outA);
    this._transfer(p.token_b!, this.contractId, from, outB);

    System.event(
      "pool.liquidity_event",
      Protobuf.encode(new pool.liquidity_event(args.from, p.token_a, p.token_b, outA, outB, args.shares, false), pool.liquidity_event.encode),
      [args.from!]
    );
    this._sync(p);
    this._exit();
    return new pool.remove_liquidity_result(sameOrder ? outA : outB, sameOrder ? outB : outA);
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
    const out = mulDiv(inAfterFee, rout, rin + inAfterFee);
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
    if (args.receiver && args.receiver!.length > 0 && args.receiver!.length != 25) fail("invalid receiver");
    this._notPaused();
    this._requireAuthority(from);
    this._enter();
    if (args.amount_in == 0) fail("amount_in must be positive");
    const key = this._key(tin, tout);
    const p = this._getPool(tin, tout);
    const inIsA = Arrays.equal(tin, p.token_a!);
    // the tokens moved are always the pool's own, in the direction the caller asked for
    const tokenIn = inIsA ? p.token_a! : p.token_b!, tokenOut = inIsA ? p.token_b! : p.token_a!;
    const q = this._quote(p, inIsA, args.amount_in);
    const out = q[0], fee = q[1], ownerFee = q[2];
    if (out == 0) fail("amount too small");
    if (out >= (inIsA ? p.reserve_b : p.reserve_a)) fail("not enough liquidity");
    if (out < args.min_out) fail("below min_out");
    const receiver = args.receiver && args.receiver!.length > 0 ? args.receiver! : from;

    this._transfer(tokenIn, from, this.contractId, args.amount_in);

    // the LP part of the fee stays in the reserves; the owner part is set aside
    if (inIsA) {
      p.reserve_a = addChecked(p.reserve_a, args.amount_in - ownerFee);
      p.reserve_b -= out;
      p.owner_fees_a = addChecked(p.owner_fees_a, ownerFee);
    } else {
      p.reserve_b = addChecked(p.reserve_b, args.amount_in - ownerFee);
      p.reserve_a -= out;
      p.owner_fees_b = addChecked(p.owner_fees_b, ownerFee);
    }
    this.pools.put(key, p);

    this._transfer(tokenOut, this.contractId, receiver, out);

    System.event(
      "pool.swap_event",
      Protobuf.encode(new pool.swap_event(from, tokenIn, tokenOut, args.amount_in, out, fee, ownerFee), pool.swap_event.encode),
      [from, receiver]
    );
    this._sync(p);
    this._exit();
    return new pool.uint64(out);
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
