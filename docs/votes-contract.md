# Roadmap votes contract (contracts/votes)

A tiny Koinos contract for the thumbs on the Roadmap page (`roadmap.html`, the home page's `?view=roadmap`). Carl asked for it on 2026-12-04 as a simple signal of whether people want the coming items, or whether to pivot. It is **not uploaded yet**. Nothing on the site uses it until its address is added to `js/pools-config.js` as `votes` (a separate PR after the upload).

## What it does

- **One vote per wallet per item:** thumbs up (1), thumbs down (2), or take it back (0). Voting the same way again changes nothing.
- **Every wallet counts the same** (Carl's choice). It is a signal, not a binding poll: someone with many wallets can vote many times, but each vote needs a signed transaction and some mana.
- **Only the voter signs its own vote** (`System.checkAuthority` on the voter).
- **Anyone can read the totals:** `get_tallies` takes up to 20 items; `get_vote` gives one wallet's vote on one item.
- **Item ids** are 1 to 32 characters (`a-z`, `0-9`, `-`). The page shows only the ids on its own list (`data-item` on each "Coming next" item), so votes on other ids do nothing. A new coming item just needs a new id in `index.html`; the contract does not change.
- Each vote emits `votes.vote_event` (voter, item, choice).

## Safety

- **No owner, no settings, no tokens.** Nothing to steal and nothing to misconfigure.
- **Frozen code:** it is uploaded once with all three permission flags on (`authorizes_call_contract`, `authorizes_transaction_application`, `authorizes_upload_contract`), and `authorize()` refuses everything. After the upload nobody, not even the contract key, can replace the code or act as the contract. A bug means a new contract at a new address.
- Because of that, the Owner page only sends the exact committed build (`VOTES_WASM_SHA256` in `js/pools.js`, checked by a test against `build/release/votes.wasm`) with the page's own ABI.
- **Never send KOIN or tokens to the contract address:** they could never leave.

## Upload (Carl, on upload day; Claude gives the click-by-click steps then)

The same way as the Baskets contract, through `contracts/votes/deploy.js` and the Owner page:
1. `node deploy.js keygen` makes the contract key (`votes-contract.key`) and prints the contract's address.
2. `node deploy.js deploy <owner> https://api.koinos.io` prepares ONE transaction (`votes-deploy-tx.json`): the upload with all three flags on, paid by the owner wallet, signed by the contract key. Nothing is sent.
3. On owner.html, press **Send prepared Roadmap votes setup** and choose the file. The page rebuilds the upload itself and refuses the file unless it matches exactly. Compare the fingerprint, then sign in Kondor. If Kondor re-made the transaction, the page saves `votes-deploy-tx-signed.json`; then `node deploy.js send <that file> https://api.koinos.io` checks it again, adds the contract key's signature and sends it.
4. `node deploy.js confirm <file> https://api.koinos.io` checks the code, the three flags and that the totals can be read.
5. Add `votes: '<address>'` to `js/pools-config.js` in a separate PR. That turns the thumbs on.

## Tests

`cd contracts/votes && npm ci && node scripts/fix-stdin.cjs && npm run build && npm test` (CI: the `pool-contract` job). `integration/votes.js` runs steps 2 to 4 on a real local chain in the `local-chain` job, then votes, changes and takes back votes, and checks that nobody votes for another wallet and that an upload signed by the contract key is refused. Page side: `tests/site/votes-setup.test.js` and `tests/site/roadmap-page.test.js`.
