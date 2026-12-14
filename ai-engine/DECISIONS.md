# Decisions

Why the project is shaped this way. New decisions get a date and who decided. Do not silently reverse one.

## D1. GitHub Pages from `main` is production
Decided by how the site is hosted. The moment Carl merges to `main`, afewpools.com changes. That is why AI tools open pull requests and Carl merges. There is no staging server.

## D2. Carl merges. AI pushes `claude/*` only
Carl, 2026-12-02, lesson L-002, words `APPROVE L-002`. He was tired of pasting push commands. The allow rule in `.claude/settings.json` matches that. Force-push, merge, and push to `main` stay denied.

## D3. No code-host CI
Carl, after a GitHub suspension, via AB-083 (merged 2026-12-12). GitHub Actions and `.gitlab-ci.yml` were removed. The gate is `node scripts/pr-check.mjs --pr <n>` run from a clean `main`. The pull request's own copy of the checker does not judge the pull request. Default runner is a cloud machine, because the tests execute pull-request code. On Carl's PC only after he has read the pull request.

## D4. The bot updates only when Carl runs the updater
`update-bot.bat <commit> <sha256>` on his PC. A merge does not change the running bot. The updater was pointed back at GitHub (codeload and the compare API) in PR #295, after a short GitLab period.

## D5. Wallets sign. The site does not hold keys
Kondor, WalletConnect, KOIN Vault, Pocket Signer (pinned file in `vendor/`), and MetaMask for Ethereum. Exact approvals. A minimum return on the swap. Ethereum swaps are simulated before the wallet is asked to sign. Content Security Policy: scripts from this site only. Libraries in `vendor/` are hash-pinned.

## D6. Bot safety defaults
One transaction at a time from the bot address (two at once share a nonce and the second is refused). Loops must end ahead or they do not send. KOIN is not sold except into VHP above the burn rate. Bot Guard limits what can leave the address. Pause: a STOP file on the PC, or a signed remote pause checked by the bot itself. If the bot cannot read a signed decision, it stays paused. Peg protector switch exists and is **off** unless Carl turned it on in his own config (2026-12-11).

## D7. Alerts go through a Cloudflare worker, not GitHub
Since 2026-12-11 / AB-084 (merged in PR #296). The bot posts a heartbeat. The worker emails one inbox. Public GitHub issues must not contain loop paths, gaps or sizes (AB-081). Wrangler is pinned (AB-088). Do not run `setup-alerts.mjs` from an AI session. It uploads a worker and writes secrets.

## D8. Upgrade delay is built and currently off
Pool v3 can require 48 hours between an upgrade announcement and the upload. The owner can turn that wait on once. It is off until Carl turns it on. Do not upload a contract to flip it.

## D9. Partner ramps only. No custody
Carl's growth note, 2026-12-13 (`KOINOS-GROWTH-AND-FIAT-RAMP`, used as input to this plan). A sole proprietor does not take customer dollars or issue a stablecoin. The site may link to a licensed on-ramp and to the existing bridge. Affiliate wording needs a lawyer before it goes live. This decision is recorded so later chats do not "helpfully" build a custodial ramp.

## D10. Starter-kit settings were merged, not swapped
2026-12-14, this takeover. The course kit denies every `git push`. This repo cannot, because of D2. We added `git merge` denies, `.env` edit denies, and the protect-files hook. We kept every older deny and the `claude/*` push allow.

## D11. This takeover branch is named `ai-engine-setup`
Carl's takeover task asked for that exact branch name, once. Later branches return to `claude/*` (D2).

## D12. Spanish stays quiet
Carl, 2026-12-04. The Spanish strings exist. Do not promote them until a native speaker reviews them.

## D13. No promised yield
From the growth note and from the site's own "no earn" tests. Say what a pool earned. Do not promise what it will earn.
