# A Few Pools cross-chain swap lock (afp-htlc/1)

The Koinos half of a cross-chain swap (a hash time lock). **Sealed:** no owner, no upgrades, settings fixed at upload.
The lock logic is the Koinos Tools `koinos-tools-htlc/3` contract; this version adds the A Few Pools fee at claim.

| Method | Who | What |
| --- | --- | --- |
| `initialize(fee_to, fee_bps, caps, tokens)` | contract key, inside the transaction that uploads this lock (all three flags on), once, only while storage is empty | fee wallet, fee (max 15 bps = 0.15%), per-token caps and the 1 to 10 tokens that can be locked, for good |
| `lock(sender, receiver, token, amount, hashlock, deadline)` | sender | locks a listed token for 1 hour to 7 days; one lock per sender and hashlock |
| `claim(id, secret)` | anyone, before the deadline | receiver gets amount minus fee (one transfer); the fee is kept in the contract; the secret becomes public |
| `claim_to(id, secret, to)` | receiver, before the deadline | same, into another wallet of the receiver |
| `refund(id)` | anyone, from the deadline | everything back to the sender, no fee |
| `refund_to(id, to)` | sender, from the deadline | same, into another wallet of the sender |
| `withdraw_fees(token)` | anyone | sends the fees kept in that token to the fee wallet |
| `get_info`, `get_lock(id)`, `get_fee(token, amount)`, `get_kept_fees(token)`, `get_owed(token)` | read | `get_owed` = open locks + kept fees in that token; the lock always holds at least that |

The fee wallet is never part of a claim, so a token that refuses transfers to the fee wallet can't block a claim (on
Koinos a refused transfer reverts the whole transaction). Amounts too small for one unit of fee pay none. A claim to
the fee wallet itself pays no fee. Every call that changes something must come straight from a wallet's transaction. `authorize`
refuses every upload (sealed) and every transaction the lock itself would pay for; only the contract's own code moves its
tokens. A transaction someone else pays for may still carry the key's signature: after initialize nothing listens to it.

Only the listed tokens can be locked (on mainnet KOIN only for now, AB-187), so no unknown token code runs in a claim or refund.
A listed token that later refuses or shortens transfers can still strand its locks (sealed, no rescue): that risk is
limited to the tokens chosen on upload day. If a listed token ever loses balance some other way (an admin burn or
freeze), claims and refunds keep working first come, first served while the balance lasts, and new locks of that token
are refused.

Fee caps are fixed at upload too, in each token's smallest units. The published settings are in one place,
`koinosSwapLock` in `js/pools-config.js` (with `feeTo`): 0.15%, KOIN only, at most **1,000 KOIN** a claim (Carl, 2026-12-21:
about $15 with KOIN at $0.015; the lock counts KOIN, never dollars). On mainnet `deploy.js` takes only exactly those, and only
the audited build pinned in it; the pages refuse a lock whose settings on chain differ (audit AB-281, AB-283).

Build: `npm ci --ignore-scripts && npm run build` (wasm in `build/release/swaplock.wasm`). Tests: `npm test`.
