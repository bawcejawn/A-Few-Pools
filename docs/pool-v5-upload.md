# Pool v5 upload runbook

For the owner, on upload day. It takes pool v4 to v5 at the same address and switches the 24-hour upgrade delay ON **before**
the pools are unpaused, in one sitting (audit AB-100). Every pool, share and claimable balance stays where it is.
Exact commands with the right folder come from Claude on the day. Claude never sends anything and never needs a key.

**Do not start until all of these are true**
- The Koinos core developers have said the chain is safe.
- The follow-up audit has passed this exact build, and the merge gate with the local-chain tests (`pr-check --chain`,
  which includes the v4 to v5 rehearsal) passed on the same commit.
- The live site is deployed from that commit: its Owner page and `js/code-pin.js` must already know the new code's sha256.
- The bot already runs the version that knows v5 (`update-bot.bat`, done before this day). An older bot silently skips the
  v5 event for a waiting fee wallet, so its alerts would have a gap from the first minute.
- The retired Share lock `14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U` still has no locks (Claude reads this: `next_id` is 1).
- The contract watch emails are arriving (`workers/alerts/chain-watch.mjs`, see bot/README.md, "Alert emails").
- You have about an hour. Once step 5 is done, finish through step 8 without a break.

## Steps
1. **Stop the bot and pause the pools.** `stop-bot.bat`, then Owner page: pause swaps and deposits. Taking liquidity out
   keeps working. *Check:* `node deploy.js status <pool> https://api.koinos.io` says `Paused: YES`.
2. **Preflight (read-only):** `node deploy.js preflight <pool> https://api.koinos.io` must end with `PREFLIGHT OK`.
   Compare its "Local build sha256" with the v5 line in `js/code-pin.js`: every character must match.
3. **Owner page: "Announce upgrade".** On v4 the upload window opens at once, for 24 hours. Wait for the alert email
   (about 5 minutes) before you go on. `status` now says the announced code is "not named": expected, because v4
   announcements name no code. (From v5 on it must say `MATCHES BUILD`; `DIFFERENT from this build` means cancel.)
4. **Prepare the upload file.** Plug in the contract key stick and point the script at the key where it is, never copy
   it to the PC: `$env:POOL_KEY = '<stick>\pool-contract.key'` (it lasts only for that PowerShell window). Then
   `node deploy.js upgrade <pool> https://api.koinos.io --yes` writes `upgrade-tx.json`; nothing is sent.
   **Unplug the key stick now.**
5. **Send it:** Owner page, "Send prepared upgrade", choose `upgrade-tx.json`, compare the fingerprint with `js/code-pin.js`,
   approve in Kondor. Only if the page says it saved `upgrade-tx-signed.json` and sent nothing: plug the stick in, run
   `node deploy.js send <that signed file> https://api.koinos.io`, and unplug it again.
6. **Confirm:** `node deploy.js confirm upgrade-tx.json https://api.koinos.io` must say `CONFIRMED`: this build, all three
   flags on, same owner. If step 5 used the signed file, confirm **that** file instead (its transaction id is different,
   so confirming `upgrade-tx.json` would say it was not found). Then press "Cancel upgrade" if the Owner page still shows
   an open announcement.
7. **Switch the upgrade delay ON:** Owner page, the 24-hour upgrade delay button (`enable_upgrade_delay`). One way: it can
   never be switched off again.
8. **Prove it is ON, read-only:** `node deploy.js status <pool> https://api.koinos.io` must show all of these:
   - `upgrade delay (48 h up to v4, 24 h from v5): ON (for good)`
   - `Upgrade announcement: none open`
   - `Paused: YES`, and the right owner
   - `Pending owner: none`, `Waiting fee settings: none`, `Waiting Share lock: none`
   - `Guardian (pause only): none`, `Share lock contract: none`, `Safety limits: off`, `Paused tokens: none`
   - `Fee settings:` the bot's address as fee wallet and as collector, the same as before the upload

   **If the delay does not say ON, do not unpause.** If any other line differs, do not unpause either. Send Claude the output.
9. **Unpause only now** (Owner page: resume), and only if nothing else in the upload order still needs the pause. Then
   start the bot.

## If something goes wrong
- Before step 5's send: press "Cancel upgrade", unplug the stick, stay paused. Nothing has changed on the chain.
- `confirm` does not say `CONFIRMED` (first check you gave it the file that was really sent): stay paused, unplug the stick, send Claude the output. Do not announce again.
- You must stop between steps 5 and 8: the pools stay paused and the stick stays unplugged until the delay is ON.
- An alert email about something you did not do: Owner page "Cancel upgrade", stay paused, and tell Claude.

After this, new pool code can only be uploaded 24 hours to 8 days after a public announcement that names its sha256.
A new fee wallet or collector also waits: 24 hours after you set it, press "Switch the waiting setting on" on the Owner
page (possible for 7 days, until 8 days after you set it). Turning it off works at once.
