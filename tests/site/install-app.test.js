// "Get the app" (Carl, 2026-12-04): visitors from a social media link could not find a way to install the phone app.
// The Install button now shows on every phone that has not installed it, with steps for each phone and browser, and
// install.html is the page to share. Inside Facebook, Instagram, X or TikTok's own browser nothing can be installed,
// so those visitors are told to open the page in their real browser first.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { extract, norm } = require('./i18n-extract.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = src('install.html');

const ES = (() => { const w = {}; vm.runInNewContext(src('js/i18n-es.js'), { window: w }); return w.AFP_I18N.es; })();
const has = s => Object.prototype.hasOwnProperty.call(ES.text, s) || ES.keep.includes(s);

test('install.html is a plain page: shareable, installable, in the menu, footer and sitemap', () => {
  const own = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.deepStrictEqual(own, ['js/i18n-es.js', 'js/i18n.js', 'js/site-nav.js', 'js/app.js']);
  assert.match(html, /<link rel="canonical" href="https:\/\/afewpools\.com\/install\.html">/);
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(html, /property="og:url" content="https:\/\/afewpools\.com\/install\.html"/);
  assert.match(src('js/site-nav.js'), /<div class="menu" hidden><a href="install\.html" class="getApp"\$\{cur\('install\.html'\)\}>Get the phone app<small>/, 'top of the More menu');
  assert.match(src('js/site-nav.js'), /<a href="install\.html">Get the phone app<\/a>/);
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/install.html'));
  for (const k of ['ios', 'ios-other', 'android', 'inapp', 'desktop']) assert.match(html, new RegExp(`<details data-kind="${k}">`));
});

test('every line on install.html and in the install help has a Spanish line', () => {
  const missing = extract(html).texts.map(t => t.s).filter(s => !has(s));
  const app = src('js/app.js');
  const steps = app.match(/const STEPS = \{([\s\S]*?)\n {2}\};/)[1];
  for (const [, s] of steps.matchAll(/'((?:[^'\\]|\\.)*)'/g)) for (const part of s.split(/' \+ shareIc \+ '|shareIc/)) {
    const p = norm(part); if (/[A-Za-z]/.test(p) && !/^[a-z-]+$/.test(p) && !has(p)) missing.push(p);
  }
  for (const l of ['Copy the link', 'Link copied', 'Open in Chrome', 'Steps for other phones', 'Got it', 'Free on your home screen. No app store.']) if (!has(l)) missing.push(l);
  assert.deepStrictEqual(missing, []);
});

test('readable sizes: nothing under 13px in the install styles', () => {
  const css = src('css/views.css').split('/* Install page')[1] + src('css/app.css').split('/* install help')[1];
  for (const [, px] of css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(Number(px) >= 13, 'font-size ' + px + 'px');
});

// The real pages in a real browser, pretending to be each kind of phone.
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  iphoneInsta: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 361.0.0.35.82',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidFb: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.40.109;]',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };

async function withPage(t, ua, phone, fn) {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return t.skip('Playwright is not installed here'); }
  const browser = await chromium.launch().catch(() => null); if (!browser) return t.skip('no browser to run in');
  try {
    const ctx = await browser.newContext({ userAgent: ua, viewport: phone ? { width: 390, height: 800 } : { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.route(/^https:\/\/afp\.test\//, r => {
      const f = new URL(r.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(ROOT, f);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) return r.fulfill({ status: 404, body: '' });
      r.fulfill({ contentType: TYPES[f.split('.').pop()] || 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.route(/^https?:\/\/(?!afp\.test\/)/, r => r.abort());
    return await fn(page);
  } finally { await browser.close(); }
}
const state = page => page.evaluate(() => ({
  kind: window.AFP_installKind,
  open: [...document.querySelectorAll('details[data-kind]')].filter(d => d.open).map(d => d.dataset.kind),
  big: !document.querySelector('.instBig').hidden,
  sheetBtn: !document.querySelector('.appInstall').hidden,
  chrome: !document.querySelector('.instChrome').hidden,
}));

for (const [name, ua, kind, phone] of [
  ['iPhone Safari', UA.iphone, 'ios', true], ['iPhone Chrome', UA.iphoneChrome, 'ios-other', true],
  ['Instagram on iPhone', UA.iphoneInsta, 'inapp', true], ['Android Chrome', UA.android, 'android', true],
  ['Facebook on Android', UA.androidFb, 'inapp', true], ['a computer', UA.desktop, 'desktop', false],
]) {
  test(`install.html on ${name}: the right steps are open and the Install button shows`, t => withPage(t, ua, phone, async page => {
    await page.goto('https://afp.test/install.html');
    await page.waitForFunction(() => window.AFP_installKind);
    const s = await state(page);
    assert.strictEqual(s.kind, kind);
    assert.deepStrictEqual(s.open, [kind]);
    assert.strictEqual(s.big, true, 'big Install button');
    assert.strictEqual(s.sheetBtn, phone, 'Install button in the phone More sheet');
    assert.strictEqual(s.chrome, name === 'Facebook on Android', 'Open in Chrome only inside an Android app browser');
    // tapping Install (no one-tap prompt in a test browser) opens the steps for this phone
    await page.click('.instBig');
    const h = await page.textContent('.appSheet:last-of-type .appH');
    assert.strictEqual(h, { ios: 'Install on iPhone', 'ios-other': 'Install on iPhone', android: 'Install on Android', inapp: 'Open it in your browser first', desktop: 'Get the app on your phone' }[kind]);
  }));
}

test('a phone visitor landing on any other page sees "Get the app"; the × hides it', t => withPage(t, UA.iphoneInsta, true, async page => {
  await page.goto('https://afp.test/roadmap.html');
  await page.waitForFunction(() => window.AFP_installKind);
  assert.strictEqual(await page.isVisible('#appBanner'), true);
  await page.click('#appBanner [data-dismiss]');
  await page.reload(); await page.waitForFunction(() => window.AFP_installKind);
  assert.strictEqual(await page.isVisible('#appBanner'), false, 'stays hidden after ×');
}));

test('computers get no banner', t => withPage(t, UA.desktop, false, async page => {
  await page.goto('https://afp.test/roadmap.html');
  await page.waitForFunction(() => window.AFP_installKind);
  assert.strictEqual(await page.isVisible('#appBanner'), false);
}));
