// The swap rate shown from an offer's own amounts, both ways (Carl 2026-12-08: show the rate, no live pricing).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const imp = () => import(pathToFileURL(path.join(ROOT, 'js', 'rate.js')).href);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('rate: both directions, exact integer math, 6 significant digits, thousands grouped', async () => {
  const { rateLine, rateFromText, ratio } = await imp();
  assert.strictEqual(rateLine(10n ** 18n, 18, 'ETH', 3000n * 10n ** 6n, 6, 'USDC'), '1 ETH = 3,000 USDC · 1 USDC = 0.000333333 ETH');
  assert.strictEqual(rateFromText('2', 'KOIN', '0.5', 'vUSDT'), '1 KOIN = 0.25 vUSDT · 1 vUSDT = 4 KOIN');
  assert.strictEqual(rateFromText('1,000,000', 'UP', '720', 'KOIN'), '1 UP = 0.00072 KOIN · 1 KOIN = 1,388.88 UP');
  assert.strictEqual(rateFromText('3', 'A', '7', 'B'), '1 A = 2.33333 B · 1 B = 0.428571 A');
  assert.strictEqual(ratio(123456789n, 0, 1n, 0), '123,456,789');
  assert.strictEqual(ratio(1n, 0, 10n ** 15n, 0), '< 0.000000000001');
  assert.strictEqual(rateFromText('5', '', '1', ''), '1 token you give = 0.2 token you get · 1 token you get = 5 token you give');
  for (const [a, b] of [['0', '1'], ['1', '0'], ['', '1'], ['x', '1'], ['-1', '2'], ['1e5', '1'], ['1.2.3', '1']]) assert.strictEqual(rateFromText(a, 'A', b, 'B'), '', `${a} / ${b}`);
});

test('rate: shown on every swap form and deal card (Koinos escrow, Base/Ethereum escrow, cross-chain list, make and listings)', () => {
  assert.match(read('escrow.html'), /id="price-line"/);
  assert.match(read('escrow.html'), /id="evm-price-line"/);
  assert.match(read('cross-chain.html'), /id="list-rate"/);
  assert.match(read('cross-chain.html'), /id="make-rate"/);
  assert.match(read('js/escrow-page.js'), /rateFromText\(\$\('give-amount'\)\.value/);
  assert.match(read('js/escrow-page.js'), /Rate: \$\{rate\}/);
  assert.match(read('js/escrow-evm.js'), /rateFromText\(\$\('evm-give-amount'\)\.value/);
  assert.match(read('js/escrow-evm.js'), /Rate: \$\{rate\}/);
  assert.match(read('js/xchain-page.js'), /\$\('list-rate'\)\.textContent/);
  assert.match(read('js/xchain-page.js'), /\$\('make-rate'\)\.textContent/);
  assert.match(read('js/xchain-page.js'), /Rate: \$\{rate\}/);
  // text only: never HTML
  for (const f of ['js/escrow-evm.js', 'js/xchain-page.js', 'js/escrow-page.js']) assert.doesNotMatch(read(f), /innerHTML\s*=\s*[^;]*rate/i, f);
});
