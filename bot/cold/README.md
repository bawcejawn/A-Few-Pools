# Cold owner kit

The owner key of the pool, Baskets and Votes contracts stays on two USB sticks. It is only plugged into the
**signing PC** while that PC's network is **off**. Your normal PC prepares each action and sends it; the signing
PC only signs.

## One-time setup

1. On your normal PC, copy the whole A Few Pools folder (the one with `bot` and `contracts` inside, including
   `bot\node_modules`) to a USB stick, then copy it from the stick onto the signing PC. The signing PC needs Node.js 20+.
2. On the signing PC, turn Wi-Fi off and unplug the network cable.
3. Plug in key stick 1 (say it is `E:`). In PowerShell, in the copied folder's `bot` folder:

   ```
   node cold\cold.js keygen E:\
   ```

   It prints the new cold owner address and saves `cold-owner.key` and `cold-owner-address.txt` on the stick.
4. Copy both files to key stick 2 and keep that stick in a different place. Unplug both sticks.
5. Send the cold address about 20 KOIN for mana (from Kondor).

## Every owner action (about 10 minutes)

1. Normal PC: `node cold\cold.js prepare pool pause --owner <cold address> --out F:\todo.json`, where `F:` is a
   plain (non-key) stick.
2. Signing PC, network off: `node cold\cold.js sign F:\todo.json E:\cold-owner.key`. Read what it shows, type
   `YES`, then unplug the key stick.
3. Normal PC: `node cold\cold.js send F:\todo.signed.json`.

Run `node cold\cold.js` with no command to list every action. Examples: `pool pause`, `pool resume`,
`pool pause-token vUSDT`, `pool set-guardian <address>`, `pool set-limits 25 15 60`, `pool claim-fees KOIN UP`,
`pool set-fee-collector <bot address>`, `pool accept-owner`, `baskets accept-owner`, `baskets fee-to <address>`,
`votes accept-owner`.

## Moving the owner role to the cold wallet

For each contract (pool, Baskets, Votes):

1. In the Owner panel, with your current Kondor owner wallet, propose the cold address as the new owner.
2. Prepare, sign and send `<contract> accept-owner` with the kit.

After the pool handover, the contract switches auto-claim off. Prepare, sign and send
`pool set-fee-collector <bot address>` to turn it back on. After the Baskets handover, its payments go to the
new owner; prepare, sign and send `baskets fee-to <bot address>` if they should keep going to the bot.

The signing script refuses:

- anything not for Koinos mainnet;
- anything not for one of our three contracts;
- anything that is not a contract call;
- anything paid by another wallet;
- a mana limit over 20 KOIN;
- a file that was changed after it was prepared.
