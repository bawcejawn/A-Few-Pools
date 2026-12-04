// Small rules that keep the price chart steady while you zoom and move it (Carl, 2026-12-04: "zooms in weird and glitchy").
// Plain functions so tests/site/chart-view.test.js can check them; js/pools-insights.js uses them.
(function (g) {
  // The price axis never zooms in tighter than this share of the price (1% = from 0.5% below to 0.5% above).
  // Without it a flat hour of KOIN at 0.01578110 filled the whole chart with 0.00000001 steps, so a tiny tick
  // looked like a crash and the axis jumped each time you moved the chart.
  const MIN_SPAN = 0.01;
  function minSpan(range, pct = MIN_SPAN) {
    if (!range || !isFinite(range.minValue) || !isFinite(range.maxValue)) return range;
    const lo = range.minValue, hi = range.maxValue, mid = (lo + hi) / 2;
    const half = Math.max((hi - lo) / 2, Math.abs(mid) * pct / 2);
    return { minValue: mid - half, maxValue: mid + half };
  }

  // Where the view goes after the minute's refresh replaces the candles (setData keeps the bar numbers, not the times).
  // `view` is the visible range in bars before; the candles are evenly spaced `tf` seconds apart.
  //  - Looking at the newest candle: stay on it, same zoom (a new candle slides in on the right).
  //  - Looking back in time: stay on the same times, same zoom, even when old candles drop off the left.
  function nextView(view, before, after, tf) {
    if (!view || !before.n || !after.n) return null;
    if (before.n === after.n && before.first === after.first) return null; // same candles: the chart keeps its view by itself
    const width = view.to - view.from;
    if (view.to >= before.n - 1) { const to = after.n - 1 + (view.to - (before.n - 1)); return { from: to - width, to }; }
    const shift = Math.round((after.first - before.first) / tf);
    return { from: view.from - shift, to: view.to - shift };
  }

  // A plain mouse wheel over the chart scrolls the page like everywhere else; Ctrl + wheel (and a laptop pinch,
  // which the browser sends as Ctrl + wheel) zooms the chart; a sideways swipe moves it.
  const wheelForPage = e => !e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX);

  g.ChartView = { MIN_SPAN, minSpan, nextView, wheelForPage };
})(typeof window !== 'undefined' ? window : globalThis);
