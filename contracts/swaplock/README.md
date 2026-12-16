# A Few Pools cross-chain swap lock (afp-htlc/1)

The Koinos half of a cross-chain swap (a hash time lock). **Sealed:** no owner, no upgrades, settings fixed at upload.
The lock logic is the Koinos Tools `koinos-tools-htlc/3` contract; this version adds the A Few Pools fee at claim.

| Method | Who | What |
| --- | --- | --- |
| `initialize(fee_to, fee_bps, caps)` | contract key, in the upload transaction, once | fee wallet, fee (max 15 bps = 0.15%) and per-token caps, for good |
| `lock(sender, receiver, token, amount, hashlock, deadline)` | sender | locks tokens for 1 hour to 7 days; one lock per sender and hashlock |
| `claim(id, secret)` | anyone, before the deadline | receiver gets amount minus fee (one transfer); the fee is kept in the contract; the secret becomes public |
| `claim_to(id, secret, to)` | receiver, before the deadline | same, into another wallet of the receiver |
| `refund(id)` | anyone, from the deadline | everything back to the sender, no fee |
| `refund_to(id, to)` | sender, from the deadline | same, into another wallet of the sender |
| `withdraw_fees(token)` | anyone | sends the fees kept in that token to the fee wallet |
| `get_info`, `get_lock(id)`, `get_fee(token, amount)`, `get_kept_fees(token)` | read | |

The fee wallet is never part of a claim, so a token that refuses transfers to the fee wallet can't block a claim (on
Koinos a refused transfer reverts the whole transaction). Amounts too small for one unit of fee pay none. A claim to
the fee wallet itself pays no fee. Every call that changes something must come straight from a wallet's transaction. `authorize`
refuses every upload and every transaction signed with the contract key; only the contract's own code moves its tokens.

Build: `npm ci --ignore-scripts && npm run build` (wasm in `build/release/swaplock.wasm`). Tests: `npm test`.
