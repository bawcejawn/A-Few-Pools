// The sign-in files of Claude, npm and Docker may hold tokens, so the AI rules never let an agent read them
// (with the GitHub, GitLab, SSH and Cloudflare sign-ins that were already on the list).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the deny list names the Claude, npm and Docker sign-in files', () => {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../../.claude/settings.json'), 'utf8'));
  for (const f of ['~/.claude/.credentials.json', '~/.npmrc', '~/.docker/config.json']) assert.ok(s.permissions.deny.includes(`Read(${f})`), f);
});
