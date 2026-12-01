// Bot dashboard: reads the bot's heartbeat (bot-status branch). Read-only.
(() => {
  const REPO = 'bawcejawn/A-Few-Pools';
  const RAW = 'https://raw.githubusercontent.com/bawcejawn/A-Few-Pools-status/bot-status/'; // the bot's status lives in its own repo
  const $ = id => document.getElementById(id);
  const fmt = (x, d = 2) => x == null || isNaN(x) ? '—' : (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // every value is escaped, and counts must be numbers: the status file is outside data, never page code
  const tile = (v, l) => `<div class="tile"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
  const count = x => (typeof x === 'number' && isFinite(x) ? x.toLocaleString() : '—');
  const ago = ms => { const m = Math.round(ms / 60e3); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

  // Pause/resume are owner tools: shown only after the owner wallet signs in with Kondor. (The real lock is on
  // GitHub: the bot only obeys edits of pause.json on the bot-control branch made by the repo owner's account.)
  $('ownerSignIn').onclick = async () => {
    const owner = (window.POOLS_CONFIG || {}).owner;
    try {
      if (!window.kondor) throw new Error('Kondor did not load.');
      const acc = (await kondor.getAccounts()) || [];
      const ok = acc.some(a => a.address === owner);
      $('ownerCtl').hidden = !ok;
      $('ownerMsg').textContent = ok ? 'Signed in as the owner.' : 'That wallet is not the owner.';
    } catch (e) { $('ownerMsg').textContent = e.message || String(e); }
  };
  // Refill address: from the site's own config (never from the status file, which is outside data)
  const botAddr = (window.POOLS_CONFIG || {}).feeTo;
  if (botAddr) {
    $('botAddr').textContent = botAddr;
    $('viewAddr').href = 'explorer.html?a=' + encodeURIComponent(botAddr);
    try { const g = window.qrcode(0, 'M'); g.addData(botAddr); g.make(); $('botQr').innerHTML = g.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) { $('botQr').hidden = true; }
    $('copyAddr').onclick = async () => {
      try { await navigator.clipboard.writeText(botAddr); $('copyMsg').textContent = 'Copied.'; }
      catch (e) { const r = document.createRange(); r.selectNodeContents($('botAddr')); getSelection().removeAllRanges(); getSelection().addRange(r); $('copyMsg').textContent = 'Selected: press Ctrl+C (or Copy) to copy.'; }
    };
  } else $('refill').hidden = true;
  $('pauseBtn').href = `https://github.com/${REPO}/edit/bot-control/pause.json`;

  async function getStatus() {
    const r = await fetch(RAW + 'status.json?t=' + Date.now());
    if (!r.ok) throw new Error('no status yet');
    return r.json();
  }
  async function getHistory() {
    try { const t = await (await fetch(RAW + 'history.jsonl?t=' + Date.now())).text(); return t.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; }
  }
  function renderState(s) {
    const age = Date.now() - new Date(s.at).getTime();
    const quiet = age > 45 * 60e3;
    const lag = s.node && s.node.lagSec;
    let cls = 'ok', text = 'Running';
    if (s.paused) { cls = 'warn'; text = 'Paused'; }
    if (quiet) { cls = 'bad'; text = 'Quiet: no report for ' + ago(age).replace(' ago', ''); }
    else if (lag != null && lag > 90) { cls = 'warn'; text = `Node behind by ${lag}s`; }
    $('stateLine').className = 'state ' + cls; $('stateLine').textContent = text;
    // only the kind of node is shown, never its address
    const kind = s.node ? (s.node.kind || (/127\.0\.0\.1|localhost/.test(s.node.url || '') ? 'local node' : 'public node')) : '';
    $('stateNote').textContent = `Reports every 30 minutes. ${s.node ? `Connected to its ${kind}, at block ${count(s.node.height)}` : 'Node unknown'}.`;
    $('hState').textContent = text.split(':')[0]; $('hAge').textContent = ago(age); $('hMode').textContent = String(s.mode || '');
  }
  function renderNow(s) {
    $('now').innerHTML = [tile(fmt(s.koin), 'KOIN in the bot'), tile(fmt(s.vhp), 'VHP waiting to send'), tile(fmt(s.mana), 'Mana (KOIN)'),
      tile(fmt(s.totals && s.totals.extraVhpVsBurn), 'Extra VHP vs burning (since start)'), tile(fmt(s.totals && s.totals.loopProfitKoin, 4), 'Extra KOIN from loops (since start)'),
      tile(count(s.totals && s.totals.errors), 'Errors since start')].join('');
    const t = s.today || {};
    $('day').innerHTML = [tile(count(t.buys), 'VHP buys'), tile(fmt(t.koinOnVhp), 'KOIN spent on VHP'), tile('+' + fmt(t.extraVhp), 'VHP gained vs burning'),
      tile(fmt(t.vhpSent), 'VHP sent to producer'), tile(count(t.loops), 'Loops'), tile('+' + fmt(t.loopProfit, 4), 'Extra KOIN from loops')].join('');
  }
  function renderSpark(h) {
    const pts = h.filter(x => x.koin != null);
    if (pts.length < 2) { $('spark').innerHTML = ''; $('sparkNote').textContent = 'Not enough reports yet.'; return; }
    const xs = pts.map(p => new Date(p.at).getTime()), ys = pts.map(p => p.koin);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys) || 1;
    const X = x => ((x - x0) / Math.max(1, x1 - x0)) * 596 + 2, Y = y => 116 - ((y - y0) / Math.max(1e-9, y1 - y0)) * 108;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(ys[i]).toFixed(1)}`).join('');
    $('spark').innerHTML = `<path d="${d}" fill="none" stroke="var(--acc)" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
    $('sparkNote').textContent = `Low ${fmt(y0)} · high ${fmt(y1)} KOIN · ${pts.length} reports`;
  }
  async function refresh() {
    try { const s = await getStatus(); renderState(s); renderNow(s); }
    catch (e) { $('stateLine').className = 'state warn'; $('stateLine').textContent = 'No report from the bot yet'; $('stateNote').textContent = 'The bot publishes its first report a few seconds after it starts (it needs a GitHub token in config.json on your PC; the paper test uses GitHub\'s own).'; }
    renderSpark(await getHistory());
  }
  refresh();
  setInterval(refresh, 60e3);
})();
