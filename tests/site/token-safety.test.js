// #29 safety card: shown for tokens that are not on the official list, never for official ones; display only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../../js/token-safety.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('official tokens get no card', () => {
  assert.strictEqual(S.card({ sym: 'vETH', id: '1x', official: true, listed: true }, [{ usd: 500 }]), null);
  assert.strictEqual(S.card(null, []), null);
});

test('unlisted token in a thin pool is danger', () => {
  const c = S.card({ sym: 'MOON', id: '1moon', official: false, listed: false }, [{ usd: 3 }]);
  assert.strictEqual(c.level, 'danger');
  assert.ok(c.lines.every(l => l.bad), 'all three lines are warnings');
  assert.match(c.lines[2].text, /about \$3: very thin/);
});

test('KoinDX-listed token with a deep pool is caution, not danger', () => {
  const c = S.card({ sym: 'UPX', id: '1up', official: false, listed: true }, [{ usd: 40 }, { usd: 2500 }]);
  assert.strictEqual(c.level, 'caution');
  assert.strictEqual(c.lines[1].bad, false);
  assert.match(c.lines[2].text, /2 pools; the deepest holds about \$2,500\.$/);
});

test('no priced pool says so', () => {
  const c = S.card({ sym: 'X', id: '1x', official: false, listed: false }, []);
  assert.match(c.lines[2].text, /No pool/);
  assert.strictEqual(c.level, 'danger');
});

test('swap box card: escaped, official tokens skipped, display only', () => {
  const vm = require('vm');
  const ctx = { AFP_TEST: true, console, setTimeout: () => 0, URLSearchParams, localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: () => null, addEventListener() {} }, fetch: async () => { throw new Error('offline'); } };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.POOLS_CONFIG = { tokens: [{ sym: 'KOIN', id: 'KOIN' }] };
  vm.createContext(ctx);
  vm.runInContext(src('js/loopcore.js'), ctx);
  vm.runInContext(src('js/token-safety.js'), ctx);
  ctx.OFFICIAL_TOKENS = { isOfficial: (net, id) => id === 'KOIN' };
  ctx.AFP = { T: {}, pools: [], KDX_RAW: [], KDX_DONE: true };
  vm.runInContext(src('js/swap.js'), ctx);
  const T = ctx.AFPSwapTest;
  T.addTok({ id: 'KOIN', sym: 'KOIN', dec: 8, listed: true });
  T.addTok({ id: '1evil', sym: '<img src=x onerror=alert(1)>', dec: 8, listed: false });
  T.setPools([{ venue: 'koindx', id: 'p1', t: ['KOIN', '1evil'], r: [1n, 1n], fee: 25, usd: 20 },
    { venue: 'own', id: 'own:x', t: ['KOIN', '1evil'], r: [1n, 1n], fee: 300, usd: 1e6 }]);
  const h = T.safetyHtml(['KOIN', '1evil']);
  assert.ok(!h.includes('<img'), 'symbol is escaped');
  assert.ok(h.includes('&lt;img'), 'symbol shown escaped');
  assert.strictEqual((h.match(/class="safety/g) || []).length, 1, 'one card: KOIN is official');
  assert.match(h, /safety danger/);
  assert.match(h, /1 pool; the deepest holds about \$20/, 'own pool with unknown price is not counted as $1,000,000');
  assert.strictEqual(T.safetyHtml(['KOIN']), '', 'official only: no card');
  const s = src('js/swap.js'), fn = s.slice(s.indexOf('function safetyHtml'), s.indexOf('// one swap per venue'));
  assert.ok(!/FROM\s*=[^=]|TO\s*=[^=]|ROUTE\s*=|doSwap|ops\.push/.test(fn), 'the card never changes the swap');
  const html = src('index.html');
  assert.ok(html.includes('id="sSafety"'));
  assert.ok(html.indexOf('js/token-safety.js') < html.indexOf('js/swap.js'), 'token-safety.js loads before swap.js');
});
