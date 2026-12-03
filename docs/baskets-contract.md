# Baskets contract (contracts/baskets)

A small Koinos contract for the Rebalance page. It is **not uploaded yet**. Uploading it is Carl's step, like the pool contract: a new contract key, the upload signed by that key, the mana paid as Carl chooses. Nothing on the site uses it until its address is added to `js/pools-config.js`.

## What it does

1. **Baskets saved per wallet.** Each wallet can keep up to 10 Baskets in slots 0 to 9. A Basket has a name (1 to 40 bytes) and 1 to 10 different tokens whose shares add up to exactly 100%. Only that wallet can save or delete its own Baskets. Saving uses a little of the wallet's mana and costs no fee.
2. **Sponsored Baskets.** Anyone can ask for a Basket to be shown on the page for 1, 2 or 4 weeks.
   - **Payment:** the sponsor pays `price_per_week` × weeks in vUSDT up front. Carl set the price at 10 vUSDT a week to start (2026-12-03), and he can change it with `set_settings`.
   - **Protection:** the sponsor also sends the most they agreed to pay, so raising the price can never charge someone more than they saw.
   - **While waiting:** the payment stays in the contract until the owner decides. Carl chose to approve each one himself (2026-12-03).
   - **Approve:** the payment goes to `fee_to`, and the Basket is shown from that moment for the paid weeks.
   - **Refuse:** the whole payment goes back to the sponsor.
   - **Withdraw:** the sponsor can withdraw a waiting request and get the whole payment back.
   - **Limit:** at most 3 sponsored Baskets are shown at the same time, and approve fails while 3 are running.

## Safety

- **Payments out:** tokens leave the contract only through its own code (a refund or an approval). The contract key alone can't move held payments (`authorize`).
- **Code uploads:** an upload needs TWO keys. First the owner announces it (`announce_upgrade`, a public event), then the contract key signs the upload within 24 hours. This works like the pool with its delay off. After an upload, the owner calls `cancel_upgrade` so the window closes at once.
- **Setup:** `initialize` works only in a transaction signed by the contract key, so the contract can be uploaded ONCE with the overrides already on.
- **Limits:** at most 50 requests can wait at the same time, and each one is listed until it is decided. Someone with about 500 vUSDT could keep all 50 places full (each refusal refunds them), which blocks real sponsors but risks no money. The page says "full, try later" then.
- **Stray tokens:** tokens sent straight to the contract, not through `request_sponsor`, are stuck forever. There is no sweep, on purpose.
- **Owner role:** the owner role moves only when the new wallet signs `accept_owner`.
- **What the page still checks:** the contract stores any 25-byte token address. The page applies its own rules when it shows a Basket:
  - official or KoinDX-listed tokens only (AB-003);
  - the safety card for anything else.

## Deploy order (Carl, on upload day; steps are written out then)

1. Make a new contract key. Keep it offline, like the pool's key.
2. Upload `build/release/baskets.wasm` signed by that key, with `authorizes_call_contract` and `authorizes_upload_contract` ON.
3. Call `initialize` (owner = Carl's owner wallet, pay_token = vUSDT, fee_to = the fee wallet, price 1000000000 = 10 vUSDT a week) in a transaction signed by the contract key.
4. Check `get_settings` and the contract's metadata (both overrides on).
5. Add the contract's address to `js/pools-config.js`. That is a separate PR that turns the page features on.

## Tests

`cd contracts/baskets && npm ci && node scripts/fix-stdin.cjs && npm run build && npm test`. CI runs the same steps in the `pool-contract` job. `integration/baskets.js` runs the deploy order above on a real local chain in the `local-chain` job, then saves, sponsors, approves, refuses, withdraws and tries a refused transfer and a refused upload.
