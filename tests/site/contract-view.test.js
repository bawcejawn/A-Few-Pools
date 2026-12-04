// Contract viewer (contract.html, Carl 2026-12-04): a plain-words, READ-ONLY look at any Koinos contract, opened from
// the This week page. Functions from the contract's ABI, one-tap look-ups (read-only functions only) and its recent
// transactions decoded. No wallet and no signing on this page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const V = require('../../js/contract-view.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('ABI in either spelling becomes koilib\'s; junk names and entry points dropped', () => {
  const a = V.normalizeAbi({ methods: {
    transfer: { 'entry-point': '0x27f576ca', 'read-only': false },
    balance_of: { entry_point: 1550980247, read_only: true },
    get_config: { 'entry-point': '0x1', 'read-only': true },
    '<img>': { entry_point: 1 }, bad: { 'entry-point': 'zz' }, nul: null,
  } });
  assert.deepStrictEqual(Object.keys(a.methods), ['transfer', 'balance_of', 'get_config']);
  assert.strictEqual(a.methods.transfer.entry_point, 0x27f576ca);
  assert.strictEqual(a.methods.transfer.read_only, false);
  assert.strictEqual(a.methods.get_config.read_only, true);
  assert.deepStrictEqual(V.normalizeAbi(null).methods, {});
});

test('functions in plain words: look-ups first, actions say they need a signature', () => {
  const f = V.functionsOf({ methods: { transfer: { entry_point: 1 }, get_settings: { entry_point: 2, read_only: true }, save_basket: { entry_point: 3 }, balance_of: { entry_point: 4, read_only: true } } });
  assert.deepStrictEqual(f.map(x => [x.n, x.ro]), [['balance_of', true], ['get_settings', true], ['save_basket', false], ['transfer', false]]);
  assert.strictEqual(f.find(x => x.n === 'get_settings').title, 'Look up settings');
  assert.match(f.find(x => x.n === 'transfer').what, /^Sends tokens.*Needs a wallet signature\.$/);
  assert.match(f.find(x => x.n === 'save_basket').what, /Needs a wallet signature/);
  assert.match(f.find(x => x.n === 'balance_of').what, /changes nothing/);
  assert.doesNotMatch(V.describe('approve_sponsor', false), /spend tokens/);
});

test('summaries stay short and shorten addresses', () => {
  assert.strictEqual(V.summarize({ owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', fee_bps: 30 }), 'owner 1AWBx…wjSU, fee bps 30');
  assert.strictEqual(V.summarize({ list: [1, 2], o: { a: 1 } }), 'list [2 items], o {…}');
  assert.ok(V.summarize({ a: 'x'.repeat(500) }).length <= 161);
  assert.strictEqual(V.summarize(null), '');
});

test('page: read-only (no wallet, no signing), escaped, only the hosts it needs', () => {
  const s = src('js/contract-view.js'), h = src('contract.html');
  for (const bad of ['Signer', 'kondor', 'signTransaction', 'sendTransaction', 'WalletConnect', 'signer']) assert.ok(!s.includes(bad), 'no signing: ' + bad);
  assert.ok(!/vendor\/(kondor|walletconnect)/.test(h), 'no wallet libraries on this page');
  assert.match(s, /if \(!f \|\| !f\.ro\) return; \/\/ look-ups only/);
  assert.match(s, /\$\{f\.ro \? `<button class="cvTry"/, 'Try it only on look-ups');
  for (const k of ['a.what', 'a.safe', 'a.how', 'f.title', 'f.n', 'f.what', 'args', 'label']) assert.ok(s.includes('esc(' + k + ')'), 'esc(' + k + ')');
  assert.match(s, /esc\(V\.humanize\(name\)\)/);
  // koilib's decoder (protobufjs) builds code at run time, like on the other koilib pages; still no wallet here
  assert.match(h, /script-src 'self' 'unsafe-eval';/);
  assert.match(h, /connect-src 'self' https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com https:\/\/raw\.githubusercontent\.com;/);
  assert.ok(!/<script src="https?:/.test(h), 'no outside scripts');
  assert.ok(h.indexOf('vendor/koilib') < h.indexOf('js/market-note.js') && h.indexOf('js/market-note.js') < h.indexOf('js/contract-view.js'));
  assert.ok(src('js/market-note.js').includes('class="kwOpen" href="contract.html?a=${encodeURIComponent(id)}">Open</a>'), 'Open button on This week');
});
