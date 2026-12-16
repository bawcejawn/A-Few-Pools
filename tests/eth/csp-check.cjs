// Every page that loads koilib (a <script src> of vendor/koilib*; licenses.html only names the file) must allow 'unsafe-eval' in its Content Security Policy: koilib's protobuf
// library builds its encoders with new Function(), and without it every contract call (balances, swaps) fails.
// jsdom (the page test) does not enforce CSP, so this checks the pages directly.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
let bad = 0;
for (const f of fs.readdirSync(root).filter(n => n.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(root, f), 'utf8');
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1];
  if (!csp) { console.log(`FAIL ${f}: no Content-Security-Policy`); bad++; continue; }
  if (/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/i.test(html)) { console.log(`FAIL ${f}: inline <script> (move it to a file)`); bad++; }
  if (!/object-src 'none'/.test(csp) || !/base-uri /.test(csp)) { console.log(`FAIL ${f}: CSP needs object-src 'none' and base-uri`); bad++; }
  const script = (csp.match(/script-src ([^;]*)/) || [])[1] || '';
  if (/<script\b[^>]*\bsrc="[^"]*vendor\/koilib/i.test(html) && !script.includes("'unsafe-eval'")) { console.log(`FAIL ${f}: loads koilib but script-src lacks 'unsafe-eval'`); bad++; }
  if (/'unsafe-inline'/.test(script)) { console.log(`FAIL ${f}: script-src allows inline scripts`); bad++; }
  if (!/^'self'/.test(script.trim())) { console.log(`FAIL ${f}: script-src must start with 'self'`); bad++; }
}
console.log(bad ? `${bad} problem(s)` : 'CSP check passed');
process.exit(bad ? 1 : 0);
