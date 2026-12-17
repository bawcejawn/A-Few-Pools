// AB-086: the look-alike check used to DROP letters its table did not know, so an all-Lisu "KOIN" read as nothing and
// "K + Lisu O + IN" read as "kin": neither was blocked. Now Lisu and Coptic are in the table, and an unlisted token
// whose symbol still has a letter the table does not know reads it as 'any letter' rather than dropping it.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../js/token-safety.js');

const KOIN = { sym: 'KOIN', id: '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL' }, VUSDT = { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' };
const FAKE = '1FakeFakeFakeFakeFakeFakeFakeFake1';
const why = (sym, extra = {}) => S.blockReason({ sym, id: FAKE, official: false, listed: false, ...extra }, [KOIN, VUSDT]);

test('AB-086: Lisu and Coptic copies of a trusted symbol read as that symbol and are blocked as copies', () => {
  for (const sym of ['ꓗꓳꓲꓠ', 'ⲔⲞⲒⲚ', 'KOIꓠ', 'KꓳIN', 'vUSDꓔ']) {
    assert.match(String(why(sym)), /not the real (KOIN|vUSDT)/, sym);
  }
  assert.strictEqual(S.look('ꓗꓳꓲꓠ'), 'koin');
});

test('AB-086: a letter the table does not know is never dropped: it may stand for any letter of a trusted symbol', () => {
  for (const sym of ['KᏫIN', 'K\u{10400}IN', 'KOI\u{0B20}', 'vU\u{0D20}DT', 'KO\u{0B20}N']) {
    assert.match(String(why(sym)), /not the real (KOIN|vUSDT)/, sym);
  }
  assert.strictEqual(S.lookQ('KᏫIN'), 'k?in');
  assert.deepStrictEqual(S.unknownLetters('KOIN'), []);
  assert.strictEqual(S.unknownLetters('KᏫIN').length, 1);
});

test('AB-086 review: symbols, bars and combining letters standing in for a letter are not dropped either', () => {
  for (const sym of ['ĸOIN', 'ƘOIN', 'ʞOIN', 'ꞰOIN', 'KƟIN', 'KꝊIN', 'KOƗN', 'KOǀN', 'KOIƝ', 'ᛕⵔⵏN', 'Kⵔⵏᑎ', 'K○IN', 'K◯IN', 'K⭕IN', 'KO|N', 'KO!N', 'K\u0366IN', 'K\u0366\u0365N']) {
    assert.match(String(why(sym)), /not the real KOIN/, sym);
  }
  const VHP = { sym: 'VHP', id: '18tWNU7E4yuQzz7hMVpceb9ixmaWLVyQsr' };
  for (const sym of ['ᐯ\u{10285}P', 'ᐯHᑭ', 'ᐯᕼᑭ', 'VĦP', 'VƎP', 'ꝨHP']) {
    assert.match(String(S.blockReason({ sym, id: FAKE, listed: false }, [VHP])), /not the real VHP/, sym);
  }
});

test('the holders page warns with the same copy rule (copyOf)', () => {
  assert.strictEqual(S.copyOf('KᏫIN', FAKE, [KOIN]).sym, 'KOIN');
  assert.strictEqual(S.copyOf('KOIN', KOIN.id, [KOIN]), null, 'the real token is not its own copy');
  const h = require('fs').readFileSync(require('path').join(__dirname, '../../js/holders.js'), 'utf8');
  assert.strictEqual((h.match(/S\.copyOf\(/g) || []).length, 2);
});

test('names in other alphabets that copy nothing stay usable (more than half unknown, or a different length)', () => {
  for (const sym of ['ДОГ', '代币', 'КОИНЫ', 'ΩΩΩΩ']) assert.strictEqual(why(sym), null, sym);
});

test('ordinary symbols and listed tokens are unchanged', () => {
  for (const sym of ['BUN', 'FLOUR', 'MK', 'DRUGS', 'KOINDX', 'v2.TOKEN', 'X-1', 'ÉCU', 'ＢＵＮ']) assert.strictEqual(why(sym), null, sym);
  assert.strictEqual(why('KᏫIN', { listed: true }), null, 'a token on a list is not blocked here (the list check is elsewhere)');
  assert.strictEqual(why('ꓗꓳꓲꓠ', { official: true }), null);
  assert.match(String(why('K O I N')), /not the real KOIN/);
  assert.match(String(why('КОІN')), /not the real KOIN/, 'Cyrillic still caught');
});
