// RUN 5 leftovers of AB-082, AB-111 and AB-120 in .claude/settings.json (Carl approved all three in chat, 2026-12-19):
// agents ask before editing .gitattributes (it changes what the bot updater's zip holds, AB-120) or any js/ file
// (every page script runs in users' browsers), and never read Cloudflare wrangler login files (deploy rights).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const s = JSON.parse(fs.readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8'));
const deny = s.permissions.deny || [], ask = s.permissions.ask || [];

test('editing .gitattributes or any js/ file asks first', () => {
  assert.ok(ask.includes('Edit(./.gitattributes)'));
  assert.ok(ask.includes('Edit(./js/**)'));
});

test('wrangler login files are never read (Linux, macOS and Windows places, and a project-local .wrangler folder)', () => {
  for (const r of ['Read(~/.wrangler/**)', 'Read(~/.config/.wrangler/**)', 'Read(~/AppData/**/.wrangler/**)', 'Read(~/Library/Preferences/.wrangler/**)', 'Read(./**/.wrangler/**)'])
    assert.ok(deny.includes(r), r);
});

test('no rule was loosened: nothing is in allow that edits or reads files', () => {
  assert.ok((s.permissions.allow || []).every(r => /^Bash\((git push|gh pr (create|view|list|checks))/.test(r)), JSON.stringify(s.permissions.allow));
});
