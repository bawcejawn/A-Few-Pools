// Translations (idea #27): keeps js/i18n-es.js in step with the English on the site.
// If this fails after you changed English text: add or update the matching line in js/i18n-es.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { extract, norm, decode } = require('./i18n-extract.js');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

// js/i18n-es-pages.js adds the rest (other pages, scripts' messages); the site loads it only for Spanish readers
const load = () => { const w = {}; vm.runInNewContext(read('js/i18n-es.js'), { window: w }); vm.runInNewContext(read('js/i18n-es-pages.js'), { window: w }); return w.AFP_I18N.es; };
const ES = load();
// every page that shows the menu loads the translator
const ALL = fs.readdirSync(root).filter(f => f.endsWith('.html') && /src="js\/site-nav\.js/.test(read(f)));
// pages whose own text is translated: all of them except the Terms (only its menu, footer and app bar are)
const PAGES = ALL.filter(f => f !== 'terms.html');
const keep = new Set(ES.keep);
const has = s => Object.prototype.hasOwnProperty.call(ES.text, s) || keep.has(s) || ES.patterns.some(([en]) => new RegExp('^' + en.split(/\{\d\*?\}/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\S+') + '$').test(s));

test('every English line on the translated pages has a Spanish line', () => {
  const missing = [];
  for (const f of PAGES) for (const t of extract(read(f)).texts) if (!has(t.s)) missing.push(`${f} (${t.where}): ${JSON.stringify(t.s)}`);
  assert.deepEqual(missing, [], 'Add these to js/i18n-es.js "text" (or mark the element data-i18n-skip):\n' + missing.join('\n'));
});

test('menu, footer and phone app labels have Spanish lines', () => {
  const missing = [];
  const nav = read('js/site-nav.js'), app = read('js/app.js');
  const labels = [
    ...[...nav.match(/const LINKS = \[([\s\S]*?)\];/)[1].matchAll(/\['[^']*', '([^']*)'\]/g)].map(m => m[1]),
    ...(nav.match(/const MORE = \[([\s\S]*?)\];/) || ['', ''])[1].split('\n').flatMap(l => [...l.matchAll(/'((?:[^'\\]|\\.)*)'/g)].slice(1).map(m => m[1])),
    ...[...nav.matchAll(/role="menuitem">([^<]+)<small>([^<]+)<\/small>/g)].flatMap(m => [m[1], m[2]]),
    ...[...app.match(/const TABS = \[([\s\S]*?)\];/)[1].matchAll(/\['[^']*', '([^']*)'/g)].map(m => m[1]),
    ...[...app.match(/const MORE = \[([\s\S]*?)\];/)[1].matchAll(/\['[^']*', '((?:[^'\\]|\\.)*)', '((?:[^'\\]|\\.)*)'/g)].flatMap(m => [m[1], m[2]].map(s => s.replace(/\\'/g, "'"))),
    'Owner', 'Connect wallet', 'Terms of Use', 'License', 'More', 'Close', 'Install the app', 'One tap. No app store.',
    'An access point to public smart contracts on Koinos. Not financial advice.',
  ];
  assert.ok(labels.length > 30, 'label lists not found: update this test if site-nav.js or app.js changed shape');
  for (const l of labels) if (!has(norm(l))) missing.push(l);
  assert.deepEqual(missing, []);
});

// A Spanish line whose English no longer appears anywhere in the site is out of date: the English was changed or removed.
test('no Spanish line is left over from English that changed', () => {
  const files = [...fs.readdirSync(root).filter(f => f.endsWith('.html')), ...fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js') && !f.startsWith('i18n')).map(f => 'js/' + f)];
  const src = files.map(f => {
    let s = read(f);
    if (f.endsWith('.js')) s = s.replace(/\\'/g, "'").replace(/\\"/g, '"');
    return norm(decode(s.replace(/<[^>]+>/g, ' ')));
  }).join('\n') + '\n' + files.map(f => norm(read(f).replace(/\\'/g, "'"))).join('\n');
  // Scripts build some messages from pieces (a plural "s", an optional clause, an amount), so a line or pattern from
  // js/i18n-es-pages.js counts as current when each of its clauses (cut at punctuation and placeholders) of two words
  // or more is still in the code. Lines from js/i18n-es.js must appear whole.
  const PAGES_ONLY = (() => { const w = {}; vm.runInNewContext(read('js/i18n-es.js'), { window: w }); const base = w.AFP_I18N.es; return { text: new Set(Object.keys(ES.text).filter(k => !(k in base.text))), pat: new Set(ES.patterns.slice(base.patterns.length).map(p => p[0])) }; })();
  const pieces = k => k.split(/\{\d\*?\}|[.,:;()·→"]\s|\s[(·→"]|^[.,(]\s*|[.)]$/).map(x => x.trim()).filter(x => /\S+\s+\S+/.test(x));
  // es.built lists the lines put together from pieces with a choice in between ("this address" / "these addresses"):
  // for those, every word of four letters or more must still be in the code
  const built = new Set(ES.built || []);
  const current = k => (built.has(k) ? (k.match(/[A-Za-z']{4,}/g) || []).every(w => src.includes(w)) : pieces(k).every(x => src.includes(x)));
  const stale = Object.keys(ES.text).filter(k => !src.includes(k) && !(PAGES_ONLY.text.has(k) && current(k)));
  for (const [en] of ES.patterns) if (PAGES_ONLY.pat.has(en) ? !current(en) : en.split(/\{\d\}/).some(part => part.trim().length >= 3 && !src.includes(part.trim()))) stale.push(en);
  assert.deepEqual(stale, [], 'The English for these lines changed or is gone. Check the Spanish and update the key (or delete the line):\n' + stale.join('\n'));
});

test('sentences with links (data-i18n) match the page and keep the same links', () => {
  const found = {};
  for (const f of PAGES) for (const b of extract(read(f)).blocks) found[b.key] = b.en;
  for (const [k, v] of Object.entries(ES.html)) {
    assert.ok(found[k] != null, `data-i18n="${k}" is not on any translated page any more`);
    assert.equal(norm(v.en), found[k], `The English of data-i18n="${k}" changed: update "en" and check "es" in js/i18n-es.js`);
    const tags = s => (s.match(/<[^>]+>/g) || []).map(t => t.replace(/\s+/g, ' ')).join('');
    assert.equal(tags(v.es), tags(v.en), `data-i18n="${k}": the Spanish must keep exactly the same tags and links`);
  }
  for (const k of Object.keys(found)) assert.ok(ES.html[k], `data-i18n="${k}" has no entry in js/i18n-es.js "html"`);
});

test('translations never contain script or change where links go', () => {
  const all = [...Object.values(ES.text), ...ES.patterns.map(p => p[1]), ...Object.values(ES.html).map(h => h.es), ES.termsNote].join('\n');
  assert.doesNotMatch(all, /<script|javascript:|on[a-z]+\s*=/i);
  for (const v of Object.values(ES.text)) assert.doesNotMatch(v, /[<>]/, 'plain text lines must not contain HTML: ' + v);
  for (const [en, es] of ES.patterns) assert.deepEqual((es.match(/\{\d\}/g) || []).sort(), (en.replace(/\{(\d)\*\}/g, '{$1}').match(/\{\d\}/g) || []).sort(), en);
  // amounts and symbols: a number in the English must be in the Spanish too (decimal comma allowed)
  for (const [en, es] of Object.entries(ES.text)) for (const n of en.match(/\d+(?:\.\d+)?/g) || []) {
    assert.ok(es.includes(n) || es.includes(n.replace('.', ',')), `number ${n} missing in the Spanish of: ${en}`);
  }
});

// A pattern must only fit the short labels it was written for, never a longer English sentence that happens to start
// the same way (that once turned mana errors into nonsense). ${...} in the code counts as one placeholder word.
test('patterns only match the labels they were written for', () => {
  const lits = [];
  for (const f of fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js') && !f.startsWith('i18n'))) {
    const src = read('js/' + f);
    for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) lits.push({ f, s: norm((m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, '§')) });
  }
  const bad = [];
  for (const [en] of ES.patterns) {
    // {0} is one word; {0*} (a script's longer message) may hold more, but must still be filled in by the script
    const re = new RegExp('^' + en.split(/(\{\d\*?\})/).map(p => /^\{\d\}$/.test(p) ? '(\\S+)' : /^\{\d\*\}$/.test(p) ? '(.+?)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$');
    for (const l of lits) {
      // a literal that starts like the pattern must either not match, or match with only placeholders in the gaps
      const head = en.split('{')[0].trim();
      if (!l.s.startsWith(head) || Object.prototype.hasOwnProperty.call(ES.text, l.s)) continue; // exact lines win over patterns
      const m = l.s.match(re);
      if (m && m.slice(1).some(x => x !== '§' && !(/\*/.test(en) && x.includes('§')))) bad.push(`${en}  ~  ${l.f}: ${l.s}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('every page with the menu loads the dictionary, then the translator, before the menu', () => {
  for (const f of ALL) {
    const h = read(f);
    const a = h.indexOf('src="js/i18n-es.js'), b = h.indexOf('src="js/i18n.js'), c = h.indexOf('src="js/site-nav.js');
    assert.ok(a > 0 && a < b && b < c, f);
  }
});

test('the Terms stay English: only the menu, footer and app bar are translated there, plus the notice', () => {
  const s = read('js/i18n.js');
  assert.match(s, /!CONTENT && !chrome/);
  assert.match(s, /CONTENT = !TERMS;/);
  assert.match(ES.termsNote, /vale únicamente la versión en inglés/);
  assert.match(read('js/terms-gate.js'), /class="tg-box" translate="no"/);
});

test('the translator works on a page: text, attributes, patterns, links, skips', async t => {
  // a tiny DOM is enough to run js/i18n.js under Node; the browser check is the screenshot step
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    const page = await browser.newPage();
    const html = `<!doctype html><html><head><title>Learn: KOIN, VHP, mana and pools · A Few Pools</title></head><body>
      <script>${read('js/i18n-es.js')}</script><script>localStorage.setItem('afp.langReview','es')</script><script>${read('js/i18n.js')}</script>
      <h2 id="a">What is mana?</h2><input id="b" placeholder="Koinos address to check"><span id="c">Balance: 12.5 KOIN</span>
      <ol><li data-i18n="wel.1">${ES.html['wel.1'].en}</li></ol>
      <div data-i18n-skip><b id="d">Swap</b></div><div translate="no"><b id="e">Swap</b></div><b id="f">1AWBx 12.3</b>
      <button id="g">Enter an amount</button><script>setTimeout(()=>{document.getElementById('g').textContent='Finding the best price…'},50)</script></body></html>`;
    await page.route('https://afp.test/', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto('https://afp.test/');
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => ({
      lang: document.documentElement.lang, title: document.title, a: a.textContent, b: b.placeholder, c: c.textContent,
      li: document.querySelector('li').innerHTML, d: d.textContent, e: e.textContent, f: f.textContent, g: g.textContent,
      hidden: document.documentElement.classList.contains('i18nWait'),
    }));
    assert.equal(r.lang, 'es');
    assert.equal(r.title, 'Aprende: KOIN, VHP, maná y pools · A Few Pools');
    assert.equal(r.a, '¿Qué es el maná?');
    assert.equal(r.b, 'Dirección de Koinos a revisar');
    assert.equal(r.c, 'Saldo: 12.5 KOIN');
    assert.equal(r.li, ES.html['wel.1'].es);
    assert.equal(r.d, 'Swap'); assert.equal(r.e, 'Swap'); assert.equal(r.f, '1AWBx 12.3');
    assert.equal(r.g, 'Buscando el mejor precio…');
    assert.equal(r.hidden, false);
  } finally { await browser.close(); }
});

test('Spanish is dark while in review: only the ?lang=es link turns it on, and it carries to the next page', async t => {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    // a visitor whose browser is set to Spanish, and who once picked Spanish on the old public picker
    const ctx = await browser.newContext({ locale: 'es-ES' });
    const page = await ctx.newPage();
    const html = `<!doctype html><html><head><title>t</title></head><body>
      <script>${read('js/i18n-es.js')}</script><script>${read('js/i18n.js')}</script><h2 id="a">What is mana?</h2></body></html>`;
    await page.route(/^https:\/\/afp\.test\//, r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    const state = async url => { await page.goto(url); await page.waitForTimeout(100); return page.evaluate(() => ({ lang: window.AFP_LANG, picker: !!window.AFP_LANGS, a: document.getElementById('a').textContent })); };
    await page.goto('https://afp.test/x'); await page.evaluate(() => localStorage.setItem('afp.lang', 'es'));
    assert.deepEqual(await state('https://afp.test/learn.html'), { lang: 'en', picker: false, a: 'What is mana?' });
    assert.deepEqual(await state('https://afp.test/?lang=es'), { lang: 'es', picker: true, a: '¿Qué es el maná?' });
    assert.deepEqual(await state('https://afp.test/learn.html'), { lang: 'es', picker: true, a: '¿Qué es el maná?' });
    // the reviewer switches back to English from a page opened with the link: the link must not switch it back
    await page.goto('https://afp.test/learn.html?lang=es');
    await Promise.all([page.waitForURL('https://afp.test/learn.html'), page.evaluate(() => window.AFP_setLang('en'))]);
    assert.deepEqual(await state('https://afp.test/learn.html'), { lang: 'en', picker: false, a: 'What is mana?' });
  } finally { await browser.close(); }
});

test('the rest of the Spanish is downloaded only by Spanish readers, and then translates the other pages', async t => {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json', woff2: 'font/woff2', png: 'image/png', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
    const open = async url => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const asked = [];
      // the real site files from this folder; nothing reaches the network (prices and chain reads just fail)
      await page.route('**/*', r => {
        const u = new URL(r.request().url());
        if (u.host !== 'afp.test') return r.abort();
        const f = path.join(root, decodeURIComponent(u.pathname));
        asked.push(u.pathname);
        if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ contentType: types[path.extname(f).slice(1)] || 'application/octet-stream', body: fs.readFileSync(f) });
      });
      await page.goto(url);
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => ({ lang: document.documentElement.lang || 'en', h: [...document.querySelectorAll('h1,h2')].map(e => e.textContent.trim()) }));
      await ctx.close();
      return { ...r, pagesFile: asked.some(p => p === '/js/i18n-es-pages.js') };
    };
    const en = await open('https://afp.test/vhp.html');
    assert.equal(en.pagesFile, false, 'an English visitor must not download the Spanish');
    assert.ok(en.h.includes('Buy VHP cheaper than burning'));
    const es = await open('https://afp.test/vhp.html?lang=es');
    assert.equal(es.pagesFile, true);
    assert.equal(es.lang, 'es');
    assert.ok(es.h.includes('Compra VHP más barato que quemando'), es.h.join(' | '));
    const terms = await open('https://afp.test/terms.html?lang=es');
    assert.ok(!terms.h.some(h => /[áéíóúñ¿]/.test(h)), 'the Terms text stays English: ' + terms.h.join(' | '));
  } finally { await browser.close(); }
});

test('a longer pattern is always tried before a shorter one that would catch the same sentence', () => {
  const src = read('js/i18n.js');
  assert.match(src, /\.sort\(\(x, y\) => y\[0\]\.length - x\[0\]\.length\)/, 'js/i18n.js must try the longest English first');
  // the same order as js/i18n.js: fill each pattern with sample words and check no pattern tried before it takes it
  const toRe = en => new RegExp('^' + en.split(/(\{\d\*?\})/).map(p => /^\{\d\}$/.test(p) ? '(\\S+)' : /^\{\d\*\}$/.test(p) ? '(.+?)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$');
  const pats = ES.patterns.slice().sort((x, y) => y[0].length - x[0].length).map(([en]) => ({ en, re: toRe(en) }));
  const bad = [];
  pats.forEach((p, i) => {
    const sample = p.en.replace(/\{\d\*?\}/g, '12.5');
    const first = pats.findIndex(q => q.re.test(sample));
    if (first !== i && pats[first].en !== p.en) bad.push(`${p.en}  is caught first by  ${pats[first].en}`);
  });
  assert.deepEqual(bad, []);
});
