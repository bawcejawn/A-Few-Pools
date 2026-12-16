// "Your activity" list (index.html #acts): the trades and other transactions sent from this browser, with a
// filter by type, a sort order and a short/full/hidden view, because the list (up to 200 entries) gets long.
// Display only: it never sends, signs or changes the saved list (localStorage 'kp-activity', written by
// js/pools.js logAct as { t, label, id, status }). js/pools.js renderActs hands the list to AFPActivity.render.
// The view choices (type, sort, hidden) are kept in localStorage 'kp-activity-view'.
// tests/site/activity-list.test.js
(() => {
  const SHORT = 10; // rows shown before "Show all"
  const VIEW_KEY = 'kp-activity-view';
  // Types, in the order the filter lists them. The first rule whose test fits a label wins, so the specific ones
  // (owner set-up, Baskets) come before the broad ones (Add ..., Claim ...). Labels come from js/pools.js send()
  // callers: swap.js, rebalance.js, dust.js, baskets.js, my-baskets.js, launch.js, roadmap-votes.js, buy.js, pools.js.
  const TYPES = [
    ['swap', 'Swaps', l => /^Swap\b/.test(l)],
    ['rebalance', 'Rebalance', l => /^Rebalance\b/.test(l)],
    ['dust', 'Sweep dust', l => /^Sweep\b/.test(l)],
    ['owner', 'Owner and set-up', l => /^(Send |Signed |Set |Pause|Resume|Guardian|Remove guardian|Announce|Cancel|Propose|Accept|Open Roadmap|Claim fees)/.test(l)],
    ['baskets', 'Baskets', l => /\bBasket|sponsor/i.test(l)],
    ['liquidity', 'Liquidity', l => /^(Add |Remove liquidity|Emergency exit|Move shares|Claim recorded)/.test(l)],
    ['launch', 'Launch a pair', l => /^(Launch |Create )/.test(l)],
    ['vote', 'Roadmap votes', l => /^Roadmap vote/.test(l)],
    ['vhp', 'VHP', l => /\bVHP\b/.test(l)],
  ];
  const OTHER = ['other', 'Other'];
  const typeOf = label => { const l = String(label || ''); for (const [k, , f] of TYPES) if (f(l)) return k; return OTHER[0]; };
  // "By type" follows the filter's order (TYPES, Other last), the same in every language
  const typeRank = k => { const i = TYPES.findIndex(t => t[0] === k); return i < 0 ? TYPES.length : i; };
  const typeName = k => (TYPES.find(t => t[0] === k) || OTHER)[1];
  // Status order for "By status": things that need a look first.
  const STATUS_RANK = s => /revert|fail/i.test(s) ? 0 : /not yet|^sent/i.test(s) ? 1 : /saved/i.test(s) ? 2 : 3;
  const SORTS = {
    new: (a, b) => (b.t || 0) - (a.t || 0),
    old: (a, b) => (a.t || 0) - (b.t || 0),
    type: (a, b) => typeRank(typeOf(a.label)) - typeRank(typeOf(b.label)) || (b.t || 0) - (a.t || 0),
    status: (a, b) => STATUS_RANK(String(a.status || '')) - STATUS_RANK(String(b.status || '')) || (b.t || 0) - (a.t || 0),
  };
  const view = (() => {
    let v = {}; try { v = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {}; } catch (e) { v = {}; }
    return { type: typeof v.type === 'string' ? v.type : '', sort: SORTS[v.sort] ? v.sort : 'new', hidden: v.hidden === true, all: false };
  })();
  const save = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify({ type: view.type, sort: view.sort, hidden: view.hidden })); } catch (e) {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const $ = id => document.getElementById(id);
  // The rows to show for a list and a view: filtered, sorted, cut to SHORT unless "Show all". Pure, for the test.
  function pick(list, v) {
    const rows = (Array.isArray(list) ? list : []).filter(a => a && typeof a === 'object');
    const shown = rows.filter(a => !v.type || typeOf(a.label) === v.type).sort(SORTS[v.sort] || SORTS.new);
    return { total: rows.length, matching: shown.length, rows: v.all ? shown : shown.slice(0, SHORT) };
  }
  // Types present in the list (with counts), in TYPES order (Other last).
  function counts(list) {
    const c = {};
    for (const a of Array.isArray(list) ? list : []) if (a && typeof a === 'object') { const k = typeOf(a.label); c[k] = (c[k] || 0) + 1; }
    return [...TYPES.map(t => t[0]), OTHER[0]].filter(k => c[k]).map(k => [k, typeName(k), c[k]]);
  }
  let last = [], base = '', wired = false;
  function wire() {
    if (wired || !$('aType')) return;
    wired = true;
    $('aType').addEventListener('change', e => { view.type = e.target.value; view.all = false; save(); paint(); });
    $('aSort').addEventListener('change', e => { view.sort = SORTS[e.target.value] ? e.target.value : 'new'; save(); paint(); });
    $('aFold').addEventListener('click', () => { view.hidden = !view.hidden; save(); paint(); });
    $('aMore').addEventListener('click', () => { view.all = !view.all; paint(); });
  }
  function paint() {
    const body = $('aBody'); if (!body) return;
    const c = counts(last);
    // a saved type that has no rows any more falls back to "All types"
    if (view.type && !c.some(x => x[0] === view.type)) view.type = '';
    const r = pick(last, view);
    body.innerHTML = r.rows.length ? r.rows.map(a => `<tr><td>${esc(new Date(a.t).toLocaleString())}</td><td>${esc(a.label)}</td><td>${esc(a.status)}</td><td><a href="${esc(base + a.id)}" target="_blank" rel="noopener">${esc(String(a.id).slice(6, 14))}…</a></td></tr>`).join('') : '<tr><td colspan="4" class="empty">Nothing yet.</td></tr>';
    const sel = $('aType');
    if (sel) {
      sel.innerHTML = '<option value="">All types</option>' + c.map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
      sel.value = view.type;
    }
    if ($('aSort')) $('aSort').value = view.sort;
    const wrap = $('aWrap'), fold = $('aFold'), more = $('aMore'), bar = $('aBar'), count = $('aCount');
    if (wrap) wrap.hidden = view.hidden;
    if (bar) bar.hidden = view.hidden || !r.total;
    if (fold) { fold.textContent = view.hidden ? `Show list (${r.total})` : 'Hide list'; fold.setAttribute('aria-expanded', String(!view.hidden)); fold.hidden = !r.total; }
    if (more) { more.hidden = view.hidden || r.matching <= SHORT; more.textContent = view.all ? 'Show fewer' : `Show all ${r.matching}`; }
    if (count) { count.hidden = view.hidden || !r.total; count.textContent = `${r.rows.length} of ${r.matching} shown`; }
  }
  // list: the saved activity (newest first); explorer: the transaction link base (CFG.explorer).
  function render(list, explorer) { last = Array.isArray(list) ? list : []; base = String(explorer || ''); wire(); paint(); }
  window.AFPActivity = { render, typeOf, typeName, pick, counts, TYPES, SHORT };
})();
