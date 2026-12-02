// The VHP page had two "connect wallet" buttons: the nav's "Connect wallet" menu (same as every page) and a big
// purple in-page "Connect Kondor wallet". Carl asked for one. The in-page button stays in the HTML because
// js/wallet.js wires it up, but a CSS rule keeps it hidden even when wallet.js un-hides it on disconnect.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'vhp.html'), 'utf8');

test('vhp page hides its in-page Connect Kondor button for good', () => {
  assert.match(html, /#wConnect\{display:none!important\}/);
});

test('vhp page still loads the nav (its one wallet button) and wallet.js', () => {
  assert.match(html, /<script src="js\/site-nav\.js\?v=/);
  assert.match(html, /<script src="js\/wallet\.js\?v=/);
  assert.match(html, /id="wConnect"/); // wallet.js needs the element to exist
});
