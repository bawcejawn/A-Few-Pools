# A Few Pools trading bot (Windows)

What it does, every Koinos block (~3 seconds) once it runs on your PC:

1. **Buys VHP below burn.** When the KoinDX VHP/KOIN pool gives at least **1% more VHP than burning**, it buys the amount that gives the **most extra VHP** (never more than what's spendable above the **100 KOIN reserve** and the mana reserve). Every buy carries an on-chain minimum: it can never get less VHP than burning. All VHP goes straight to your **producer address**. When a KOIN loop is also paying, **loops go first** while the best one pays 1+ KOIN (`loops.loopsFirstMinKoin`), because a loop gives its KOIN back and can run again; the buy waits a few seconds for loops to dry up. Below that, extra VHP vs burning and extra KOIN are compared **1:1**. While loops are paying (a 1+ KOIN loop in the last 30 min, `loops.floatHoldMin`), VHP buys leave a **loop float** of 1,000 KOIN (`loops.floatKoin`) so loops keep their capital, unless the VHP gap is 15%+ (`loops.floatOverrideEdgePct`). When loops are quiet, idle KOIN goes to VHP. (`"compareVhpAndLoops": false` in config.json turns the comparison off.)
2. **Runs loops**: KOIN first, biggest margin first, down to no margin; then loops from other tokens it holds (UP). One transaction per loop with an on-chain minimum above what goes in: it makes money or it doesn't happen.
3. **Claims and reinvests your 10% owner fees** once they pass $5 (only fees go into pools: the KOIN side comes from KOIN fees only, never from loop profits or your deposits; KOIN is never sold except into VHP above the burn rate). LP shares go to your **liquidity wallet**.
4. **Emails you** (through GitHub) for: the 8 AM daily summary, top-up needed, a VHP buy that wants more KOIN than the bot has, low mana, and the monthly proof report.

Safety: Bot Guard (only the exact amount the bot approves per trade can leave its address), checks every trade's pools against your other nodes, single-instance lock, STOP file / pause from your phone.

---

## Sunday night setup (about 45 minutes)

Do these in order. Each step says what you should see.

### 1. Your node's API
In the folder where your Koinos node lives (the one with `docker-compose.yml` and `.env`), open PowerShell (Shift + right-click → "Open PowerShell window here"):
```
docker compose ps
```
Look for a line with **jsonrpc** and a port like `0.0.0.0:8080->8080` (or `127.0.0.1:8080`). Send me that output.
- No jsonrpc line? Open `.env` in Notepad, find `COMPOSE_PROFILES=` and add `jsonrpc` (for example `COMPOSE_PROFILES=block_producer,jsonrpc`), save, then run `docker compose up -d`.
- Test it: open http://127.0.0.1:8080 in a browser. Any answer (even an error page) means it's up.
- Your other two nodes: same check; note each one's port. Nothing needs to be opened on your router.

### 2. Install and get the bot files
1. Install **Node.js 20 or newer** (LTS) from https://nodejs.org.
2. Download this repo (green **Code** button → **Download ZIP**) and unzip it somewhere permanent, e.g. `C:\koin-chart`.
3. In `C:\koin-chart\bot`, open Command Prompt and run:
   ```
   npm ci --workspaces=false
   copy config.example.json config.json
   ```

### 3. Wallets (all separate)
| Wallet | Made where | Purpose |
|---|---|---|
| Producer (`1DAHm…Brd`) | already yours | only receives VHP |
| Owner/admin | Kondor, new account | owns the pool contract, creates pools |
| Liquidity | Kondor, new account | holds your pool shares |
| Bot | `npm run keygen` (below) | runs everything |

```
npm run keygen
```
It prints the **bot address** and saves its key in `bot.key`.

### 4. Settings (`config.json`, open in Notepad)
- `"rpc"`: your main node first, the public nodes after it, e.g. `["http://127.0.0.1:8080", "https://api.koinos.io", "https://api.koinosblocks.com"]`
- `"verifyRpc"`: your other two nodes, e.g. `["http://127.0.0.1:8081", "http://127.0.0.1:8082"]` (every trade is cross-checked against these)
- `"pollMs"`: `3000` (every block, it's your own node now)
- `"fees"` → `"liquidityWallet"`: your liquidity wallet address
- Leave `"mode": "paper"` for now.

### 5. Alert emails (so the bot can email you)
Since 2026-12-11 the bot emails you through a small Cloudflare worker (`workers/alerts/`), not GitHub. A **live** bot
refuses to start without a way to email (the upgrade alert, audit AB-067).
1. Cloudflare dashboard → **afewpools.com** → **Email** → **Email Routing** → turn it on, then **Destination addresses**
   → add your inbox and click the link in the email Cloudflare sends you.
2. In the repo's `workers\alerts` folder: `node setup-alerts.mjs --to <your inbox> --bot C:\koin-chart\bot`. It uploads the
   worker, gives it your inbox and a new random secret (never shown), writes `"alerts": { "url", "secret" }` into
   `config.json` (backup kept) and sends a test email. The worker only ever emails that one inbox, at most 20 an hour.
   It runs the one wrangler version pinned in `workers\alerts\package-lock.json` (never `npx`).
   It also sets up the **remote pause**: a `pause.key` in the bot folder (back it up with your other keys), its public
   half in `config.json` (`"pause"`) and in the worker, and a first signed "running" decision. And an `alert.key` in the
   bot folder (back it up too): the bot signs its heartbeats and upgrade alerts with it, so the worker can tell them
   from anyone who only has the alerts secret.
   **Updating from a version without `alert.key`** (the 15 Dec audit fixes): 1. update the bot (`update-bot.bat`) to the
   new commit and start it (until step 2 its log says once that `alert.key` is missing: expected); 2. run
   `setup-alerts.mjs` again with the same `--bot` folder (it uploads the new worker, makes `alert.key` there and gives the
   worker its public half; the alerts secret changes too); 3. restart the bot (stop-bot.bat, close its window,
   start-bot.bat). Between step 2 and 3 the worker may refuse a heartbeat or two: harmless.
3. The bot sends the worker a heartbeat every 30 minutes (never an email). The worker emails you when the bot has been
   quiet for 2 hours or its upgrade watch has had no good check for 2 hours, and once a day a short "Daily check" email:
   if that daily email stops coming, the worker itself is broken.
   The worker also checks the pool, Baskets, Roadmap votes and liquidity lock contracts itself every 5 minutes
   (`workers/alerts/chain-watch.mjs`, read-only), so an upgrade announcement, a code upload, an owner change or a change
   of the pool's fee wallet, Share lock, guardian, fees, pause or limits is emailed even while the bot is off. It also
   emails when the contract code of KOINDX, vETH, vUSDT, vUSDC or FLOUR changes. It warns, it can't stop anything: with a contract's upgrade delay off, new code can land in
   the same transaction as its announcement, and the email comes after it.
   To update only the worker's code, from an up-to-date copy of merged `main` (keys, secrets and the bot stay as they are, no restart): in `workers\alerts`, run
   `npm ci --ignore-scripts` and then `node node_modules\wrangler\bin\wrangler.js deploy`.
The bot makes no automatic GitHub calls at all (emails, heartbeat and pause all go through the worker).
Limits to know: whoever has the alerts secret from `config.json` can send junk emails (after 20 an hour you get one
"held back" email), but can't fake a heartbeat or crowd out the bot's signed upgrade alerts (they have their own
allowance); keep `config.json` private and re-run setup-alerts.mjs if it ever leaks. A signed "running" decision lasts
7 days: the bot warns a day ahead, then pauses until you run `remote-pause-off.bat` again, so whoever controls your
Cloudflare account can hold back a newer pause for at most that long. `stop-bot.bat` on the PC always works. Your PC
clock must be right to within a minute for the worker to take a pause decision (Windows: Settings > Time > Sync now).

### 6. Fund the bot, turn on the guard, back up
1. Send **a few hundred KOIN** to the bot address from your wallet. (New KOIN arrives with little mana; it recharges over ~5 days, so fund early.)
2. Turn on the Bot Guard (once):
   ```
   install-guard.bat
   ```
   Type `YES`. It should end with **Bot Guard is ON.**
3. Back up to your USB stick:
   ```
   backup-bot.bat
   ```
   Choose a password (12+ characters, keep it in your password manager, not on the USB). Copy the `.kcbak` file from `bot\backups` to the USB stick.

### 7. First live test (small)
In `config.json` set `"mode": "live"`, then double-click **start-bot.bat**. You should see:
- `Bot Guard is ON`
- the bot's balances and node
Then message me; we'll watch the first VHP buy / loop together. If anything looks wrong: **stop-bot.bat** (or close the window).

### 8. Make it start by itself
```
install-autostart.bat
```
From now on the bot starts when you log in to Windows (after a restart too). `remove-autostart.bat` undoes it.

### 9. Deploy the pool contract (in `C:\koin-chart\contracts\pool`)
```
npm ci --workspaces=false
node deploy.js keygen
```
Send ~100 KOIN to the contract address it prints (for mana). Wait a few minutes, then:
```
node deploy.js deploy <your owner/admin address>
```
It ends with **Done. Pool contract … is owned by …**. Send me the contract address (I switch the pools page on), then move `pool-contract.key` to your USB stick and delete it from the PC.

Then on https://afewpools.com/pools.html with the **owner/admin** wallet: create the 5 pools, set auto-claim to the bot address, and from the **liquidity** wallet add the first $100 to each.

### Monday: fill to 30,000
After you've looked at the first live trades, send the rest of the KOIN to the bot.

---

## Everyday

| To… | Do this |
|---|---|
| Stop trading now | `stop-bot.bat` (resume: `resume-bot.bat`) |
| Peg protector on / off (vUSDT/vUSDC band check) | `peg-protector-on.bat` / `peg-protector-off.bat` (ON by default; OFF makes data\PEG-PROTECTOR-OFF, ON deletes it; no restart: ON stops the next cross trade at once, OFF applies at the next pool scan; the bot log says which) |
| Pause from anywhere (remote pause) | `remote-pause-on.bat` / `remote-pause-off.bat` in the bot folder. Each signs a decision with `pause.key` and stores it on the alerts worker; the bot reads it within about 3 minutes and checks the signature against `"pause": { "publicKey" }` in `config.json`, so nobody without `pause.key` can pause or resume it. Only a NEWER decision counts (the bot remembers the newest in `data/remote-pause-seen.json`); a pause always counts. A "running" decision lasts 7 days (`"pause": { "runningDays": 1 to 30 }` in `config.json` changes that), then the bot pauses until you run `remote-pause-off.bat` again (it warns a day ahead in the log and by email). The bot stays paused until it has read a good decision, and pauses again if it can't reach the worker for an hour. `node src\remote-pause.js status` shows the current decision. |
| Take some tokens out (e.g. UP to your wallet) | close the bot, then `.\withdraw-bot.bat <token> <amount or all> <your wallet address>` (token: KOIN, VHP, vETH, vUSDT, vUSDC, UP, RLE, DRUGS, KOINDX or MK; add `--dry` to only look). It sends only that token; with the Bot Guard off it refuses a token whose contract code is not the one the bot checked (its code would run with the bot's key); you type the address's first 6 and last 6 characters to confirm. An address with contract code (a token, pool or Baskets) is refused. Then start-bot.bat. KOIN can only move as fast as the bot's mana allows |
| Emergency: bot.key may be stolen | close the bot, then `.\rescue-bot.bat <address of a NEW wallet>` (add `--dry` to only look first, `--watch` to keep sending KOIN as its mana refills). It moves every token to that address (also kept and claimed fee tokens, RLE, DRUGS, KOINDX, MK and every token the loops have traded; with the Bot Guard off, a token whose code was not checked goes last, after the KOIN); an address with contract code is refused (also a smart-contract wallet: use a plain new wallet); you type the address's first 6 and last 6 characters to confirm |
| See how it's doing | https://afewpools.com/bot.html |
| Restore after a PC failure | install Node + repo again, drag the `.kcbak` onto `restore-bot.bat` |
| Update the bot | stop it, then `.\update-bot.bat <commit id> <sha256>` with the two values from the release notes. It installs only that exact commit, only if the download (GitHub's zip of that commit, codeload.github.com/bawcejawn/A-Few-Pools) has the SHA-256 you pasted and GitHub confirms the commit is on main (merged code; a fork or unmerged pull request is refused) and that it is not older than the version installed now (going back needs `--downgrade` added at the end, and nothing older than the updater's oldest allowed version is ever installed, even without `data\installed.json`); files the new version no longer has are removed from `src` (and any file an earlier update installed); `bot.key`, `config.json`, `data` and `backups` are never touched |

## Settings reference (`config.json`)

| Setting | Default | Meaning |
|---|---|---|
| `reserveKoin` | 100 | KOIN always left in the bot |
| `vhp.alertEdgePct` | 5 | Live bot only: emails you within seconds when VHP is this % cheaper than burning **and the bot can't fill the best buy itself** (the email says how much KOIN to top up). One email per opening; it replaces the top-up email for that gap. Not sent while the bot is paused, in paper mode, or with `vhp.enabled` off. 0 = off (then the plain top-up email is used, as before). On by default after an update |
| `vhp.alertEveryMin` | 60 | At most one VHP alert email (and no top-up email) per this many minutes, also across restarts |
| `loops.loopsFirstMinKoin` | 1 | A KOIN loop paying at least this goes before a VHP buy |
| `loops.bankrollKoin` | 500 | KOIN always left in the bot for loops; VHP buys never spend it |
| `loops.floatKoin` | 1000 | KOIN a VHP buy leaves in the bot for loops (only while loops are paying) |
| `loops.floatHoldMin` | 30 | How long after the last 1+ KOIN loop the float is held |
| `loops.floatOverrideEdgePct` | 15 | A VHP gap this big may use the loop float too |
| `loops.alsoStart` | vETH, vUSDT, vUSDC | Loops also start from these tokens when the bot holds them (profit stays in that token). `[]` turns it off |
| `loops.pegged` | [[vUSDT, vUSDC]] | Tokens counted 1:1 as one: a loop from vUSDT may end in vUSDC (and back), which also trades the peg gap |
| `loops.pegBandPct` | 10 | Used only while the peg protector is ON (the default; `peg-protector-off.bat` turns it off, and then vUSDT/vUSDC always count 1:1, however far apart). Loops keep closing vUSDT/vUSDC gaps through a normal depeg. Those tokens count 1:1 only while KoinDX's prices for them are within this % of each other (checked with every pool scan). Outside it, or with a price missing or KoinDX unreachable, a loop must end in the token it started from. KoinDX prices come from the Koinos pools themselves, so this limits how far apart the two pools can be when the bot treats them as equal; it does not see a depeg elsewhere that hasn't reached Koinos yet |
| `loops.maxHops` | 5 | Longest loop (pools per trade) |
| `loops.revisitTokens` | true | A loop may pass a token twice (and go back out through a pool it went in through), so price gaps between two pools of the same pair are found. It still starts and ends in KOIN with an on-chain minimum |
| `manaReserveKoin` | 5 | Mana kept back for the next transactions |
| `lowBalanceKoin` | 10000 | Email below this |
| `vhp.minEdgePct` | 1.0 | Buy only when the pool beats burning by at least this % |
| `vhp.stopEdgePct` | 0 (off) | Buy only down to this gap instead of all the way to the 1:1 burn, so each KOIN goes in at a better price and the rest waits for the next opening. Keep it below `vhp.minEdgePct`. 0 = buy all the way down, as before |
| `vhp.richStopEdgePct` | unset (off) | When the bot is flush (mana above `vhp.richManaPct` % of its KOIN **and** KOIN above `vhp.richKoin`), buy down to this gap instead of `vhp.stopEdgePct`. 0 = all the way to 1:1 |
| `vhp.richManaPct` | 70 | Mana, as % of the bot's KOIN balance, above which the bot counts as flush |
| `vhp.richKoin` | 20000 | KOIN balance above which the bot counts as flush. A big flush buy uses mana, so the next opening may use `vhp.stopEdgePct` again: switching between the two is normal |
| `vhp.slippagePct` | 0.5 | Price movement allowed before a buy cancels (never below burn) |
| `loops.minProfitKoin` | 0.0005 | Smallest loop worth running (in KOIN value) |
| `loops.keepProfitPct` | 50 | A loop cancels unless it keeps at least this share of the expected profit |
| `loops.batchMax` | 8 | Every-block mode only (your own node first in "rpc"): up to this many loops that pay at the same moment go out in one transaction (loops from any start token the bot holds; the worth-most first), each with its own on-chain minimum, so a burst of gaps closes in a few blocks instead of one loop per block. If the chain refuses a group, nothing is parked: the best loop is sent alone at once, one loop per transaction continues, and groups are tried again by themselves after a pause that doubles with each refusal in a row (`loops.groupPauseMin`, or `loops.failCooldownMin` when not set, then 2x, 4x ... at most `loops.batchMaxPauseHours`, 24). Never needs a restart. `1` = one loop per transaction (the old way). |
| `loops.batchMaxHops` | 20 | Most swaps (hops) in all the loops of one transaction, so it stays well inside one block's compute (287.5M; one hop measured ~3-6M, up to ~8M through pool v5). |
| `loops.gapLogKoin` | 1 | A loop gap worth this much KOIN or more that another bot took is logged as `GAP LOST` (who took it, how many blocks after it opened, and why it wasn't ours). The amount is what the other trade really netted (read from its token transfers, valued in KOIN), with the price the bot had put on the gap beside it; only when its transfers can't be read is the bot's own price used. Smaller ones are only counted in the watching line ("gaps since start"). |
| `loops.chainExtras` | false | `true`: when several loops pay at once, the best loop goes ALONE in one transaction and the rest go in a second transaction right behind it (the next nonce), sent as soon as the node has taken the first, without waiting for its block (about 7 s). The node checks the second one on the pools before the first, so a loop through any pool of the best loop is not put in it (it goes next round, priced on the pools as the best loop left them). The best loop is never sunk by a small loop whose pool moved, and the small ones lose no block. Needs a node that counts pending nonces (current Koinos does; api.koinos.io answers `mempool.get_pending_nonce`). A node that refuses the second one turns this off by itself for 6 h; nothing is parked or lost (only that send is refused, no mana used). |
| `loops.groupPauseMin` | (1 after a refused second transaction, else `loops.failCooldownMin`, 30) | Minutes groups wait after one is refused (doubling while refusals repeat). A refusal costs no mana; `1` keeps the loops of a burst going out together. |
| `loops.spreadRpc` | other `rpc` + `verifyRpc` nodes, then api.koinos.io and api.koinosblocks.com | Once the first node has taken a transaction, the same signed transaction is also handed to these nodes, so more block producers hear of it sooner (each producer puts first the copy it heard of first). Never sent before the first node took it; answers are ignored; the copies are one transaction, so it can land at most once. `[]` = off |
| (loop lost a race) | | A loop that reverts in its block because another trade got there first is NOT parked: it is priced again next block and goes only if it still pays. The same loop reverting in a row (within 10 min) is parked 2 min, then `loops.failCooldownMin`. |
| `loops.gapAlertKoin` | 10 | A lost gap this big also sends the neutral "a note for you" email (at most every 2 hours; the details stay in the window). |
| `loops.otherBotQuietHours` | 6 | When the other loop bot hasn't traded for this long while the pools are moving, the window says it is probably offline, and one email tells you. |
| `loops.watchBots` | the other loop bot's 2 addresses | Payer or swapper addresses of other loop bots, read from the blocks the bot already reads (only when it checks every block, which it does with its own node; otherwise lost gaps can't be told apart and the other bot isn't watched). |
| `loops.soloSharePct` | 80 | A loop worth this share (%) or more of its group's total goes ALONE in its own transaction; the smaller loops wait for the next round. One transaction is all-or-nothing, so a small loop whose pool just moved would otherwise sink the big one (2026-12-21). After any group reverts in its block, the next send is the best loop alone. `0` = off |
| `loops.fastLaneKoin` | 100 | When pools move in a block, the short KOIN loops through them are priced first; one paying this much KOIN or more is checked as usual and sent alone at once, and the other loops follow in the second transaction (`loops.chainExtras`) or the next round. `0` = off (2026-12-31). |
| `loops.manaRichKoin` | 50000 | While the bot's mana is above this, loops down to `loops.manaRichMinKoin` are taken too; at or below it the normal `loops.minProfitKoin` is back the next block. `0` = off (Carl, 2027-01-01). |
| `loops.manaRichMinKoin` | 0.0001 | The lower loop minimum (KOIN value) used while mana is above `loops.manaRichKoin`. Each such loop must still return what it put in plus `keepProfitPct` of its profit, or its transaction reverts. |
| `loops.manaRichAlone` | false | `false`: a loop under the normal minimum is never sent on its own; it rides only in the second transaction (`loops.chainExtras`) behind a loop that pays the normal minimum, and only with loops like itself, so it can never sink a bigger one. `true`: it may also be sent on its own. Note: these extra sends use mana, so mana tends to stay near `loops.manaRichKoin`, and mana also caps how much KOIN one loop can put in. |
| `loops.manaRichEverySec` | 60 | With `loops.manaRichAlone` on, a transaction that holds only loops under the normal minimum goes at most this often (seconds; `0` = no spacing). Each send keeps the bot busy until its block (about 6-16 s), and a big gap must not wait behind dust more often than that. Loops that pay the normal minimum are never held back by it (2027-01-02). |
| `loops.checkReadMs` | 5000 | The loop profit check reads the bot's KOIN balance from the first `rpc` node only, before and after a loop. Each read waits at most this long; when one is missing, the check uses the KOIN moves in the loop's own block receipt (a loop whose send timed out and landed later is always checked that way), and with neither it books 0 and says so. |
| `loops.batchSharedPools` | true | Loops that go through a pool an earlier loop in the same transaction already uses may ride too: each is priced and sized again on the pool as the earlier loops leave it, and joins only if it still pays its minimum. If a loop is left out at sending, later loops priced on its moves are left out too. `false` = loops in one transaction never share a pool (the old rule). |
| `loops.trialMaxKoin` | 25 | Only when `loops.trialLoops` is above 0 (off by default; Carl chose full size from the first loop on 2026-12-15): a new token (DRUGS, KOINDX, MK, or any token the bot first trades more than a day after code pins started) trades small at first: loops through it put in at most this much (KOIN value). A token with no price is not traded while on trial. |
| `loops.trialLoops` | 0 (off) | How many landed transactions through a new token end its trial (a group counts once; only one loop through a token on trial goes per transaction). `0` = no trial sizes (the default). |
| `loops.trialHours` | 24 | A trial also lasts at least this many hours after the token was pinned, however many transactions went through it. |
| `loops.codePins` | {} | Code pins: every token a loop goes through, and the KoinDX router and pairs its swaps run, has its contract code fingerprint recorded the first time (`data/code-pins.json`) and read again before every trade, Bot Guard on or off. If it changes, the bot stops trading through it and sends an alert (a damaged pins file is kept as `code-pins.json.bad` and every token starts again on trial); it never pauses anything in your pools. If the new code was checked and is safe, put `"<token id>": "<new fingerprint>"` here (the bot's log line gives both). |
| `loops.includeUnlisted` | false | Route through unlisted tokens too (live: only with the Bot Guard on) |
| `loops.minPoolKoin` | 200 | A pool that KoinDX values under `loops.minPoolUsd` (or at $0) still joins loops when it holds this much in KOIN value (from its reserves). 0 = off |
| `loops.sweepMin` | 10 | Every this many minutes, on your own node, read every usable KoinDX pool on chain in the background, so a gap KoinDX's stale numbers hide is found. 0 = off |
| `loops.codeTokens` | true | Code scan: a token on no list may join the loops only if its code is exactly the checked KoinCity token template (the code UP, RLE and most KoinCity tokens run). Each token is scanned before it joins, re-scanned every 30 minutes, and again right before every loop trade that uses it; changed or unreadable code keeps it out. `false` turns it off. |
| `fees.claimUsd` | 1 | Claim owner fees once they're worth this (one transaction for all pools; if the chain refuses it, the bot claims pool by pool and skips a refused pool for 24 hours, with an email) |
| `ownPools.contract` | live pool | Your pool contract. While its owner switch is paused (swaps and deposits stopped), the bot reads that from your node (every 10 s at most) and leaves your pools out of loops, fee swaps and reinvesting: nothing is sent, refused or parked. Owner fees are still claimed. One line in the log when it pauses and when it is unpaused; no restart needed |
| `fees.liquidityWallet` | | Where reinvested LP shares go |
| `fees.reinvestEveryMin` | 60 | How often waiting fee tokens (claimed owner fees and website swap fees in your pools' tokens) are put into your pools, even when no owner fees are claimed |
| `fees.reinvestMinKoin` | 20 | One liquidity add is sent only when it is worth at least this much KOIN (valued with your own KOIN pools), so small amounts never cost mana. `fees.compound: false` (or `fees.enabled: false`) switches reinvesting off. An add the chain refuses is retried after 6 hours |
| `aggFees.enabled` | true | Book the 0.1% fee that website swaps send to the bot. A fee in a token one of your pools holds (vETH, vUSDT, vUSDC...) goes into your pools; KOIN fees are earned KOIN for the KOIN side of those adds; UP, vETH, vUSDT, vUSDC fees are always kept (see `keepTokens`); any other token is converted to KOIN. A fee counts only when the token's own transfer event in that swap confirms it (one per swap). Fees are found in public-node history, then each fee transaction is read again from the first `rpc` node only (put your own node first; it needs its transaction and block store, which a standard Koinos node has) and only what that copy shows is booked, once its block is final and on the main chain, in chain order and never twice (a fee older than the last booked one is never booked). If that node can't answer, booking waits and tries again (email after a day); a transaction it lacks for 6 hours, or can't confirm for 3 days, is skipped: its tokens stay in the wallet, unbooked |
| `upgradeWatch.enabled` | always on | Can't be switched off any more (audit AB-067; it only reads): `false` is ignored and the log says so. Emails you when the pool, Baskets, Roadmap votes or liquidity lock contract gets an upgrade announcement or cancellation, the 48-hour delay is switched on, new code is uploaded, or its code hash or permissions change (also while the bot is paused). A pause or resume of the whole contract, a change of the Baskets or Roadmap votes settings (where payments go, prices) and new voting rules are alerts too, one email per check with the state now; token pauses, limits and lowered fees come in one summary email. It reads each contract's own history AND its owner's history (the owner pays every upload). It always watches the live pool, even if `ownPools.contract` names another one. The first check sends "... upgrade watch is ON" so you know the emails work; if it can't check (or email) for over an hour it emails "... upgrade watch is NOT working". The emails go out through the bot's GitHub notifier: a **live** bot with no GitHub token refuses to start, and a paper bot logs a warning every hour. The heartbeat shows `upgradeWatch` (can it email, last good check, which contracts fail). |
| `upgradeWatch.everyMin` | 5 | How often it checks |
| `aggFees.minConvertKoin` | 1 | A fee token is sold for KOIN once its waiting fees are worth this much KOIN. All ready piles go in one transaction (mana is not spent, it recharges). KOIN fees need no conversion |
| `aggFees.refMinutes` | 240 | Before a fee token is sold, the bot learns its price: it needs readings from your own node (the first `rpc` node) spread over at least this many minutes (one every 15+ minutes, the last 24 hours; 8 of them for the default 4 hours). After a pause of more than a day it learns the price again. 0 turns this check off (not recommended) |
| `aggFees.maxBelowRefPct` | 5 | A fee token is not sold while its price now (read for 1% of the pile) is more than this % below the median of those readings (someone may have pushed it down just now). Such a low price is never added to the readings, and the median never counts for less than 90% of the oldest reading of the last 24 hours, so a price that is pushed down and held there does not become the new normal within the day; a token that really lost value waits up to a day and is then learned again. When sold, the minimum it must fetch is its quote at that median less this % (or the quote now less `slippagePct`, whichever is higher). 0 = any price under the median waits |
| (Bot Guard reads) | | The bot reads whether the Bot Guard is on from your own node only (the first `rpc` node), and believes a change either way only after two reads in a row, 10 minutes apart. If that node is down when the bot starts, it starts as if the Guard were off (listed tokens only) until two reads succeed |
| `aggFees.keepTokens` | [] (UP, vETH, vUSDT, vUSDC always kept) | Fees in these tokens are never sold: they are kept, and go into your pools once one of your pools holds that token. Write token addresses (known symbols such as "UP" also work). UP, vETH, vUSDT and vUSDC are always kept, even if this list leaves them out or is empty. `check-bot.bat apply` adds DRUGS, KOINDX, MK (Carl 2026-12-18) |
| `aggFees.dropAfterHours` | 0 | 0 = a pile worth less than `minConvertKoin` keeps waiting for more fees. Set hours to stop tracking such piles after that long (the tokens stay in the wallet). Piles stopped under the old one-day rule are booked again once |
