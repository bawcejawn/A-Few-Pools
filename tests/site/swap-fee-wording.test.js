// Fee wording on the swap: routes through A Few Pools pools skip only the 0.1% aggregator fee. The pool's own trading
// fee (set per pool in the contract, shown next to each pool) is always charged, so the site must never say "no fee".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const STALE = [/No fee when the route uses A Few Pools/i, /None: (this swap )?uses A Few Pools/i, /there is no fee/i];

test('no page, script or doc says swaps through A Few Pools have no fee', () => {
  const files = [...fs.readdirSync(ROOT).filter(f => /\.(html|md)$/.test(f)),
    ...fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f)];
  for (const f of files) for (const re of STALE) assert.ok(!re.test(read(f)), `${f} still says ${re}`);
});

test('the swap box says the aggregator fee is waived and the pool fee still applies', () => {
  const s = read('js/swap.js');
  assert.match(s, /Waived: route uses A Few Pools \(pool fees above still apply\)/);
  assert.match(s, /aggregator fee is waived because this route uses an A Few Pools pool\. Each pool still charges its own trading fee/);
  // the route line shows each pool's fee, which the "above" refers to
  assert.match(s, /\$\{venue\(h\.pool\.venue\)\} \$\{h\.pool\.fee \/ 100\}%/);
});

// 2026-12-30 (Carl: the swap box is too wordy): the intro only says what the box does. The pool fees themselves, as a
// number for this swap, are always in view above the Swap button (not only behind "Details"); see swap-box-lines.test.js.
test('the swap box shows the pool fees of every quote, and the FAQ and Terms summary explain them', () => {
  const html = read('index.html');
  const always = read('js/swap.js').match(/<span>Minimum you get<\/span>[\s\S]*?<details id="sMore"/)[0];
  assert.match(always, /<span>Fees<\/span><b>\$\{A\(\)\.fmt\(poolFeePct\(r\), 2\)\}% pool fees/);
  const faq = html.match(/<section class="sec" id="howPools">[\s\S]*?<\/section>/)[0];
  assert.match(faq, /The fee of each pool the route uses\./);
  assert.match(faq, /0\.1% aggregator fee, waived when the route uses an A Few Pools pool/);
  assert.match(read('js/terms-gate.js'), /Every swap pays the trading fee of each pool it uses, including A Few Pools pools\./);
});

test('the wording names no fixed pool fee number (pool fees differ per pool and may change)', () => {
  const intro = read('index.html').match(/<div id="swapK">[\s\S]*?<div class="field">/)[0];
  assert.ok(!/(^|[^.\d])(1|3|0\.3|0\.25)%/.test(intro.replace(/0\.1%/g, '')), 'swap intro hard-codes a pool fee');
});
