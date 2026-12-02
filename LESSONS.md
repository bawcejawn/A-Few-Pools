# LESSONS.md - self-improvement log (how this harness gets better without drifting)

## How it works (the rule-proposal flow)
1. After every task, `/retro` asks three questions: what slowed me down or went wrong, what would have prevented it, and is it a one-off or a pattern.
2. A pattern becomes a **PROPOSED** entry below (`### L-0xx`). Claude may write PROPOSED entries. Claude may NOT change anything else because of them.
3. Carl reads them (the Retro chat prepares a short list, weekly or after 5 tasks). To approve one, Carl writes in chat: `APPROVE L-0xx` (to refuse: `REJECT L-0xx`; to change: tell Claude what to change, a new PROPOSED version is written).
4. Only after Carl's `APPROVE`, Claude sets `Status: APPROVED`, adds the line `Approval: "<Carl's exact words>" - Carl, <YYYY-MM-DD>`, and copies the one-line rule into CLAUDE.md under "Approved rules" (Carl is asked by the editor to confirm that edit).
5. `npm run check` fails if CLAUDE.md lists a rule id whose entry here is not APPROVED with a valid Approval line. Rules can be retired the same way (`RETIRE L-0xx`).
6. Never approved, never active: PROPOSED rules are suggestions only. Hard rules in CLAUDE.md can never be loosened by a lesson.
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
