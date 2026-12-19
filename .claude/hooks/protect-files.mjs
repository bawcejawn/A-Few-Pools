#!/usr/bin/env node
// Claude Code PreToolUse hook (Edit|Write|MultiEdit|NotebookEdit): refuses to write secret files. Node only (no jq), so it
// works the same on Carl's Windows PC (Git Bash) and in the cloud. Exit 2 = blocked (the message goes back to Claude).
// Input it cannot read is refused (exit 2). If node itself is missing the hook cannot run and Claude Code lets the edit
// through, so the deny rules in settings.json stay the real backstop; shell writes never pass through this hook at all.
// Lockfiles are NOT blocked (they are reviewed and pinned on purpose). Tested by tests/site/ai-kit.test.js.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';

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
  // audit AB-111: a Windows short name (CONFIG~1.JSO, GIT~1) reaches the real file under another spelling; refuse it
  if (p.split('/').some((seg) => /~\d+(\.[^/]*)?$/.test(seg))) return 'Windows short (8.3) name; use the full name';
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

// Audit AB-111: the file the tool would REALLY write (links followed, short names expanded): the real path of the
// nearest folder that exists, plus the rest. Checked as well as the spelling given.
function realTarget(filePath) {
  let p = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), String(filePath || ''));
  const rest = [];
  for (let i = 0; i < 64 && !existsSync(p); i++) { const up = dirname(p); if (up === p) break; rest.unshift(basename(p)); p = up; }
  try { return join(realpathSync.native(p), ...rest); } catch { return ''; } // '' = could not be resolved: refused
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
  const real = path ? realTarget(path) : null;
  let linked = false;
  try { linked = !!real && existsSync(real) && statSync(real).isFile() && statSync(real).nlink > 1; } catch { /* not a file */ }
  const why = blocked(path) || (real === '' && 'path that could not be resolved') || (real && blocked(real))
    || (linked && 'hard-linked file (it may be a second name for a protected file)');
  if (why) {
    process.stderr.write(`Blocked: ${path} is a protected ${why}. Secrets are never edited by an AI (CLAUDE.md hard rule 2).\n`);
    process.exit(2);
  }
  process.exit(0);
}
