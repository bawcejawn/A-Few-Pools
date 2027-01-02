# Pool v5 upload runbook

For the owner, on upload day. It takes pool v4 to v5 at the same address, names the new Share lock as the **very next** pool
action, and switches the 24-hour upgrade delay ON **before** the pools are unpaused, in one sitting (audit AB-100). Every pool, share and claimable balance stays where it is.
Exact commands with the right folder come from Claude on the day. Claude never sends anything and never needs a key.

**Do not start until all of these are true**
- The Koinos core developers have said the chain is safe.
- The follow-up audit has passed this exact build, and the merge gate with the local-chain tests (`pr-check --chain`,
  which includes the v4 to v5 rehearsal) passed on the same commit.
- The live site is deployed from that commit: its Owner page and `js/code-pin.js` must already know the new code's sha256.
- The bot already runs the version that knows v5 (`update-bot.bat`, done before this day). An older bot silently skips the
  v5 event for a waiting fee wallet, so its alerts would have a gap from the first minute.
- **The new Share lock is already on the chain**, set up and checked (see "Before the day" at the end), and the deployed site
  knows its address. Without it, step 7 can't be done, and naming it after the delay is on takes 24 hours.
- The retired Share lock `14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U` still has no locks (Claude reads this: `next_id` is 1).
- The contract watch emails are arriving (`workers/alerts/chain-watch.mjs`, see bot/README.md, "Alert emails").
- You have about an hour. Once step 5 is done, finish through step 9 without a break.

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
   so confirming `upgrade-tx.json` would say it was not found). This only reads. **Send nothing else to the pool before
   step 7**: the upload closes its own announcement, so there is nothing to cancel. (`confirm` ends with 'Now press "Cancel
   upgrade"', and the page says so too when you announce: skip that this time.)
7. **Name the Share lock: the very next pool action.** Reload the Owner page, Share lock card, "Name the Share lock".
   Compare the address with the one `deploy.js confirm` showed for the Share lock, approve in Kondor. The delay is still off,
   so it works at once. *Check:* `node deploy.js status <pool> https://api.koinos.io` no longer says `Share lock contract: none`
   but shows that address, and `Waiting Share lock: none`. It also prints "If you did not set these yourself after the
   upgrade, stop and send Claude this output": expected from here on, because you just set the Share lock yourself.
8. **Switch the upgrade delay ON:** Owner page, the 24-hour upgrade delay button (`enable_upgrade_delay`). One way: it can
   never be switched off again. If the page warns that the Share lock is not named yet, press Cancel and do step 7.
9. **Prove it is ON, read-only:** `node deploy.js status <pool> https://api.koinos.io` must show all of these:
   - `upgrade delay (48 h up to v4, 24 h from v5): ON (for good)`
   - `Upgrade announcement: none open`
   - `Paused: YES`, and the right owner
   - `Pending owner: none`, `Waiting fee settings: none`, `Waiting Share lock: none`
   - `Guardian (pause only): none`, `Share lock contract:` the new Share lock's address, `Safety limits: off`, `Paused tokens: none`
   - `Fee settings:` the bot's address as fee wallet and as collector, the same as before the upload

   **If the delay does not say ON, do not unpause.** If any other line differs, do not unpause either. Send Claude the output.
10. **Unpause only now** (Owner page: resume), and only if nothing else in the upload order still needs the pause. Then
   start the bot.

## If something goes wrong
- Before step 5's send: press "Cancel upgrade", unplug the stick, stay paused. Nothing has changed on the chain.
- `confirm` does not say `CONFIRMED` (first check you gave it the file that was really sent): stay paused, unplug the stick, send Claude the output. Do not announce again.
- The delay was switched on before the Share lock was named: nothing is lost and nothing is unsafe. "Name the Share lock" then
  only announces it. 24 hours to 8 days later press "Switch the waiting Share lock on". Until then the pool refuses every
  new lock, so locked launches do not work. Send Claude the `status` output before you unpause.
- You must stop between steps 5 and 9: the pools stay paused and the stick stays unplugged until the delay is ON.
- An alert email about something you did not do: Owner page "Cancel upgrade", stay paused, and tell Claude.

After this, new pool code can only be uploaded 24 hours to 8 days after a public announcement that names its sha256.
A new fee wallet or collector also waits: 24 hours after you set it, press "Switch the waiting setting on" on the Owner
page (possible for 7 days, until 8 days after you set it). Turning it off works at once.

## Before the day: the new Share lock
The new Share lock is a new contract at a new address. It is made for this pool and works with v4 and v5, so it goes first.
1. In `contracts\sharelock`: `node deploy.js keygen`, with `$env:SHARELOCK_KEY` pointing at the key stick, never at the PC.
2. `node deploy.js deploy <owner> <pool> https://api.koinos.io` prepares `sharelock-deploy-tx.json`; nothing is sent. Its
   "Code fingerprint" must be the `shareLock` line in `js/code-pin.js`, every character. Unplug the stick.
3. Owner page: "Send prepared liquidity lock setup", choose that file, approve in Kondor. Only if the page saved
   `sharelock-deploy-tx-signed.json` instead: stick in, `node deploy.js send <that file> https://api.koinos.io`, stick out.
4. `node deploy.js confirm <the file that was sent> https://api.koinos.io` must say `CONFIRMED`. Send Claude the address.
5. Claude opens a pull request that puts the address in `js/pools-config.js` (`shareLock`), `js/code-pin.js` (`ADDRESSES`),
   the contract watch and the bot's watch (`LIVE_SHARELOCK`). Merge it, deploy the site, redeploy the alerts worker and
   update the bot. Do this shortly before the pool upload: the Launch page takes locked deposits again as soon as that
   site is live.
