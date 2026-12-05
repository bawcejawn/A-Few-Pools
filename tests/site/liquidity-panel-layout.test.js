// Carl, 2026-12-05: the Add liquidity summary looked sloppy. "Your share of the pool" and "LP fee share on" were
// squeezed to one word per line and the long fee text ran out of the panel, because the shared .kv grid keeps every
// value on one line (white-space:nowrap) and the label column took whatever room was left.
// The Liquidity panel (Add, One token, Remove) now gives labels up to about half the width and lets values wrap.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

test('Liquidity panel summary rows: label column is capped and values may wrap', () => {
  assert.match(style, /\.liqCell \.kv\{grid-template-columns:fit-content\(\d+%\) minmax\(0,1fr\)/);
  const b = style.match(/\.liqCell \.kv b\{([^}]*)\}/);
  assert.ok(b, 'a .liqCell .kv b rule exists');
  assert.match(b[1], /white-space:normal/);
  assert.match(b[1], /min-width:0/);
  assert.doesNotMatch(b[1], /overflow-wrap:anywhere/, 'numbers must not be split in the middle');
});

test('the summary boxes sit inside the Liquidity panel and hide when empty', () => {
  for (const id of ['lInfo', 'rInfo']) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > html.indexOf('class="panel liqCell"'), `${id} is in the Liquidity panel`);
    assert.match(html.slice(html.lastIndexOf('<div', at), at), /class="kv"/);
  }
  assert.match(style, /\.liqCell \.kv:empty\{display:none\}/);
});
