# Links and contract calls for the Koinos Tools picture book (and other sites)

For "Sam's Big Koinos Day" (github.com/bawcejawn/Koinos-Tools, `site/book/`). Checked on `main` 2026-12-06.

## 1. The pool is one contract with many pairs

- Pool contract (mainnet): `17JXKTCKbhAemkUnU7414frEXBj2X6DebR`. Every pair lives inside it; a new pair gets **no new address**.
- A pair is named by its two token addresses (`token_a`, `token_b`, any order in calls). There is no pool id.
- Only the owner can create a pair (`create_pool`, direct call). BUN/FLOUR: see "BUN/FLOUR" below.

## 2. Methods the book may call (stable public interface)

| Method | Arguments | Returns |
|---|---|---|
| `get_quote` (read) | `token_in, token_out, amount_in` | `value`: amount out after the pool fee |
| `get_pool` (read) | `token_a, token_b` | `exists`, reserves, `total_shares`, `fee_bps`, ... |
| `get_shares` (read) | `token_a, token_b, account` | `value`: the account's shares |
| `swap` | `from, token_in, token_out, amount_in, min_out, receiver?` | `value`: amount out |
| `add_liquidity` | `from, token_a, token_b, amount_a, amount_b, min_shares, shares_to?` | `shares, amount_a, amount_b` |
| `remove_liquidity` | `from, token_a, token_b, shares, min_a, min_b` | `amount_a, amount_b` |

ABI: `contracts/pool/build/pool-abi.json` (also served at afewpools.com/contracts/pool/build/pool-abi.json).
Amounts are strings in the token's smallest unit (8 decimals = 100000000 per coin).

**The pool pulls tokens with an allowance.** Put the token `approve` (owner = reader, spender = the pool contract,
value = the amount) in the **same transaction**, before `swap` or `add_liquidity`. That is what afewpools.com does.
`remove_liquidity` needs no approve. Always send a real `min_out` / `min_shares` / `min_a`+`min_b` (from `get_quote` /
`get_pool` minus a little slippage): the call then cancels instead of filling at a worse price.

**Promise:** these six names, their arguments and results stay as they are. A change would come as a new method,
announced first on afewpools.com and in this file. Pool **v4** (built, waiting for Carl's upload) adds
`transfer_shares` and `get_version` only. Its one behaviour change: `receiver` / `shares_to` may not be the pool
contract itself (that would lose the tokens anyway). Nothing the book does changes.

## 3. Link formats (all optional `&ref=book`)

| What | Link |
|---|---|
| Swap box, pre-filled | `https://afewpools.com/swap.html?in=KOIN&out=UP&amount=5` (`from`/`to` also work; symbols any case, or token addresses) |
| Real swap on the Pools page | `https://afewpools.com/?from=<token address>&to=<token address>&amount=5#trade` |
| Liquidity, pool picked | `https://afewpools.com/liquidity.html?pool=BUN/FLOUR&action=add&amount=5` (`action=remove` opens Remove) |
| Swap box inside the book | `<iframe src="https://afewpools.com/embed.html?in=KOIN&out=UP&amount=5" ...>` (code from afewpools.com/swap-box.html) |
| Escrow (Koinos-only OTC) | `https://afewpools.com/escrow.html` (reserved; page not built yet) |
| Cross-chain swap | `https://afewpools.com/cross-chain.html` (reserved; page not built yet) |

Safety rules a link can't get around: swap links pre-fill **official tokens only** (the Tokens page list); anything
else falls back to the default pair. A liquidity link only picks a pool that is already in the pool list. No link
can choose the contract, a receiver or a wallet, and no link sends anything: the reader checks and signs in Kondor.
So BUN/FLOUR **swap** links work only once BUN and FLOUR are on the official list (Carl's choice); the liquidity
link works as soon as the owner creates the pool.

`/swap` and `/liquidity` without `.html` also work on GitHub Pages.

## 4. `?ref=book`

Allowed on every link and harmless. Today nothing counts it: afewpools.com has no server and no tracking. Counting
needs Carl's choice (see the thread "Link the Koinos Tools picture book to A Few Pools").

## 5. BUN/FLOUR

- 2026-12-06: BUN and FLOUR are **not on mainnet**. In the book they live only in practice mode (`site/book/ledger.js`,
  a pretend chain in the browser). Carl first launches both from the Koinos Tools token launch page (template,
  code locked, 0% tax recommended), then creates the pair on the Owner page with the first deposit in one transaction.
- Pair rules: both tokens pass the trusted-source check (template + code locked), but the launch rules want KOIN or an
  official token on one side; BUN/FLOUR is an owner exception for the book.
- The bot ignores BUN/FLOUR (not on KoinDX's list), unless "unlistedAllowed" is switched on.
