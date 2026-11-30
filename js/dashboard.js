// Bot dashboard: reads the bot's heartbeat (bot-status branch). Read-only.
(() => {
  const REPO = 'bawcejawn/A-Few-Pools';
  const RAW = `https://raw.githubusercontent.com/${REPO}/bot-status/`;
  const $ = id => document.getElementById(id);
  const fmt = (x, d = 2) => x == null || isNaN(x) ? '—' : (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tile = (v, l) => `<div class="tile"><b>${v}</b><span>${esc(l)}</span></div>`;
  const ago = ms => { const m = Math.round(ms / 60e3); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

  // Pause/resume are owner tools: shown only after the owner wallet signs in with Kondor. (The real lock is on
  // GitHub: the bot only obeys pause issues opened by the repo owner's account.)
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
  $('pauseBtn').href = `https://github.com/${REPO}/issues/new?labels=pause-bot&title=${encodeURIComponent('PAUSE BOT')}&body=${encodeURIComponent('The bot stops trading while this issue is open. Close it to resume.')}`;
  $('resumeBtn').href = `https://github.com/${REPO}/issues?q=${encodeURIComponent('is:issue is:open label:pause-bot')}`;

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
    $('stateNote').textContent = `Reports every 30 minutes. ${s.node ? `Connected to its ${kind}, at block ${s.node.height.toLocaleString()}` : 'Node unknown'}.`;
    $('hState').textContent = text.split(':')[0]; $('hAge').textContent = ago(age); $('hMode').textContent = s.mode;
  }
  function renderNow(s) {
    $('now').innerHTML = [tile(fmt(s.koin), 'KOIN in the bot'), tile(fmt(s.vhp), 'VHP waiting to send'), tile(fmt(s.mana), 'Mana (KOIN)'),
      tile(fmt(s.totals && s.totals.extraVhpVsBurn), 'Extra VHP vs burning (since start)'), tile(fmt(s.totals && s.totals.loopProfitKoin, 4), 'Loop profit KOIN (since start)'),
      tile(s.totals ? s.totals.errors : '—', 'Errors since start')].join('');
    const t = s.today || {};
    $('day').innerHTML = [tile(t.buys ?? '—', 'VHP buys'), tile(fmt(t.koinOnVhp), 'KOIN spent on VHP'), tile('+' + fmt(t.extraVhp), 'VHP gained vs burning'),
      tile(fmt(t.vhpSent), 'VHP sent to producer'), tile(t.loops ?? '—', 'Loops'), tile('+' + fmt(t.loopProfit, 4), 'Loop profit KOIN')].join('');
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
