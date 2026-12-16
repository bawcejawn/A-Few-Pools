// Bot dashboard: reads the bot's 30-minute status from data.afewpools.com (the bot writes data\status.json; the PC job
// runner, site-jobs project afp, uploads it every 10 minutes). Read-only.
(() => {
  const REPO = 'bawcejawn/A-Few-Pools';
  const RAW = 'https://data.afewpools.com/bot-status/'; // the bot's status, uploaded by the PC job runner (site-jobs, project afp)
  const $ = id => document.getElementById(id);
  const fmt = (x, d = 2) => x == null || isNaN(x) ? '—' : (+x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // every value is escaped, and counts must be numbers: the status file is outside data, never page code
  const tile = (v, l) => `<div class="tile"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
  const count = x => (typeof x === 'number' && isFinite(x) ? x.toLocaleString() : '—');
  const ago = ms => { const m = Math.round(ms / 60e3); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

  // Owner notes: shown only after the owner wallet signs in with Kondor. (The pause itself is signed with pause.key on
  // the owner's PC; this page can't pause or resume the bot.)
  $('ownerSignIn').onclick = async () => {
    const owner = (window.POOLS_CONFIG || {}).owner;
    try {
      if (!window.kondor) throw new Error('Kondor did not load.');
      // AB-035: the Terms gate comes first, like on every other wallet page (no gate loaded = not agreed)
      if (!window.TermsGate || !(await window.TermsGate.connect())) { $('ownerMsg').textContent = 'Sign-in cancelled: the Terms of Use must be accepted first.'; return; }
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
    $('viewAddr').href = 'https://koinos-tools.pages.dev/wallet-history/?address=' + encodeURIComponent(botAddr); // Explorer moved to Koinos Tools
    try { const g = window.qrcode(0, 'M'); g.addData(botAddr); g.make(); $('botQr').innerHTML = g.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) { $('botQr').hidden = true; }
    $('copyAddr').onclick = async () => {
      try { await navigator.clipboard.writeText(botAddr); $('copyMsg').textContent = 'Copied.'; }
      catch (e) { const r = document.createRange(); r.selectNodeContents($('botAddr')); getSelection().removeAllRanges(); getSelection().addRange(r); $('copyMsg').textContent = 'Selected: press Ctrl+C (or Copy) to copy.'; }
    };
  } else $('refill').hidden = true;

  async function getStatus() {
    const r = await fetch(RAW + 'status.json?m=' + Math.floor(Date.now() / 60e3));
    if (!r.ok) throw new Error('no status yet');
    return r.json();
  }
  async function getHistory() {
    try { const t = await (await fetch(RAW + 'history.jsonl?m=' + Math.floor(Date.now() / 60e3))).text(); return t.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; }
  }
  function renderState(s) {
    const age = Date.now() - new Date(s.at).getTime();
    const quiet = age > 45 * 60e3;
    const lag = s.node && s.node.lagSec;
    let cls = 'ok', text = 'Running';
    if (s.paused) { cls = 'warn'; text = 'Paused'; }
    const w = s.watch && typeof s.watch === 'object' ? s.watch : null;
    const blind = !s.paused && w && w.scans === 0 && (w.minutes || 0) >= 5; // running, but no price check finished
    if (quiet) { cls = 'bad'; text = 'Quiet: no report for ' + ago(age).replace(' ago', ''); }
    else if (lag != null && lag > 90) { cls = 'warn'; text = `Node behind by ${lag}s`; }
    else if (blind) { cls = 'bad'; text = 'Running, but not checking prices'; }
    $('stateLine').className = 'state ' + cls; $('stateLine').textContent = text;
    // only the kind of node is shown, never its address
    const kind = s.node ? (s.node.kind || (/127\.0\.0\.1|localhost/.test(s.node.url || '') ? 'local node' : 'public node')) : '';
    $('stateNote').textContent = `Reports every 30 minutes. ${s.node ? `Connected to its ${kind}, at block ${count(s.node.height)}` : 'Node unknown'}.`;
    renderVersion(s.version);
    renderWatch(s.paused || quiet ? null : w);
    $('hState').textContent = text.split(':')[0]; $('hAge').textContent = ago(age); $('hMode').textContent = String(s.mode || '');
  }
  // "I'm alive": how many price checks the bot finished since its previous report. Numbers only; a bot
  // version without these fields (or a paused / quiet bot) shows nothing here.
  function watchText(w) {
    const scans = num(w.scans), mins = num(w.minutes), errs = num(w.errors) || 0;
    if (scans == null) return '';
    const span = mins != null && mins > 0 ? `in the ${mins} min before this report` : 'since its previous report';
    if (scans === 0) return `No price check finished ${span}${errs ? ` (${count(errs)} errors: look at the bot window or data\\bot.log on the PC)` : ''}.`;
    const parts = [`Watching: ${count(scans)} price checks ${span}${errs ? `, ${count(errs)} with an error` : ''}.`];
    // no trade levels or gaps here: the status page is public (Carl 2026-12-04)
    parts.push('No trade worth taking right now; it trades as soon as one pays.');
    return parts.join(' ');
  }
  function renderWatch(w) {
    const el = $('watchNote'); if (!el) return;
    const t = w ? watchText(w) : '';
    el.textContent = t; el.hidden = !t;
  }
  // Which code the bot runs (the commit update-bot.bat installed). Only a 40-hex commit id is ever put in a link.
  function renderVersion(v) {
    const el = $('versionNote'); if (!el) return;
    const c = v && typeof v.commit === 'string' && /^[0-9a-f]{40}$/.test(v.commit) ? v.commit : null;
    if (!c) { el.textContent = 'Running code: not reported yet. The bot reports it after its next update with update-bot.bat.'; return; }
    const when = v.at && !isNaN(Date.parse(v.at)) ? ` on ${new Date(v.at).toLocaleDateString()}` : '';
    el.innerHTML = `Running code: <a href="https://github.com/${REPO}/commit/${c}" target="_blank" rel="noopener"><code>${c.slice(0, 7)}</code></a> (installed${esc(when)}). `
      + `<a href="https://github.com/${REPO}/compare/${c}...main" target="_blank" rel="noopener">What is new on main since then</a>`;
  }
  // Right now: read live from the chain (the bot's own report is a 30-minute snapshot)
  const KOIN_ID = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const b58bytes = a => { let n = 0n; for (const c of a) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad address'); n = n * 58n + BigInt(i); } const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const c of a) { if (c === '1') out.unshift(0); else break; } return out; };
  const rpc = async (method, params) => { const r = await fetch('https://api.koinos.io', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message || 'rpc error'); return j.result; };
  const varint = b64 => { const by = atob(String(b64 || '').replace(/-/g, '+').replace(/_/g, '/')); let v = 0n, sh = 0n; for (let i = 1; i < by.length; i++) { const c = by.charCodeAt(i); v |= BigInt(c & 127) << sh; sh += 7n; if (!(c & 128)) break; } return v; };
  let liveOk = false;
  async function renderLive() {
    const a = (window.POOLS_CONFIG || {}).feeTo;
    if (!a) return;
    try {
      const ab = b58bytes(a);
      const args = btoa(String.fromCharCode(10, ab.length, ...ab)).replace(/\+/g, '-').replace(/\//g, '_');
      const [bal, rc] = await Promise.all([rpc('chain.read_contract', { contract_id: KOIN_ID, entry_point: 0x5c721497, args }), rpc('chain.get_account_rc', { account: a })]);
      const koin = Number(varint(bal && bal.result)) / 1e8, mana = Number(BigInt((rc && rc.rc) || 0)) / 1e8;
      $('now').innerHTML = [tile(fmt(koin), 'KOIN in the bot'), tile(fmt(mana), 'Mana available (KOIN it can move)')].join('');
      $('nowNote').textContent = 'Live from the chain, updated every minute.';
      liveOk = true;
    } catch (e) { liveOk = false; }
  }
  // Bot holdings bar (Carl 2026-12-15): every token the bot trades, read live from the chain, only while the bar is
  // open (closed, it costs no extra reads). All of them have 8 decimals (read on chain). Zero balances are listed
  // by name in one line so the tiles show only what the bot really holds.
  const HOLD = [['VHP', '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq'], ['UP', '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'],
    ['vUSDT', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'], ['vUSDC', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj'], ['vETH', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG'],
    ['RLE', '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ'], ['KOINDX', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg'],
    ['DRUGS', '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG'], ['MK', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca']];
  async function renderHold() {
    const box = $('holdings'), a = (window.POOLS_CONFIG || {}).feeTo;
    if (!box || !box.open || !a) return;
    const ab = b58bytes(a);
    const args = btoa(String.fromCharCode(10, ab.length, ...ab)).replace(/\+/g, '-').replace(/\//g, '_');
    const got = await Promise.allSettled(HOLD.map(([, id]) => rpc('chain.read_contract', { contract_id: id, entry_point: 0x5c721497, args })));
    const held = [], none = [], failed = [];
    got.forEach((r, i) => {
      const name = HOLD[i][0];
      if (r.status !== 'fulfilled') return failed.push(name);
      const v = Number(varint(r.value && r.value.result)) / 1e8;
      if (v > 0) held.push(tile(fmt(v, v < 1 ? 8 : v < 1000 ? 4 : 2), name)); else none.push(name);
    });
    $('holdOther').innerHTML = held.join('');
    $('holdNote').textContent = [held.length || failed.length ? '' : 'The bot holds none of its other tokens right now.',
      none.length && (held.length || failed.length) ? 'None held: ' + none.join(', ') + '.' : '',
      failed.length ? 'Could not read ' + failed.join(', ') + ' just now; tries again in a minute.' : '',
      'Live from the chain.'].filter(Boolean).join(' ');
  }
  { const box = $('holdings'); if (box && box.addEventListener) box.addEventListener('toggle', () => { renderHold().catch(() => {}); }); }
  function renderNow(s) {
    if (!liveOk) {
      $('now').innerHTML = [tile(fmt(s.koin), 'KOIN in the bot'), tile(fmt(s.mana), 'Mana available (KOIN it can move)')].join('');
      $('nowNote').textContent = 'From the bot\'s last report.';
    }
    renderResults(s);
  }
  // Results by period (24 h, 7 d, 30 d, lifetime) from the bot's own ledger. Every number is checked to be a
  // number and every label escaped: the status file is outside data, never page code.
  const num = x => (typeof x === 'number' && isFinite(x) ? x : null);
  const NAMES = { '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'UP', '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ': 'RLE', '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg': 'KOINDX', '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': 'vETH', '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': 'vUSDT', '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': 'vUSDC', '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG': 'DRUGS', '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca': 'MK' };
  const tokName = t => NAMES[t] || (/^[1-9A-HJ-NP-Za-km-z]{20,40}$/.test(t) ? t.slice(0, 6) + '…' : '?');
  // Carl picked mockup 1 (2026-12-05): time-span tabs, three big numbers (Total, VHP buys, Loops), then a small card
  // for each token that loops started from. Replaces the old 16-row table.
  let resTab = 1; // opens on 7 days
  function renderResults(s) {
    const P = s.periods;
    if (!P || typeof P !== 'object') { $('resBig').innerHTML = ''; $('resMinis').innerHTML = ''; $('resOtherHead').hidden = true; $('resNote').textContent = 'Results by period appear after the bot is updated.'; return; }
    const cols = ['d1', 'd7', 'd30', 'all'].map(k => (P[k] && typeof P[k] === 'object' ? P[k] : {}));
    const head = ['Last 24 h', '7 days', '30 days', 'Lifetime'];
    const signed = (v, d = 2) => { const n = num(v); return n == null ? '—' : (n > 0 ? '+' : '') + fmt(n, d); };
    const plain = (v, d = 2) => { const n = num(v); return n == null ? '—' : fmt(n, d); };
    const whole = v => { const n = num(v); return n == null ? '—' : fmt(n, 0); };
    const upCls = v => (num(v) > 0 ? ' up' : '');
    const total = c => { const a = num(c.extraVhp), b = num(c.loopProfitKoin); return a == null && b == null ? null : (a || 0) + (b || 0); };
    const others = new Set(); cols.forEach(c => Object.keys(c.other && typeof c.other === 'object' ? c.other : {}).forEach(k => others.add(k)));
    const otherList = [...others].slice(0, 8);
    const pick = i => {
      const c = cols[i];
      $('resTabs').querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
      const t = total(c), nb = num(c.buys), nl = num(c.loops);
      $('resBig').innerHTML =
        `<div class="rCard rTotal"><div class="rNum${upCls(t)}">${esc(signed(t))}</div><div class="rLab">Total gain</div><div class="rSub">extra VHP + extra KOIN, counted 1:1</div></div>`
        + `<div class="rCard"><span class="tTag t-vhp">VHP buy</span><div class="rNum vhp">${esc(signed(c.extraVhp))}</div><div class="rLab">extra VHP vs burning</div>`
        + `<div class="rSub">${nb === 1 ? `${esc(whole(c.buys))} buy · ${esc(plain(c.vhpGot, 0))} VHP for ${esc(plain(c.koinOnVhp, 0))} KOIN` : `${esc(whole(c.buys))} buys · ${esc(plain(c.vhpGot, 0))} VHP for ${esc(plain(c.koinOnVhp, 0))} KOIN`}</div></div>`
        + `<div class="rCard"><span class="tTag t-loop">Loop</span><div class="rNum${upCls(c.loopProfitKoin)}">${esc(signed(c.loopProfitKoin))}</div><div class="rLab">extra KOIN from loops</div>`
        + `<div class="rSub">${nl === 1 ? `${esc(whole(c.loops))} KOIN loop` : `${esc(whole(c.loops))} KOIN loops`}</div></div>`;
      $('resOtherHead').hidden = !otherList.length;
      $('resMinis').innerHTML = otherList.map(k => {
        const o = (c.other && c.other[k]) || {}, n = num(o.loops);
        return `<div class="rMini"><b class="${upCls(o.profit).trim()}">${esc(signed(o.profit))} ${esc(tokName(k))}</b><span>${esc(whole(o.loops))} loop${n === 1 ? '' : 's'}</span></div>`;
      }).join('');
    };
    $('resTabs').innerHTML = head.map((h, i) => `<button type="button" data-i="${i}">${esc(h)}</button>`).join('');
    $('resTabs').onclick = e => { const b = e.target.closest('button'); if (b) { resTab = +b.dataset.i; pick(resTab); } };
    pick(resTab);
    const since = P.since && !isNaN(new Date(P.since)) ? new Date(P.since).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null;
    $('resNote').textContent = (since ? `Lifetime counts from the bot's first trade on ${since}. ` : '') + 'Extra VHP and extra KOIN are added 1:1 in the total, the same way the bot compares them.';
  }
  // KOIN moved out of the bot (e.g. Carl's ~420,000 KOIN withdrawal on 11 Dec 2026) flattened the chart under one old
  // peak. Loops never end with less than they started with, so a fall of more than MOVE_OUT between two reports that
  // the bot's own VHP buys (today.koinOnVhp, which starts again at 0 each day) don't explain is most likely KOIN moved
  // out. The chart then starts after the last such drop and says so; "Show all reports" marks each drop. The Results
  // above come from the bot's trades, so a move out is never counted there as a loss or a gain.
  const MOVE_OUT = 0.25;
  const sparkMoves = pts => pts.map((p, i) => { if (!i || !(pts[i - 1].koin > 0)) return -1; const a = +((pts[i - 1].today || {}).koinOnVhp) || 0, b = +((p.today || {}).koinOnVhp) || 0, vhp = b >= a ? b - a : b; return pts[i - 1].koin - p.koin - vhp > pts[i - 1].koin * MOVE_OUT ? i : -1; }).filter(i => i > 0);
  let sparkAll = false;
  function renderSpark(h) {
    const all = h.filter(x => x.koin != null && isFinite(x.koin) && !isNaN(new Date(x.at)));
    if (all.length < 2) { $('spark').innerHTML = ''; $('sparkNote').textContent = 'Not enough reports yet.'; return; }
    const moves = sparkMoves(all), last = moves.length ? moves[moves.length - 1] : -1;
    const since = !sparkAll && last > 0 && all.length - last >= 2;
    const pts = since ? all.slice(last) : all;
    const xs = pts.map(p => new Date(p.at).getTime()), ys = pts.map(p => p.koin);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys) || 1;
    const X = x => ((x - x0) / Math.max(1, x1 - x0)) * 596 + 2, Y = y => 116 - ((y - y0) / Math.max(1e-9, y1 - y0)) * 108;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(ys[i]).toFixed(1)}`).join('');
    // a dashed line at each move out (only when the whole history is shown)
    const marks = since ? '' : moves.map(i => { const x = X((new Date(all[i - 1].at).getTime() + new Date(all[i].at).getTime()) / 2).toFixed(1); return `<line x1="${x}" x2="${x}" y1="0" y2="120" stroke="var(--mute)" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`; }).join('');
    $('spark').innerHTML = marks + `<path d="${d}" fill="none" stroke="var(--acc)" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
    const day = t => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    let note = `Low ${fmt(y0)} · high ${fmt(y1)} KOIN · ${pts.length} reports`;
    const canSince = last > 0 && all.length - last >= 2;
    if (since) note = `Since a big drop in the bot's KOIN between ${esc(day(all[last - 1].at))} and ${esc(day(all[last].at))} (${fmt(all[last - 1].koin)} → ${fmt(all[last].koin)} KOIN), most likely KOIN moved out of the bot. The results above come from the bot's trades, so a move out is not counted there. ` + note + ' <button type="button" class="btn small" id="sparkAll">Show all reports</button>';
    else if (moves.length) note += `. Dashed line${moves.length === 1 ? '' : 's'}: a big drop in KOIN not explained by VHP buys, most likely KOIN moved out of the bot.` + (canSince ? ' <button type="button" class="btn small" id="sparkAll">Since the last drop</button>' : '');
    $('sparkNote').innerHTML = note;
    const b = $('sparkAll'); if (b) b.onclick = () => { sparkAll = !sparkAll; renderSpark(h); };
  }
  // the bot's own trades from its on-chain history (js/bottrades.js), so a trade shows up here within a minute
  async function renderTrades() {
    const T = window.BotTrades, el = $('trades'); if (!T || !el || typeof utils === 'undefined') return;
    let list;
    try { list = await T.recent(rpc, utils.encodeBase58, 200); }
    catch (e) { $('tradesNote').textContent = 'Could not read the bot\'s trades from the chain right now; retrying in a minute.'; return; }
    const top = list.filter(x => x.t).slice(0, 25);
    if (!top.length) { el.innerHTML = ''; $('tradesNote').textContent = 'No trades in the bot\'s recent history.'; return; }
    // grouped by the reader's own day ("Today · Sat, Dec 5"), each trade with its time and a coloured tag (Loop / VHP buy)
    const tr = s => (window.AFP_t ? window.AFP_t(s) : s), lang = window.AFP_LANG === 'es' ? 'es' : 'en';
    let html = '', day = null;
    for (const x of top) {
      const w = T.when(x.t, { lang }), k = T.tag(T.kind(x.net)), d = T.describe(x.net);
      if (w.key !== day) {
        day = w.key;
        html += `<div class="tDay">${w.rel ? `<b>${esc(tr(w.rel))}</b> · ` : ''}${esc(w.day)}</div>`;
      }
      html += `<div class="tRow t-${k.cls}"><span class="tTime">${esc(w.time)}</span><span class="tTag t-${k.cls}">${esc(tr(k.text))}</span>`
        + `<span class="tAmt${d.startsWith('+') && !d.includes('-') ? ' pos' : ''}">${esc(d)}</span></div>`;
    }
    el.innerHTML = html;
    $('tradesNote').innerHTML = `${top.length} most recent trades. Times are in your time zone. <a href="https://koinos-tools.pages.dev/wallet-history/?address=${encodeURIComponent(T.BOT)}" target="_blank" rel="noopener">Every transaction, in Wallet history on Koinos Tools</a>.`;
  }
  async function refresh() {
    await renderLive();
    renderHold().catch(() => {}); // only reads while the holdings bar is open
    renderTrades().catch(() => {}); // never holds up the status below (a slow node only delays this list)
    try { const s = await getStatus(); renderState(s); renderNow(s); }
    catch (e) { $('stateLine').className = 'state warn'; $('stateLine').textContent = 'No report from the bot yet'; $('stateNote').textContent = 'The bot writes its first report a few seconds after it starts; the data job on the PC uploads it within 10 minutes.'; }
    renderSpark(await getHistory());
  }
  refresh();
  setInterval(refresh, 60e3);
})();
