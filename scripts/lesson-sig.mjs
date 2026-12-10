// Approved rules need proof the agent cannot write itself (audit AB-078). Used by scripts/check.mjs (step 6).
// Every rule in CLAUDE.md "Approved rules" must be APPROVED in LESSONS.md AND signed by Carl: an SSH signature
// (namespace "afp-lesson", identity "carl") over the lesson's whole LESSONS.md entry plus its CLAUDE.md line, checked
// with `ssh-keygen -Y verify` against his public key in lessons/allowed_signers. The private key stays on Carl's own
// PC, outside every repo folder; no agent may read it (.claude/settings.json denies it). L-001 and L-002 were approved
// in chat before signatures existed: they pass only while their text is byte-for-byte what he approved.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export const NAMESPACE = 'afp-lesson';
export const IDENTITY = 'carl';
export const GRANDFATHERED = {
      'L-001': '1439072523babd54c8336c06bed2c374cd91e46c5665116586ac49180f34f5be',
      'L-002': '9f791e30d38c5031915325c6c2447715fc6c11809eae323c57bba766eb89d034',
    };

/** The exact text Carl signs for one rule: its LESSONS.md entry and its CLAUDE.md line ('' parts when missing). */
export function signedText(claude, lessons, id) {
  claude = claude.replace(/\r\n/g, '\n');
  lessons = lessons.replace(/\r\n/g, '\n');
  const section = (claude.split(/^## Approved rules\b.*$/m)[1] || '').split(/^## /m)[0];
  const rest = lessons.split(new RegExp(`^### ${id}\\b`, 'm'))[1];
  const block = rest === undefined ? '' : `### ${id}` + rest.split(/^### /m)[0];
  const line = (section.match(new RegExp(`^- ${id}:.*$`, 'm')) || [''])[0];
  return { block, line, text: `${block.trim()}\n${line.trim()}\n` };
}

/** The rule ids in CLAUDE.md "Approved rules" that have no valid signed approval. */
export function unsignedRules(root, { grandfathered = GRANDFATHERED, sshKeygen = 'ssh-keygen' } = {}) {
  const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n');
  const lessons = readFileSync(join(root, 'LESSONS.md'), 'utf8');
  const section = (claude.split(/^## Approved rules\b.*$/m)[1] || '').split(/^## /m)[0];
  const ids = [...new Set(section.match(/\bL-\d{3}\b/g) || [])];
  const bad = ids.filter((id) => {
    const { block, line, text } = signedText(claude, lessons, id);
    if (!(/Status:\s*APPROVED/.test(block) && /Approval:\s*"[^"]{3,}"\s*[-—]\s*Carl.*\d{4}-\d{2}-\d{2}/.test(block)) || !line) return true;
    if (grandfathered[id]) return createHash('sha256').update(text).digest('hex') !== grandfathered[id];
    const sig = join(root, 'lessons', `${id}.sig`);
    const keys = join(root, 'lessons', 'allowed_signers');
    if (!existsSync(sig) || !existsSync(keys)) return true;
    const r = spawnSync(sshKeygen, ['-Y', 'verify', '-f', keys, '-I', IDENTITY, '-n', NAMESPACE, '-s', sig], { input: text, encoding: 'utf8' });
    return r.status !== 0;
  });
  return { ids, bad };
}
