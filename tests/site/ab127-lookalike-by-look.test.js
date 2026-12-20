// AB-127: Greek letters used to be read by their NAME (ν as n, υ as y, μ as m, η as h), so 'νUSDT' (Greek small nu,
// which looks like v) read 'nusdt' and was not caught as a copy of vUSDT. They are now read by how they look, the
// capitals keep their own look, and Cyrillic izhitsa Ѵ/ѵ reads as v.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../js/token-safety.js');

const T = [
  { sym: 'KOIN', id: '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL' }, { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' },
  { sym: 'vETH', id: '15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd' }, { sym: 'VHP', id: '18tWNU7E4yuQzz7hMVpceb9ixmaWLVyQsr' },
  { sym: 'MANA', id: '1ManaManaManaManaManaManaManaMan1' }, { sym: 'HYPE', id: '1HypeHypeHypeHypeHypeHypeHypeHyp1' },
];
const FAKE = '1FakeFakeFakeFakeFakeFakeFakeFake1';
const why = (sym) => S.blockReason({ sym, id: FAKE, official: false, listed: false }, T);

test('AB-127: the audit\'s copies are caught: νUSDT, vυSDT, νETH (Greek) and ѴНР (all Cyrillic)', () => {
  assert.match(String(why('νUSDT')), /not the real vUSDT/);
  assert.match(String(why('vυSDT')), /not the real vUSDT/);
  assert.match(String(why('νETH')), /not the real vETH/);
  assert.match(String(why('ѴНР')), /not the real VHP/);
  assert.match(String(why('ѵΗΡ')), /not the real VHP/);
  assert.strictEqual(S.look('νUSDT'), 'vusdt');
  assert.strictEqual(S.look('ѴНР'), 'vhp');
});

test('AB-127: small Greek letters read by look (μ as u, η as n), capitals by their own look (Μ = M, Η = H, Υ = Y, Ν = N)', () => {
  assert.strictEqual(S.look('vμSDT'), 'vusdt');
  assert.match(String(why('vμSDT')), /not the real vUSDT/);
  assert.strictEqual(S.look('ΚΟΙΝ'), 'koin');
  assert.match(String(why('ΚΟΙΝ')), /not the real KOIN/);
  assert.strictEqual(S.look('ΜΑΝΑ'), 'mana');
  assert.match(String(why('ΜΑΝΑ')), /not the real MANA/);
  assert.strictEqual(S.look('ΗΥΡΕ'), 'hype');
  assert.match(String(why('ΗΥΡΕ')), /not the real HYPE/);
  assert.strictEqual(S.look('vΕΤΗ'), 'veth');
  assert.strictEqual(S.look('ϲ'), 'c', 'lunate sigma (NFKD makes it ς) reads c');
});

test('AB-127: the real symbols and plain words are unchanged', () => {
  for (const t of T) assert.strictEqual(S.blockReason({ sym: t.sym, id: t.id }, T), null, 'the real token itself: ' + t.sym);
  assert.strictEqual(S.blockReason({ sym: 'ДОГ', id: FAKE }, T), null);
  assert.strictEqual(S.blockReason({ sym: 'USDT', id: FAKE }, T), null);
});
