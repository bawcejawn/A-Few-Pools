// SPDX-License-Identifier: LicenseRef-AFewPools-SourceAvailable
// Copyright (c) 2026 A Few Pools (GitHub: bawcejawn). All rights reserved. See LICENSE in the repo root.
// A Few Pools Roadmap votes {{ version }}
//
// A thumbs up or thumbs down on each "Coming next" item of the Roadmap page (roadmap.html).
// - One vote per wallet per item. A wallet can change its vote or take it back at any time.
// - The wallet signs its own vote, so nobody can vote for someone else. Voting costs the wallet a little mana; no fee.
// - Anyone can read the totals. Item ids are short names (1 to 32 characters: a-z, 0-9, "-"); the page shows only
//   the items it lists, so votes on other ids do nothing.
// - Every wallet counts the same (Carl's choice, 2026-12-04): it is a simple signal, not a binding poll.
// - No owner, no settings and no tokens. authorize() refuses everything, so once uploaded with the upload and call
//   overrides on, the code can never be changed and nobody can act as this contract. A bug means a new contract.

import { System, Storage, Protobuf, authority, StringBytes } from "@koinos/sdk-as";
import { votes } from "./proto/votes";

const VOTES_SPACE_ID = 0;   // (item, voter) -> choice
const TALLY_SPACE_ID = 1;   // item -> up and down totals

const NONE: u32 = 0;
const UP: u32 = 1;
const DOWN: u32 = 2;
const MAX_ITEM_BYTES: i32 = 32;
const MAX_READ: i32 = 20;   // items one get_tallies call returns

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

export class Votes {
  callArgs: System.getArgumentsReturn | null;

  contractId: Uint8Array = System.getContractId();

  votes: Storage.Map<Uint8Array, votes.choice> = new Storage.Map(
    this.contractId,
    VOTES_SPACE_ID,
    votes.choice.decode,
    votes.choice.encode,
    () => new votes.choice(NONE)
  );

  totals: Storage.Map<Uint8Array, votes.tally> = new Storage.Map(
    this.contractId,
    TALLY_SPACE_ID,
    votes.tally.decode,
    votes.tally.encode,
    () => new votes.tally("", 0, 0)
  );

  _voter(a: Uint8Array | null): Uint8Array {
    if (!a || a.length != 25 || a[0] != 0) fail("voter must be a Koinos address");
    return a!;
  }

  /**
   * Vote on one item: 1 = thumbs up, 2 = thumbs down, 0 = take the vote back. Signed by the voter.
   * @external
   * @event votes.vote_event votes.vote_event
   */
  vote(args: votes.vote_arguments): votes.empty_object {
    const voter = this._voter(args.voter);
    const item = itemBytes(args.item);
    if (args.choice > DOWN) fail("choice must be 0, 1 or 2");
    if (!System.checkAuthority(authority.authorization_type.contract_call, voter)) fail("not authorized");

    const key = voteKey(item, voter);
    const old = this.votes.get(key)!.value;
    if (old == args.choice) return new votes.empty_object();

    const t = this.totals.get(item)!;
    t.item = args.item;
    if (old == UP) t.up -= 1;
    else if (old == DOWN) t.down -= 1;
    if (args.choice == UP) t.up += 1;
    else if (args.choice == DOWN) t.down += 1;
    this.totals.put(item, t);

    if (args.choice == NONE) this.votes.remove(key);
    else this.votes.put(key, new votes.choice(args.choice));

    System.event("votes.vote_event", Protobuf.encode(new votes.vote_event(voter, args.item, args.choice), votes.vote_event.encode), [voter]);
    return new votes.empty_object();
  }

  /**
   * One wallet's vote on one item (0 = none, 1 = up, 2 = down).
   * @external
   * @readonly
   */
  get_vote(args: votes.get_vote_arguments): votes.choice {
    const voter = this._voter(args.voter);
    const item = itemBytes(args.item);
    return new votes.choice(this.votes.get(voteKey(item, voter))!.value);
  }

  /**
   * Up and down totals for up to 20 items, in the order asked.
   * @external
   * @readonly
   */
  get_tallies(args: votes.items): votes.tallies {
    if (args.ids.length > MAX_READ) fail("at most 20 items at a time");
    const out = new votes.tallies();
    for (let i = 0; i < args.ids.length; i++) {
      const t = this.totals.get(itemBytes(args.ids[i]))!;
      out.tallies.push(new votes.tally(args.ids[i], t.up, t.down));
    }
    return out;
  }

  /**
   * Nobody can act as this contract or upload new code over it.
   * @external
   */
  authorize(args: authority.authorize_arguments): authority.authorize_result {
    return new authority.authorize_result(false);
  }
}
