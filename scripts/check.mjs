// One command for "is the repo healthy?":  npm run check   (or  node scripts/check.mjs)
//   --quick          skip the bot unit tests (site tests, hash check, secret scan, rule check still run)
//   --report FILE    also write a short Markdown report (used by the weekly GitHub check)
// Zero dependencies. Works on Windows, macOS and Linux with Node 20+.
// It never touches the network, never reads key files, and never prints a secret it finds (only file:line).
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hardRulesProblem, unsignedRules } from './lesson-sig.mjs';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const args = process.argv.slice(2);
const quick = args.includes('--quick');
const reportFile = args.includes('--report') ? args[args.indexOf('--report') + 1] : null;
const results = []; // { name, status: 'PASS'|'FAIL'|'SKIP'|'NOTE', detail }
const add = (name, status, detail = '') => {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(4)}  ${name}${detail ? '  -  ' + detail.split('\n')[0] : ''}`);
};
const run = (cmd, cmdArgs, cwd = root) =>
  spawnSync(cmd, cmdArgs, { cwd, encoding: 'utf8', shell: process.platform === 'win32' && cmd === 'npm' });
const git = (...a) => run('git', a);

// 1. Node version
const major = Number(process.versions.node.split('.')[0]);
add('Node 20 or newer', major >= 20 ? 'PASS' : 'FAIL', `you have ${process.versions.node}`);

// 2. Vendored libraries still match their pinned hashes (same check CI does with sha256sum)
try {
  const lines = readFileSync(join(root, 'vendor', 'SHA256SUMS'), 'utf8').split(/\r?\n/).filter(Boolean);
  const bad = [];
  for (const line of lines) {
    const m = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const file = join(root, m[2].trim());   // paths in SHA256SUMS already start with vendor/
    const got = existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'missing';
    if (got !== m[1].toLowerCase()) bad.push(m[2].trim());
  }
  add('Vendored libraries match vendor/SHA256SUMS', bad.length ? 'FAIL' : 'PASS', bad.join(', '));
} catch (e) { add('Vendored libraries match vendor/SHA256SUMS', 'FAIL', e.message); }

// 3. Website regression tests (no install, no network)
{
  const dir = join(root, 'tests', 'site');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.test.js') || f.endsWith('.test.mjs')).map(f => join('tests', 'site', f)) : [];
  if (!files.length) add('Site tests (tests/site)', 'SKIP', 'no test files found');
  else {
    const r = run(process.execPath, ['--test', ...files]);
    const tail = (r.stdout || '').split(/\r?\n/).filter(l => /^# (pass|fail)|^ℹ (pass|fail)/.test(l)).join(' ');
    add('Site tests (tests/site)', r.status === 0 ? 'PASS' : 'FAIL', tail || (r.stderr || '').slice(0, 200));
  }
}

// 4. Bot unit tests (need `npm ci --workspaces=false` inside bot/ once)
if (quick) add('Bot tests (bot/)', 'SKIP', '--quick');
else if (!existsSync(join(root, 'bot', 'node_modules'))) add('Bot tests (bot/)', 'SKIP', 'run "npm ci --workspaces=false" inside the bot folder once, then re-run');
else {
  const r = run('npm', ['test', '--silent'], join(root, 'bot'));
  const tail = (r.stdout || '').split(/\r?\n/).filter(l => /^ℹ (pass|fail)/.test(l)).join(' ');
  add('Bot tests (bot/)', r.status === 0 ? 'PASS' : 'FAIL', tail || (r.stderr || '').slice(0, 200));
}

// 5. Secret scan of tracked files (patterns only; never prints the secret)
{
  const tracked = git('ls-files').stdout.split(/\r?\n/).filter(Boolean);
  const nameBad = tracked.filter(f => /(^|\/)(bot\.key|[^/]*\.key|\.env|\.dev\.vars|config\.json)$/i.test(f) && !/example/i.test(f));
  const skip = /(^vendor\/|package-lock\.json$|\.wasm$|SHA256SUMS$|\.(png|jpg|svg|ico|webmanifest)$|^bot\/guard\/)/;
  const pats = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
    /\bsk-ant-[A-Za-z0-9_-]{20,}/,
    /CLAUDE_CODE_OAUTH_TOKEN\s*[=:]\s*['"]?[A-Za-z0-9._-]{20,}/,
    /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/,            // Koinos / Bitcoin-style WIF private key
    /(private[_ -]?key|priv[_ -]?key|secret|seed)\w*['"]?\s*[=:]\s*['"]?(0x)?[0-9a-fA-F]{64}\b/i,   // 32-byte hex named like a key (pool ids and tx hashes are fine)
    /(mnemonic|seed phrase)\s*[=:]\s*['"][a-z ]{30,}['"]/i,
  ];
  const hits = [...nameBad.map(f => `${f} (file name looks like a secret)`)];
  for (const f of tracked) {
    if (skip.test(f)) continue;
    let text; try { if (statSync(join(root, f)).size > 400000) continue; text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    text.split(/\r?\n/).forEach((line, i) => { if (pats.some(p => p.test(line))) hits.push(`${f}:${i + 1}`); });
  }
  add('No secrets in tracked files', hits.length ? 'FAIL' : 'PASS', hits.slice(0, 5).join(', '));
}

// 6. Self-improvement integrity: every rule in CLAUDE.md "Approved rules" must be APPROVED by Carl in LESSONS.md and
// signed with his SSH key (scripts/lesson-sig.mjs, audit AB-078). An `Approval: "..." - Carl <date>` line alone proves
// nothing (anyone can type it): the rule passes only with docs/lessons/<id>.sig checked by `ssh-keygen -Y verify` against
// docs/lessons/allowed_signers, or for L-001/L-002 with their exact approved text.
{
  const cm = join(root, 'CLAUDE.md'), ls = join(root, 'LESSONS.md');
  if (!existsSync(cm) || !existsSync(ls)) add('Approved rules have Carl\'s signature', 'SKIP', 'CLAUDE.md or LESSONS.md missing');
  else {
    const { ids, bad } = unsignedRules(root);
    add('Approved rules have Carl\'s signature', bad.length ? 'FAIL' : 'PASS', bad.length ? `no valid signed approval for ${bad.join(', ')} (ssh-keygen -Y verify; see LESSONS.md "Signing an approval")` : `${ids.length} approved rule(s)`);
    // AB-138: the Hard rules are pinned to the text Carl approved
    const hr = hardRulesProblem(root);
    add('Hard rules are the text Carl approved', hr ? 'FAIL' : 'PASS', hr || '');
  }
}

// 7. Heads-up (not a failure): did this work touch the high-risk files?
{
  const changed = new Set();
  for (const a of [['diff', '--name-only', 'HEAD'], ['diff', '--name-only', 'origin/main...HEAD']])
    git(...a).stdout.split(/\r?\n/).filter(Boolean).forEach(f => changed.add(f));
  const red = [...changed].filter(f => /^(bot\/|contracts\/|integration\/|kt\/|docs\/lessons\/|js\/(pools-config|abi|loopcore|swap|eth-swap|eth-abi|buy|wallet|pools|baskets|dust|launch|rebalance|roadmap-votes|route|escrow-page|escrow-evm|p2p-fee|p2p-board|xchain-page|signed-check|prepared-upload|code-pin|official-tokens|launch-rules|token-safety|poolabi|basketsabi|votesabi|sharelockabi|offersabi|escrowabi|swaplockabi|rpc-failover|koinprice|pocket)\.js|sw\.js|scripts\/(check|kt-sync|lesson-sig|pr-check|gate-sandbox|check-contract-builds|pool-stats|token-holders|market-history|pool-summary|xchain-gap)\.mjs|js\/(pool-discovery|holders-live)\.js|workers\/|\.gitlab-ci\.yml|\.github\/|tests\/site\/(no-host-ci|ci-contract-builds|ab061-guardrails|agent-rules|lesson-sig)\.test\.js|vendor\/|\.github\/workflows\/|\.claude\/|CLAUDE\.md|LESSONS\.md|terms\.html|\.gitattributes)/.test(f));
  add('High-risk files changed (needs Carl\'s review before any push)', red.length ? 'NOTE' : 'PASS', red.slice(0, 6).join(', '));
}

const failed = results.filter(r => r.status === 'FAIL').length;
console.log(`\nCHECK: ${failed ? 'FAIL (' + failed + ')' : 'PASS'}`);
if (reportFile) {
  const icon = { PASS: 'OK', FAIL: 'FAIL', SKIP: 'skipped', NOTE: 'note' };
  writeFileSync(reportFile, `### Check script: ${failed ? 'FAIL' : 'PASS'}\n\n| Check | Result | Detail |\n|---|---|---|\n` +
    results.map(r => `| ${r.name} | ${icon[r.status]} | ${r.detail.split('\n')[0].replace(/\|/g, '/')} |`).join('\n') + '\n');
}
process.exit(failed ? 1 : 0);
