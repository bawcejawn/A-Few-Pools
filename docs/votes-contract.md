# Roadmap votes contract (contracts/votes)

A small Koinos contract for the thumbs on the Roadmap page (`roadmap.html`, the home page's `?view=roadmap`). Carl asked for it on 2026-12-04 as a simple signal of whether people want the coming items, or whether to pivot. It is **live on mainnet** at the address in `js/pools-config.js` (`votes`), set up and confirmed 2026-12-06 with code `129ef5a9…9c2f`. The fixed code in this folder (RUN 5 audit: AB-104 nested vote, AB-113 saturating totals, AB-116 24-hour upgrade wait, AB-123 announced code; RUN 6: AB-200 fixed rules) replaces it **in place** with `deploy.js upgrade` (see "Upgrade" below), so every vote, opened item, rule lock and the owner role stay.

## What it does

- **One vote per wallet per item:** thumbs up (1), thumbs down (2), or take it back (0). Voting the same way again changes nothing.
- **Only the voter signs its own vote** (`System.checkAuthority` on the voter).
- **Anyone can read the totals:** `get_tallies` takes up to 20 items and returns up, down, the number of voters and the item's rule; `get_vote` gives one wallet's vote on one item and how much it counts.
- **Item ids** are 1 to 32 characters (`a-z`, `0-9`, `-`). The page shows only the ids on its own list (`data-item` on each "Coming next" item).
- **Only items the owner opened take votes** (audit round 3, AB-049). The owner opens an item with `set_rule` (Owner page: "Open this item for votes", one wallet one vote). A vote on any other id is refused, so nobody can vote first on an id and lock its rule. Taking a vote back always works. `get_tallies` says whether each item is `open`; the Roadmap page shows thumbs only on open items. A new coming item needs a new id in `index.html` and the owner opening it.
- Each vote emits `votes.vote_event` (voter, item, choice, weight). Opening an item or changing its rule emits `votes.rule_event`; owner offers and handovers emit `votes.settings_event`; every change of the upgrade window emits `votes.upgrade_event` naming the contract and the owner (AB-052).

## How votes count (a rule per item)

Carl (2026-12-04): one wallet one vote now, and room to weight votes by a token later.

- **Mode 0, the default for every item: one wallet, one vote.** A signal, not a binding poll: someone with many wallets can vote many times, but each vote needs a signed transaction and some mana.
- **Mode 1: token-weighted, advisory.** The owner calls `set_rule(item, 1, token)` (this also opens the item). A vote then counts the voter's balance of that token (the standard `balance_of`), read when the wallet votes. A wallet that holds none can't vote on that item.
- **The rule is fixed the moment the item is opened** (RUN 6, AB-200; the code live before this upgrade allowed changes until the first vote). `set_rule` works once per item; a mistake or a new weighted poll uses a new item id. Why: a vote on a token item calls that token inside the voter's own signed transaction, so the token must be the one the voter saw. The page also reads the rule again just before the wallet opens, and never votes on an item weighted by a token that is not on the official list.
- **Open token items only with official tokens.** The contract accepts any token address in `set_rule`; other sites may not filter it the way our page does.
- **Recount.** Balances can move after a vote (vote, send the tokens to a second wallet, vote again). Anyone can call `recount(voter, item)`: it reads that wallet's balance again and corrects its vote, and a wallet that now holds none loses its vote. Until someone recounts, the same tokens moved between wallets count again, so weighted totals are **advisory** (Carl's decision, 2026-12-05); the page labels them so. Before using any result, press "Check the result of this item" on the Owner page (`js/vote-recount.js`): it finds every voter in the `votes.vote_event` events, counts the balance each wallet holds now, and says not to use the result when a voter is missing or a voter's wallet was used during the count. It sends nothing. Never let a tally start a payment or an upgrade by itself.
- The page shows token amounts for a weighted item only when the token is on the official token list (a fixed list); otherwise it hides that item's thumbs. The Owner page opens one-wallet items; a button for weighted items comes with the first weighted poll.

## Safety

- **The contract never holds or moves tokens.** Token-weighted items only read a balance.
- **Owner** (set once by `initialize`, inside the deploy transaction signed by the contract key). Every owner action must be the owner wallet's own direct call: a contract running inside a transaction the owner signs is refused (AB-041). The owner may open items and set their rules (once per item, when it opens), announce or cancel an upgrade, and hand the role on (`propose_owner`, then `accept_owner` signed by the new wallet, which also cancels any announced upgrade). The owner cannot change or remove anyone's vote.
- **New code needs two keys**, like the Baskets contract: the owner's `announce_upgrade`, and then an upload **paid by the owner wallet** and signed by the contract key. The live code (`129ef5a9…`) allows that upload at once, within 24 hours. The fixed code (RUN 5) makes the announcement name the new code's sha256 and the three authorize flags (AB-123) and opens the upload only 24 hours to 8 days after the announcement (AB-116, always on); the upload must carry exactly that code, once, with all three flags on. One announcement allows **one** upload: the upload closes the window itself (AB-043). This is how other voting styles can be added later without a new address. Votes and totals stay through an upgrade. Keep the contract key offline (USB).
- **Nobody can act as the contract:** it is uploaded with all three permission flags on, and `authorize()` refuses contract calls and transaction use, and allows an upload only as above.
- The Owner page only sends the exact committed build (`VOTES_WASM_SHA256` in `js/pools.js`, checked by a test against `build/release/votes.wasm`) with the page's own ABI, and `initialize` with the connected owner wallet.
- **Never send KOIN or tokens to the contract address:** nothing in the code can send them back.

## Upload (Carl, on upload day; Claude gives the click-by-click steps then)

The same way as the Baskets contract, through `contracts/votes/deploy.js` and the Owner page:
1. `node deploy.js keygen` makes the contract key (`votes-contract.key`) and prints the contract's address.
2. `node deploy.js deploy <owner> https://api.koinos.io` prepares ONE transaction (`votes-deploy-tx.json`): the upload with all three flags on plus `initialize` with the owner, paid by the owner wallet, signed by the contract key. Nothing is sent.
3. On owner.html, press **Send prepared Roadmap votes setup** and choose the file. The page rebuilds both operations itself and refuses the file unless it matches exactly. Compare the fingerprint, then sign in Kondor. If Kondor re-made the transaction, the page saves `votes-deploy-tx-signed.json`; then `node deploy.js send <that file> https://api.koinos.io` checks it again, adds the contract key's signature and sends it.
4. `node deploy.js confirm <file> https://api.koinos.io` checks the code, the three flags, the owner and that the totals can be read.
5. Add `votes: '<address>'` to `js/pools-config.js` in a separate PR. That turns the Owner page's "Open this item for votes" on.
6. On the Owner page, open each Roadmap item that should take votes (its id from `index.html`). Thumbs show only on open items.

## Upgrade of the live contract (RUN 5, AB-124; Carl, on upgrade day; Claude gives the click-by-click steps then)

1. Owner page, "Roadmap votes contract" card: press **Announce Roadmap votes upgrade** (it names this site's build; the live code opens the window at once for 24 hours).
2. `node deploy.js upgrade <votes address> https://api.koinos.io --yes` prepares ONE transaction (`votes-upgrade-tx.json`): this build uploaded over the live contract with all three flags on, paid by the owner wallet, signed by the contract key. It refuses unless the live code is exactly `129ef5a9…` (the code it was rehearsed from) and the window is open. Nothing is sent.
3. Owner page: **Send prepared Roadmap votes upgrade**, choose the file, compare the fingerprint, sign in Kondor (or `node deploy.js send <signed file> https://api.koinos.io` when Kondor re-made the transaction).
4. `node deploy.js confirm <file> https://api.koinos.io`: the new code runs with all three flags, the owner is unchanged and the window is closed.
`integration/votes.js` rehearses this on a local chain (the live code from `integration/fixtures/votes-live.wasm`, upgraded in place; owner, opened items, votes and rule locks kept). The mock VM can't run a token's code during its `balance_of` call, so the re-read after that call in `recount` (mutation M0006) is a guard that only a chain test with such a token could exercise; it changes tallies only.

## Tests

`cd contracts/votes && npm ci --workspaces=false && node scripts/fix-stdin.cjs && npm run build && npm test` (CI: the `pool-contract` job). `integration/votes.js` runs steps 2 to 4 on a real local chain in the `local-chain` job, then checks that votes on items the owner has not opened are refused, opens items, votes, changes and takes back votes, checks that nobody votes for another wallet, runs a KOIN-weighted item with a recount after tokens move, and checks that an upload is refused without the owner's announcement, refused when another wallet pays, allowed when the owner pays and the contract key signs (votes survive), that this upload closes the window and a second one is refused, and that uploads stay refused after `cancel_upgrade`. Page side: `tests/site/votes-setup.test.js` and `tests/site/roadmap-page.test.js`.
