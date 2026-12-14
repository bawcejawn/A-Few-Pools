# Lessons learned

A lesson here is a note. It does **not** bind anyone until Carl signs it in the real gate.

## The gate (human, not the AI)
1. An AI may add a lesson under **Proposed**. It may not edit **Approved**. It may not mark anything approved.
2. Carl writes, in chat, exactly `APPROVE L-0xx` or `REJECT L-0xx`.
3. The binding copy is `LESSONS.md` at the repo root, not this file. After he approves, the AI sets that entry to APPROVED, records his exact words and the date, and only then adds one line under Approved rules in `CLAUDE.md`.
4. For a lesson newer than L-002, `npm run check` also wants Carl's SSH signature in `docs/lessons/L-0xx.sig`, checked against `docs/lessons/allowed_signers`. The steps are in `LESSONS.md`. An AI never reads his key and never signs for him.
5. L-001 and L-002 were approved before that signature file existed. They stay in force only while their text in `CLAUDE.md` stays exactly as he approved. Do not reword them.
6. If this file and `LESSONS.md` disagree, `LESSONS.md` wins.

## Approved
These are already approved in `LESSONS.md`. Listed here so a new chat does not propose them again.

### L-001 Point at facts by section, not by a dated log line
- Status: APPROVED (in `LESSONS.md`)
- Rule: When a file needs to cite a fact, put the fact in NOTES.md "Facts" (or the file itself) and point to that section, never to a dated log or PROGRESS.md line.
- Approval: "APPROVE L-001" - Carl, 2026-12-02

### L-002 Claude opens pull requests. Carl merges
- Status: APPROVED (in `LESSONS.md`)
- Rule: Push only to `claude/*` branches and open pull requests to `main`. Never push `main`, force-push, merge, or touch `bot-control`, `bot-status`, `stats`, `holders-state`. RED changes need the reviewer and Carl's OK before merge.
- Approval: "APPROVE L-002" - Carl, 2026-12-02

## Proposed
Not in force. Carl can ignore them.

### L-003 Test bot rules together, not one at a time
- Status: PROPOSED (already in `LESSONS.md`, still unsigned)
- Found: 2026-12-02, task T2.2
- What happened: separate bot pull requests each passed their own test, but the VHP mana hold ignored the loop float, so loops paused while they were the thing that should have been paying.
- Proposed rule: When a bot change touches how KOIN or mana is kept, split or spent, add a case to `bot/test/rules-interaction.test.js` that checks the new rule against the others on the same numbers.
- Approval:

### L-004 Do not replace the settings file with a shorter starter kit
- Status: PROPOSED (also added to `LESSONS.md` in the takeover)
- Found: 2026-12-14, AI engine takeover
- What happened: The course kit denies every `git push`. This repo's tests and L-002 require `git push -u origin claude/*` to stay allowed, and every Bash deny needs the same PowerShell deny. Replacing `.claude/settings.json` would delete the money denies from AB-078 and AB-082.
- Proposed rule: When a starter kit and this repo's settings disagree, add the missing deny and keep every existing deny and the `claude/*` push allow. Never replace `.claude/settings.json` with a shorter file.
- Approval:

## Rejected
None yet.

When Carl rejects one, move it here. Do not delete it. Write his words.

### Template
### L-0xx <short title>
- Status: REJECTED
- Rejection: "<Carl's exact words>" - Carl, YYYY-MM-DD
- Why it stays written down: so the next chat does not propose the same thing.
