// 2026-12-11: Carl moved ~420,000 KOIN out of the bot after the 10 Dec crash. The bot's KOIN chart then showed one
// 455,998 KOIN peak and flattened everything else. A move out is a transfer, not a trading loss: the chart starts
// after the last move out (and says so), "Show all reports" marks it, and the Results never count it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'dashboard.js'), 'utf8');
const src = s.match(/  const MOVE_OUT = [^\n]+\n  const sparkMoves = [^\n]+/)[0];
const sparkMoves = new Function(src + '; return sparkMoves;')();

// the real bot-status history, 10-11 Dec 2026 (rounded)
const H = [15444, 15444, 15568, 15568, 455998, 33965, 34997, 35003, 35113].map((koin, i) => ({ at: new Date(Date.UTC(2026, 11, 10, 18) + i * 3600e3).toISOString(), koin }));

test('a fall of more than a quarter between two reports is a move out; growth never is', () => {
  assert.deepStrictEqual(sparkMoves(H), [5], 'only 455,998 -> 33,965');
  assert.deepStrictEqual(sparkMoves(H.slice(0, 5)), [], 'a rise (loop gains, refills) is never a move out');
  assert.deepStrictEqual(sparkMoves([{ koin: 100 }, { koin: 80 }]), [], 'a 20% dip is not a move out');
  const vhp = (koin, spent) => ({ koin, today: { koinOnVhp: spent } });
  assert.deepStrictEqual(sparkMoves([vhp(1000, 10), vhp(400, 610)]), [], 'a big VHP buy explains the drop');
  assert.deepStrictEqual(sparkMoves([vhp(1000, 900), vhp(400, 600)]), [], 'a new day: today.koinOnVhp starts again at 0');
  assert.deepStrictEqual(sparkMoves([vhp(1000, 10), vhp(400, 110)]), [1], 'a drop VHP buys do not explain is marked');
  assert.deepStrictEqual(sparkMoves([{ koin: 0 }, { koin: 0 }]), []);
});

test('the chart starts after the last move out, says it is a transfer, and can show everything', () => {
  assert.ok(/const since = !sparkAll && last > 0 && all\.length - last >= 2;/.test(s), 'needs two reports after the move');
  assert.ok(/most likely KOIN moved out of the bot\. The results above come from the bot's trades, so a move out is not counted there/.test(s));
  assert.ok(/Show all reports/.test(s) && /canSince \? ' <button type="button" class="btn small" id="sparkAll">Since the last drop<\/button>'/.test(s), 'the toggle only shows when it can do something');
  assert.ok(/stroke-dasharray="4 4"/.test(s), 'moves are marked in the full view');
  assert.ok(/\$\{esc\(day\(all\[last - 1\]\.at\)\)\}/.test(s), 'dates from the status file are escaped');
});
