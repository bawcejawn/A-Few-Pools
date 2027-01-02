# Cold owner kit

The owner key of the pool, Baskets and Votes contracts lives on two USB "key sticks", encrypted with a
passphrase. A key stick is only ever plugged into the **signing PC**, and only while that PC's network is **off**.
Your normal PC prepares each action and sends it; the signing PC only signs. Files move between the two PCs on a
separate **plain stick** that never holds the key.

Do the pool and Baskets **code upgrades first** (with your Kondor owner wallet, as today), then move the owner role
to the cold wallet. The kit cannot upload new contract code yet; that step will be added before the next upgrade
after the handover.

## What you need

- The signing PC (your spare PC) with Node.js 20 or newer.
- Two key sticks (call them `E:` and `G:`) and one plain stick (`F:`).
- A piece of paper for the passphrase. Keep the paper in a different place from both key sticks.

## One-time setup

1. On your normal PC, download a fresh copy of the code at the commit we name (a zip from GitHub, not your live
   bot folder). Unzip it, then in its `bot` folder run `npm ci`.
2. Check that the copied folder has **no** `bot.key` and **no** `config.json` in it. If it does, stop and tell
   Claude.
3. Copy that folder to the plain stick `F:`, then from `F:` onto the signing PC.
4. On the signing PC, turn Wi-Fi off and unplug the network cable.
5. Plug in key stick `E:` and the plain stick `F:`. In PowerShell, in the copied folder's `bot` folder:

   ```
   node cold\cold.js keygen E:\ F:\
   ```

   Type `OFFLINE` if it asks, then choose a passphrase (10 or more characters) and type it twice. Write it on
   paper. It saves the encrypted `cold-owner.key` on `E:` and `cold-owner-address.txt` on `F:`, and prints the
   new cold address.
6. Plug in key stick `G:` and copy `cold-owner.key` from `E:` to `G:`. Unplug both key sticks and keep `G:` in a
   different place from `E:`.
7. On your normal PC, open `cold-owner-address.txt` from `F:` and send that address about 20 KOIN for mana
   (from Kondor).

**Never plug a key stick into your normal PC.** Without the passphrase the key file is useless, and without the
key file the passphrase is useless: keep them apart.

## Every owner action (about 10 minutes)

1. Normal PC: `node cold\cold.js prepare pool pause --owner <cold address> --out F:\todo.json`.
2. Signing PC, network off, key stick and `F:` plugged in: `node cold\cold.js sign F:\todo.json E:\cold-owner.key`.
   Type `OFFLINE` if it asks, then your passphrase. Read the screen: it is built from what the file really does, not from
   any words in it. A wallet it does not know is marked `<-- NOT a wallet this kit knows`. If anything looks
   wrong, do not type `YES`. Otherwise type `YES`, then unplug the key stick.
3. Normal PC: `node cold\cold.js send F:\todo.signed.json`.

Run `node cold\cold.js` with no command to list every action. Examples: `pool pause`, `pool resume`,
`pool pause-token vUSDT`, `pool resume-token vUSDT`, `pool set-guardian <address>`, `pool set-limits 25 15 60`
(or `0 0 0` for off), `pool claim-fees KOIN UP`, `pool set-fee-collector <bot address>`, `pool accept-owner`,
`baskets accept-owner`, `baskets fee-to <address>`, `votes accept-owner`.

## Moving the owner role to the cold wallet

For each contract (pool, Baskets, Votes):

1. In the Owner panel, with your current Kondor owner wallet, propose the cold address as the new owner.
2. Prepare, sign and send `<contract> accept-owner` with the kit.

After the pool handover, the contract switches auto-claim off. To turn it back on, prepare, sign and send
`pool set-fee-collector <bot address>`. Note that the fees then land in the bot's wallet, which is a hot wallet
(as today). After the Baskets handover, its payments go to the new owner; prepare, sign and send
`baskets fee-to <bot address>` if they should keep going to the bot.

## What the signing script refuses

- anything not for Koinos mainnet;
- anything not for one of our three contracts, or an action the kit does not offer;
- anything that is not exactly one plain contract call;
- anything paid by another wallet, or with a payee;
- a mana limit that is not a whole number, or is over 20 KOIN;
- a file whose parts do not match each other (but anyone can make a consistent file: always read the screen);
- any setting the screen would not show;
- signing while it can still see a network address, unless you confirm the network is off.

The passphrase is not shown while you type it.
