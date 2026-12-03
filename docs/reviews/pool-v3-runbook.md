# Pool v3 upgrade runbook (mainnet)

What v3 adds: the emergency exit (AB-031: `exit_liquidity` pays one token now and keeps a frozen token claimable with
`claim_balance`), the two-step owner handover (`propose_owner` by the owner, `accept_owner` by the new wallet; owner panel
"Move the owner role"), the transaction-application flag (AB-023: the pool's own address can never pay mana) and the fixes in
the round-2 audit. Carl's choices (3 Dec 2026): the **owner wallet (Kondor) pays every upload**; the 48-hour delay stays OFF.

How an upload works now: `deploy.js` only **prepares** a file (`upgrade-tx.json`, paid by the owner wallet, signed by
the contract key). The owner panel button **Send prepared upgrade** checks the file, Kondor adds the owner's signature and
the page sends it. `deploy.js confirm` then checks the result. Every step is rehearsed in CI on a private chain:
`integration/mainnet-runbook.js` (deploy.js steps, including a stale file being refused), `integration/run.js`
(fresh deploy, contract key refused), `integration/exit.js` (frozen-token exit on a real chain), `integration/handover.js`
(owner handover on a real chain) and `integration/page.js`
(the exit and claim buttons).

Pool contract: `17JXKTCKbhAemkUnU7414frEXBj2X6DebR`.

## Before the day
1. The PR that adds **Send prepared upgrade** to the owner panel is merged (it works with today's v2 contract).
2. The v3 PR is **not** merged yet: the site's exit and claim buttons need v3 live first.
3. Recommended: a Harbinger test of Kondor signing an upload transaction (Claude gives the steps).

## On the day (PowerShell, one block at a time)
1. Read-only, no key:
   `cd C:\dev\pool-testnet; git fetch; git checkout claude/v3-pool; git pull; cd contracts\pool; npm install`
   `node deploy.js preflight 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`
   It must end with `PREFLIGHT OK` (live code v2, no pool SHORT, enough owner-wallet mana for 2 uploads). Otherwise stop.
2. Stop the bot: `stop-bot.bat`.
3. Owner panel on afewpools.com: **Announce upgrade**, sign in Kondor. This opens a 24-hour upload window: do steps 4-9
   within it.
4. Plug in the USB stick: `$env:POOL_KEY="E:\pool-contract.key"` (your drive letter), then
   `node deploy.js upgrade 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io --yes`
   It prints `Prepared (NOT sent)` and a code fingerprint. Compare it with the one Claude gives you in chat.
   **Do not use the owner wallet for anything else until step 5 is done**: any other owner transaction makes the file
   out of date (nothing bad happens, the page just refuses it and you repeat step 4).
5. Owner panel: **Send prepared upgrade**, choose `C:\dev\pool-testnet\contracts\pool\upgrade-tx.json`. The page must show
   the pool contract, your owner wallet as payer, the same fingerprint and "call, upload, transaction on". Press
   **Confirm in Kondor** and approve. (If the page says the file is out of date, repeat step 4.)
   Kondor may re-make the transaction with its own mana limit (seen on 3 Dec 2026). The page then checks that nothing
   else changed and saves `upgrade-tx-signed.json` in Downloads WITHOUT sending it. In that case, with the USB stick in and
   `POOL_KEY` set: `node deploy.js send <Downloads>\upgrade-tx-signed.json https://api.koinos.io` (it checks the file
   again, adds the contract key's signature and sends it), and in step 6 confirm that file instead.
6. `node deploy.js confirm upgrade-tx.json https://api.koinos.io` must end with `CONFIRMED`.
7. Owner panel: **Cancel upgrade**, sign.
8. `node deploy.js lockout-test 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`: two `PASS` lines.
9. Gate test: **Announce upgrade**; `node deploy.js reupload 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io --yes`;
   **Send prepared upgrade** with `reupload-tx.json`; `node deploy.js confirm reupload-tx.json https://api.koinos.io`
   (`CONFIRMED`); **Cancel upgrade**.
10. **Unplug the USB stick.** `Remove-Item Env:POOL_KEY`.
11. Merge the Terms 1.6 PR first, then the v3 PR right after, when Claude says so (so the exit button never goes live
    under the old Terms). Wait about 2 minutes, open afewpools.com: the
    "Remove" tab shows "Emergency exit".
12. `node deploy.js status 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`, then start the bot (`resume-bot.bat`).
    Send Claude the outputs of steps 1, 4, 6, 8, 9 and 12.

Owner handover (after v3 is live, only if the owner wallet must change): owner panel "Propose new owner", then the new
wallet connects and presses "Accept owner role" right away (a thief who still holds the old wallet can overwrite a
proposal, so do both steps back to back). The auto-claim setting is switched off by the handover: set it again. The
contract key on the USB stick is NOT handed over: an upgrade still needs both the new owner's announcement and that key.
Never propose a contract address; cancel a proposal that is not accepted soon.

Do NOT switch the 48-hour delay on. No pool creation or owner-fee claims until v3 is live (Carl, 3 Dec 2026).
