// Page translation (idea #27). English stays the source text everywhere; other languages are lookup tables in
// js/i18n-<lang>.js (window.AFP_I18N.<lang>), loaded just before this file. Add both right after <body>, before
// js/site-nav.js. Nothing here touches amounts, addresses, inputs or transactions: it only swaps text that exactly
// matches an English line in the table. Text with no entry stays English, so a missing line never shows wrong text.
//   text:     { 'English line': 'translated line' }   (also used for placeholder, title, aria-label and alt)
//   patterns: [['Balance: {0} {1}', 'Saldo: {0} {1}']]  ({0}, {1}… stand for numbers, symbols or names)
//   html:     { key: { en: '<b>English</b> with links', es: '<b>Spanish</b> with the same links' } }
//             used for elements marked data-i18n="key" (sentences with links or bold inside)
// translate="no" or data-i18n-skip on an element keeps it and everything inside it in English.
// tests/site/i18n.test.js fails when a line on a translated page has no entry, or when an entry's English no
// longer exists in the code (the English changed, so the translation must be checked again).
(() => {
  const LANGS = { en: 'English', es: 'Español' };
  // REVIEW = true while a native speaker checks the Spanish (Carl, 2026-12-04): Spanish is dark. Nobody gets it by
  // their browser language and nobody sees a picker; only the review link (any page with ?lang=es) turns it on, and
  // it then stays on for every page that reviewer opens. A separate storage key means an old choice from the public
  // picker no longer counts. Set REVIEW = false to go live again (browser language + picker for everyone).
  const REVIEW = true;
  const KEY = REVIEW ? 'afp.langReview' : 'afp.lang';
  const store = { get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }, set(v) { try { localStorage.setItem(KEY, v); } catch (e) {} } };
  let lang = null;
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q && Object.hasOwn(LANGS, q)) { lang = q; store.set(q); } // AB-092: own keys only (?lang=constructor)
  } catch (e) {}
  if (!lang) { const s = store.get(); if (s && Object.hasOwn(LANGS, s)) lang = s; }
  if (!lang && !REVIEW) {
    const nav = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
    lang = /^es\b/i.test(nav) ? 'es' : 'en';
  }
  if (!lang) lang = 'en';
  const table = Object.hasOwn(window.AFP_I18N || {}, lang) ? window.AFP_I18N[lang] : undefined;
  if (lang !== 'en' && !table) lang = 'en';

  window.AFP_LANG = lang;
  // the menu picker (site-nav.js) and the phone More sheet (app.js) only appear when AFP_LANGS is set: while in review,
  // only the reviewer (already in Spanish) sees them, so they can switch back to English
  if (!REVIEW || lang !== 'en') window.AFP_LANGS = LANGS;
  // drop ?lang= from the address before reloading, or the link would switch the language straight back
  window.AFP_setLang = l => {
    if (!Object.hasOwn(LANGS, l)) return; store.set(l);
    try { const u = new URL(location.href); if (u.searchParams.has('lang')) { u.searchParams.delete('lang'); location.replace(u.href); return; } } catch (e) {}
    location.reload();
  };
  const norm = s => s.replace(/\s+/g, ' ').trim();
  // for site-nav.js and app.js: translate one fixed label (returns the English when there is no entry)
  window.AFP_t = s => (lang === 'en' ? s : (Object.hasOwn(table.text, norm(s)) ? table.text[norm(s)] : s));
  if (lang === 'en') return;
  document.documentElement.lang = lang;

  const T = table.text || {};
  const H = table.html || {};
  const P = (table.patterns || []).map(([en, tr]) => {
    const parts = en.split(/(\{\d\})/);
    const order = [];
    const re = parts.map(p => { const m = p.match(/^\{(\d)\}$/); if (m) { order.push(+m[1]); return '(\\S+)'; } return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('');
    return { re: new RegExp('^' + re + '$'), order, tr };
  });
  const look = s => {
    const k = norm(s);
    if (!k || !/[A-Za-z]/.test(k)) return null;
    if (Object.prototype.hasOwnProperty.call(T, k)) return T[k];
    for (const p of P) {
      const m = k.match(p.re); if (!m) continue;
      let out = p.tr;
      p.order.forEach((n, i) => { out = out.split('{' + n + '}').join(m[i + 1]); });
      return out;
    }
    return null;
  };
  const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, NOSCRIPT: 1 };
  // Page text is translated only on the pages that have been translated (home and Learn). Everywhere else only the
  // menu, footer and phone app bar are, so an English page never gets odd single words, and the Terms stay English.
  const TERMS = /(^|\/)terms\.html$/i.test(location.pathname);
  const CONTENT = /(^|\/)(index\.html|learn\.html|tokens\.html)?$/i.test(location.pathname);
  const CHROME = /(^|\s)(siteNav|siteFoot|appBar|appSheet)(\s|$)/;
  const skipped = el => {
    let chrome = false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (SKIP_TAGS[e.tagName] || e.getAttribute('translate') === 'no' || e.hasAttribute('data-i18n-skip')) return true;
      if (CHROME.test(e.getAttribute('class') || '')) chrome = true;
    }
    return !CONTENT && !chrome && el.tagName !== 'TITLE' && el.tagName !== 'HTML' && el.tagName !== 'HEAD' && el.tagName !== 'BODY';
  };
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  function doText(n) {
    const v = n.nodeValue; if (!v || !/[A-Za-z]/.test(v)) return;
    if (!n.parentElement || skipped(n.parentElement)) return;
    const tr = look(v); if (tr == null) return;
    const lead = v.match(/^\s*/)[0], tail = v.match(/\s*$/)[0];
    const nv = lead + tr + tail;
    if (nv !== v) n.nodeValue = nv;
  }
  function doAttrs(el) {
    if (skipped(el)) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a); if (!v) continue;
      const tr = look(v); if (tr != null && tr !== v) el.setAttribute(a, tr);
    }
    const k = el.getAttribute('data-i18n');
    if (k && H[k] && el.getAttribute('data-i18n-done') !== lang) { el.innerHTML = H[k][lang]; el.setAttribute('data-i18n-done', lang); }
  }
  function walk(root) {
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1) return;
    if (skipped(root)) return;
    doAttrs(root);
    const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === 1 && (SKIP_TAGS[n.tagName] || n.getAttribute('translate') === 'no' || n.hasAttribute('data-i18n-skip')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n; while ((n = it.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  // The page is hidden while it loads (at most 1.5 seconds), then translated in one pass, so nobody sees English flash
  // by and no half-loaded text is changed. After that, a watcher catches text that scripts write later (prices, buttons).
  const st = document.createElement('style');
  st.textContent = 'html.i18nWait body{visibility:hidden}';
  document.head.appendChild(st);
  document.documentElement.classList.add('i18nWait');
  const show = () => document.documentElement.classList.remove('i18nWait');
  setTimeout(show, 1500);
  const mo = new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttrs(m.target);
    }
  });
  const start = () => {
    walk(document.documentElement);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    show();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  // Terms stay in English: on the Terms page, say so at the top in the visitor's language.
  if (table.termsNote && TERMS) {
    document.addEventListener('DOMContentLoaded', () => {
      const box = document.createElement('div');
      box.className = 'i18nTerms'; box.setAttribute('lang', lang); box.setAttribute('data-i18n-skip', '');
      box.innerHTML = table.termsNote;
      const top = document.querySelector('.top') || document.querySelector('main') || document.body.firstElementChild;
      if (top && top.parentNode) top.parentNode.insertBefore(box, top.nextSibling); else document.body.prepend(box);
    });
  }
})();
