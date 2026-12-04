// Amount boxes (Max buttons, exact-out inputs, deposit ratios) get the EXACT amount as text: a JS number would show
// a tiny balance as "5e-7" (which the amount reader turns into 0) and round 18-decimal or very large amounts past
// the real balance. Every box writer uses rawStr, and toRaw(rawStr(x)) gives x back for every amount.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const grab = (file, name) => {
  const m = new RegExp(`const ${name} = (\\([^)]*\\) => \\{.*?\\};)\\n`).exec(src(file));
  assert.ok(m, `${name} in ${file}`);
  return eval(m[1].slice(0, -1)); // eslint-disable-line no-eval
};

for (const file of ['js/pools.js', 'js/eth-swap.js']) {
  test(`${file}: rawStr is exact and toRaw reads it back unchanged`, () => {
    const rawStr = grab(file, 'rawStr'), toRaw = grab(file, 'toRaw');
    const cases = [[0n, 8, '0'], [1n, 8, '0.00000001'], [50n, 8, '0.0000005'], [100000000n, 8, '1'], [123456789n, 8, '1.23456789'],
      [39626554977628456n, 8, '396265549.77628456'], [123456789012345678n, 18, '0.123456789012345678'], [10n ** 18n, 18, '1'], [7n, 0, '7'], [1234567n, 6, '1.234567']];
    for (const [x, d, want] of cases) {
      assert.strictEqual(rawStr(x, d), want, `${x} with ${d} decimals`);
      assert.strictEqual(toRaw(rawStr(x, d), d), x, `round trip ${x}/${d}`);
    }
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 5000; i++) {
      const d = [6, 8, 18][i % 3];
      let s = ''; const n = 1 + Math.floor(rnd() * (d + 10)); for (let k = 0; k < n; k++) s += Math.floor(rnd() * 10);
      const x = BigInt(s);
      const t = rawStr(x, d);
      assert.ok(!/e/i.test(t), `no exponent: ${t}`);
      assert.strictEqual(toRaw(t, d), x, `round trip ${x}/${d}`);
    }
  });
}

test('no amount box is filled from a rounded JS number any more', () => {
  for (const f of ['js/swap.js', 'js/rebalance.js', 'js/pools.js', 'js/eth-swap.js']) {
    const s = src(f);
    assert.doesNotMatch(s, /\.value = String\((A\(\)\.)?fromRaw\(/, `${f}: box filled from fromRaw`);
    assert.doesNotMatch(s, /\.value = String\(Number\([a-z.]+\) \/ 10 \*\* /, `${f}: box filled from Number / 10**dec`);
  }
  assert.match(src('js/pools.js'), /const show = \(raw, sym\) => \(raw \? rawStr\(raw, T\[sym\]\.dec\) : ''\);/);
  assert.match(src('js/pools.js'), /window\.AFP = \{[^}]*\brawStr\b/);
  // a link's amount goes in as the text it is (only plain digits), never through a JS number
  assert.match(src('js/eth-swap.js'), /if \(\+ea > 0 && \/\^\\d\*\\\.\?\\d\*\$\/\.test\(ea\)\) \$\('eIn'\)\.value = ea; \}/);
});
