// Reads the visible English text out of a page's HTML source, the same way js/i18n.js sees it in the browser.
// Used by tests/site/i18n.test.js (not loaded by the site).
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const SKIPTAG = new Set(['script', 'style', 'code', 'pre', 'textarea', 'noscript', 'head']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×', middot: '·', hellip: '…', rarr: '→', larr: '←', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', copy: '©' };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] != null ? ENT[e] : m));
const norm = s => s.replace(/\s+/g, ' ').trim();
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];

function extract(html) {
  const texts = [], blocks = []; // texts: { s, where }, blocks: { key, en }
  const re = /<!--[\s\S]*?-->|<![^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  const stack = []; // { tag, skip }
  let m, title = false;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!')) continue;
    if (m[4] != null) {
      const skip = stack.length && stack[stack.length - 1].skip;
      if (title) { const t = norm(decode(m[4])); if (t) texts.push({ s: t, where: 'title' }); continue; }
      if (skip) continue;
      const t = norm(decode(m[4]));
      if (/[A-Za-z]/.test(t)) texts.push({ s: t, where: 'text' });
      continue;
    }
    const close = m[1] === '/', tag = m[2].toLowerCase(), attrs = m[3] || '';
    if (tag === 'title') { title = !close; continue; }
    if (close) {
      // pop to the matching tag (tolerates unclosed <p>/<li>)
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag) { stack.length = i; break; }
      continue;
    }
    const parentSkip = stack.length ? stack[stack.length - 1].skip : false;
    const attr = n => { const a = attrs.match(new RegExp('(?:^|\\s)' + n + '(?:\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+)))?(?=\\s|/|$)', 'i')); return a ? (a[2] ?? a[3] ?? a[4] ?? '') : null; };
    const key = attr('data-i18n');
    let skip = parentSkip || SKIPTAG.has(tag) || attr('translate') === 'no' || attr('data-i18n-skip') != null;
    if (!skip) for (const a of ATTRS) { const v = attr(a); if (v && /[A-Za-z]/.test(v)) texts.push({ s: norm(decode(v)), where: a }); }
    if (key && !skip) {
      // the whole inside of this element is one translated block: capture its source and skip past it
      const start = re.lastIndex; let depth = 1; const tre = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi'); tre.lastIndex = start; let t;
      while ((t = tre.exec(html))) { depth += t[1] ? -1 : 1; if (!depth) break; }
      blocks.push({ key, en: norm(html.slice(start, t.index)) });
      re.lastIndex = t.index + t[0].length;
      continue;
    }
    if (!VOID.has(tag) && !attrs.trim().endsWith('/')) stack.push({ tag, skip });
  }
  return { texts, blocks };
}
module.exports = { extract, norm, decode };
if (require.main === module) {
  const fs = require('fs');
  for (const f of process.argv.slice(2)) { const r = extract(fs.readFileSync(f, 'utf8')); for (const t of r.texts) console.log(JSON.stringify(t.s)); for (const b of r.blocks) console.log('BLOCK', b.key); }
}
