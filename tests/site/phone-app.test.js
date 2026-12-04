// The installable phone app: install file, offline helper and page tags.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const PAGES = ['index.html', 'learn.html', 'market.html', 'route.html', 'vhp.html', 'holders.html', 'tokens.html', 'terms.html', 'bot.html', 'explorer.html'];

test('install file is valid and every icon it names exists', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some(i => i.sizes === '192x192') && m.icons.some(i => i.sizes === '512x512'));
  assert.ok(m.icons.some(i => i.purpose === 'maskable'));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(root, i.src)), i.src);
});

test('offline helper never handles other hosts or non-GET requests, and is network-first', () => {
  const s = read('sw.js');
  assert.match(s, /url\.origin !== self\.location\.origin\) return/);
  assert.match(s, /req\.method !== 'GET'\) return/);
  // the network is tried before the saved copy
  assert.ok(s.indexOf('await fetch(req') < s.indexOf('caches.match(req'));
  for (const f of JSON.parse(s.match(/const SHELL = (\[[^\]]*\])/)[1].replace(/'/g, '"'))) assert.ok(fs.existsSync(path.join(root, f === './' ? 'index.html' : f)), f);
});

test('every page is installable and has search tags', () => {
  for (const f of PAGES) {
    const h = read(f);
    assert.match(h, /<link rel="manifest" href="manifest\.webmanifest">/, f);
    assert.match(h, /<meta name="description" content="[^"]{40,}">/, f);
    assert.match(h, /<link rel="canonical" href="https:\/\/afewpools\.com\//, f);
    assert.match(h, /property="og:image" content="https:\/\/afewpools\.com\/img\/social-card\.png"/, f);
    assert.match(h, /js\/app\.js/, f);
    assert.match(h, /css\/app\.css/, f);
    assert.equal((h.match(/<title>/g) || []).length >= 1, true, f);
  }
  const titles = PAGES.map(f => read(f).match(/<title>([^<]*)<\/title>/)[1]);
  assert.equal(new Set(titles).size, titles.length, 'titles are unique');
});

test('sitemap lists the public pages and robots points to it', () => {
  const sm = read('sitemap.xml');
  for (const u of ['https://afewpools.com/', 'route.html', 'vhp.html', 'tokens.html']) assert.ok(sm.includes(u), u);
  assert.ok(!sm.includes('bot.html'));
  assert.match(read('robots.txt'), /Sitemap: https:\/\/afewpools\.com\/sitemap\.xml/);
});

test('pool buttons only put pool-config tokens into the swap', () => {
  const s = read('js/swap.js');
  assert.match(s, /window\.AFPSwapSetPair = \(symA, symB\) => \{\s*const T = window\.AFP && A\(\)\.T/);
});

test('Rebalance is in the phone menu (More), marked current on the Rebalance view', () => {
  const a = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'app.js'), 'utf8');
  assert.match(a, /\['rebalance\.html', 'Rebalance', 'One token into a Basket of up to 10', I\.rebalance\]/);
  assert.match(a, /h === 'rebalance\.html' && window\.AFP_VIEW === 'rebalance'/);
});
