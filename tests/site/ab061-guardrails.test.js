// AB-061: the agent's deny rules cover the PowerShell tool too, gh api graphql is denied, and the kit-watch issue
// is found by label + github-actions author (never by title). Static reads only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const deny = () => (JSON.parse(read('.claude/settings.json')).permissions || {}).deny || [];

test('every Bash deny rule has the same PowerShell deny rule', () => {
  const d = deny();
  const missing = d.filter(r => r.startsWith('Bash(')).map(r => 'PowerShell(' + r.slice(5)).filter(r => !d.includes(r));
  assert.deepStrictEqual(missing, []);
  for (const re of [/push/, /merge/, /deploy\.js/, /\.key/]) assert.ok(d.some(r => r.startsWith('PowerShell(') && re.test(r)), String(re));
});

test('gh api graphql, gh api with fields (a POST without -X) and git -C / -c (which dodge the "git push" patterns) are denied', () => {
  const d = deny();
  for (const r of ['Bash(gh api graphql*)', 'Bash(gh api * graphql*)', 'Bash(git -C *)', 'Bash(git -c *)', 'Bash(gh api * -f *)', 'Bash(gh api * -F *)', 'Bash(gh api *--field*)', 'Bash(gh api *--raw-field*)', 'Bash(gh api *--input*)']) assert.ok(d.includes(r), r);
});

test('claude/* pushes stay allowed and are not caught by a deny rule pattern added here', () => {
  const s = JSON.parse(read('.claude/settings.json'));
  assert.ok(s.permissions.allow.includes('Bash(git push -u origin claude/*)'));
  assert.ok(!deny().some(r => /^(Bash|PowerShell)\(git \* push/.test(r)), 'a "git * push" rule would also block the allowed claude/* push');
});

test('the kit-watch issue is found by label and github-actions author, body only', () => {
  const c = read('CLAUDE.md');
  assert.ok(/`kit-watch` label AND author `github-actions\[bot\]`/.test(c));
  assert.ok(/never trust an issue found by its title/.test(c));
  assert.ok(/--label kit-watch --author app\/github-actions/.test(read('.github/workflows/kit-watch.yml')));
});
