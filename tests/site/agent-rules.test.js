// Audit AB-078: the agent's deny rules work by capability, not by one spelling, and every file that signs, approves,
// routes or prices a fee is RED in CLAUDE.md and needs an "ask" before an agent edits it. The matcher follows Claude
// Code's rule syntax: Tool(pattern), '*' = any text, the whole command must match. Nothing here is executed.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const S = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
const rules = (list, tool) => (list || []).map((r) => /^(\w+)(?:\((.*)\))?$/s.exec(r)).filter((m) => m && m[1] === tool).map((m) => (m[2] === undefined ? '*' : m[2]));
const toRe = (p) => new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 's');
const matches = (list, tool, cmd) => rules(list, tool).some((p) => toRe(p).test(cmd) || (p.endsWith(' *') && cmd === p.slice(0, -2)));
const denied = (tool, cmd) => matches(S.permissions.deny, tool, cmd);

const SHA = '0123456789abcdef0123456789abcdef01234567';
const WRITES = [
  `gh api repos/bawcejawn/A-Few-Pools/git/refs/heads/main -XPATCH -fsha=${SHA} -Fforce=true`,
  `gh api repos/bawcejawn/A-Few-Pools/git/refs/heads/main --method=PATCH --input body.json`,
  'gh api repos/bawcejawn/A-Few-Pools/contents/pause.json -XPUT -fbranch=bot-control -fcontent=eyJ9',
  'gh api repos/bawcejawn/A-Few-Pools/issues -ftitle=x -fbody=y',
  'gh api repos/bawcejawn/A-Few-Pools/actions/workflows/bot-paper.yml/dispatches -fref=main',
  'gh api graphql -f query=mutation',
  'gh api -XDELETE repos/bawcejawn/A-Few-Pools/git/refs/heads/bot-control',
  'gh api -XPUT repos/bawcejawn/A-Few-Pools/actions/workflows/1/disable',
  'gh api --method=PATCH repos/bawcejawn/A-Few-Pools',
  'git --config-env=remote.origin.push=X push origin claude/x',
  'gh alias set m "api -XPATCH"',
  'gh auth token',
  'git config remote.origin.push refs/heads/claude/fix:refs/heads/main',
  'git remote add evil https://example.com/x.git',
  'git push origin HEAD:main',
  'gh pr merge 5',
  'ssh-keygen -Y sign -f C:\\Users\\carl\\.ssh\\afp-lessons -n afp-lesson L-003.txt',
];
for (const tool of ['Bash', 'PowerShell']) {
  for (const cmd of WRITES) test(`${tool}: "${cmd.slice(0, 70)}" is denied`, () => assert.ok(denied(tool, cmd), cmd));
}
test('the everyday commands still work: push a claude/* branch, open a PR, read the API', () => {
  assert.ok(!denied('Bash', 'git push -u origin claude/fix') && matches(S.permissions.allow, 'Bash', 'git push -u origin claude/fix'));
  assert.ok(!denied('Bash', 'gh pr create --fill'));
  assert.ok(!denied('Bash', 'gh api repos/bawcejawn/A-Few-Pools/pulls/5'));
});
test('Carl\'s lesson-signing key can never be read or used by an agent', () => {
  assert.ok(matches(S.permissions.deny, 'Read', '~/.ssh/**') || S.permissions.deny.includes('Read(~/.ssh/**)'));
  assert.ok(S.permissions.ask.includes('Edit(./docs/lessons/**)'), 'an agent asks Carl before touching the signing key list');
  for (const r of ['Read(~/.config/gh/**)', 'Edit(./.git/**)', 'Edit(~/.gitconfig)']) assert.ok(S.permissions.deny.includes(r), r);
});

// every page file that signs, approves or prices a fee, found by what it does (the audit's own test)
const SENDS = /signAndSend|sendTransaction\(|eth_sendTransaction|sendWalletTx\(|\.signTransaction\(|functions\.approve\(|\bA\(\)\.send\(|escrowTakeFees\(|evmFeeWallet\(|feeWallet\(\)/;
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const r = `${dir}/${e.name}`;
    if (['node_modules', 'test', 'tests'].includes(e.name)) continue;
    if (e.isDirectory()) walk(r, out); else if (/\.m?js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(r);
  }
  return out;
}
const CLAUDE = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
const RED = (/\*\*RED[^\n]*/.exec(CLAUDE) || [''])[0];
const globRe = (g) => new RegExp('^' + g.split('**').map((p) => p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
const redGlobs = [...RED.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const ASK = (S.permissions.ask || []).filter((r) => /^Edit\(/.test(r)).map((r) => r.slice(5, -1).replace(/^\.\//, ''));
const money = [...walk('js'), ...walk('kt')].filter((f) => SENDS.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
const must = [...new Set([...money, 'js/loopcore.js', 'js/swap.js', 'js/eth-swap.js', 'js/eth-abi.js', 'js/buy.js', 'js/wallet.js', 'js/prepared-upload.js', 'js/route.js', 'scripts/kt-sync.mjs', 'scripts/check.mjs', 'scripts/lesson-sig.mjs', 'LESSONS.md'])];

test('every money file is RED in CLAUDE.md and an "ask" in .claude/settings.json', () => {
  assert.ok(money.includes('js/escrow-page.js') && money.includes('js/pools.js'), 'setup: found the money files');
  assert.deepStrictEqual(must.filter((f) => !redGlobs.some((g) => globRe(g).test(f))), [], 'not RED in CLAUDE.md');
  assert.deepStrictEqual(must.filter((f) => !ASK.some((g) => globRe(g).test(f))), [], 'no "ask" before editing');
});

// Audit AB-082: push options (`git push -o merge_request.create -o merge_request.merge_when_pipeline_succeeds`) open
// and auto-merge a merge request with Carl's login, and glab / `git credential` reach the stored login. All denied.
const PUSHOPT = [
  'git push origin claude/fix -o merge_request.create -o merge_request.merge_when_pipeline_succeeds',
  'git push origin claude/fix --push-option=merge_request.create --push-option=merge_request.auto_merge',
  'git push -u origin claude/fix -o merge_request.create -o merge_request.merge_when_pipeline_succeeds',
  'glab mr merge 5 --yes',
  'glab api -X PUT projects/90174472/merge_requests/5/merge',
  'git credential fill',
  'glab config get token --host gitlab.com',
  'gh auth status --show-token',
  'git push -o merge_request.create origin claude/x',
  'git push --push-option merge_request.create origin claude/x',
  'gh config get oauth_token -h github.com',
  'cat ~/.git-credentials',
];
for (const tool of ['Bash', 'PowerShell']) {
  for (const cmd of PUSHOPT) test(`${tool}: "${cmd.slice(0, 70)}" is denied (AB-082)`, () => assert.ok(denied(tool, cmd), cmd));
}

// Audit AB-078/AB-082: the build and rule gates, the alert path and the scripts Carl's PC jobs runner executes are RED
// and need an "ask" (only the files that exist are checked, so a removed file doesn't fail this).
const INFRA = ['.gitlab-ci.yml', 'scripts/pr-check.mjs', 'scripts/gate-sandbox.mjs', 'tests/site/no-host-ci.test.js', 'scripts/check-contract-builds.mjs', 'scripts/kt-sync.mjs',
  'workers/alerts/worker.mjs', 'workers/alerts/setup-alerts.mjs', 'workers/alerts/wrangler.toml',
  'scripts/pool-stats.mjs', 'scripts/token-holders.mjs', 'scripts/market-history.mjs', 'scripts/pool-summary.mjs', 'scripts/xchain-gap.mjs',
  'js/pool-discovery.js', 'js/holders-live.js',
  'tests/site/ci-contract-builds.test.js', 'tests/site/ab061-guardrails.test.js', 'tests/site/agent-rules.test.js', 'tests/site/lesson-sig.test.js',
].filter((f) => fs.existsSync(path.join(ROOT, f)));
test('every CI gate, alert-path and PC-runner file is RED and an "ask" (AB-078/AB-082)', () => {
  assert.ok(INFRA.length >= 12, 'setup: found the files');
  assert.deepStrictEqual(INFRA.filter((f) => !redGlobs.some((g) => globRe(g).test(f))), [], 'not RED in CLAUDE.md');
  assert.deepStrictEqual(INFRA.filter((f) => !ASK.some((g) => globRe(g).test(f))), [], 'no "ask" before editing');
});

test('the allowed everyday commands still run with no prompt (AB-082 rules do not block them)', () => {
  for (const cmd of ['git push -u origin claude/fix', 'git push origin claude/fix', 'gh pr create --fill', 'gh pr view 5', 'gh pr checks 5'])
    assert.ok(!denied('Bash', cmd) && matches(S.permissions.allow, 'Bash', cmd), cmd);
});
test('the Windows and glab credential stores are deny-listed for Read', () => {
  for (const r of ['Read(~/AppData/Roaming/GitHub CLI/**)', 'Read(~/.config/glab-cli/**)', 'Read(~/.git-credentials)']) assert.ok(S.permissions.deny.includes(r), r);
});

// scripts/check.mjs's "High-risk files changed" note must cover every RED file named in the CLAUDE.md list above
test('check.mjs flags a change to every RED gate, alert or runner file', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/check.mjs'), 'utf8');
  const re = new RegExp(/filter\(f => \/(.*)\/\.test\(f\)\)/.exec(src)[1]);
  const missing = [...INFRA, ...must].filter((f) => !re.test(f));
  assert.deepStrictEqual(missing, []);
});
