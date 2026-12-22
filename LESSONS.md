# LESSONS.md - self-improvement log (how this harness gets better without drifting)

## How it works (the rule-proposal flow)
1. After every task, `/retro` asks three questions: what slowed me down or went wrong, what would have prevented it, and is it a one-off or a pattern.
2. A pattern becomes a **PROPOSED** entry below (`### L-0xx`). Claude may write PROPOSED entries. Claude may NOT change anything else because of them.
3. Carl reads them (the Retro chat prepares a short list, weekly or after 5 tasks). To approve one, Carl writes in chat: `APPROVE L-0xx` (to refuse: `REJECT L-0xx`; to change: tell Claude what to change, a new PROPOSED version is written).
4. Only after Carl's `APPROVE`, Claude sets `Status: APPROVED`, adds the line `Approval: "<Carl's exact words>" - Carl, <YYYY-MM-DD>`, and copies the one-line rule into CLAUDE.md under "Approved rules" (Carl is asked by the editor to confirm that edit).
5. `npm run check` fails if CLAUDE.md lists a rule id whose entry here is not APPROVED with a valid Approval line. Rules can be retired the same way (`RETIRE L-0xx`).
6. Never approved, never active: PROPOSED rules are suggestions only. Hard rules in CLAUDE.md change only through a lesson that Carl signs with `APPROVE L-0xx` and then merges himself.
7. **Carl's signature (audit AB-078).** An `Approval:` line is only text that anyone could type, so it is not the proof. `npm run check` accepts a rule only with Carl's SSH signature in `docs/lessons/L-0xx.sig`, made with his own key and checked against `docs/lessons/allowed_signers`. L-001 and L-002 predate this and pass only while their text stays exactly as approved. No agent may read his key, and an agent asks Carl before every change to `docs/lessons/`. A new key also changes its fingerprint in `scripts/lesson-sig.mjs` (RED), in a PR with nothing else in it.

### Signing an approval (Carl, on Windows)
One time only: make your signing key and add its public half.
1. Open PowerShell and run: `ssh-keygen -t ed25519 -C carl-lessons -f "$HOME\.ssh\afp-lessons"`. Press Enter twice for no passphrase, or type one you will remember. The key stays in your own `.ssh` folder, never in a repo folder.
2. Run `Get-Content "$HOME\.ssh\afp-lessons.pub"` and copy the line it shows.
3. Tell Claude the line you copied (it is the public half: safe to share). Claude opens a PR that adds it to `docs/lessons/allowed_signers` and updates its fingerprint in `scripts/lesson-sig.mjs`, with nothing else in that PR. Check the line is yours, then merge it.

For each approval, Claude's PR adds `docs/lessons/L-0xx.txt` (the exact text you approve):
1. On GitHub, open that file in the PR (Files changed > the file > "View file"), read it, then click the download button ("Download raw file"). Save it in Documents.
2. In PowerShell run `cd "$HOME\Documents"`, then `ssh-keygen -Y sign -f "$HOME\.ssh\afp-lessons" -n afp-lesson L-0xx.txt`, then `Rename-Item L-0xx.txt.sig L-0xx.sig`.
3. On GitHub, open the PR's branch, open the `docs/lessons` folder, then Add file > Upload files. Pick `L-0xx.sig` from Documents and commit to that branch.

Your Windows needs OpenSSH 8.1 or newer for step 2: run `ssh -V` once to check (Windows 11 has it).

Keep entries short. Target: CLAUDE.md stays under 120 lines; retire rules that no longer pay for their tokens.

## Entry template (copy for each new lesson)
### L-000 <short title>
- Status: PROPOSED | APPROVED | REJECTED | RETIRED
- Found: <date>, task <id>, chat/lane <x>
- What happened: <one or two sentences, with evidence such as a file, test or error>
- Proposed rule (one line): <imperative sentence>
- Why it helps / cost: <what it prevents; tokens or time it adds>
- Approval: <empty until Carl approves; then "APPROVE L-000" - Carl, YYYY-MM-DD>

## Entries
### L-001 Point to facts by section, not by a dated log entry
- Status: APPROVED
- Found: 2026-12-01, task T1.3, chat/lane COORD
- What happened: CLAUDE.md ("see NOTES.md, 2026-11-25 line") and `.github/workflows/kit-watch.yml` ("see NOTES.md, 2026-11-26") pointed into the dated log; archiving the log broke both pointers, and both files are RED, so they could not be fixed in the same task.
- Proposed rule (one line): When a file needs to cite a fact, put the fact in NOTES.md "Facts" (or the file itself) and point to that section, never to a dated log or PROGRESS.md line.
- Why it helps / cost: keeps references valid when logs are archived; costs one extra line in NOTES.md "Facts" now and then.
- Approval: "APPROVE L-001" - Carl, 2026-12-02

### L-002 Claude opens PRs; Carl only merges
- Status: APPROVED
- Found: 2026-12-02, project chat, chat/lane COORD
- What happened: Carl: "I thought we built a harness so i wouldnt be involved much at all ... Copy and paste and this back and forth isnt ideal and is slow." Hard rule 1 made Claude hand Carl PowerShell push lines for every change, and branches got stranded on his PC (e.g. `chore/tick-carl-tasks` had no PR). Carl picked "Yes, Claude opens PRs; I merge" on 2026-12-02. `main` is protected (PR + 5 green checks), so a pushed branch cannot reach the live site without Carl's merge.
- Proposed rule (one line): Push only to `claude/*` branches and open PRs to `main`; never push `main`, force-push, merge/close/delete PRs or branches, or touch `bot-control`, `bot-status`, `stats`, `holders-state`. RED changes need the reviewer subagent and Carl's OK before merge. (Replaces hard rule 1; `.claude/settings.json` allows `git push` to `claude/*` and `gh pr create`, keeps merge/close/delete/keys/deploy/bot denied.)
- Why it helps / cost: Carl only clicks Merge on a PR link; no copy-paste, no stranded branches. Cost: unreviewed branches become public on GitHub (no secrets ever go in them; secret scanning + push protection are on).
- Approval: "APPROVE L-002" - Carl, 2026-12-02

### L-003 Test bot rules together, not one at a time
- Status: PROPOSED
- Found: 2026-12-02, task T2.2, thread "Fix gaps found in the repo review"
- What happened: bot PRs #36-#48 each tested their own rule (loops first, float, bankroll, mana hold) and all passed, but the mana hold still ignored the loop float, so loops paused while paying (PR #57). Only a test that ran vhpPlan and the mana hold on the same numbers found it.
- Proposed rule (one line): When a bot change touches how KOIN or mana is kept, split or spent, add a case to `bot/test/rules-interaction.test.js` that checks the new rule against the others on the same numbers.
- Why it helps / cost: catches rule clashes before they reach the live bot; costs one test case per such change.
- Approval:

### L-004 Merge a starter kit's settings in; never swap the settings file for a shorter one
- Status: PROPOSED
- Found: 2026-12-14, Cursor AI kit (PR 298, closed; harvested 2026-12-15), chat/lane COORD
- What happened: The course kit denies every `git push`. L-002 needs `git push -u origin claude/*` allowed, and every Bash deny needs the same PowerShell deny. Replacing `.claude/settings.json` would delete the denies added in AB-078 and AB-082.
- Proposed rule (one line): When a starter kit and this repo's settings disagree, add the missing deny and keep every existing deny and the `claude/*` push allow. Never replace `.claude/settings.json` with a shorter file.
- Why it helps / cost: stops a cleanup from deleting the money denies; costs a few extra lines when a kit is merged in.
- Approval:

### L-005 A merge does not put the site live; Carl's deploy does
- Status: PROPOSED
- Found: 2026-12-22, audit AB-113, thread "Fix site text and small audit items"
- What happened: Hard rule 1 in CLAUDE.md ends with "`main` goes live on afewpools.com the moment Carl merges". That was true on GitHub Pages. Since 2026-12-10 the site is on Cloudflare Pages and changes only when Carl deploys it (`docs/ai/decisions.md`, point 2), so the two files disagree.
- Proposed rule (one line): Hard rule 1 ends with "(A merge changes only the code. afewpools.com changes when Carl deploys the site-only folder.)" instead of "(`main` goes live on afewpools.com the moment Carl merges.)".
- Why it helps / cost: nobody assumes a merged security fix is already live; costs one signed edit.
- Approval:
