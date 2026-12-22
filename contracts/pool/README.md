# A Few Pools (Koinos smart contract)

Owner-created constant-product (x·y=k) pools with a per-pool fee the owner can adjust inside hard caps.

- **Only the owner creates pools.** Anyone can trade and add/remove liquidity.
- **Fee: 1–300 bps (0.01%–3%).** Set when the pool is created; from v2 the owner can raise or lower it at any time, never above 3% (`set_pool_fees`).
- **Owner share starts at 10% of each fee** (a 1% pool pays the owner 0.1% of every trade); the rest stays in the pool for liquidity providers. From v2 the owner can change it between 0% and 20% of the fee. Both caps are in the code; only a code upgrade could change them. Each change emits `pool.pool_fees_event`, and traders are protected by `min_out`.
- Fees are rounded up, so the pool never loses to rounding. 1,000 shares are locked on the first deposit (stops share-price manipulation).
- Trades and deposits pull tokens with `transfer(from → pool)`, so the trader approves the pool for the exact amount in the same transaction (same pattern as KoinDX).
- Reentrancy lock on every state-changing call. From v5 it holds the id of the transaction that took it, so a call back into the pool in the same transaction is refused and a lock left behind can never block a later one.

## Entry points
| method | who | what |
|---|---|---|
| `initialize(owner)` | contract key, once | sets the owner |
| `propose_owner(owner)`, `accept_owner()` | owner, then the new owner | v3: two-step owner handover. Nothing changes until the proposed wallet signs `accept_owner`; an empty `owner` cancels |
| `create_pool(token_a, token_b, fee_bps)` | owner | new pool (owner share 10% of the fee) |
| `set_pool_fees(token_a, token_b, fee_bps, owner_share_bps)` | owner | v2: change fee (1–300) and owner share (0–2000 bps of the fee) |
| `set_paused(value)` | owner | v2: stop/resume swaps and deposits; withdrawals always work |
| `announce_upgrade`, `cancel_upgrade` | owner | v2: open/close the code-upload window (see below) |
| `enable_upgrade_delay` | owner, once | v2: switch the upgrade delay on, for good (48 hours up to v4, 24 hours from v5) |
| `set_fee_settings(fee_to, collector)` | owner | who besides the owner may collect owner fees, and where that collector's claims are paid. From v5 a new setting waits 24 hours (see below) and claims go only to the owner or `fee_to` |
| `accept_fee_settings` | owner | v5: switch on the fee settings that waited, 24 hours to 8 days after they were named |
| `set_share_lock(value)`, `accept_share_lock` | owner | v5: name the Share lock contract; while the upgrade delay is on it waits 24 hours for `accept_share_lock` (empty = none, instant) |
| `set_guardian(value)`, `set_token_paused(token, value)`, `set_limits(...)` | owner (the guardian may only pause) | v5 safety switches |
| `add_liquidity(from, token_a, token_b, amount_a, amount_b, min_shares)` | anyone | first deposit sets the price; later ones use the pool ratio |
| `remove_liquidity(from, token_a, token_b, shares, min_a, min_b)` | share holder | burn shares, get both tokens (fees included) |
| `exit_liquidity(from, token_a, token_b, shares, min_a, min_b, hold_token)` | share holder | v3 emergency exit: like `remove_liquidity`, but `hold_token` is not sent now (for a token that refuses transfers); it is kept for `from` to collect later |
| `claim_balance(token, account, to)` | `account` | v3: collect what `exit_liquidity` held back, paid to `to` |
| `transfer_shares(from, to, token_a, token_b, shares)` | share holder | v4: move shares to another wallet without withdrawing; the pool's tokens don't move. Works while paused |
| `swap(from, token_in, token_out, amount_in, min_out, receiver)` | anyone | exact-in swap |
| `swap_exact_out(from, token_in, token_out, amount_out, max_in, receiver)` | anyone | v2: get exactly `amount_out`, pay at most `max_in` (quote: `get_quote_in`) |
| `claim_owner_fees(token_a, token_b, to)` | owner or collector | sends the owner's share |
| `get_quote`, `get_quote_in`, `get_oracle`, `get_pool`, `get_shares`, `get_version` (v4), `get_owner`, `get_pending_owner`, `get_claimable`, `get_paused`, `get_upgrade`, `get_upgrade_delay`, `get_fee_settings`, `get_pending_fee_settings`, `get_share_lock`, `get_pending_share_lock`, `get_guardian`, `get_limits`, `get_token_paused` (v5) | read-only | |

## v5 (next upgrade, not live yet)
Upload steps: [docs/pool-v5-upload.md](../../docs/pool-v5-upload.md).
- **Fee settings wait 24 hours** (AB-211), whether or not the upgrade delay is on. `set_fee_settings` only announces
  (`pool.fee_settings_announce_event`, the bot emails it); the owner switches it on with `accept_fee_settings` 24 hours to
  8 days later. Turning it off (both empty) is instant. Naming the settings in use again drops the waiting ones, and so does
  an owner handover. What this does not stop: whoever holds a stolen owner key can still claim owner fees to that owner
  wallet at once.
- **Use a normal wallet as guardian and as collector.** Don't name a smart-contract wallet: whether its calls are accepted
  depends on that wallet's own code, and that is not tested here.
- **Share lock list** (AB-213): every contract ever named as the Share lock is remembered for good and refused as a receiver of shares,
  tokens or fees, so nothing can be sent to it by mistake. Shares a Share lock gives back (`unlock`) are never refused.
  Only contracts named on v5 are on the list. The retired first Share lock (`14iGTHgH…AJD4U`) never was: it held no lock
  when read on 2026-12-22, and v5 refuses new locks through it. The owner and the fee wallet can't be named as Share lock.
  Only a Share lock contract made for this pool can be named: `set_share_lock` asks the named address for its
  `get_settings` and refuses unless it answers with this pool's address. A wallet has no code to answer with, so no
  provider's wallet can end up on the list, by a slip or with a stolen owner key.
  The named contract's code runs inside the owner's transaction, so name only a Share lock whose code was checked first.
- **Tokens must move exactly**: every transfer into or out of the pool reads the pool's token balance before and after it,
  and is refused unless exactly the booked amount moved. That covers deposits, swaps, withdrawals, `claim_balance` and
  `claim_owner_fees`. So a token that keeps a part of every transfer can't be traded or deposited. If one token of a pair
  can't be paid out this way, a provider still leaves with `exit_liquidity`: `hold_token` is not called at all, the other
  token is paid, and the held amount waits for `claim_balance` until that token moves exactly again. If both tokens of a
  pair fail this, neither can be paid out until one of them moves exactly again. `claim_owner_fees` has the same `hold_token`.
- **Division** (`assembly/udiv.ts`): the big-number library divides wrongly, or never ends, for a few numbers around 2^63.
  Every division goes through one helper that works those out itself.
- **Smart-contract wallets and the Share lock**: the pool lets the Share lock move shares only for a `lock` call that is a
  top-level operation in the transaction. A wallet that makes its calls from inside its own code can't lock shares.

## v4 (live since 2026-12-06)
- `transfer_shares` lets a liquidity provider move pool shares to another wallet (for example a new wallet, or one
  kept offline) without taking the liquidity out first. Only the shares' owner can sign it. Reserves, total shares and
  the value of every share stay exactly the same; `pool.shares_transfer_event` names both wallets.
- Nothing to migrate: v4 is uploaded over v3 at the same address, so every pool, every share and every claimable
  balance stays where it is. Existing providers do nothing; the new function is simply there after the upgrade.
- The pool's own address is refused wherever a call names who receives something (swap `receiver`, `shares_to`,
  `claim_owner_fees`/`claim_balance` `to`, `fee_to`/`collector`, `transfer_shares` `to`): anything sent there could
  never be paid out again.
- `get_version` answers 4. The pools page shows "Move these shares to another wallet" only once it does.
- Upload gate (audit round 3, AB-043): an upload must be **paid by the owner wallet** (so the owner's own signature
  covers the exact code and permission flags) and signed by the contract key, and **one announcement allows one
  upload**: the upload closes the window itself. The v3 code that authorizes the v4 upload does not do this yet, so
  press "Cancel upgrade" right after the v4 upload. From v4 on, an upload emits `pool.upgrade_event` (cancelled), so
  the bot's upgrade alert sends "announcement cancelled" together with "CODE CHANGED" for the same upload.
- Upgrade steps: the same runbook as v3 (`node deploy.js preflight`, owner panel "Announce upgrade",
  `node deploy.js upgrade <contract> https://api.koinos.io --yes`, owner panel "Send prepared upgrade", `confirm`,
  `lockout-test`, then "Cancel upgrade"). The owner panel only accepts this exact build (its fingerprint is pinned in
  `js/pools.js`), and `deploy.js upgrade` only runs over the v3 code (`integration/fixtures/pool-v3.wasm`).

## Price oracle (v2)
`get_oracle(token_a, token_b)` returns two running totals per pool: price of token_a in token_b (and the reverse), as Q64.64
numbers, times the seconds each price held. Each total is 128 bits, split into `*_hi` and `*_lo` (value = hi * 2^64 + lo), and
wraps around at 2^128 on purpose. Read it twice and the time-weighted average price between the two readings is
`((total2 - total1) mod 2^128) / (time_s2 - time_s1) / 2^64`. One trade cannot move that average much over a long window, so it
is a safer price for other apps than the live reserves. `time_s = 0` means the pool had no trade or deposit since v2 yet. Use
windows of many minutes, and check the pool has real liquidity: a nearly empty pool's price is cheap to push around.

## Build and test
```
npm ci --workspaces=false
npm run build   # build/release/pool.wasm + build/pool-abi.json
npm test        # unit tests on the Koinos mock VM
```

## Deploying
Done: the contract was first uploaded on 2026-11-29 at `17JXKTCKbhAemkUnU7414frEXBj2X6DebR` and upgraded in place
since (v2, then v3 on 2026-12-03). An upgrade keeps the same address, every pool and every share. `deploy.js` prepares
upgrade uploads (paid by the owner wallet); normally the owner panel sends them, and `deploy.js send` is the fallback for a
Kondor-signed file (see "v4" above for the steps). For a fresh practice copy, use the local chain tests in `integration/` (they run in CI).

## Trust note
v1 (live on mainnet until the v2 upgrade): on Koinos the contract's key can upload new code to the same address and can sign
transfers of the pool's tokens. Keep that key offline.

v2 (`authorize` override, uploaded with `authorizes_call_contract` and `authorizes_upload_contract` on):
- Tokens leave the pool only when the pool's own code sends them. A transfer signed with the contract key is refused.
- A code upload needs **two keys**: the owner's public `announce_upgrade`, then the contract key's signature on the upload
  (from v4 also: paid by the owner wallet, one upload per announcement; see v4 above).
- The upgrade delay (48 hours up to v4, 24 hours from v5) is **built in but off**: while off, the upload may follow the announcement at once (within 24 hours).
  `enable_upgrade_delay` (owner, one way, can never be undone) switches it on: then uploads are allowed only 24 hours to
  8 days after an announcement (48 hours to 9 days up to v4). From v5 the announcement names the new code's sha256 and
  the upload must carry exactly that code with all three authorize flags on (AB-123); one upload uses it up.
- v5 (AB-115): while the delay is on, a new Share lock named with `set_share_lock` takes effect only when the owner calls
  `accept_share_lock` 24 hours to 8 days later (clearing it stays instant), and the named Share lock may move only the
  shares of the `lock` call the account itself signed in the same transaction.
  Only top-level `lock` operations in the transaction count (one share move per matching lock call); a `lock` reached
  through another contract is not seen, so the Share lock's move is refused there. The bot emails when a Share lock change
  is announced or dropped (`pool.share_lock_announce_event`).
  Each Share lock move keeps a small permanent record (about 120 bytes, paid in mana by the account that locks) so the
  same lock call can't be used twice; nothing deletes these records.
