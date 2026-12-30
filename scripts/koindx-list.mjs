// Makes the saved list of KoinDX pools in js/koindx-pools.js (used only while KoinDX's own server is down).
// Run by hand, now and then; no scheduled job needs it. Read only: it asks a Koinos node, never signs, needs no key.
//   node scripts/koindx-list.mjs [file with more pool ids]
// Every pool already in the list, plus the ids in the file and KoinDX's own list when its server answers, is read again
// from the chain. A pool goes in only when it runs KoinDX's pair code, names two tokens, and holds MIN_KOIN or more.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(fileURLToPath(import.meta.url), '..', '..');
const require = createRequire(import.meta.url);
require('../js/koin-value.js'); require('../js/koinprice.js');
const Kdx = require('../js/koindx-pools.js');
const { PAIR_CODE } = require('../bot/src/code-check.js');
const { utils } = require('../vendor/koilib-9.4.1.min.js') || {};
const U = utils || globalThis.utils;
const MIN_KOIN = 200;
const NODE = 'https://api.koinos.io';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function call(method, params) {
  let err;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(NODE, { method: 'POST', body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }), signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (j.result !== undefined) return j.result;
      throw new Error((j.error && j.error.message) || 'no answer');
    } catch (e) { err = e; await wait(500 * (i + 1)); }
  }
  throw err;
}
const read = async (id, ep) => Kdx.pb(Kdx.bytes((await call('chain.read_contract', { contract_id: id, entry_point: ep, args: '' })).result));
const text = b => new TextDecoder('utf-8', { fatal: true }).decode(b || new Uint8Array());
async function each(list, n, f) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await f(list[i++]); })); }

const ids = new Set(Kdx.known().map(p => p.id));
if (process.argv[2]) for (const x of readFileSync(process.argv[2], 'utf8').match(/\b1[1-9A-HJ-NP-Za-km-z]{25,34}\b/g) || []) ids.add(x);
try { for (const p of await Kdx.fromApi()) ids.add(p.id); } catch (e) { console.log(`KoinDX's server: ${e.message}; using the ids we know`); }
const pools = [], tokens = new Map();
let other = 0;
await each([...ids], 4, async id => {
  // the code first: an address that is not a KoinDX pair is never asked anything else
  const who = U.decodeBase58(id);
  const g = await call('chain.invoke_system_call', { name: 'get_contract_metadata', args: U.encodeBase64url(Uint8Array.from([0x0a, who.length, ...who])) });
  const raw = g.value ? Kdx.pb(Kdx.pb(Kdx.bytes(g.value))[1] || new Uint8Array()) : {};
  const hash = raw[1] ? Buffer.from(raw[1]).toString('hex').replace(/^1220/, '') : '';
  if (hash !== PAIR_CODE) { other++; return; }
  const [t, r] = await Promise.all([read(id, 0x7d5b5ed7), read(id, 0x6d0c5abf)]);
  pools.push({ id, a: U.encodeBase58(t[1]), b: U.encodeBase58(t[2]), r: [r[2] || 0n, r[3] || 0n] });
});
await each([...new Set(pools.flatMap(p => [p.a, p.b]))], 4, async id => {
  const [s, n, d] = await Promise.all([read(id, 0xb76a7ca1), read(id, 0x82a3537f), read(id, 0xee80fd2f)]);
  const dec = Number(d[1] || 0n);
  if (!s[1] || dec > 18) throw new Error(`${id} does not answer like a token`);
  tokens.set(id, [id, text(s[1]), text(n[1]), dec]);
});
const w = (p, i) => Number(p.r[i]) / 10 ** tokens.get(i ? p.b : p.a)[3];
const rows = pools.map(p => ({ ...p, ra: w(p, 0), rb: w(p, 1) }));
const px = globalThis.KoinValue.prices(rows, globalThis.KoinValue.KOIN);
for (const p of rows) p.koin = globalThis.KoinValue.poolKoin(px, p).koin || 0;
const keep = rows.filter(p => p.koin >= MIN_KOIN).sort((x, y) => y.koin - x.koin); // the biggest pools are read first
const T = [...tokens.values()].filter(t => keep.some(p => p.a === t[0] || p.b === t[0]));
const at = new Map(T.map((t, i) => [t[0], i]));
// characters outside plain ASCII are written as \u....: a look-alike letter in a token's name stays visible in the file
const js = x => JSON.stringify(x).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const file = join(root, 'js', 'koindx-pools.js'), src = readFileSync(file, 'utf8');
const block = `// <list> made by scripts/koindx-list.mjs on ${new Date().toISOString().slice(0, 10)}\n  const TOKENS = [\n${T.map(t => '    ' + js(t)).join(',\n')},\n  ];\n  const POOLS = [\n${keep.map(p => '    ' + js([p.id, at.get(p.a), at.get(p.b)])).join(',\n')},\n  ];\n  // </list>`;
writeFileSync(file, src.replace(/\/\/ <list>[\s\S]*?\/\/ <\/list>/, () => block));
console.log(`${ids.size} pools read, ${other} not KoinDX pairs, ${keep.length} kept (${MIN_KOIN}+ KOIN), ${T.length} tokens`);
