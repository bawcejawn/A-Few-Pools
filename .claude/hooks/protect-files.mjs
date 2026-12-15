#!/usr/bin/env node
// Claude Code PreToolUse hook (Edit|Write|MultiEdit|NotebookEdit): refuses to write secret files. Node only (no jq), so it
// works the same on Carl's Windows PC (Git Bash) and in the cloud. Exit 2 = blocked (the message goes back to Claude).
// Input it cannot read is refused (exit 2). If node itself is missing the hook cannot run and Claude Code lets the edit
// through, so the deny rules in settings.json stay the real backstop; shell writes never pass through this hook at all.
// Lockfiles are NOT blocked (they are reviewed and pinned on purpose). Tested by tests/site/ai-kit.test.js.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

function blocked(filePath) {
  // one form for every spelling of the same file: back slashes, ./ and ../, doubled slashes, and the Windows forms that
  // still write the real file (trailing dots or spaces, an :alternate stream)
  const raw = posix.normalize(String(filePath || '').replace(/\\/g, '/').toLowerCase())
    .split('/').map((seg, i) => {
      const drive = i === 0 && /^[a-z]:/.test(seg) ? seg.slice(0, 2) : ''; // C: or C:bot.key (drive-relative)
      return drive + seg.slice(drive.length).replace(/:.*$/, '').replace(/[. ]+$/, '');
    }).join('/');
  const p = posix.normalize(raw.replace(/^([a-z]:)(?=[^/])/, '$1/'));
  const base = p.slice(p.lastIndexOf('/') + 1);
  if (!p) return null;
  if (/^\.env\.(example|sample|template)$/.test(base)) return null; // names only, must stay editable
  if (base === '.env' || base.startsWith('.env.')) return '.env file';
  if (base === '.dev.vars' || base.startsWith('.dev.vars.')) return '.dev.vars file';
  if (/\.(key|pem|p12|pfx)$/.test(base)) return 'key file';
  if (base === 'config.json' && /(^|\/)bot\/config\.json$/.test(p)) return 'bot/config.json';
  if (/(^|\/)bot\/(data|backups)\//.test(p)) return 'bot data or backups';
  if (/(^|\/)\.git\//.test(p)) return '.git folder';
  if (/(^|\/)\.ssh\//.test(p) || /(^|\/)\.config\/gh\//.test(p) || /(^|\/)\.gitconfig$/.test(p)) return 'credential file';
  return null;
}

{
  let path;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const t = input.tool_input || {};
    path = t.file_path ?? t.notebook_path ?? t.path ?? '';
  } catch {
    process.stderr.write("Blocked: the protect-files hook could not read its input\n");
    process.exit(2);
  }
  const why = blocked(path);
  if (why) {
    process.stderr.write(`Blocked: ${path} is a protected ${why}. Secrets are never edited by an AI (CLAUDE.md hard rule 2).\n`);
    process.exit(2);
  }
  process.exit(0);
}
