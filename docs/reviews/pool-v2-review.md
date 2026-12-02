# Pool v2 review (draft PR #19, branch `step3/pool-v2`)

- **Reviewed:** 2026-12-02, task T2.1, SEC lane. Read-only: nothing was uploaded, signed, merged or pushed.
- **Commit reviewed:** `18f52d6` (last commit 2026-12-01). It merges cleanly into today's `main` (97d9df0) but is 30 commits behind it.
- **What was read:** `contracts/pool/assembly/Pool.ts` and `proto/pool.proto` (full diff), `contracts/pool/deploy.js`, the usage and guards of `contracts/pool/testnet.js`, the upgrade-related lines of `pool-v2.spec.ts`, `integration/upgrade.js`, `integration/testnet-rehearsal.js`, plus the `README.md` and `terms.html` wording. The four fuzz specs and the red-team specs were listed but not read line by line.
- **Not run:** contract tests and the local-chain integration tests need Docker/CI (see CLAUDE.md). Their results come from CI on the PR, not from this review.
- **Carl's decision (2026-12-02):** no 48-hour upgrade delay while we are still building. Keep the contract-key lockout and pause.

- **Update (2026-12-02, later):** Carl chose **option B** and added fee controls. Both are now built on branch
  `claude/pool-v2-fee-controls` (a pull request into `step3/pool-v2`). Section 0 says what changed; section 4 (the runbook) is
  rewritten for it. Sections 1-3 are the original review, kept for the record.

## 0. What was built after the review (Carl's decisions of 2026-12-02)

| Change | What it does | Tested by |
|---|---|---|
| **Upgrade delay, option B** | The 48-hour delay is in the code but **OFF**. While off, an upload still needs **two keys**: the owner's public `announce_upgrade`, then the contract key's signature, within 24 hours of the announcement. `enable_upgrade_delay` (owner only) switches the delay on **for good**: there is no function to switch it off, and a second call is refused. Switching it on also clears any open announcement. Once on, it works exactly as PR #19 did: upload only 48 hours to 9 days after an announcement. | `pool-v2-fees.spec.ts` (switch, edges to the millisecond), `pool-v2.spec.ts`, `integration/upgrade.js`, `testnet.js delay-on` |
| **Fee controls** | New owner-only `set_pool_fees(token_a, token_b, fee_bps, owner_share_bps)`. Fee 1 to 300 bps (max 3%), owner cut 0 to 2000 bps of the fee (max 20%). Raise or lower freely, any time, delay on or off. Both caps are constants in the code. Emits `pool.pool_fees_event` (old and new values). New pools still start at a 10% owner cut. | `pool-v2-fees.spec.ts` (every cap edge, stranger, fee collector, missing pool, bad token, lock, swap math after a change), `integration/upgrade.js`, `testnet.js checks` |
| **Kept** | Contract-key lockout, pause (withdrawals always work), input and overflow checks, and existing pools and shares (storage layout unchanged; the new switch uses a new storage slot, 7). | existing specs, `integration/upgrade.js` |

**Added the same day, after Carl's OK (ideas from KoinDX v3 and Uniswap v2, written from scratch, no code copied; KoinDX v3 is GPL-3.0):**

| Change | What it does | Tested by |
|---|---|---|
| **Exact-output swaps** | `swap_exact_out` gives exactly `amount_out` and takes the smallest input that pays for it (at most `max_in`); `get_quote_in` quotes it. Rounding always favours the pool. Same pause, authority, lock and fee rules as `swap` (both now share one `_swapCore`). | `pool-v2-oracle-exactout.spec.ts` (minimal input across sizes and fees, both directions, owner cut, k never falls, receiver, max_in, empty/missing pool, pause, authority), `integration/upgrade.js`, `testnet.js checks` |
| **Price oracle** | Each pool keeps running price-times-seconds totals (Q64.64, 128-bit, wrap on purpose), updated before every swap, deposit and withdrawal; `get_oracle` reads them as of now. Free: no fees, only a little extra mana per trade. New storage slot 8. | same spec (exact totals, averages, same-second trades, wrap at 2^128), `integration/upgrade.js` (average equals the pool price on a real chain) |

Independent review of these two: nothing serious. Notes: the oracle is only meaningful over long windows in pools with real
liquidity, and v1 pools show `time_s = 0` until their first trade after the upgrade.

How the findings in section 2 were handled:
- **Finding 4 (alert claim):** the comment no longer says the bot alerts. An alert on `pool.upgrade_event` is still worth adding (BOT lane idea).
- **Finding 5 (open announcement):** while the delay is off, the window closes by itself after 24 hours; the runbook still says "run `cancel_upgrade` after every upload". Switching the delay on clears any open announcement.
- **Finding 6 (broken gate = frozen code):** the runbook keeps the Harbinger `reupload` step mandatory, and CI re-uploads v2 through the gate on a real local chain.
- **Finding 9 (public text):** README and Terms section 6/7 are rewritten for "no waiting period for now" and the fee caps. The Terms version number (1.4 -> 1.5, also `js/terms-gate.js`) is bumped when `main` is merged into `step3/pool-v2`, so the site asks everyone to agree again.
- **Serious bug found and fixed (it was in PR #19 before these changes):** the upload gate read the whole transaction
  (`System.getTransaction()`). An upload transaction carries the new wasm (about 80 KB), which is far bigger than the
  1 KB buffer that call can return, so the gate **always failed with "return buffer is not large enough"**. Once v2 was
  live on mainnet, **no upload would ever have worked again**: the code would have been frozen for good (finding 6). The
  existing tests only checked that uploads were *refused*, which they were, for the wrong reason. Found by the new
  local-chain re-upload check. The gate now reads only the transaction id and signatures
  (`System.getTransactionField`). A unit test with a real 80 KB upload transaction fails on the old code and passes on the
  new, and the local chain now re-uploads v2 through the gate successfully.
- **Also fixed:** `testnet.js`'s second mainnet guard (the mainnet KOIN address check) had its `throw` inside a comment, so it never fired. The chain-id guard still worked. It now throws.

**Know this (new with v2):** every future upload needs the **owner wallet's** announcement. If the owner wallet is lost,
the code, fees and pause can never be changed again (liquidity providers can still always withdraw). Keep the owner wallet's
recovery phrase backed up offline. Also, after an upload the window stays open until `cancel_upgrade` (or 24 hours), so
always run `cancel_upgrade` right after.

**Question for Carl (not decided):** you said fee changes stay instant within the caps even once the delay is on. That is
what was built. The alternative is a delay on fee *raises* once the delay is on (lowering stays instant). With the caps at 3%
and 20%, the most a raise can do is cost a trader up to 3% on a trade they had not protected with a minimum, so instant is a
reasonable choice. Say if you want the other one.

## 1. What PR #19 changes, in plain words

| Change | What it does | Audit id |
|---|---|---|
| **Contract-key lockout** (`authorize`, contract_call) | Tokens can leave the pool only when the pool's own code sends them (swaps, withdrawals, fee claims). A transfer signed with the contract key is refused. | AB-005 |
| **Upgrade gate** (`authorize`, contract_upload) | New code can be uploaded only if (a) the owner announced it, (b) 48 hours have passed, (c) less than 7 more days have passed, and (d) the contract key signed. | AB-005 |
| **Pause** (`set_paused`, owner only) | Stops swaps and deposits. Withdrawals (`remove_liquidity`) always work, even when paused. | AB-015 |
| **Input checks** | Every token and address must be 25 bytes, checked before the reentrancy lock. Swaps move the pool's own stored token ids, never the caller's. | AB-008, AB-014 |
| **Overflow checks** | Reserves, shares and owner fees use `addChecked` (fail instead of wrapping). | - |
| **Tooling** | `deploy.js verify` (read-only) and `deploy.js upgrade --yes`, plus `testnet.js` (Harbinger walkthrough with two mainnet guards). CI rehearses that walkthrough on a local chain. | - |

## 2. Findings (independent of the delay decision)

1. **Good: the lockout is narrow and correct in shape.** `contract_call` is allowed only when `caller == this contract`. Every other request type is refused. The local-chain test (`integration/upgrade.js`) proves on a real node that a contract-key transfer is refused.
2. **Good: withdrawals can never be paused.** `remove_liquidity` does not call `_notPaused()`, so pausing can never trap liquidity providers' funds.
3. **Good: the upgrade script is careful.** It checks that the key matches the contract address, refuses without `--yes` and an explicit node, does nothing if the code is already live, and checks the owner and flags after the upload. `testnet.js` refuses mainnet by chain id and by the mainnet KOIN address.
4. **Fix: the code comment claims an alert that does not exist.** `announce_upgrade`'s comment says "the bot alerts on the event", but nothing in `bot/src` or `scripts/` on `main` looks for `pool.upgrade_event`. Either add that alert (a BOT task) or drop the claim.
5. **Fix: an announcement stays open after it is used.** `announced_at` is not cleared after the upload, and storage survives upgrades. If v3 keeps the same gate, the contract key alone could upload again until the window ends. Runbook rule: **after every upgrade, the owner runs `cancel_upgrade`.** A better fix is a short window (see option B).
6. **Risk: a broken gate means no more upgrades, ever.** Once `authorizes_upload_contract` is on, every future upload must pass the *current* code's `authorize`. A bug there (for example in the time maths or `_signedByContractKey`) would lock the contract's code permanently; funds stay withdrawable. The Harbinger rehearsal must prove one real re-upload before mainnet. `testnet.js reupload` does exactly that and must not be skipped.
7. **Note: the ABI file changes.** `contracts/pool/build/pool-abi.json` (RED, the bot loads it) gains the new functions. Adding functions is harmless to existing callers, but merging PR #19 still counts as a bot-code change: run `npm run check` and the reviewer before merging.
8. **Note: refresh the branch before merging.** It is 30 commits behind `main`. Merge `main` into it and let CI run again before anything goes on-chain.
9. **Text that must change with the delay decision:** the `Pool.ts` header comment, the `deploy.js` comment, `testnet.js` text, `README.md` line 37 and `terms.html` section 6 / 1.4 all promise "48 hours". The public text must never promise a delay that is not live.

## 3. Shipping without the 48-hour delay: three options

How the upgrade gate works today: an upload needs `announcement + 48 h <= now <= announcement + 48 h + 7 days` **and** the contract key's signature.

### Option A: delay set to zero (smallest change)
- **Code:** in `Pool.ts`, set `UPGRADE_DELAY_MS = 0` and shorten `UPGRADE_WINDOW_MS` to 24 hours. Nothing else in the contract changes.
- **How an upgrade works:** the owner wallet runs `announce_upgrade`, then the contract key uploads (same hour if you like), then the owner runs `cancel_upgrade`.
- **Switching the delay on later:** only by uploading new code (v3) with `UPGRADE_DELAY_MS = 48 h`. That upload goes through the zero-delay gate, so it is quick.
- **Tests to update:** `pool-v2.spec.ts` lines 72-88, `integration/upgrade.js` lines 101-123 (the "before 48 hours is refused" check becomes "no announcement is refused" plus "after the 24-hour window is refused"), and the `testnet.js` announce/reupload text.

### Option B: delay built in but OFF, one switch turns it on for good (recommended)
- **Code:** a new stored setting `upgrade_delay_ms`, starting at 0. A new owner-only function `enable_upgrade_delay()` sets it to 48 hours and **can never lower it**. `announce_upgrade`, `get_upgrade` and `authorize` read the stored value instead of the constant. When the delay is off, the window is 24 hours; when it is on, it is 7 days.
- **How an upgrade works now:** the same as option A.
- **Switching the delay on later:** one owner transaction from the owner wallet, with no new code. After that it behaves exactly like PR #19 does today.
- **Why it must be one-way:** if the owner could turn it off again, a thief with the owner wallet could turn it off and upgrade straight away, so the delay would protect nothing.
- **Tests to add:** "starts off", "only the owner can enable", "enable cannot be undone or lowered", "with the delay on, an upload before 48 h is refused", "with the delay off, an upload needs an announcement and the contract key". Update the same files as in option A.
- **Cost:** about 30 more lines of contract code and one more storage slot. That means a little more to review, and a little more that could be wrong (see finding 6).

Sketch only, not tested and not committed to `Pool.ts`:
```ts
const DELAY_SPACE_ID = 7;
upgradeDelay: Storage.Obj<pool.uint64> = new Storage.Obj(this.contractId, DELAY_SPACE_ID,
  pool.uint64.decode, pool.uint64.encode, () => new pool.uint64(0));

/** Owner only, ONE-WAY: turn on the 48-hour upgrade delay. It can never be turned off again. @external */
enable_upgrade_delay(): pool.empty_object {
  this._requireOwner();
  this.upgradeDelay.put(new pool.uint64(UPGRADE_DELAY_MS));
  System.event("pool.upgrade_delay_event", /* encode delay */, []);
  return new pool.empty_object();
}
// in authorize(): const d = this.upgradeDelay.get()!.value; const w = d == 0 ? DAY_MS : UPGRADE_WINDOW_MS;
//                 if (now < a + d || now > a + d + w) return false;
```

### Option C: no announcement at all, contract key alone (not recommended)
- Delete `announce_upgrade` and `cancel_upgrade`; uploads need only the contract key's signature.
- This is simplest, but **one stolen key (the USB contract key) is enough to upload draining code.** The lockout would stop only the lazy version of the theft. Options A and B need two separate keys (owner wallet + contract key), and the announcement is public on-chain before the upload.

### Trade-offs of having no delay (options A and B while the delay is off), plainly
- **What still protects users:** the contract key alone can no longer move pool tokens, and it cannot upload without an owner announcement first. A thief now needs **both** the owner wallet and the USB contract key. Pause, input checks and overflow checks all stay.
- **What is lost:** liquidity providers get **no warning time**. Whoever holds both keys (you, or a thief who has both) can announce and upload draining code in a few minutes. The announcement is public, but nobody can react that fast, and no alert watches for it yet (finding 4).
- **So the two keys must truly be separate:** the contract key stays on the USB stick, never on the same PC as an unlocked owner wallet, except during an upgrade.
- **What you gain:** fixes ship in minutes instead of 2+ days. You can fix your own mistakes quickly while still building.
- **What it means for the public text:** Terms and README must say plainly that "code can be changed by the operator at any time, with an on-chain announcement but no waiting period", and (option B) that "a 48-hour delay will be switched on, permanently, when the contract is finished". `terms.html` is RED, so you review it before it is pushed.
- **When to switch it on:** once the pool code has stopped changing (for example after a month with no fixes), or before inviting other people's liquidity in larger amounts, whichever is first.

**Recommendation:** option B. It does what you asked now (no delay), and later it takes one owner click instead of another contract upgrade. Whichever you choose, add a bot alert on `pool.upgrade_event` (finding 4).

## 4. Runbook for Carl (do these yourself; Claude never sends transactions)

Before any of this: the pull request into `step3/pool-v2` (option B + fee controls) must be green in CI, including
`pool-contract` and `local-chain`, and you merge it into `step3/pool-v2`. Do not merge PR #19 into `main` yet.

### Part 1: Harbinger testnet (free test coins, nothing real at stake)
1. Make a separate folder so test keys never land in your working clone. In PowerShell:
   `cd C:\dev; git clone https://github.com/bawcejawn/A-Few-Pools.git pool-testnet; cd pool-testnet; git checkout step3/pool-v2`
   (If the folder already exists: `cd C:\dev\pool-testnet; git checkout step3/pool-v2; git pull`.)
2. `cd contracts\pool; npm install`
3. `node testnet.js keys`. This makes 4 **testnet-only** keys in `testnet-keys.json`. Do not open that file and do not paste it anywhere.
4. Copy the **owner** address it prints. Get free test KOIN (tKOIN) for it from the Harbinger faucet (about 600 tKOIN; a second
   contract upload needs more mana). If anything asks for payment, stop.
5. `node testnet.js check`. It must list a Harbinger node and the owner's tKOIN. If it says "MAINNET", stop.
6. `node testnet.js fund`, then `node testnet.js setup`. This puts today's v1 pool on testnet and shows the old problem.
7. `node testnet.js upgrade`. This uploads v2 with the new flags. Every line must say PASS.
8. `node testnet.js checks`. Every line must say PASS. It now also checks an exact-output swap, its max_in refusal and that the price oracle runs. Other new lines to look for: "the 48-hour upgrade delay starts OFF",
   the four fee lines (raise to 3% / 20%, lower, above 3% refused, above 20% refused) and "a stranger cannot change fees".
9. `node testnet.js announce`. With the delay off it says "Now run: node testnet.js reupload".
10. `node testnet.js reupload`. This proves a later upgrade still works after v2 is live (finding 6). **Do not skip it.**
11. `node testnet.js cancel`. Always close the window after an upload.
12. `node testnet.js delay-on`. **Testnet only:** it switches the delay on for the test contract and proves that a second
    switch is refused, an upload right after an announcement is refused, and fee changes still work within the caps.
13. Paste the whole output of steps 5-12 to Claude. Mainnet waits until Claude has checked it and says "testnet OK".

### Part 1b: mainnet practice (instead of Part 1 while Harbinger is down)
The same steps on mainnet, on a brand-new throwaway contract with its own 4 keys (`practice-keys.json`). It never touches the
real pool: it only signs with those new keys, refuses if any of them is a real A Few Pools address, and refuses any node that
is not mainnet. The practice owner key pays the mana for the contract and token keys (mana is used, not spent), so you send
KOIN to one address only. Liquidity is 1 KOIN; you get everything back with `withdraw` and `sweep` (a few hundredths of a KOIN
stay until mana recharges). Add `--mainnet-practice` to every command:
1. In `C:\dev\pool-testnet`: `git checkout step3/pool-v2; git pull; cd contracts\pool; npm install`
2. `node testnet.js keys --mainnet-practice`, then `node testnet.js check --mainnet-practice`. It reads mainnet's live mana
   prices and prints "Send N KOIN to the owner key ...". Send exactly that from Kondor.
3. `fund`, `setup`, `upgrade`, `checks`, `announce`, `reupload`, `cancel`, `delay-on` (each with `--mainnet-practice`). Every
   line must say PASS. Each upload prints the mana it really used. If a step says "NOT ENOUGH MANA", nothing was sent: add the
   KOIN it names (or wait a day) and run that step again.
4. `node testnet.js withdraw --mainnet-practice`, then `node testnet.js sweep <your Kondor address> --mainnet-practice`.
5. Paste the whole output to Claude. Mainnet (Part 2) waits until Claude says "practice OK".

The CI rehearsal runs this whole practice flow on its private chain (with its own `ci-*.json` files, never yours).

### Part 2: mainnet (real pool, real money)
Pool contract `17JXKTCKbhAemkUnU7414frEXBj2X6DebR`. Every command below is rehearsed in CI on a private chain
(`integration/mainnet-runbook.js` for the deploy.js steps, `integration/page.js` for the owner panel).
1. Merge the `claude/*` PR that brings `main`, Terms 1.5, the owner panel and these deploy.js commands into `step3/pool-v2`.
2. Read-only, no key: `cd C:\dev\pool-testnet; git checkout step3/pool-v2; git pull; cd contracts\pool; npm install`, then
   `node deploy.js preflight 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`. It must end with `PREFLIGHT OK`
   (live code v1, flags false, no pool SHORT, enough mana). Otherwise stop and send Claude the output.
3. Stop the bot (`stop-bot.bat`), so it does not trade during the change.
4. Plug in the USB stick. `$env:POOL_KEY="E:\pool-contract.key"` (your USB drive letter).
5. `node deploy.js upgrade 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io --yes`. It must end with "Done: v2 is live ... owner unchanged, flags on".
6. `node deploy.js lockout-test 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`. Must print `PASS  the contract key can NOT move pool funds`.
7. Keep the stick in. Merge PR #19 into `main` (the site now has the owner panel and Terms 1.5). Wait about 2 minutes, open afewpools.com, connect the owner wallet:
   the owner panel now shows "Pool fees", "Pause" and "Code upgrades" (48-hour delay: OFF).
8. Gate test: press **Announce upgrade**, sign in Kondor. Then `node deploy.js reupload 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io --yes`.
   It must print `PASS  an upgrade through the new gate works`. Then press **Cancel upgrade**, sign.
9. **Unplug the USB stick now.** `Remove-Item Env:POOL_KEY`.
10. Owner panel checks: change one pool's fee (e.g. 1% -> 1.5%, cut 10%), see it in the pools table, set it back. Press Pause: a swap
    is refused, a tiny withdrawal still works; press Resume. Make one tiny swap.
11. `node deploy.js verify 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io`: live code matches the build, both flags `true`.
12. Start the bot (`resume-bot.bat`). Send Claude the outputs of steps 2, 5, 6, 8 and 11.
13. **Do NOT switch the 48-hour delay on now.** The panel has no button for it on purpose.
14. Any time later, read-only, no key: `node deploy.js status 17JXKTCKbhAemkUnU7414frEXBj2X6DebR https://api.koinos.io` shows pause,
    the delay switch, any open upgrade announcement (cancel it unless you are upgrading), and per pool the fees, whether the price
    oracle runs, and a checked exact-output quote.

### Later, on mainnet
- **Changing a fee:** owner panel, "Pool fees" (fee up to 3%, owner cut up to 20% of it). The bot and the site read fees live.
- **Each future code upgrade while the delay is off:** owner panel **Announce upgrade** -> within 24 hours `deploy.js reupload`
  (Claude adapts the command to each new version) -> **Cancel upgrade**.
- **When the code is finished:** the owner wallet calls `enable_upgrade_delay` once. It can never be undone. After that every
  upgrade waits 48 hours after its announcement. Tell Claude first, so the Terms say "the 48-hour delay is now on" the same day.

**Stop and ask Claude if:** any check fails, any script asks for payment, a node says MAINNET during Part 1, or anything differs from these steps.
