# Baskets contract (contracts/baskets)

A small Koinos contract for the Rebalance page. It is **not uploaded yet**. Uploading it is Carl's step, like the pool contract: a new contract key, the upload signed by that key, the mana paid as Carl chooses. Nothing on the site uses it until its address is added to `js/pools-config.js`.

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
- **Code uploads:** an upload needs TWO keys. First the owner announces it (`announce_upgrade`, a public event), then the contract key signs the upload within 24 hours. This works like the pool with its delay off. After an upload, the owner calls `cancel_upgrade` so the window closes at once.
- **Setup:** `initialize` works only in a transaction signed by the contract key, so the contract can be uploaded ONCE with the overrides already on.
- **Limits:** at most 100 requests can wait at the same time, and each one is listed until it is decided. Every request pays the request fee, which is never refunded, so keeping the list full costs a spammer that fee for every refused request. This only works while the fee is above 0. If it is full anyway, the page says "full, try later".
- **Reads:** `get_sponsored` and `get_waiting` return up to 25 requests per call (`offset`, `limit`), plus `total`, so a read stays small with 100 in a list. `approve_sponsor` still reads every running Basket (up to `max_active`) to count them. The upload-day check is to measure its mana with 50 running on the local chain.
- **Stray tokens:** tokens sent straight to the contract, not through `request_sponsor`, are stuck forever. There is no sweep, on purpose.
- **Owner role:** the owner role moves only when the new wallet signs `accept_owner`.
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
   - uploads `build/release/baskets.wasm` with `authorizes_call_contract` and `authorizes_upload_contract` ON;
   - calls `initialize`: owner = Carl's owner wallet, pay_token = vUSDT, fee_to = the bot fee wallet `17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ` (Carl's choice, 2026-12-03), 10 vUSDT a week, 50 at once, 1 vUSDT request fee;
   - is paid by the owner wallet and signed by the contract key.
3. On owner.html, press "Send prepared Baskets setup" and choose the file. The page rebuilds both operations itself and refuses the file unless they match exactly: the connected owner wallet, the official vUSDT, the site's `feeTo` and these settings. Compare the fingerprint, then sign in Kondor.
   - If Kondor re-made the transaction, the page saves `baskets-deploy-tx-signed.json` instead of sending. Then `node deploy.js send <that file> https://api.koinos.io` checks it again, adds the contract key's signature and sends it.
4. `node deploy.js confirm <file> https://api.koinos.io` checks the code, the flags and the settings.
5. Add the contract's address to `js/pools-config.js`. That is a separate PR, and it turns the page features on. The page must approve exactly `price_per_week × weeks + request_fee` from the current settings, never a padded amount.

## Tests

`cd contracts/baskets && npm ci && node scripts/fix-stdin.cjs && npm run build && npm test`. CI runs the same steps in the `pool-contract` job. `integration/baskets.js` runs steps 2 to 4 above on a real local chain in the `local-chain` job (including a Kondor-style re-made header and a refused tampered file), then saves, sponsors, approves, refuses, withdraws and tries a refused transfer and a refused upload.
