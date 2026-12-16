// Approved rules need proof the agent cannot write itself (audit AB-078). Used by scripts/check.mjs (step 6).
// Every rule in CLAUDE.md "Approved rules" must be APPROVED in LESSONS.md AND signed by Carl:
//  - docs/lessons/L-0xx.txt holds the exact text he approves: the lesson's whole LESSONS.md entry plus its CLAUDE.md
//    line (signedText below). It must match the repo (line endings and a BOM don't count), so a later edit fails.
//  - docs/lessons/L-0xx.sig is his SSH signature over that file's own bytes (namespace "afp-lesson", identity "carl"),
//    checked with `ssh-keygen -Y verify` against docs/lessons/allowed_signers. His private key stays in his own .ssh
//    folder; no agent may read it (.claude/settings.json).
//  - allowed_signers must hash to ALLOWED_SIGNERS_SHA256, so adding a key means changing this file too (RED); Carl
//    makes that change in a pull request he opens himself, with nothing else in it.
// L-001 and L-002 were approved in chat before signatures existed: they pass only while their text is byte-for-byte
// what he approved. A missing ssh-keygen (it needs OpenSSH 8.1 or newer: `ssh -V`) fails closed.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export const NAMESPACE = 'afp-lesson';
export const IDENTITY = 'carl';
export const DIR = join('docs', 'lessons');
// sha256 of docs/lessons/allowed_signers with LF line endings (no key yet: no new rule can be approved)
export const ALLOWED_SIGNERS_SHA256 = '3e4b32aa4796ef503b9637057eb6fa7ce51b3083e3ef6afa9670a399a4e9e867';
export const GRANDFATHERED = {
      'L-001': '1439072523babd54c8336c06bed2c374cd91e46c5665116586ac49180f34f5be',
      'L-002': '9f791e30d38c5031915325c6c2447715fc6c11809eae323c57bba766eb89d034',
    };

const lf = (t) => String(t).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
// Audit AB-111: EVERY "## Approved rules..." section counts (a second one further down too), up to the next "## "
// (any heading level or letter case)
const rulesText = (claude) => claude.split(/^#{1,6}[ \t]*approved rules\b.*$/im).slice(1).map((part) => part.split(/^#{1,6} /m)[0]).join('\n');
const sha = (t) => createHash('sha256').update(t).digest('hex');

/** The exact text Carl signs for one rule: its LESSONS.md entry and its CLAUDE.md line ('' parts when missing). */
export function signedText(claude, lessons, id) {
  claude = lf(claude);
  lessons = lf(lessons);
  const section = rulesText(claude);
  const rest = lessons.split(new RegExp(`^### ${id}\\b`, 'm'))[1];
  const block = rest === undefined ? '' : `### ${id}` + rest.split(/^### /m)[0];
  const line = (section.match(new RegExp(`^- ${id}:.*$`, 'm')) || [''])[0];
  return { block, line, text: `${block.trim()}\n${line.trim()}\n` };
}

/** The rule ids in CLAUDE.md "Approved rules" that have no valid signed approval. */
export function unsignedRules(root, { grandfathered = GRANDFATHERED, signersSha = ALLOWED_SIGNERS_SHA256, sshKeygen = 'ssh-keygen' } = {}) {
  const claude = lf(readFileSync(join(root, 'CLAUDE.md'), 'utf8'));
  const lessons = readFileSync(join(root, 'LESSONS.md'), 'utf8');
  const section = rulesText(claude);
  const ids = [...new Set(section.match(/\bL-\d{3}\b/g) || [])];
  // a rule needs an id to need a signature: any other text in an Approved rules section is refused outright
  const idless = section.split('\n').map((l) => l.trim()).filter((l) => l && !/^- L-\d{3}: \S/.test(l))
    .map((l) => `rule without an L-id: "${l.slice(0, 50)}"`);
  // an id on two lines: only the first line is what Carl signed, so a second one could say anything
  for (const id of ids) if ((section.match(new RegExp(`^- ${id}:`, 'gm')) || []).length !== 1) idless.push(`${id} appears on more than one line`);
  const keys = join(root, DIR, 'allowed_signers');
  const keysOk = existsSync(keys) && sha(lf(readFileSync(keys, 'utf8'))) === signersSha;
  const bad = ids.filter((id) => {
    const { block, line, text } = signedText(claude, lessons, id);
    if (!(/Status:\s*APPROVED/.test(block) && /Approval:\s*"[^"]{3,}"\s*[-—]\s*Carl.*\d{4}-\d{2}-\d{2}/.test(block)) || !line) return true;
    if (grandfathered[id]) return sha(text) !== grandfathered[id];
    const txt = join(root, DIR, `${id}.txt`);
    const sig = join(root, DIR, `${id}.sig`);
    if (!keysOk || !existsSync(txt) || !existsSync(sig)) return true;
    const signedBytes = readFileSync(txt);
    // the file Carl signed must say what the repo says now (Notepad's CRLF, a BOM or a missing last newline are fine)
    if (lf(signedBytes.toString('utf8')).replace(/\n*$/, '\n') !== text) return true;
    const r = spawnSync(sshKeygen, ['-Y', 'verify', '-f', keys, '-I', IDENTITY, '-n', NAMESPACE, '-s', sig], { input: signedBytes });
    return r.status !== 0;
  });
  return { ids, bad: [...bad, ...idless] };
}
