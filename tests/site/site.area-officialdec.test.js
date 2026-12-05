// Added with the AB-044 fix (audit round 3); ROOT adjusted for tests/site/, nothing else changed.
// Area I (fixcheck 2026-12-05), candidate: KoinDX's token list (third-party, fetched from tokens.koindx.com at
// js/swap.js:53) overwrites the decimals and symbol of the site's own pool tokens (KOIN, vUSDT, ...), because
// js/swap.js:56 adds the config tokens first and addTok (js/swap.js:29) lets a later entry replace dec/sym.
// The swap amount is toRaw(typed, tok(FROM).dec) (js/swap.js:303), so a wrong or hostile list entry changes the
// raw amount the user signs while the review screen (same wrong decimals) still shows the typed number.
// SAFE behaviour asserted: after loadTokens, a config token keeps the decimals and symbol from js/pools-config.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'js', 'swap.js'), 'utf8');

function grab(re, what) { const m = src.match(re); assert.ok(m, 'could not find ' + what + ' in js/swap.js'); return m[0]; }

test('KoinDX token list cannot change decimals or symbol of the site\'s own tokens', async () => {
  const addTok = grab(/const addTok = t => \{[^\n]*\n/, 'addTok');
  // loadTokens body up to its closing brace at two-space indent
  const load = grab(/async function loadTokens\(\) \{[\s\S]*?\n  \}\n/, 'loadTokens');
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
  const ctx = {
    KOIN, VHP: '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', console: { warn() {} },
    T: { KOIN: { id: KOIN, sym: 'KOIN', dec: 8 }, vUSDT: { id: VUSDT, sym: 'vUSDT', dec: 8 } },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    const A = () => ({ T });
    const normId = id => (id === 'koin' ? KOIN : id === 'vhp' ? VHP : id);
    const TOK = new Map(); const KDX_LIST = new Set();
    const custom = () => [];
    const TOKLIST = Promise.resolve([
      { address: KOIN, symbol: 'KOIN', name: 'Koinos', decimals: 6 },
      { address: '${VUSDT}', symbol: 'vUSDC', name: 'fake', decimals: 18 },
    ]);
    ${addTok}
    ${load}
    globalThis.__run = async () => { await loadTokens(); return { k: TOK.get(KOIN), u: TOK.get('${VUSDT}') }; };
  `, ctx);
  const { k, u } = await ctx.__run();
  assert.strictEqual(Number(k.dec), 8, 'KOIN decimals must stay 8 (from pools-config), not the list\'s value');
  assert.strictEqual(Number(u.dec), 8, 'vUSDT decimals must stay 8');
  assert.strictEqual(u.sym, 'vUSDT', 'vUSDT symbol must not be renamed by the list');
});
