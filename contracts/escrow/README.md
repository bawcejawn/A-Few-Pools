# A Few Pools escrow (Koinos smart contract, template `afp-escrow/1`)

Two people swap tokens without trusting each other. The deal logic is the audited Koinos Tools escrow v2; this
version adds an owner, a 24-hour upgrade notice, a pause and an in-contract fee (design: Carl, 2026-12-15).

| method | who | what |
|---|---|---|
| `initialize(owner, settings)` | contract key, once, in the upload transaction | owner and first fee settings |
| `create(...)` | maker | deposit `give_amount`; refused while paused or while an upgrade is announced |
| `take(..., fee_give, fee_get)` | taker | maker gets exactly `get_amount`; taker pays `fee_get` on top and gets `give_amount - fee_give`; refused unless the terms and fees match |
| `cancel(id)` | maker; anyone after the deadline | tokens back to the maker; always works |
| `cancel_to(id, to)` | maker | tokens to another wallet of the maker's; always works |
| `propose_owner`, `accept_owner` | owner, then the new owner | two-step handover; clears guardian, announced upgrade and announced fee change |
| `set_guardian` | owner | a wallet that may pause but never resume |
| `set_paused`, `set_token_paused` | owner or guardian (pause), owner (resume) | stops create and take only |
| `announce_settings`, `cancel_settings` | owner | fee wallet, fee (0 to 15 bps per side), up to 10 per-token caps; effective 24 hours after the announcement |
| `announce_upgrade`, `cancel_upgrade` | owner | the contract key may upload new code only 24 hours to 8 days later, owner paying, once |
| `get_*` | anyone | read-only |

Every call except the reads must come straight from the signer's transaction, never from another contract.
Upload with `authorizes_call_contract`, `authorizes_transaction_application` and `authorizes_upload_contract` on.

Tests: `npm ci --ignore-scripts && node scripts/fix-stdin.cjs && npm test` (as-pect). Not deployed anywhere yet; the
build is not committed until the merge gate (scripts/check-contract-builds.mjs) knows this contract.
