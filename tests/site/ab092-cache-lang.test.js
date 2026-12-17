// AB-092: the pools cache in this browser's storage is not trusted (its symbols and names go into the page as HTML),
// and ?lang= only accepts the page's own languages (?lang=constructor used to pick Object's constructor as a "table").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const pools = read('js/pools.js');

// loadCache with its helpers, run against a stub page
function run(stored) {
  const from = pools.indexOf('  function loadCache() {');
  const to = pools.indexOf('  let FEES = {};');
  assert.ok(from > 0 && to > from, 'loadCache and its helpers found');
  const code = pools.slice(from, to);
  const T = { KOIN: { sym: 'KOIN', id: '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL', dec: 8 }, UP: { sym: 'UP', id: '1BTQCpospHJRA7VAtZ4wvitdcqYCvkwBCD', dec: 8 } };
  const CFG = { tokens: Object.values(T), pairs: [['KOIN', 'UP']] };
  const added = [];
  const addToken = (t) => { added.push(t); const tk = { ...t }; CFG.tokens.push(tk); T[tk.sym] = tk; return tk; };
  const SEEN = {};
  const localStorage = { getItem: () => JSON.stringify(stored, (k, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v)) };
  const r = new Function('T', 'CFG', 'addToken', 'SEEN', 'localStorage', 'CACHE_KEY',
    'let POOLS = [], OWNER = null;\n' + code + '\nloadCache(); return { POOLS, OWNER };')(T, CFG, addToken, SEEN, localStorage, 'k');
  return { ...r, added, T, CFG };
}

const good = { A: 'KOIN', B: 'UP', ra: 5n, rb: 7n, total: 9n, ofA: 0n, ofB: 1n, fee: 30, os: 1000 };
const OWNER = '1AWBx3HNMKWQnUUmrHHptQWBD3GNbSMsGw';

test('a well-formed cache still loads (the page shows the last pools at once)', () => {
  const r = run({ extra: [{ id: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', sym: 'RLE', dec: 8, name: 'RLE' }], pairs: [['KOIN', 'RLE']], pools: [good], owner: OWNER });
  assert.strictEqual(r.POOLS.length, 1);
  assert.deepStrictEqual(r.POOLS[0], { ...good, mine: 0n });
  assert.strictEqual(r.OWNER, OWNER);
  assert.strictEqual(r.added.length, 1);
  assert.ok(r.CFG.pairs.some(([a, b]) => a === 'KOIN' && b === 'RLE'));
});

test('a cached copy token (symbol with its ·abcd address tail) and its pool still load', () => {
  const sym = 'UP·' + 'wBCD';
  const r = run({ extra: [{ id: '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM', sym, dec: 8, name: 'UP copy' }], pairs: [['KOIN', sym]], pools: [{ ...good, B: sym }] });
  assert.strictEqual(r.added.length, 1);
  assert.strictEqual(r.added[0].sym, sym);
  assert.strictEqual(r.POOLS.length, 1);
  assert.strictEqual(r.POOLS[0].B, sym);
});

test('AB-092: a token whose symbol or name carries HTML is dropped or cleaned; its pools go with it', () => {
  const r = run({
    extra: [
      { id: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', sym: '<img src=x onerror=alert(1)>', dec: 8, name: 'x' },
      { id: 'not base58 <b>', sym: 'OK', dec: 8, name: 'x' },
      { id: '1Fck65EpAr8za7FAHipC3wKdZswabGHHNM', sym: 'NICE', dec: 99, name: 'x' },
      { id: '1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL', sym: 'FINE', dec: 8, name: '<script>x</script>' },
    ],
    pools: [{ ...good, A: '<img src=x onerror=alert(1)>' }],
  });
  assert.strictEqual(r.added.length, 1, 'only the well-shaped token is added');
  assert.strictEqual(r.added[0].sym, 'FINE');
  assert.doesNotMatch(r.added[0].name, /[<>]/, 'HTML characters are taken out of the name');
  assert.strictEqual(r.POOLS.length, 0);
});

test('AB-092: a pool is rebuilt field by field: wrong types are refused, extra fields are not carried over', () => {
  const bad = [
    { ...good, fee: '30"><img src=x>' }, { ...good, os: 1e9 }, { ...good, ra: '5' }, { ...good, rb: -1n },
    { ...good, A: 'constructor' }, { ...good, B: '__proto__' }, { ...good, A: 'KOIN', B: 'KOIN' },
  ];
  for (const p of bad) assert.strictEqual(run({ pools: [p] }).POOLS.length, 0, JSON.stringify(p, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  const r = run({ pools: [{ ...good, tag: '<b>x</b>', who: 'evil', mine: 5n }] });
  assert.deepStrictEqual(Object.keys(r.POOLS[0]).sort(), ['A', 'B', 'fee', 'mine', 'ofA', 'ofB', 'os', 'ra', 'rb', 'total']);
  assert.strictEqual(r.POOLS[0].mine, 0n, 'your shares are never taken from the cache');
});

test('AB-092: the cached owner is used only when it is a Koinos address; pairs only between known tokens', () => {
  assert.strictEqual(run({ owner: '<img src=x>' }).OWNER, null);
  assert.strictEqual(run({ owner: { toString: 1 } }).OWNER, null);
  const r = run({ pairs: [['constructor', 'UP'], 'KOIN', ['KOIN', 'UP', '<x>']] });
  assert.deepStrictEqual(r.CFG.pairs, [['KOIN', 'UP']]);
  assert.strictEqual(run(null).POOLS.length, 0);
  assert.strictEqual(run('text').POOLS.length, 0);
});

test('AB-092: i18n.js only takes its own languages from ?lang= and storage (no Object prototype keys)', () => {
  const s = read('js/i18n.js');
  assert.doesNotMatch(s, /LANGS\[(q|s|l|lang)\]/, 'no plain LANGS[x] lookups left');
  assert.strictEqual((s.match(/Object\.hasOwn\(LANGS, /g) || []).length, 3);
  assert.match(s, /Object\.hasOwn\(window\.AFP_I18N \|\| \{\}, lang\)/);
});

test('AB-092: ?lang=constructor leaves the page in English and visible', async (t) => {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    const html = `<!doctype html><html><head><title>A Few Pools</title></head><body>
      <script>${read('js/i18n-es.js')}</script><script>${read('js/i18n.js')}</script><h2 id="a">What is mana?</h2></body></html>`;
    await page.route('https://afp.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    for (const q of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      await page.goto('https://afp.test/?lang=' + q);
      await page.waitForTimeout(100);
      const r = await page.evaluate(() => ({ lang: window.AFP_LANG, a: document.getElementById('a').textContent, wait: document.documentElement.classList.contains('i18nWait'), stored: localStorage.getItem('afp.langReview') }));
      assert.deepStrictEqual(r, { lang: 'en', a: 'What is mana?', wait: false, stored: null }, q);
    }
    assert.deepStrictEqual(errors, []);
  } finally { await browser.close(); }
});
