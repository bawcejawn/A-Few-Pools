# Decisions

Why the project is shaped this way. New decisions get a date and who decided. Do not silently reverse one.

1. **Carl merges; AI pushes `claude/*` only.** Carl, 2026-12-02 (lesson L-002). Force-push, merge and push to `main` stay denied in `.claude/settings.json`.
2. **Site on Cloudflare Pages, deployed by Carl.** Since 2026-12-10, after GitHub said it does not host crypto or commercial sites. GitHub Pages is off for this repo. A merge does not change the live site until Carl deploys the site-only folder. Public data files come from Carl's PC jobs runner, uploaded to Cloudflare R2 (data.afewpools.com).
3. **Code on GitHub, no code-host CI.** Code was on GitLab 2026-12-11 to 2026-12-12, then came back (Carl). GitHub Actions are off; there is no CI file (AB-083). The gate is `node scripts/pr-check.mjs --pr <n>` run from a clean `main`, so the pull request's own copy of a checker never judges it. Koinos Tools is on GitHub too (`bawcejawn/Koinos-Tools`; the merge gate reads it there from PR 302 on).
4. **The bot updates only when Carl runs the updater** (`update-bot.bat <commit> <sha256>`). It downloads from GitHub (codeload) and refuses a commit that is not on `main`.
5. **Wallets sign; the site holds no keys.** Exact approvals, a minimum return on every swap, Ethereum swaps simulated first, scripts only from this site, libraries in `vendor/` hash-pinned.
6. **Bot safety defaults.** One transaction at a time from the bot address. A loop must end ahead or it is not sent. Bot Guard limits what can leave the address. Pause = a STOP file on the PC or a signed remote pause the bot checks itself; if it cannot read a signed decision it stays paused. Features must fall back safely and never need a restart (Carl, 2026-12-08).
7. **Alerts go through a Cloudflare worker, not GitHub** (AB-084). The bot posts a heartbeat; the worker emails one inbox, rate-limited. Public issues never contain loop paths, gaps or sizes (AB-081). An AI does not run `setup-alerts.mjs`.
8. **The repo is public.** No keys, no personal details (the owner is "Carl"), no unfixed weaknesses, no audit reports or findings. A weakness is described only once its fix is merged.
9. **Partner ramps only, no custody.** A Few Pools never holds customer dollars and does not issue a coin. It may link to a licensed on-ramp and to the bridge. Affiliate wording needs a lawyer first.
10. **No promised yield.** Say what a pool earned, never what it will earn.
11. **Spanish stays quiet** until a native speaker reviews it (Carl, 2026-12-04).
12. **Starter kits are merged, not swapped in.** 2026-12-14: a kit that denies every `git push` would break L-002. Add missing denies; keep every existing deny and the `claude/*` push allow (proposed L-004).
