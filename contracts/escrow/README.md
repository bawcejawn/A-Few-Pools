# A Few Pools escrow (Koinos smart contract, template `afp-escrow/1`)

Two people swap tokens without trusting each other. The deal logic is the audited Koinos Tools escrow v2; this
version adds an owner, a 24-hour upgrade notice, a pause and an in-contract fee (design: Carl, 2026-12-15).

| method | who | what |
|---|---|---|
| `initialize(owner, settings)` | contract key, once, in the upload transaction (all three authorize flags on, storage empty: AB-170) | owner and first fee settings |
| `create(...)` | maker | deposit `give_amount` (at least 2 units; it must arrive exactly and be able to leave again: 1 unit goes back and in); at most 20 open deals per maker; refused while paused or while an upgrade is announced |
| `take(..., fee_give, fee_get)` | taker | maker gets exactly `get_amount`; taker pays `fee_get` on top and gets `give_amount - fee_give`; refused unless the terms and fees match |
| `cancel(id)` | maker; anyone after the deadline or while an upgrade is announced | tokens back to the maker; always works |
| `cancel_to(id, to)` | maker | tokens to another wallet of the maker's; always works |
| `propose_owner`, `accept_owner` | owner, then the new owner | two-step handover; clears guardian, announced upgrade and announced fee change |
| `set_guardian` | owner | a wallet that may pause but never resume |
| `set_paused`, `set_token_paused` | owner or guardian (pause), owner (resume) | stops create and take only |
| `announce_settings`, `cancel_settings` | owner | fee wallet, fee (0 to 15 bps per side), up to 10 per-token caps; effective 24 hours after the announcement |
| `announce_upgrade(code_sha256, flags)`, `cancel_upgrade` | owner | the contract key may upload exactly that code (sha256 and all three authorize flags) only 24 hours to 8 days later, owner paying and signing, once, and only when no deal is open (`get_open_total` = 0; anyone may return an open deal to its maker during an announcement); the next announcement only 7 days after one ends. The event at the upload has `applied` = true and names the code |
| `get_*` | anyone | read-only (`get_upgrade` shows an announced upgrade, `get_open_count` a maker's open deals) |

**Known limit (AB-172, for auditors):** an upload waits until every deal is closed. A deal closes only if its give token lets the escrow send it back (take, cancel, cancel_to). If a give token later pauses or blocks the escrow, that deal stays open and this escrow can't be upgraded again. Nobody loses funds through this, and pause still stops new deals, but the escrow would then need replacing (a new address) rather than an upgrade.

Fees round up to whole token units (0.15% of 666 units is 1), so splitting a deal into dust never dodges the fee.
On tiny amounts that minimum of 1 unit is more than 0.15% (2 units given pays 1): the taker sees both fees and names
them in `take`, so nothing is charged by surprise. For real amounts (8-decimal tokens) the difference is at most
0.00000001 of a token.

Pause: the guardian's authority is checked before the owner's, so an owner wallet whose own check fails can't block
the guardian's pause (a guardian wallet that fails its check is fixed by the owner naming another guardian).

The open-deal count per maker starts with this version: if it were ever uploaded over an escrow that already has open
deals, those makers could open up to 20 more (closing an old deal never takes a count below 0).

Every call except the reads must come straight from the signer's transaction, never from another contract.
Upload with `authorizes_call_contract`, `authorizes_transaction_application` and `authorizes_upload_contract` on.

Tests: `npm ci --ignore-scripts && node scripts/fix-stdin.cjs && npm test` (as-pect). Not deployed anywhere yet; the
build is not committed until the merge gate (scripts/check-contract-builds.mjs) knows this contract.
