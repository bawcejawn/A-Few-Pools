// Carl, 2026-12-04: "the chart is all wonky, zooms in weird and glitchy". Three causes, pinned here:
// the price axis zoomed into flat lines, the chart grabbed the mouse wheel and phone swipes meant for the page,
// and the minute's refresh moved the view. Rules live in js/chart-view.js; js/pools-insights.js uses them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('../../js/chart-view.js');
const { ChartView } = globalThis;

test('the price axis never zooms tighter than 1% of the price', () => {
  // a flat hour of KOIN: 0.01578103..0.01578116 used to fill the whole chart
  const r = ChartView.minSpan({ minValue: 0.01578103, maxValue: 0.01578116 });
  const mid = (0.01578103 + 0.01578116) / 2;
  assert.ok(Math.abs((r.maxValue - r.minValue) / mid - 0.01) < 1e-9);
  assert.ok(r.minValue < 0.01578103 && r.maxValue > 0.01578116, 'the prices stay on screen');
  // a real move wider than 1% is left alone
  const w = ChartView.minSpan({ minValue: 0.0126, maxValue: 0.0152 });
  assert.ok(Math.abs(w.minValue - 0.0126) < 1e-12 && Math.abs(w.maxValue - 0.0152) < 1e-12);
  assert.strictEqual(ChartView.minSpan(null), null);
});

test('the refresh keeps your zoom: same candles leave the view alone', () => {
  assert.strictEqual(ChartView.nextView({ from: 300, to: 350 }, { n: 401, first: 1000 }, { n: 401, first: 1000 }, 900), null);
});

test('the refresh keeps your zoom: looking at the newest candle, a new one slides in', () => {
  const v = ChartView.nextView({ from: 340, to: 403 }, { n: 401, first: 900 }, { n: 401, first: 1800 }, 900);
  assert.deepStrictEqual(v, { from: 340, to: 403 }, 'same bars, so the new candle shows and the zoom is the same');
  const g = ChartView.nextView({ from: 40, to: 103 }, { n: 100, first: 900 }, { n: 101, first: 900 }, 900);
  assert.deepStrictEqual(g, { from: 41, to: 104 }, 'a growing chart follows its newest candle');
});

test('the refresh keeps your zoom: looking back, the view stays on the same times', () => {
  // two old candles fell off the left (the chart keeps 400): the same moment is now 2 bars earlier
  const v = ChartView.nextView({ from: 200, to: 250 }, { n: 401, first: 900 }, { n: 401, first: 2700 }, 900);
  assert.deepStrictEqual(v, { from: 198, to: 248 });
});

test('a plain mouse wheel scrolls the page; Ctrl + wheel or a pinch zooms the chart', () => {
  assert.strictEqual(ChartView.wheelForPage({ deltaY: 100, deltaX: 0 }), true);
  assert.strictEqual(ChartView.wheelForPage({ deltaY: 100, deltaX: 0, ctrlKey: true }), false);
  assert.strictEqual(ChartView.wheelForPage({ deltaY: 2, deltaX: 40 }), false, 'a sideways swipe moves the chart');
});

test('the chart uses these rules, and phones scroll the page on an up/down swipe', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/pools-insights.js'), 'utf8');
  assert.match(src, /vertTouchDrag:\s*false/);
  assert.match(src, /autoscaleInfoProvider[\s\S]*minSpan/);
  assert.match(src, /wheelForPage\(e\)\) e\.stopPropagation\(\)/);
  assert.match(src, /nextView\(/);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/chart-view.js') > 0 && html.indexOf('js/chart-view.js') < html.indexOf('js/pools-insights.js'), 'chart-view.js loads before the chart');
  assert.match(html, /id="chFit"/);
});
