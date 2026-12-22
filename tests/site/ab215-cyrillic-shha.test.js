// AB-215: a symbol written only in Cyrillic passed the look-alike check when one of its letters was missing from the
// table ("ѴЕТ" + shha reads vETH). The missing letters are in the table now, and a Cyrillic or Greek symbol that reads
// as Latin for the most part counts as a copy even with a letter the table does not know.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../js/token-safety.js');

const T = [
  { sym: 'KOIN', id: '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL' }, { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh' },
  { sym: 'RLE', id: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ' }, { sym: 'VHP', id: '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq' },
  { sym: 'vETH', id: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG' }, { sym: 'WOLF', id: '1WoLfWoLfWoLfWoLfWoLfWoLfWoLfWoLf1' },
];
const FAKE = '1FakeFakeFakeFakeFakeFakeFakeFake1';
const why = (sym) => S.blockReason({ sym, id: FAKE, official: false, listed: false }, T);

test('AB-215: vETH written with Cyrillic shha (small or capital) is blocked', () => {
  for (const sym of ['ѴЕТ\u04BB', 'ѵет\u04BB', 'ѴЕТ\u04BA', 'vET\u04BB', 'ѴЕТ\u04A2', 'ѴЕТ\u04C7']) assert.match(String(why(sym)), /not the real vETH/, sym);
});

test('AB-215: the other Cyrillic letters that look Latin are read as such', () => {
  const pairs = { '\u0501': 'd', '\u051B': 'q', '\u051D': 'w', '\u051C': 'w', '\u04CF': 'i', '\u04C0': 'i', '\u04AF': 'y', '\u04AB': 'c', '\u0493': 'f', '\u0433': 'r', '\u043F': 'n' };
  for (const [c, l] of Object.entries(pairs)) assert.strictEqual(S.look(c), l, 'U+' + c.codePointAt(0).toString(16));
  assert.match(String(why('\u051CО\u04C0\u0492')), /not the real WOLF/);
});

test('AB-215: an all-Cyrillic or all-Greek copy with one letter the table does not know is still blocked', () => {
  assert.match(String(why('ѴЕТ\u0429')), /not the real vETH/); // Щ is not in the table
  assert.match(String(why('ѴЄТЋ')), /not the real vETH/); // Є and Ћ are in the table
  assert.match(String(why('ҚОІИ')), /not the real KOIN/);
  assert.match(String(why('ΚΟΙ\u03A9')), /not the real KOIN/);
});

test('AB-215: words in Cyrillic or Greek that copy nothing stay usable', () => {
  for (const sym of ['ДОГ', 'ГДЕ', 'ДНР', 'КОИН', 'ЛУНА', 'ДЕНЬГИ', 'РУБЛЬ', 'ΩΩΩΩ', 'ΔΡΑΧΜΗ', 'ЖИЗА']) assert.strictEqual(why(sym), null, sym);
  for (const t of T) assert.strictEqual(S.blockReason({ sym: t.sym, id: t.id }, T), null);
});
