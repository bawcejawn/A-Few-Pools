// kt/ is code copied from Koinos Tools (github.com/bawcejawn/Koinos-Tools, MIT licence, see kt/LICENSE).
// This script is the ONLY way kt/tools/ changes (audit AB-063): it copies the files our pages use, and every file
// they import, from a Koinos Tools checkout at the commit named in kt/SOURCE, then makes A Few Pools' own changes,
// each listed below and each marked "A Few Pools change" in the code it writes.
//
//   node scripts/kt-sync.mjs <koinos-tools checkout>          rewrite kt/tools/ (the checkout must be at kt/SOURCE)
//   node scripts/kt-sync.mjs --check <koinos-tools checkout>  fail if kt/tools/ is not exactly what the sync writes
//
// To move to a newer Koinos Tools commit: check it out, put its full commit id in kt/SOURCE, run the sync, run
// `npm run check`, and review the diff. scripts/pr-check.mjs runs main's copy with --check --repo <PR> against a fresh clone at kt/SOURCE for every pull request.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// --repo <dir>: check another checkout's kt/ with THIS copy of the script (scripts/pr-check.mjs runs main's copy
// against a pull request, so the PR's own kt-sync.mjs never judges itself; audit AB-063/AB-066)
let KT_DIR = path.join(ROOT, 'kt');
const MARK = 'A Few Pools change';

// What our pages import (js/escrow-page.js, js/escrow-evm.js, js/xchain-page.js, js/p2p-*.js). Everything these
// import is copied too.
export const ROOTS = [
  'tools/escrow/src/escrow.js',
  'tools/escrow/src/evm-escrow.js',
  'tools/cross-chain-swap/src/chains.js',
  'tools/cross-chain-swap/src/claim.js',
  'tools/cross-chain-swap/src/evm.js',
  'tools/cross-chain-swap/src/koinos.js',
  'tools/cross-chain-swap/src/swap.js',
  'tools/koilib-fixes/src/index.js',
  'tools/wallet-scanner/src/scanner.js',
];
// Copied as they are (not JavaScript: no header).
export const PLAIN = ['tools/escrow/evm/runtime-fee.sha256'];
// Koinos Tools files kept at another place in kt/ (kt path -> Koinos Tools path), with the header.
export const MOVED = { 'copy.js': 'site/assets/copy.js', 'koilib-global.js': 'site/assets/koilib-global.js' };
// A Few Pools' own files in kt/ (not from Koinos Tools): left alone by the sync, allowed by the check.
// kt/LICENSE is Koinos Tools' MIT licence; EscrowFee.json is our build of tools/escrow/evm/EscrowFee.sol (its
// runtime is checked against runtime-fee.sha256 by tests/site/p2p-swaps.test.js). escrow-v2.wasm is our build of
// tools/escrow/contract at kt/SOURCE, for the one-time owner upload on escrow.html (its sha256 must be the version 2
// fingerprint in TEMPLATE_CODE: tests/site/escrow-v2-upload.test.js).
export const OWN = ['LICENSE', 'SOURCE', 'tools/escrow/evm/EscrowFee.json', 'tools/escrow/contract/escrow-v2.wasm'];

// A Few Pools' changes. Each `find` must appear exactly once in the Koinos Tools file, and each `put` must say
// "A Few Pools change": the sync stops otherwise, so a Koinos Tools change under one of these is never missed.
export const CHANGES = {
  'tools/cross-chain-swap/src/chains.js': [
    {
      find: 'export const MAINNET = Object.freeze({ swaps: false });',
      put: `// ${MARK}: the switch and the contracts come from js/pools-config.js (POOLS_CONFIG.crossChain), set only
// in a reviewed pull request after Carl deployed the contracts. Missing = off, nothing listed.
const AFP = (globalThis.POOLS_CONFIG && globalThis.POOLS_CONFIG.crossChain) || {};
export const MAINNET = Object.freeze({ swaps: AFP.mainnet === true });`,
    },
    {
      find: 'export const DEPLOYMENTS = Object.freeze({});',
      put: `// ${MARK}: chain key -> address, from POOLS_CONFIG.crossChain.deployments (only well-formed addresses).
export const DEPLOYMENTS = Object.freeze(Object.fromEntries(Object.entries(AFP.deployments || {})
  .filter(([k, v]) => typeof v === 'string' && (k.startsWith('evm-') ? /^0x[0-9a-fA-F]{40}$/.test(v) : /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(v)))));`,
    },
  ],
  'tools/cross-chain-swap/src/claim.js': [
    {
      find: 'provider, nodeUrl, signer, koinos, secondUrl, secondProvider, secondNodeUrl }) {',
      put: `provider, nodeUrl, signer, koinos, secondUrl, secondProvider, secondNodeUrl, extraOperations = [] }) { // ${MARK}: its fee`,
    },
    {
      find: "htlc: contract, action: 'claim', id, secret, chain, onStep,\n",
      put: `htlc: contract, action: 'claim', id, secret, chain, onStep, extraOperations, // ${MARK}: its fee\n`,
    },
  ],
  'tools/cross-chain-swap/src/koinos.js': [
    {
      find: /^export const CLAIM_RC_MIN = .*$/m,
      keep: true,
      put: `
// ${MARK}: a claim that also carries the fee transfer gets more room (a claim that ran out of Mana would
// still be in a block with its secret public, and the maker would have to claim again before the deadline).
export const CLAIM_FEE_RC_LIMIT = 60_000_000n;
export const CLAIM_FEE_RC_MIN = 15_000_000n;`,
    },
    {
      find: 'lockRules = {} }) {',
      put: `lockRules = {}, extraOperations = [] }) { // ${MARK}: its fee`,
    },
    {
      find: ': action === \'refund_to\' ? await buildKoinosRefundToOperations(htlc, id, to) : await buildKoinosRefundOperations(htlc, id);\n',
      keep: true,
      put: `    // ${MARK}: its fee (a KOIN transfer the receiver signs) goes in the same transaction, after the claim
    if (action === 'claim') operations = operations.concat(clone(extraOperations));
`,
    },
    {
      find: /    if \(available < CLAIM_RC_MIN\) \{\n      throw new Error\('This wallet has too little free Mana to claim \(it needs about ([0-9.]+) KOIN worth\)\. /,
      put: (m) => `    // ${MARK}: a claim with the fee needs more Mana
    const withFee = extraOperations.length > 0;
    const rcMin = withFee ? CLAIM_FEE_RC_MIN : CLAIM_RC_MIN;
    const rcMax = withFee ? CLAIM_FEE_RC_LIMIT : CLAIM_RC_LIMIT;
    if (available < rcMin) {
      throw new Error('This wallet has too little free Mana to claim (it needs about ' + (withFee ? '0.15' : '${m[1]}') + ' KOIN worth). `,
    },
    {
      find: 'rcLimit = available < CLAIM_RC_LIMIT ? available : CLAIM_RC_LIMIT;',
      put: `rcLimit = available < rcMax ? available : rcMax; // ${MARK}: the fee claim's limit`,
    },
  ],
  'tools/escrow/src/escrow.js': [
    {
      find: "export const DEPLOYMENTS = Object.freeze({ mainnet: '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ' });",
      put: `// ${MARK}: the mainnet escrow comes from js/pools-config.js (POOLS_CONFIG.escrow), set in a reviewed pull
// request, AND it must be the pinned live escrow (Koinos Tools pins the same one). A new escrow version goes live
// only by changing both in a reviewed PR.
export const PINNED_MAINNET_ESCROW = '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ'; // uploaded by Carl 2026-12-06, code 00792685...8ad3
export const DEPLOYMENTS = Object.freeze({ mainnet: globalThis.POOLS_CONFIG?.escrow === PINNED_MAINNET_ESCROW ? PINNED_MAINNET_ESCROW : null });`,
    },
    {
      find: "if (!DEPLOYMENTS.mainnet) return 'There is no escrow on Koinos mainnet yet.';\n  if (String(address) !== DEPLOYMENTS.mainnet) return `On Koinos mainnet only the shared escrow ${DEPLOYMENTS.mainnet} is used, never another address.`;",
      put: `// ${MARK}: our own name for it
  if (!DEPLOYMENTS.mainnet) return 'The A Few Pools escrow on Koinos mainnet is not live yet.';
  if (String(address) !== DEPLOYMENTS.mainnet) return \`On Koinos mainnet only the A Few Pools escrow \${DEPLOYMENTS.mainnet} is used, never another address.\`;`,
    },
    {
      find: "  // mainnet uses only the pinned escrow (DEPLOYMENTS): a new one there would never be used, so none is put there\n  if (network === 'mainnet') throw new Error('On Koinos mainnet only the shared escrow is used, so this page does not put a new one there. Nothing was sent.');\n",
      put: `  // ${MARK}: on mainnet the site owner uploads the NEWEST escrow version once (escrow.html, Advanced), from a
  // NEW account; it is used only after a reviewed pull request pins its address. Older versions are refused.
  if (network === 'mainnet' && TEMPLATE_CODE[await sha256Hex(bytecode)] !== TEMPLATE) {
    throw new Error(\`On Koinos mainnet only the newest escrow version (\${TEMPLATE}) can be uploaded. Nothing was sent.\`);
  }
`,
    },
    {
      find: '  const e = await readEscrow({ nodeUrl, provider, address: escrow });\n',
      put: `  // ${MARK}: a new mainnet escrow is not pinned yet (that takes a reviewed pull request), so the pin check would
  // refuse it: read it back without the pin (readNewMainnetEscrow).
  const e = network === 'mainnet' ? await readNewMainnetEscrow(nodeUrl, provider, escrow) : await readEscrow({ nodeUrl, provider, address: escrow });
`,
    },
    {
      find: '// Plain words for an error. step is the last onStep() value.\n',
      put: `// ${MARK}: after the owner's mainnet upload: the code must be the newest build, all three "authorizes" switches
// on, and the account's history must show that build was the first code ever put there. Returns { ok, reason? }.
export async function readNewMainnetEscrow(nodeUrl, provider, escrow, { readState = readContractState, history = checkEscrowHistory } = {}) {
  const st = await readState(nodeUrl, escrow);
  if (!st?.exists || TEMPLATE_CODE[st.codeSha256] !== TEMPLATE) return { ok: false, reason: 'its code is not the newest escrow build.' };
  if (st.flags?.upload !== true || st.flags?.call !== true || st.flags?.transaction !== true) return { ok: false, reason: 'its three "authorizes" switches are not all on.' };
  const h = await history(provider, escrow);
  return h?.ok === true ? { ok: true } : { ok: false, reason: h?.reason || 'its set-up history could not be checked.' };
}

// Plain words for an error. step is the last onStep() value.
`,
    },
    {
      find: "onStep = () => {}, secondProvider = null, secondNodeUrl = '', shown = null }) {",
      put: `onStep = () => {}, extraOperations = [], secondProvider = null, secondNodeUrl = '', shown = null }) { // ${MARK}: its fee`,
    },
    {
      find: "      if (checkTokens) await confirmTokensOnSecondNode({ provider: secondProvider, nodeUrl: secondNodeUrl, tokens: [deal.giveToken, deal.getToken], metas: { [deal.getToken]: meta }, shown: shown ?? {} });\n",
      keep: true,
      put: `      // ${MARK}: its fee (a token transfer the taker signs) goes in the same transaction, after the take
      operations = operations.concat(clone(extraOperations));
`,
    },
  ],
};

const header = (sha) => `// Copied from Koinos Tools (github.com/bawcejawn/Koinos-Tools, MIT licence, see kt/LICENSE) at commit ${sha} (kt/SOURCE) by scripts/kt-sync.mjs. A Few Pools changes are marked "${MARK}".\n`;

function importsOf(text) {
  return [...text.matchAll(/(?:import|export)\s[^;]*?from\s+(['"])([^'"]+)\1|import\s*\(\s*(['"])([^'"]+)\3\s*\)|^\s*import\s+(['"])([^'"]+)\5/gm)]
    .map((m) => m[2] || m[4] || m[6]);
}

/** Every file our pages need, from the roots, following relative imports. */
export function closure(kt) {
  const seen = new Set();
  const queue = [...ROOTS];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const text = fs.readFileSync(path.join(kt, f), 'utf8');
    for (const spec of importsOf(text)) {
      if (spec === 'koilib') continue;
      if (!spec.startsWith('.')) throw new Error(`${f} imports '${spec}': only relative imports and koilib can be copied`);
      const to = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
      // only files under tools/ (never above the checkout, never outside kt/ when written)
      if (!to.startsWith('tools/') || to.split('/').includes('..')) throw new Error(`${f} imports '${spec}', outside tools/`);
      queue.push(to);
    }
  }
  return [...seen].sort();
}

function applyChange(file, text, c) {
  let count;
  if (c.find instanceof RegExp) {
    count = (text.match(new RegExp(c.find.source, c.find.flags.includes('g') ? c.find.flags : `${c.find.flags}g`)) || []).length;
  } else {
    count = text.split(c.find).length - 1;
  }
  if (count !== 1) throw new Error(`${file}: a change's text is found ${count} times in Koinos Tools (expected once): ${String(c.find).slice(0, 80)}`);
  return text.replace(c.find, (...m) => {
    const whole = m[0];
    const out = typeof c.put === 'function' ? c.put(m) : c.put;
    if (!out.includes(MARK)) throw new Error(`${file}: a change does not say "${MARK}"`);
    return c.keep ? whole + out : out;
  });
}

/** The kt/ copy of one Koinos Tools file. */
export function transform(file, text, sha) {
  const depth = file.split('/').length - 1; // tools/x/src/f.js -> 3
  const global = `${'../'.repeat(depth)}koilib-global.js`;
  let out = text.replace(/\r\n/g, '\n');
  out = out.replace(/^(import \{[^}]*\} from )'koilib';/gm, `$1'${global}'; // ${MARK}: relative path instead of an import map`);
  // any other way of loading koilib (multi-line, double quotes, import()) is refused, not copied as it is
  const code = out.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  if (/^\s*(import|export)\b[^\n]*from ['"]koilib['"]|\}\s*from\s*['"]koilib['"]|import\s*\(\s*['"]koilib['"]/m.test(code)) throw new Error(`${file}: an import of koilib this sync can't rewrite`);
  for (const c of CHANGES[file] ?? []) out = applyChange(file, out, c);
  return header(sha) + out;
}

/** { path in kt/ -> content } for the checkout `kt`. */
export function build(kt, sha) {
  const out = {};
  for (const f of closure(kt)) out[f] = transform(f, fs.readFileSync(path.join(kt, f), 'utf8'), sha);
  for (const [f, from] of Object.entries(MOVED)) out[f] = transform(from, fs.readFileSync(path.join(kt, from), 'utf8'), sha);
  for (const f of PLAIN) out[f] = fs.readFileSync(path.join(kt, f), 'utf8').replace(/\r\n/g, '\n');
  for (const f of Object.keys(CHANGES)) if (!out[f]) throw new Error(`${f} has A Few Pools changes but is no longer copied`);
  return out;
}

function listKt(dir = KT_DIR, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const rel = base ? `${base}/${d.name}` : d.name;
    return d.isDirectory() ? listKt(path.join(dir, d.name), rel) : [rel];
  });
}

/** What differs between kt/ (in `dir`) and `want`: missing, changed and unlisted files. */
export function differences(want, dir = KT_DIR, sha = '') {
  const problems = [];
  for (const [f, text] of Object.entries(want)) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) problems.push(`missing: kt/${f}`);
    else if (fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== text) problems.push(`differs from Koinos Tools ${sha.slice(0, 7)} + the listed changes: kt/${f}`);
  }
  for (const f of listKt(dir)) if (!OWN.includes(f) && !(f in want)) problems.push(`not from Koinos Tools and not listed as our own: kt/${f}`);
  return problems;
}

const readSource = (dir) => { try { return fs.readFileSync(path.join(dir, 'SOURCE'), 'utf8').trim(); } catch { return ''; } };
const committedSource = () => { try { return execFileSync('git', ['-C', ROOT, 'show', 'HEAD:kt/SOURCE'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/**
 * AB-063 / AB-109: '' when `sha` is `base` or newer (base is one of its ancestors in the Koinos Tools checkout `kt`),
 * otherwise why not. No base (a first sync): ''.
 */
export function notOlder(kt, base, sha) {
  if (!/^[0-9a-f]{40}$/.test(String(base || '')) || base === sha) return '';
  try {
    execFileSync('git', ['-C', kt, 'cat-file', '-e', `${base}^{commit}`], { stdio: 'ignore' });
  } catch {
    return `kt/SOURCE ${base} (the base) is not in the Koinos Tools checkout, so it can't be shown that ${sha} is not older: fetch Koinos Tools main first (AB-109).`;
  }
  try {
    execFileSync('git', ['-C', kt, 'merge-base', '--is-ancestor', base, sha], { stdio: 'ignore' });
    return '';
  } catch {
    return `kt/SOURCE ${sha} is not the same as or newer than main's ${base}: kt/ must never move back to older Koinos Tools code (AB-109).`;
  }
}

function main(argv) {
  const r = argv.indexOf('--repo');
  if (r >= 0) {
    if (!argv[r + 1] || argv[r + 1].startsWith('--')) throw new Error('--repo needs the path of an A Few Pools checkout.');
    KT_DIR = path.join(path.resolve(argv[r + 1]), 'kt'); argv = argv.filter((_, i) => i !== r && i !== r + 1);
  }
  const check = argv[0] === '--check';
  const kt = path.resolve(check ? argv[1] ?? '' : argv[0] ?? '');
  if (!kt || !fs.existsSync(path.join(kt, 'tools'))) throw new Error('Give the path of a Koinos Tools checkout.');
  const sha = fs.readFileSync(path.join(KT_DIR, 'SOURCE'), 'utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('kt/SOURCE must hold a full Koinos Tools commit id.');
  const head = execFileSync('git', ['-C', kt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== sha) throw new Error(`The Koinos Tools checkout is at ${head}, but kt/SOURCE says ${sha}.`);
  // AB-063 / AB-109: kt/ never moves back to an older Koinos Tools commit (that would bring back code it fixed since).
  // With --repo (the gate), the base is this script's own repo (main); syncing in place, the base is the kt/SOURCE
  // committed at HEAD.
  const base = r >= 0 ? readSource(path.join(ROOT, 'kt')) : committedSource();
  // the gate always has main's kt/SOURCE: an unreadable one there fails closed (a first local sync has none: no check)
  if (r >= 0 && !/^[0-9a-f]{40}$/.test(base)) throw new Error('main\'s kt/SOURCE could not be read, so kt/ can\'t be checked (AB-109).');
  const back = notOlder(kt, base, sha);
  if (back) throw new Error(back);
  const want = build(kt, sha);
  const have = listKt().filter((f) => !OWN.includes(f));
  if (check) {
    const problems = differences(want, KT_DIR, sha);
    if (problems.length) {
      console.error(`kt/ check FAILED (audit AB-063). Change kt/ only with scripts/kt-sync.mjs:\n  ${problems.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`kt/ check PASS: ${Object.keys(want).length} files = Koinos Tools ${sha.slice(0, 7)} + ${Object.values(CHANGES).flat().length} marked changes`);
    return;
  }
  for (const f of have) if (!(f in want)) fs.rmSync(path.join(KT_DIR, f));
  for (const [f, text] of Object.entries(want)) {
    fs.mkdirSync(path.dirname(path.join(KT_DIR, f)), { recursive: true });
    fs.writeFileSync(path.join(KT_DIR, f), text);
  }
  console.log(`kt/ synced: ${Object.keys(want).length} files from Koinos Tools ${sha.slice(0, 7)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`kt-sync: ${e.message}`);
    process.exit(1);
  }
}
