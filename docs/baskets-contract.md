# Baskets contract (contracts/baskets)

A small Koinos contract for the Rebalance page. **Live on mainnet** at `175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch` since 2026-12-04; upgraded in place to v2 (audit round 3, code `8931872a…edeb6a`) on 2026-12-06. v3 (audits 2026-12-09 and 2026-12-11: AB-052, AB-090 direct sponsor calls, AB-094 busy flag; code `1c10ef7e…b8d3`) is built and waits for its upgrade after the re-audit (steps below).

## What it does

1. **Baskets saved per wallet.** Each wallet can keep up to 10 Baskets in slots 0 to 9. A Basket has a name (1 to 40 bytes) and 1 to 10 different tokens whose shares add up to exactly 100%. Only that wallet can save or delete its own Baskets. Saving uses a little of the wallet's mana and costs no fee.
2. **Sponsored Baskets.** Anyone can ask for a Basket to be shown on the page for 1, 2 or 4 weeks.
   - **Payment:** the sponsor pays `price_per_week` × weeks in vUSDT up front. Carl set the price at 10 vUSDT a week to start (2026-12-03), and he can change it with `set_settings`.
   - **Request fee:** each request also pays `request_fee` straight to `fee_to`. It is never refunded, so filling the waiting list costs real money. Carl chose this on 2026-12-03, starting at 1 vUSDT per request. The contract allows 0, but then there is no spam protection. The owner changes it with `set_settings`.
   - **Protection:** the sponsor also sends the most they agreed to pay in total (weeks plus fee), so raising the price or the fee can never charge someone more than they saw.
   - **While waiting:** the payment stays in the contract until the owner decides. Carl chose to approve each one himself (2026-12-03).
   - **Approve:** the payment goes to `fee_to`, and the Basket is shown from that moment for the paid weeks.
   - **Refuse:** the weekly payment goes back to the sponsor. The request fee does not.
   - **Withdraw:** the sponsor can withdraw a waiting request and get the weekly payment back. The request fee does not come back.
   - **Limit:** at most `max_active` sponsored Baskets are shown at the same time (an owner setting from 1 to 100, starting at 50), and approve fails while that many are running. Lowering it never stops a running Basket.

## Safety

- **Payments out:** tokens leave the contract only through its own code (a refund or an approval). The contract key alone can't move held payments (`authorize`).
- **Code uploads:** an upload needs the owner AND the contract key. First the owner announces it (`announce_upgrade`, a public event), then, within 24 hours, an upload **paid by the owner wallet** and signed by the contract key (v2, audit round 3, AB-043: a stolen contract key alone can't upload). One announcement allows ONE upload: the upload closes the window itself. The owner still presses "Cancel Baskets upgrade" right after, to be sure. `deploy.js upgrade` and `send` refuse unless the live code is exactly Baskets v2 (`8931872a…`, AB-091).
- **From v3 (RUN 5 audit, 2026-12-18):** the announcement names the new code's sha256 and the three authorize flags (AB-123); the upload must carry exactly that code, once, with all three flags on. Every upload waits **24 hours** after the announcement and must happen within the next 7 days (always on; AB-116, Carl's choice). The busy flag is keyed by transaction id (AB-144). The announced hash covers the wasm bytecode only, not the ABI text stored with the upload (the ABI moves no money; `deploy.js` builds it from the same build). The upgrade FROM v2 to v3 still follows v2's rules (at once, within 24 hours): v2 ignores the new announcement arguments.
- **Owner actions are direct calls only** (v2, AB-041): `set_settings`, `propose_owner`, `announce_upgrade`, `cancel_upgrade`, `approve_sponsor`, `refuse_sponsor` and `accept_owner` fail when another contract calls them, so a token's code running inside a transaction the owner signs can't act as the owner (the pool's AB-021 rule).
- **Events** (v2, AB-052, AB-047): `baskets.settings_event` on every settings or owner change; `baskets.upgrade_event` when a window opens or closes (announce, cancel, an upload, a handover), naming this contract and the owner, so the upgrade alert sees it. `accept_owner` closes any window the old owner opened.
- **Setup:** `initialize` works only in a transaction signed by the contract key, so the contract can be uploaded ONCE with the overrides already on.
- **Limits:** at most 100 requests can wait at the same time, and each one is listed until it is decided. Every request pays the request fee, which is never refunded, so keeping the list full costs a spammer that fee for every refused request. This only works while the fee is above 0. If it is full anyway, the page says "full, try later".
- **Reads:** `get_sponsored` and `get_waiting` return up to 25 requests per call (`offset`, `limit`), plus `total`, so a read stays small with 100 in a list. `approve_sponsor` still reads every running Basket (up to `max_active`) to count them. The upload-day check is to measure its mana with 50 running on the local chain.
- **Payments arrive in full (v3, red team 2026-12-22):** `request_sponsor` reads its own vUSDT balance before and after the payment and refuses anything but the exact amount, so it always holds at least what the waiting requests are owed, even if the token ever started to keep part of a transfer. Approve, refuse and withdraw do the same for the money going out: exactly the payment must leave, or nothing happens and the request keeps waiting. The trade-off: if the token itself stopped moving exact amounts, these three would wait until it does again or this contract is upgraded, instead of paying one request with money held for another.
- **Stray tokens:** tokens sent straight to the contract, not through `request_sponsor`, are stuck forever. There is no sweep, on purpose.
- **Owner role:** the owner role moves only when the new wallet signs `accept_owner`. From v3 (AB-052) the handover also points `fee_to` at the new owner, so payments never keep going to a wallet the old owner chose; the new owner can set another `fee_to` with `set_settings` afterwards.
- **What the page still checks:** the contract stores any 25-byte token address. The page applies its own rules when it shows a Basket:
  - official or KoinDX-listed tokens only (AB-003);
  - the safety card for anything else.

## The page (built after the upload)

With up to 100 sponsored Baskets plus each wallet's own, the Rebalance page lists Baskets as compact cards in a grid, not one long row. A bar above the cards has:
- a search box that matches a Basket name or a token symbol;
- token chips (click KOIN, UP and so on to show only Baskets holding all the chosen tokens);
- a sort menu: newest, most time left, fewest tokens, or the biggest share of a chosen token;
- tabs for "Ours" (the built-in Baskets), "Sponsored" and "Mine" (the wallet's saved ones).

The cards show 12 at first, with a "Show more" button.

## Deploy order (Carl, on upload day; Claude gives the click-by-click steps then)

Everything goes through `contracts/baskets/deploy.js` and the Owner page, the same way as the pool upgrades:
1. `node deploy.js keygen` makes the new contract key (`baskets-contract.key`). It prints the contract's address. Keep the key offline afterwards, like the pool's key. Never send KOIN or tokens to that address.
2. `node deploy.js deploy <owner> <feeTo> https://api.koinos.io` prepares ONE transaction (`baskets-deploy-tx.json`). Nothing is sent. The transaction:
   - uploads `build/release/baskets.wasm` with all three permission flags ON (`authorizes_call_contract`, `authorizes_transaction_application`, `authorizes_upload_contract`; AB-062: the contract's own address can never pay for a transaction);
   - calls `initialize`: owner = Carl's owner wallet, pay_token = vUSDT, fee_to = the bot fee wallet `17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ` (Carl's choice, 2026-12-03), 10 vUSDT a week, 50 at once, 1 vUSDT request fee;
   - is paid by the owner wallet and signed by the contract key.
3. On owner.html, press "Send prepared Baskets setup" and choose the file. The page rebuilds both operations itself and refuses the file unless they match exactly: the connected owner wallet, the official vUSDT, the site's `feeTo` and these settings. Compare the fingerprint, then sign in Kondor.
   - If Kondor re-made the transaction, the page saves `baskets-deploy-tx-signed.json` instead of sending. Then `node deploy.js send <that file> https://api.koinos.io` checks it again, adds the contract key's signature and sends it.
4. `node deploy.js confirm <file> https://api.koinos.io` checks the code, the flags and the settings.
5. Add the contract's address to `js/pools-config.js`. That is a separate PR, and it turns the page features on. The page must approve exactly `price_per_week × weeks + request_fee` from the current settings, never a padded amount.

## Tests

`cd contracts/baskets && npm ci --workspaces=false && node scripts/fix-stdin.cjs && npm run build && npm test`. CI runs the same steps in the `pool-contract` job. `integration/baskets.js` runs steps 2 to 4 above on a real local chain in the `local-chain` job (including a Kondor-style re-made header and a refused tampered file), then saves, sponsors, approves, refuses, withdraws and tries a refused transfer and a refused upload.

## Upgrade (v2 done 2026-12-06; v3 next, after the re-audit; Carl, on upgrade day; Claude gives the click-by-click steps then)

Before: the upgrade alert must already watch Baskets (AB-047), and the owner wallet signs only owner-page actions until this is live. The Owner page's Baskets buttons need a wallet that owns both Baskets and the pool (today the same wallet); if the Baskets owner role ever moves to another wallet, use `deploy.js send` instead of the page.
1. Owner page: press "Announce Baskets upgrade" (it names this site's Baskets build; on v2 the window opens at once for 24 hours, on v3 it opens 24 hours later for 7 days).
2. `node deploy.js upgrade 175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch https://api.koinos.io --yes` prepares `baskets-upgrade-tx.json`: one upload of this build with all three permission flags on (AB-062), paid by the owner wallet, signed by the contract key. Nothing is sent.
3. Owner page: press "Send prepared Baskets upgrade", choose the file, compare the fingerprint, approve in Kondor (or `node deploy.js send <signed file> https://api.koinos.io` if the page saved a signed file instead).
4. Press "Cancel Baskets upgrade" anyway (v2 already closes the window by itself after one upload; pressing it is harmless).
5. `node deploy.js confirm baskets-upgrade-tx.json https://api.koinos.io`: new fingerprint, three flags on, owner unchanged, window closed. `node deploy.js status 175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch` shows the same any time.
6. Check that the upgrade alert email arrived.
`integration/baskets.js` rehearses this on a real local chain in CI (the live v2 code, `integration/fixtures/baskets-v2.wasm`, upgraded in place: settings, saved Baskets and a held sponsor payment kept, the window closed by the upload; deploy.js refuses older v1 code, AB-091), plus the v2 rules: no payer other than the owner, no upload without the contract key, one upload per announcement.
