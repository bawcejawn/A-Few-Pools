## What does this change?
<!-- One or two sentences. One task per pull request. -->

## Zone
<!-- GREEN (docs), YELLOW (pages, no money logic) or RED (see CLAUDE.md "Zones"). -->

## RED files touched
<!-- none, or a list. RED needs the reviewer subagent and Carl's OK before merge. -->

## Task
<!-- TASKS.md id, for example T3.1, or the audit finding id once it is fixed. -->

## How was it tested?
- [ ] `npm run check` says CHECK: PASS (or say why only `npm run check:quick` was run)
- [ ] Added or updated a test for any behaviour change
- [ ] Merge gate: `node scripts/pr-check.mjs --pr <n>` from a clean `main` (result pasted below, with the commit it names)
- [ ] Did not connect a wallet, sign, send, deploy a contract, or run the bot live

## Checklist
- [ ] Small and focused
- [ ] No secrets, keys, `.env` values, new wallet addresses or contract ids, personal details, or unfixed weaknesses added
- [ ] Carl merges. This pull request does not merge itself.

## AI used
<!-- Claude Code, Cursor, Grok, or a mix. -->
