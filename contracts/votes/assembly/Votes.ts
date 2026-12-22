// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools Roadmap votes {{ version }}
//
// A thumbs up or thumbs down on each "Coming next" item of the Roadmap page (roadmap.html).
// - A wallet signs its own vote, so nobody can vote for someone else. It can change its vote or take it back at any
//   time. Voting costs the wallet a little mana; no fee, and the contract never holds or moves tokens.
// - Each item has a rule (Carl, 2026-12-04):
//     mode 0 (default): one wallet, one vote.
//     mode 1: a vote counts the voter's balance of one token (the owner picks the token). The balance is read when
//       the wallet votes. Tokens can move after that, so anyone can call recount(voter, item) to read that wallet's
//       balance again and correct its vote (a wallet that now holds none loses its vote).
//   The rule is fixed for good the moment the owner opens the item (RUN 6 AB-200), so a poll's counting never changes,
//   and the token contract a vote calls is the one the voter saw. To correct a rule, open a new item id.
// - Audit round 3 (AB-049): only items the owner opened (set_rule, mode 0 or 1) accept votes, so nobody else can
//   vote first on an id and lock its rule. Token-weighted totals are advisory: they count balances when each wallet
//   voted until someone recounts (the page shows weighted items only for tokens on its fixed official list).
// - Audit round 3 (AB-041, AB-043, AB-052): owner actions must be called directly by the owner's own transaction (not
//   from inside another contract); an upload must be paid by the owner wallet and allows ONE upload per announcement;
//   rule, settings and upgrade-window changes are public events naming the owner.
// - Anyone can read the totals. Item ids are short names (1 to 32 characters: a-z, 0-9, "-"); the page shows only
//   the items it lists, so votes on other ids do nothing.
// - New code (for other voting styles later) needs TWO keys, like the Baskets contract: an owner announcement
//   (announce_upgrade, naming the new code) and then, 24 hours to 8 days later (RUN 5 AB-116/AB-123), an upload of exactly
//   that code with all three authorize flags on, paid by the owner wallet and signed by the contract key. Nobody can act as this
//   contract (authorize refuses contract calls and transactions). Deploy order and why: docs/votes-contract.md.
// - The owner can hand the owner role to another wallet (propose_owner, then accept_owner signed by that wallet).

import { System, Storage, Protobuf, authority, Arrays, StringBytes, Crypto, value, kcs4, protocol } from "@koinos/sdk-as";
import { votes } from "./proto/votes";

const VOTES_SPACE_ID = 0;    // (item, voter) -> choice and weight
const TALLY_SPACE_ID = 1;    // item -> up and down totals, number of voters
const RULE_SPACE_ID = 2;     // item -> how its votes count
const SETTINGS_SPACE_ID = 3; // owner
const UPGRADE_SPACE_ID = 4;  // when the owner last announced an upgrade
const OPEN_SPACE_ID = 5;     // item -> when the owner opened it for votes (AB-049)

const NONE: u32 = 0;
const UP: u32 = 1;
const DOWN: u32 = 2;
const ONE_WALLET: u32 = 0;
const TOKEN_BALANCE: u32 = 1;
const MAX_ITEM_BYTES: i32 = 32;
const MAX_READ: i32 = 20;   // items one get_tallies call returns
const UPGRADE_DELAY_MS: u64 = 24 * 3600 * 1000;       // RUN 5 AB-116: no upload before 24 hours after the announcement
const UPGRADE_WINDOW_MS: u64 = 7 * 24 * 3600 * 1000;  // nor after 7 days more: announce again
const BIG_BUFFER: u32 = 512 * 1024;                   // reading a transaction that carries an upload (the whole new wasm)
const BALANCE_OF_ENTRY: u32 = 0x5c721497; // the standard token balance_of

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

function fail(msg: string): void {
  System.revert(msg);
}

// checks the item id and returns its bytes
function itemBytes(id: string | null): Uint8Array {
  if (id == null) fail("item must be 1 to 32 characters");
  const b = StringBytes.stringToBytes(id!);
  if (b.length < 1 || b.length > MAX_ITEM_BYTES) fail("item must be 1 to 32 characters");
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    const ok = (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c == 0x2d;
    if (!ok) fail("item may use only a-z, 0-9 and -");
  }
  return b;
}

// [item length][item][voter]: the length byte keeps every item's keys apart
function voteKey(item: Uint8Array, voter: Uint8Array): Uint8Array {
  const k = new Uint8Array(1 + item.length + voter.length);
  k[0] = u8(item.length);
  k.set(item, 1);
  k.set(voter, 1 + item.length);
  return k;
}

function isAddress(a: Uint8Array | null): bool {
  return a != null && a.length == 25 && a[0] == 0;
}

// AB-113: saturating totals. A total at u64 max stays there; below it, a removal larger than the total is a bug.
export function addSat(t: u64, w: u64): u64 { return t + w < t ? u64.MAX_VALUE : t + w; }
export function subSat(t: u64, w: u64): u64 {
  if (t == u64.MAX_VALUE) return t;
  if (t < w) fail("totals out of step");
  return t - w;
}

export class Votes {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  votes: Storage.Map<Uint8Array, votes.choice> = new Storage.Map(
    this.contractId,
    VOTES_SPACE_ID,
    votes.choice.decode,
    votes.choice.encode,
    () => new votes.choice(NONE, 0)
  );

  totals: Storage.Map<Uint8Array, votes.tally> = new Storage.Map(
    this.contractId,
    TALLY_SPACE_ID,
    votes.tally.decode,
    votes.tally.encode,
    () => new votes.tally("", 0, 0, 0, 0, new Uint8Array(0), false, false)
  );

  rules: Storage.Map<Uint8Array, votes.rule> = new Storage.Map(
    this.contractId,
    RULE_SPACE_ID,
    votes.rule.decode,
    votes.rule.encode,
    () => new votes.rule("", ONE_WALLET, new Uint8Array(0))
  );

  settings: Storage.Obj<votes.settings> = new Storage.Obj(
    this.contractId,
    SETTINGS_SPACE_ID,
    votes.settings.decode,
    votes.settings.encode,
    () => new votes.settings(new Uint8Array(0), new Uint8Array(0))
  );

  upgrade: Storage.Obj<votes.upgrade_state> = new Storage.Obj(
    this.contractId,
    UPGRADE_SPACE_ID,
    votes.upgrade_state.decode,
    votes.upgrade_state.encode,
    () => new votes.upgrade_state(0, new Uint8Array(0))
  );

  opened: Storage.Map<Uint8Array, votes.uint64> = new Storage.Map(
    this.contractId,
    OPEN_SPACE_ID,
    votes.uint64.decode,
    votes.uint64.encode,
    () => new votes.uint64(0)
  );

  _voter(a: Uint8Array | null): Uint8Array {
    if (!isAddress(a)) fail("voter must be a Koinos address");
    return a!;
  }

  _now(): u64 {
    return System.getHeadInfo().head_block_time;
  }

  _requireAuthority(account: Uint8Array): void {
    if (!System.checkAuthority(authority.authorization_type.contract_call, account)) fail("not authorized");
  }

  _settings(): votes.settings {
    const s = this.settings.get()!;
    if (!s.owner || s.owner!.length == 0) fail("not initialized");
    return s;
  }

  // AB-041: an owner action must be the owner's own direct call, not made by a contract running inside a transaction
  // the owner signed (that contract would otherwise pass checkAuthority as the owner)
  _requireDirect(): void {
    const c = System.getCaller();
    if (c.caller.length > 0) fail("owner actions must be called directly, not from another contract");
  }

  // AB-104: a vote must come from the signed transaction itself, or from the voter's own smart wallet; never from
  // another contract running inside a transaction the voter signed (it would vote with the voter's weight)
  _requireDirectFor(account: Uint8Array): void {
    const caller = System.getCaller().caller;
    if (caller.length != 0 && !Arrays.equal(caller, account)) fail("call this directly from your wallet, not through another contract");
  }

  _requireOwner(): votes.settings {
    this._requireDirect();
    const s = this._settings();
    this._requireAuthority(s.owner!);
    return s;
  }

  // AB-052: owner changes are public events (impacted: the owner and the offered wallet, or a withdrawn offer's wallet)
  _settingsEvent(s: votes.settings, also: Uint8Array = new Uint8Array(0)): void {
    const imp: Uint8Array[] = [s.owner!];
    if (s.pending_owner && s.pending_owner!.length > 0) imp.push(s.pending_owner!);
    if (also.length > 0 && !(s.pending_owner && Arrays.equal(also, s.pending_owner!))) imp.push(also);
    System.event("votes.settings_event", Protobuf.encode(s, votes.settings.encode), imp);
  }

  // AB-047/AB-052: every change of the upgrade window is an event naming this contract and the owner
  _upgradeEvent(info: votes.upgrade_info, owner: Uint8Array): void {
    System.event("votes.upgrade_event", Protobuf.encode(info, votes.upgrade_info.encode), [this.contractId, owner]);
  }

  // the upgrade view for an announcement made at `a` naming code `h` (a == 0: none)
  _upgradeInfo(a: u64, h: Uint8Array | null): votes.upgrade_info {
    if (a == 0) return this._noUpgrade();
    return new votes.upgrade_info(a, a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS, a + UPGRADE_DELAY_MS, h ? h! : new Uint8Array(0));
  }

  _noUpgrade(): votes.upgrade_info {
    return new votes.upgrade_info(0, 0, 0, new Uint8Array(0));
  }

  // RUN 5 AB-123 (as the pool's and the escrow's AB-161): the one upload of this contract's own code in the current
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

  // how much a vote by `voter` on an item with rule `r` counts right now
  _weight(r: votes.rule, voter: Uint8Array): u64 {
    if (r.mode != TOKEN_BALANCE) return 1;
    const args = Protobuf.encode(new kcs4.balance_of_arguments(voter), kcs4.balance_of_arguments.encode);
    const res = System.call(r.token!, BALANCE_OF_ENTRY, args);
    if (res.code != 0 || !res.res.object) fail("could not read the voter's token balance");
    return Protobuf.decode<kcs4.balance_of_result>(res.res.object!, kcs4.balance_of_result.decode).value;
  }

  // move one wallet's vote on one item from (old choice, old weight) to (new choice, new weight), keeping the totals
  _apply(item: Uint8Array, name: string, voter: Uint8Array, was: votes.choice, choice: u32, weight: u64): void {
    if (choice == NONE) weight = 0;
    if (was.value == choice && was.weight == weight) return;
    const t = this.totals.get(item)!;
    t.item = name;
    // AB-113 (AFP2-04): a side's total stops at u64 max ("more than can be counted") instead of refusing every later
    // vote; once there it stays there (the true total is unknown), so a near-u64 vote can't block anyone else's vote.
    // Accepted trade-off: a side that reached max reads "max" for good, even after those votes are taken back. Only
    // reachable with a token whose balances come near u64 max (KOIN, vUSDT etc. are far below); weighted results are
    // advisory (AB-049 part 2).
    if (was.value == UP) t.up = subSat(t.up, was.weight);
    else if (was.value == DOWN) t.down = subSat(t.down, was.weight);
    if (choice == UP) t.up = addSat(t.up, weight);
    else if (choice == DOWN) t.down = addSat(t.down, weight);
    if (was.value == NONE && choice != NONE) { t.voters += 1; t.locked = true; }
    else if (was.value != NONE && choice == NONE) { if (t.voters == 0) fail("totals out of step"); t.voters -= 1; }
    this.totals.put(item, t);

    const key = voteKey(item, voter);
    if (choice == NONE) this.votes.remove(key);
    else this.votes.put(key, new votes.choice(choice, weight));
    System.event("votes.vote_event", Protobuf.encode(new votes.vote_event(voter, name, choice, weight), votes.vote_event.encode), [voter]);
  }

  // ---------- voting ----------

  /**
   * Vote on one item: 1 = thumbs up, 2 = thumbs down, 0 = take the vote back. Signed by the voter. On a token-weighted
   * item the vote counts the voter's balance of that token now; a wallet holding none of it can't vote there.
   * @external
   * @event votes.vote_event votes.vote_event
   */
  vote(args: votes.vote_arguments): votes.empty_object {
    const voter = this._voter(args.voter);
    const item = itemBytes(args.item);
    if (args.choice > DOWN) fail("choice must be 0, 1 or 2");
    // AB-049: only items the owner opened accept votes (taking a vote back always works)
    if (args.choice != NONE && this.opened.get(item)!.value == 0) fail("this item is not open for votes");
    this._requireAuthority(voter);
    this._requireDirectFor(voter); // AB-104
    // the token is asked BEFORE this vote is read, so nothing the token does during the call can make it stale
    let weight: u64 = 0;
    if (args.choice != NONE) {
      weight = this._weight(this.rules.get(item)!, voter);
      if (weight == 0) fail("this vote counts a token: hold some of it to vote");
    }
    const was = this.votes.get(voteKey(item, voter))!;
    this._apply(item, args.item!, voter, was, args.choice, weight);
    return new votes.empty_object();
  }

  /**
   * Anyone: read a voter's token balance again and correct its vote on a token-weighted item (a wallet that now holds
   * none of the token loses its vote). Does nothing on a one-wallet item or for a wallet that has not voted.
   * @external
   * @event votes.vote_event votes.vote_event
   */
  recount(args: votes.get_vote_arguments): votes.empty_object {
    const voter = this._voter(args.voter);
    const item = itemBytes(args.item);
    const r = this.rules.get(item)!;
    if (r.mode != TOKEN_BALANCE || this.votes.get(voteKey(item, voter))!.value == NONE) return new votes.empty_object();
    const weight = this._weight(r, voter);
    const was = this.votes.get(voteKey(item, voter))!; // read again after the token call
    if (was.value == NONE) return new votes.empty_object();
    this._apply(item, args.item!, voter, was, weight == 0 ? NONE : was.value, weight);
    return new votes.empty_object();
  }

  /**
   * One wallet's vote on one item (value 0 = none, 1 = up, 2 = down) and how much it counts.
   * @external
   * @readonly
   */
  get_vote(args: votes.get_vote_arguments): votes.choice {
    const voter = this._voter(args.voter);
    const item = itemBytes(args.item);
    return this.votes.get(voteKey(item, voter))!;
  }

  /**
   * Up and down totals for up to 20 items, in the order asked, with each item's rule and number of voters.
   * @external
   * @readonly
   */
  get_tallies(args: votes.items): votes.tallies {
    if (args.ids.length > MAX_READ) fail("at most 20 items at a time");
    const out = new votes.tallies();
    for (let i = 0; i < args.ids.length; i++) {
      const b = itemBytes(args.ids[i]);
      const t = this.totals.get(b)!, r = this.rules.get(b)!;
      out.tallies.push(new votes.tally(args.ids[i], t.up, t.down, t.voters, r.mode, r.token, t.locked, this.opened.get(b)!.value != 0));
    }
    return out;
  }

  // ---------- owner ----------

  /**
   * Set the owner. Once, in a transaction signed by the contract key (the deploy transaction).
   * @external
   */
  initialize(args: votes.initialize_arguments): votes.empty_object {
    const s = this.settings.get()!;
    if (s.owner && s.owner!.length > 0) fail("already initialized");
    if (!this._signedByContractKey()) fail("initialize needs the contract key's signature");
    if (!isAddress(args.owner)) fail("owner must be a Koinos address");
    if (Arrays.equal(args.owner, this.contractId)) fail("the contract can't own itself");
    this.settings.put(new votes.settings(args.owner, new Uint8Array(0)));
    return new votes.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_settings(): votes.settings {
    return this.settings.get()!;
  }

  /**
   * Owner: open an item for votes and choose how its votes count (mode 0 = one wallet one vote, mode 1 = the
   * voter's balance of `token`). Only items opened this way accept votes (AB-049). Once per item: an open item's rule
   * can never change, whether or not anyone has voted (AB-200). Use a new item id instead.
   * @external
   * @event votes.rule_event votes.rule
   */
  set_rule(args: votes.rule): votes.empty_object {
    const s = this._requireOwner();
    const item = itemBytes(args.item);
    if (this.totals.get(item)!.locked) fail("people already voted on this item: use a new item id");
    // AB-200: a vote on a token item calls that token inside the voter's own signed transaction, where a hostile
    // "token" could act with the voter's authority. So an open item's rule can't be swapped under a voter who read it.
    if (this.opened.get(item)!.value != 0) fail("this item is already open and its rule is fixed: use a new item id");
    if (args.mode == ONE_WALLET) this.rules.remove(item);
    else {
      if (args.mode != TOKEN_BALANCE) fail("mode must be 0 or 1");
      if (!isAddress(args.token) || Arrays.equal(args.token, this.contractId)) fail("token must be a token contract address");
      this.rules.put(item, new votes.rule(args.item, TOKEN_BALANCE, args.token));
    }
    this.opened.put(item, new votes.uint64(this._now() > 0 ? this._now() : 1));
    const r = args.mode == ONE_WALLET ? new votes.rule(args.item, ONE_WALLET, new Uint8Array(0)) : new votes.rule(args.item, TOKEN_BALANCE, args.token);
    System.event("votes.rule_event", Protobuf.encode(r, votes.rule.encode), [s.owner!]);
    return new votes.empty_object();
  }

  /**
   * Offer the owner role to another wallet; it becomes owner only when that wallet signs accept_owner.
   * An empty address cancels the offer.
   * @external
   * @event votes.settings_event votes.settings
   */
  propose_owner(args: votes.address): votes.empty_object {
    const s = this._requireOwner();
    const prev = s.pending_owner ? s.pending_owner! : new Uint8Array(0);
    if (args.value && args.value!.length > 0) {
      if (!isAddress(args.value)) fail("owner must be a Koinos address");
      if (Arrays.equal(args.value!, this.contractId)) fail("the contract can't own itself");
      s.pending_owner = args.value;
    } else s.pending_owner = new Uint8Array(0);
    this.settings.put(s);
    this._settingsEvent(s, prev);
    return new votes.empty_object();
  }

  /**
   * The offered wallet takes the owner role (signed by it, directly). Any announced upgrade is cancelled.
   * @external
   * @event votes.settings_event votes.settings
   * @event votes.upgrade_event votes.upgrade_info
   */
  accept_owner(): votes.empty_object {
    this._requireDirect();
    const s = this._settings();
    if (!s.pending_owner || s.pending_owner!.length == 0) fail("no owner offer");
    this._requireAuthority(s.pending_owner!);
    const old = s.owner!;
    s.owner = s.pending_owner;
    s.pending_owner = new Uint8Array(0);
    this.settings.put(s);
    this._settingsEvent(s, old);
    if (this.upgrade.get()!.announced_at != 0) {
      this.upgrade.put(new votes.upgrade_state(0, new Uint8Array(0)));
      System.event("votes.upgrade_event", Protobuf.encode(this._noUpgrade(), votes.upgrade_info.encode), [this.contractId, old, s.owner!]);
    }
    return new votes.empty_object();
  }

  /**
   * Owner: announce new code (public, on-chain). The contract key may upload exactly that code, with all three
   * authorize flags on, between 24 hours and 8 days after this. One upload closes the window.
   * @external
   * @event votes.upgrade_event votes.upgrade_info
   */
  announce_upgrade(args: votes.announce_upgrade_arguments): votes.empty_object {
    const s = this._requireOwner();
    const h = args.code_sha256;
    if (!h || h!.length != 32) fail("name the new code's sha256 (32 bytes)");
    if (!args.authorizes_call_contract || !args.authorizes_transaction_application || !args.authorizes_upload_contract)
      fail("the new code must be uploaded with all three authorize flags on");
    const now = this._now();
    this.upgrade.put(new votes.upgrade_state(now, h));
    this._upgradeEvent(this._upgradeInfo(now, h), s.owner!);
    return new votes.empty_object();
  }

  /**
   * @external
   * @event votes.upgrade_event votes.upgrade_info
   */
  cancel_upgrade(): votes.empty_object {
    const s = this._requireOwner();
    this.upgrade.put(new votes.upgrade_state(0, new Uint8Array(0)));
    this._upgradeEvent(this._noUpgrade(), s.owner!);
    return new votes.empty_object();
  }

  /**
   * @external
   * @readonly
   */
  get_upgrade(): votes.upgrade_info {
    const u = this.upgrade.get()!;
    return this._upgradeInfo(u.announced_at, u.code_sha256);
  }

  /**
   * Nobody can act as this contract. An upload needs an owner announcement made 24 hours to 8 days earlier, the owner
   * wallet paying for it, AND the contract key's signature, and must carry exactly the announced code with all three
   * authorize flags on; one announcement allows one upload (AB-043).
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    if (args.type == authority.authorization_type.contract_upload) {
      const st = this.upgrade.get()!, a = st.announced_at, now = this._now();
      if (a == 0 || now < a + UPGRADE_DELAY_MS || now > a + UPGRADE_DELAY_MS + UPGRADE_WINDOW_MS) return new authority.authorize_result(false);
      const s = this.settings.get()!;
      if (!s.owner || s.owner!.length == 0) return new authority.authorize_result(false);
      // AB-043: the owner wallet pays (and so signs) the upload; a stolen contract key alone can't choose new code
      const payer = System.getTransactionField("header.payer");
      if (!payer || !Arrays.equal(payer.bytes_value, s.owner!)) return new authority.authorize_result(false);
      if (!this._signedByContractKey()) return new authority.authorize_result(false);
      // RUN 5 AB-123: the upload must be exactly the announced code, with all three authorize flags on (one upload of
      // this contract in the transaction)
      const h = st.code_sha256;
      const up = this._ownUpload();
      if (!up || !h || h!.length != 32) return new authority.authorize_result(false);
      if (!up!.authorizes_call_contract || !up!.authorizes_transaction_application || !up!.authorizes_upload_contract) return new authority.authorize_result(false);
      if (!Arrays.equal(sha256(up!.bytecode), h!)) return new authority.authorize_result(false);
      // AB-043: one announcement allows one upload; the window closes now
      this.upgrade.put(new votes.upgrade_state(0, new Uint8Array(0)));
      this._upgradeEvent(this._noUpgrade(), s.owner!);
      return new authority.authorize_result(true);
    }
    return new authority.authorize_result(false);
  }

  // true if the transaction carries a signature by this contract's own key (same reading as the pool and Baskets
  // contracts: id and signatures only, since an upload's full transaction is too big for the return buffer)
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
