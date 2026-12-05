// "This week on Koinos": what happened on the whole Koinos chain in the last 7 days. The existing daily pool-stats job
// (no new GitHub runs) reads every block and the Koinos Fund once a day and saves stats/koinos-week.json
// (scripts/koinos-week.mjs). KoinDX trading stays as one smaller section, from the koindx.jsonl snapshots.
// Read-only page: links only open the explorer or pre-fill the swap.
(function (root) {
  const DAY = 864e5;
  // Carl (2026-12-03): leave pVHP out of the page.
  const HIDE = /pvhp/i;
  // hist = [{at, pairs:[{id, vol, usd, tx}]}] oldest first; meta = {pairId: {s0, s1, t0, t1}}; now = ms
  function weekly(hist, meta, now) {
    const snaps = (hist || []).filter(h => h && h.at && Array.isArray(h.pairs)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (snaps.length < 2) return null;
    const last = snaps[snaps.length - 1];
    // the snapshot closest to 7 days before the latest one, but never the latest itself
    const target = Date.parse(last.at) - 7 * DAY;
    let first = snaps[0];
    for (const s of snaps.slice(0, -1)) if (Math.abs(Date.parse(s.at) - target) < Math.abs(Date.parse(first.at) - target)) first = s;
    const before = new Map(first.pairs.map(p => [p.id, p]));
    // Trade counts are all-time totals, and older snapshots have none (the field came later). Subtracting "nothing"
    // turned the whole all-time count into "this week" (794,209 trades, Carl 2026-12-04). So each pair's trades come
    // from the snapshot nearest a week back that has a count for it, and a pair with no earlier count shows 0.
    const txBase = new Map();
    for (const s of snaps.slice(0, -1)) for (const q of s.pairs) {
      if (!q || !Number.isFinite(q.tx)) continue;
      const cur = txBase.get(q.id);
      if (!cur || Math.abs(Date.parse(s.at) - target) < Math.abs(Date.parse(cur.at) - target)) txBase.set(q.id, { at: s.at, tx: q.tx });
    }
    const rows = [];
    for (const p of last.pairs) {
      const b = before.get(p.id); if (!b) continue;
      const tb = txBase.get(p.id);
      const vol = Math.max(0, (+p.vol || 0) - (+b.vol || 0)), tx = tb && Number.isFinite(p.tx) ? Math.max(0, p.tx - tb.tx) : 0;
      if (!vol && !tx) continue;
      const m = (meta || {})[p.id] || {};
      const name = m.s0 && m.s1 ? `${m.s0}/${m.s1}` : p.id.slice(0, 6) + '…';
      if (HIDE.test(name)) continue;
      rows.push({ id: p.id, name, t0: m.t0, t1: m.t1, vol, tx, usd: +p.usd || 0 });
    }
    rows.sort((a, b) => b.vol - a.vol || b.tx - a.tx);
    return {
      from: first.at, to: last.at, days: (Date.parse(last.at) - Date.parse(first.at)) / DAY,
      vol: rows.reduce((s, r) => s + r.vol, 0), tx: rows.reduce((s, r) => s + r.tx, 0), rows,
      stale: now ? now - Date.parse(last.at) > 3 * DAY : false,
    };
  }

  // Names: only our own list ('known', set by the stats job from official-tokens.js, pools-config and KoinDX's pair
  // list) is shown as a plain name. Anything the contract picked itself (token symbol, app name in its ABI, name
  // service) is shown in quotes with where it came from, so a fake "KOIN" can't pass as the real one.
  function labelOf(data, id) {
    if (Object.prototype.hasOwnProperty.call(KNODE, id)) return KNODE[id];
    const all = (data && data.labels) || {};
    const c = Object.prototype.hasOwnProperty.call(all, id) && all[id] ? all[id] : {};
    const l = String(c.l || '');
    if (!l) { // no name yet: fall back to the app name in its uploaded code, if we have it
      const i = data && data.info && Object.prototype.hasOwnProperty.call(data.info, id) ? data.info[id] : null;
      const p = i && typeof i.pkg === 'string' && /^[A-Za-z][\w.]{0,39}$/.test(i.pkg) ? i.pkg : '';
      return p ? `"${p}" app` : '';
    }
    if (c.kind === 'known') return l;
    if (c.kind === 'app') return `"${l}" app`;
    if (c.kind === 'name') return `"${l}" (name service)`;
    return `"${l}" token`;
  }
  const valid = id => typeof id === 'string' && /^[1-9A-HJ-NP-Za-km-z]{25,35}$/.test(id);

  // data = stats/koinos-week.json; now = ms. Returns what the page shows, or null if there is nothing yet.
  // ours = { contract, baskets, feeTo, owner } from js/pools-config.js on the page (our own addresses, never from the data file)
  function koinosWeek(data, now, ours) {
    if (!data || !data.cursorAt || !data.days) return null;
    const end = Date.parse(data.cursorAt); if (!end) return null;
    // one window for everything: the 7 UTC days up to the last block read (today's day is partial)
    const keys = Object.keys(data.days).sort().filter(k => k <= data.cursorAt.slice(0, 10)).slice(-7);
    if (!keys.length) return null;
    const start = Date.parse(keys[0] + 'T00:00:00Z');
    let tx = 0; const wallets = new Set(), calls = {};
    for (const k of keys) {
      const d = data.days[k] || {};
      tx += +d.tx || 0;
      for (const p of d.payers || []) wallets.add(p);
      for (const [c, n] of Object.entries(d.calls || {})) calls[c] = (calls[c] || 0) + (+n || 0);
    }
    const inWeek = e => e && valid(e.id || e.target || '') && Date.parse(e.at) >= start && Date.parse(e.at) <= end;
    // one row per contract: new this week and/or how many upgrades, latest first
    const by = new Map();
    for (const u of (data.uploads || []).filter(inWeek)) {
      if (u.kind === 'reverted' || HIDE.test(labelOf(data, u.id))) continue;
      const r = by.get(u.id) || { id: u.id, label: labelOf(data, u.id), at: u.at, isNew: false, upgrades: 0, uploads: 0, flags: u.flags || null, by: null, abi: false };
      if (!r.by && valid(u.by)) r.by = u.by; // the first uploader seen this week
      if (u.abi) r.abi = true;
      if (u.kind === 'new') r.isNew = true; else if (u.kind === 'upgrade') r.upgrades++; else r.uploads++;
      if (Date.parse(u.at) >= Date.parse(r.at)) { r.at = u.at; r.flags = u.flags || r.flags; }
      by.set(u.id, r);
    }
    const perWallet = {}; for (const u of by.values()) if (u.by) perWallet[u.by] = (perWallet[u.by] || 0) + 1;
    const uploads = [...by.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map(u => ({ ...u, byCount: u.by ? perWallet[u.by] : 0, about: explain({ ...u, byCount: u.by ? perWallet[u.by] : 0 }, data, ours) }));
    const system = (data.system || []).filter(e => e && Date.parse(e.at) >= start && Date.parse(e.at) <= end)
      .map(e => ({ ...e, target: valid(e.target) ? e.target : '', label: valid(e.target) ? labelOf(data, e.target) : '' }));
    const busiest = Object.entries(calls).filter(([c]) => valid(c)).map(([id, n]) => ({ id, n, label: labelOf(data, id) }))
      .filter(r => !HIDE.test(r.label)).sort((a, b) => b.n - a.n).slice(0, 10);
    const f = data.fund;
    const fund = f && Array.isArray(f.projects) ? f.projects
      .filter(p => p && (p.status === 'active' || p.status === 'upcoming') && !HIDE.test((p.title || '') + ' ' + (p.desc || '')))
      // older saved data kept the contract's raw total (5% steps, 20 = 100%): bring it to KOIN like the fund's site
      .map(p => ({ ...p, votes: f.unit === 'koin' ? +p.votes || 0 : (+p.votes || 0) / 20, isNew: !!p.firstSeen && Date.parse(p.firstSeen) >= start }))
      .sort((a, b) => b.votes - a.votes) : null; // most votes first: the order the fund pays in
    const plan = fund ? fundPlan(f, fund) : null;
    if (fund) for (const p of fund) { p.plan = plan && plan.by[p.id] || null; p.replacedBy = replacedBy(fund, p.id); }
    return {
      from: keys[0], to: data.cursorAt, tx, wallets: wallets.size,
      created: uploads.filter(u => u.isNew).length, upgraded: uploads.filter(u => u.upgrades > 0).length,
      uploads, system, busiest, fund, payout: plan ? { at: plan.at, budget: plan.budget } : null, stale: now ? now - end > 3 * DAY : false,
    };
  }
  // Plain-words card for one deployed/upgraded contract: what it is, how far to trust it, how to use it.
  // Trust comes only from our own lists (set by the stats job); anything a contract says about itself is just a claim.
  const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
  const UNKNOWN = 'Not reviewed. Nobody has checked this code. Anyone can put a contract on Koinos, including tests and scams. Don\'t approve tokens or sign anything for it unless you know and trust who made it.';
  // Knode Games: a separate games platform (not part of A Few Pools). Known and checked, from its own repo's mainnet
  // deployment files (bawcejawn/KnodeGames2 */deployment.json, read 2026-12-04). Only these contracts, by address.
  const KNODE = {
    '1Mpmf2ERhjYpX7CCiM11WERuM4j17uT1sr': 'Knode Games pool', '1FKTpXBhhHEbu5vVchM8UsVbAvPArJsRmR': 'Knode Games swap (desk)',
    '1EN7xU8R9tQXjHvrX79qZvvvGkkKWVnB5K': 'Knode Games race', '1ByDDSBUzy5zkRceELc54Jh8i41yNRoKt8': 'Knode Games sponsor',
    '1LmgqBGctL9F2YkyjTXgieTXwnYHh8Y6Pm': 'Knode Games picks',
  };
  function oursSrc(id, ours) {
    if (!ours || !valid(id)) return '';
    return id === ours.contract ? 'ours-pool' : id === ours.feeTo ? 'ours-bot' : id === ours.baskets ? 'ours-baskets' : '';
  }
  function explain(u, data, ours) {
    const lab = own(data && data.labels, u.id) || {}, info = own(data && data.info, u.id);
    const byUs = !!(ours && valid(ours.owner) && u.by === ours.owner);
    let src = oursSrc(u.id, ours) || (lab.kind === 'known' ? String(lab.src || '') : '');
    if (!src && byUs) src = 'ours-upload';
    if (Object.prototype.hasOwnProperty.call(KNODE, u.id)) src = 'knode';
    const name = String(lab.l || '');
    const pkg = String((info && info.pkg) || (lab.kind === 'app' ? name : ''));
    const token = !!(info && info.token) || lab.kind === 'token';
    let level = 'unknown', what, safe = UNKNOWN, how;
    if (src === 'ours-pool') {
      level = 'ours';
      what = 'The A Few Pools pool contract. It holds the liquidity in our pools and does the swaps on this site.';
      safe = 'Ours. This is the contract this site runs on.';
      how = 'Use it through this site: swap on the home page, add or take out liquidity on the Pools page.';
    } else if (src === 'ours-bot') {
      level = 'ours';
      what = 'Our trading bot\'s wallet. It runs Bot Guard (koinosbox\'s SmartWalletAllowance), so another contract can only take what the bot allowed for that one trade.';
      safe = 'Ours. It protects the bot; nobody else needs it.';
      how = 'Nothing to do: only the bot uses it.';
    } else if (src === 'ours-baskets') {
      level = 'ours';
      what = 'The A Few Pools Baskets contract. It keeps saved and sponsored Baskets for the Rebalance page.';
      safe = 'Ours. We made and deployed it.';
      how = 'Use it through the Rebalance page on this site.';
    } else if (src === 'knode') {
      level = 'known';
      what = `${KNODE[u.id]}: a contract of Knode Games, a games platform on Koinos.`;
      safe = 'Known and checked: we know what this contract is and believe it is safe to use through Knode Games.';
      how = 'Use it through the Knode Games website.';
    } else if (src === 'ours-upload') {
      level = 'ours';
      what = `${name || pkg ? `"${name || pkg}": ` : ''}a contract uploaded by the A Few Pools owner wallet, so it is one of ours (for example a test or a contract for another of our projects).`;
      safe = 'Ours: the upload was paid for by our owner wallet.';
      how = 'Only use it through a page of ours that offers it.';
    } else if (src === 'ours') {
      level = 'ours';
      what = `${name}: one of the A Few Pools contracts, run by the same owner as this site.`;
      safe = 'Ours. We made and deployed it.';
      how = 'Use it through this site\'s own pages once they offer it. You never need to call it any other way.';
    } else if (src === 'official') {
      level = 'listed';
      what = `${name}: on our official list of Koinos tokens and contracts.`;
      safe = 'On our official list, which we took from the project\'s own published addresses. That means it is the real one, not that it is risk-free.';
      how = token ? 'Hold or send it with a Koinos wallet (Kondor or My Koinos Wallet), or swap it on our home page.' : 'Use it through its own project\'s website.';
    } else if (src === 'koindx') {
      level = 'known';
      what = `A KoinDX trading pool (${name}). Both of its tokens are on our official list.`;
      safe = 'A pool on KoinDX, a known Koinos exchange, between two tokens on our official list. Pools can still lose value when prices move.';
      how = 'Trade through KoinDX, or compare prices on our Best route page.';
    } else if (src === 'fund') {
      level = 'known';
      what = 'The Koinos Fund: VHP holders vote on community funding proposals here.';
      safe = 'A known community contract that holds the Koinos Fund\'s proposals and votes.';
      how = 'Vote on the Koinos Fund System site (kfs.koinscan.com) with your wallet. Each proposal below has a Vote link.';
    } else if (pkg === 'fogata') {
      what = 'It calls itself a Fogata mining pool (a pool where people put their VHP together to produce Koinos blocks and share the KOIN rewards). Any contract can claim that name.';
      how = 'Only join through a pool website you already know and trust. Check its fee and who runs it first.';
    } else if (token) {
      what = `A token${name ? ` that calls itself "${name}"` : ''}.`;
      how = 'You can hold or send it with a Koinos wallet. Before buying, check our Tokens page and whether it has a real pool with liquidity. Never trust the name alone: anyone can make a token called KOIN.';
    } else if (pkg) {
      what = `An app contract that calls itself "${pkg}". We don't know who made it or what it is for beyond the functions listed below.`;
      how = 'There is no button for it on this site. Use it only through the app\'s own website, if you know and trust it.';
    } else {
      what = 'A contract we know nothing about yet: it has no readable list of functions.';
      how = 'There is no safe way to use it from here. Leave it alone unless you know who made it.';
    }
    const warnings = [];
    // On Koinos any contract's code can be replaced: by its own address key, or, with this flag, by whatever its own code allows
    warnings.push(u.flags && u.flags.up ? 'Its code can be replaced; its own code decides who may do that.' : 'Whoever controls this contract can replace its code.');
    const ms = (info && Array.isArray(info.methods) ? info.methods : []).filter(m => m && typeof m.n === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(m.n));
    const total = info ? +info.n || ms.length : 0;
    // The checks we can really run, each a plain yes / no / heads-up line (ok: true good, false bad, null neutral)
    const checks = [];
    const LIST = { knode: 'known Knode Games contracts', 'ours-pool': 'ours', 'ours-bot': 'ours', 'ours-baskets': 'ours', 'ours-upload': 'ours', ours: 'ours', official: 'our official token list', koindx: 'KoinDX pools between official tokens', fund: 'the Koinos Fund' };
    checks.push(src && LIST[src] ? { ok: true, t: LIST[src] === 'ours' ? 'Ours.' : `On a list we trust: ${LIST[src]}.` } : { ok: null, t: 'Not on any list we trust. We have not reviewed it.' });
    const ourAddr = ours ? [ours.owner, ours.contract, ours.feeTo, ours.baskets].filter(valid) : [];
    if (u.by) checks.push(byUs ? { ok: true, t: 'Uploaded by the A Few Pools owner wallet.' }
      : ourAddr.includes(u.by) ? { ok: true, t: 'Uploaded by one of our own addresses.' }
      : u.by === u.id ? { ok: null, t: 'Uploaded by its own address, so whoever holds that address\'s key controls it.' }
      : { ok: null, t: `Uploaded by ${u.by.slice(0, 5)}…${u.by.slice(-4)}${u.byCount > 1 ? `, who uploaded ${u.byCount} contracts this week` : ''}.` });
    if (total) checks.push({ ok: true, t: `Publishes its list of functions: ${total} (${ms.filter(m => m.ro).length} free look-ups, ${ms.filter(m => !m.ro).length} actions).` });
    else if (info || u.abi === false) checks.push({ ok: false, t: 'Publishes no list of functions, so nobody can easily see what it does.' });
    checks.push(u.isNew ? { ok: null, t: 'First uploaded this week: no track record yet.' } : { ok: true, t: 'Existed before this week.' });
    if (u.upgrades) checks.push({ ok: null, t: `Code changed ${u.upgrades === 1 ? 'once' : u.upgrades + ' times'} this week, so something that was fine before may work differently now.` });
    // a short line for the closed card, different per contract
    const brief = [total ? `${total} functions` : (info || u.abi === false) ? 'no function list' : '', u.isNew ? 'new' : '', u.upgrades ? `changed ${u.upgrades}×` : '', u.by && !byUs && u.byCount > 1 ? `uploader made ${u.byCount}` : ''].filter(Boolean).join(' · ');
    // one short plain line for the list (Carl 2026-12-04: a small explanation, nothing to click)
    const LINE = { 'ours-pool': 'Our pool contract. It runs the swaps on this site.', 'ours-bot': 'Our trading bot\'s wallet guard.',
      'ours-baskets': 'Our Baskets contract (Rebalance page).', 'ours-upload': 'One of our contracts.', ours: 'One of our contracts.',
      official: 'On our official token list.', koindx: 'A KoinDX trading pool.', fund: 'The Koinos Fund (community funding votes).',
      knode: 'A Knode Games contract.' };
    const line = LINE[src] || (pkg === 'fogata' ? 'Says it is a Fogata mining pool. Not checked by us.'
      : token ? 'A token. Not checked by us.' : pkg ? 'An app. Not checked by us.' : 'Unknown. Not checked by us.');
    return { level, what, safe, how, warnings, checks, brief, line, writes: ms.filter(m => !m.ro).map(m => m.n), reads: ms.filter(m => m.ro).length, total };
  }
  // The Koinos Fund System's own site (kfs.koinscan.com, run by Armana; its docs name the same fund contract
  // 1A5BmMqV5jN5zBrdkhQumAfDZBzXLPBeN9). Proposal pages are /projects/<on-chain project id>. Only whole numbers go in.
  const KFS = 'https://kfs.koinscan.com';
  const voteUrl = p => (p && Number.isSafeInteger(p.id) && p.id > 0 ? `${KFS}/projects/${p.id}` : null);
  // Who gets paid at the next payout, as the fund's docs describe it: proposals running on payout day, most votes first,
  // each takes its monthly ask from that payout's budget until it runs out. A proposal with no votes gets nothing but still
  // uses its share. One paid to the fund itself ("Save the Funds for Later") keeps its share in the fund.
  function fundPlan(f, list) {
    const pay = f && f.payout;
    if (!pay || !Number.isFinite(pay.budget) || !Number.isFinite(pay.at)) return null;
    let left = pay.budget; const by = {};
    const running = list.filter(p => (+p.start || 0) <= pay.at && (+p.end || 0) >= pay.at).sort((a, b) => b.votes - a.votes);
    running.forEach((p, i) => {
      const ask = Math.max(0, +p.koinMonth || 0), share = Math.min(ask, left);
      left -= share;
      const gets = p.votes > 0 ? share : 0;
      const kind = !(p.votes > 0) ? 'novotes' : !gets ? 'out' : p.toFund ? 'fund' : gets >= ask ? 'full' : 'partial';
      by[p.id] = { rank: i + 1, gets, kind };
    });
    return { at: pay.at, budget: pay.budget, by };
  }
  // "Replaces #9" in a newer proposal: the older one was a mistake and its author asks voters to move their votes
  function replacedBy(list, id) {
    for (const q of list) { const m = /\breplaces #(\d+)\b/i.exec(q.desc || ''); if (m && +m[1] === id && q.id !== id) return q.id; }
    return null;
  }
  const PLAN_WORDS = { full: 'Full payment', partial: 'Part payment', fund: 'Stays in the fund', out: 'Budget runs out first', novotes: 'No votes, no payment' };
  const api = { KNODE, weekly, koinosWeek, labelOf, explain, voteUrl, KFS, fundPlan, PLAN_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPMarketNote = api;
})(typeof window !== 'undefined' ? window : globalThis);

// page wiring (browser only)
if (typeof document !== 'undefined' && document.getElementById('kwSum')) (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = x => '$' + Math.round(x).toLocaleString('en-US');
  const num = x => Math.round(+x || 0).toLocaleString('en-US');
  const big = x => (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(1) + 'k' : num(x));
  const day = s => new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const when = s => new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const month = s => new Date(s).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  const short = id => id.slice(0, 5) + '…' + id.slice(-4);
  // names only, nothing to click: we don't send people to contracts nobody has checked
  const who = (id, label) => (label ? `<b>${esc(label)}</b> <span class="mute">${esc(short(id))}</span>` : `<span class="mute">${esc(short(id))}</span>`);
  const O = window.OFFICIAL_TOKENS;
  const KOIN = O ? O.koinos.find(t => t.sym === 'KOIN').id : '';
  const tid = x => (x === 'koin' ? KOIN : x === 'vhp' && O ? O.koinos.find(t => t.sym === 'VHP').id : x);
  const swapLink = r => {
    const a = tid(r.t0), b = tid(r.t1);
    if (!O || !a || !b || !O.isOfficial('koinos', a) || !O.isOfficial('koinos', b)) return '';
    return `<a class="buyBtn" href="./?from=${encodeURIComponent(a)}&amp;to=${encodeURIComponent(b)}">Swap</a>`;
  };
  const bust = '?t=' + Math.floor(Date.now() / 600e3);
  const STATS = 'https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/';

  // 1) the whole chain
  (async () => {
    try {
      const w = window.AFPMarketNote.koinosWeek(await (await fetch(STATS + 'koinos-week.json' + bust)).json(), Date.now(), window.POOLS_CONFIG || null);
      if (!w) throw new Error('no data yet');
      $('kwSum').innerHTML = `<span><b>${num(w.tx)}</b> transactions</span><span><b>${num(w.wallets)}</b> active wallets</span>`
        + `<span><b>${w.created}</b> new contracts</span><span><b>${w.upgraded}</b> contracts upgraded</span>`
        + `<span class="mute">${esc(day(w.from))} to ${esc(when(w.to))}</span>${w.stale ? '<span class="down">Data is more than 3 days old</span>' : ''}`;
      const sys = w.system.map(e => `<tr><td>${esc(when(e.at))}</td><td>${e.target ? who(e.target, e.label) : '<span class="mute">Koinos system</span>'}</td><td><span class="badge warn">System change</span> ${esc(e.op === 'set_system_contract' ? (e.on ? 'made a system contract' : 'no longer a system contract') : 'a system call now points here')}</td></tr>`);
      const times = n => (n === 1 ? 'once' : n + ' times');
      const what = u => [u.isNew ? '<b class="up">New contract</b>' : '', u.upgrades ? `${u.isNew ? 'then upgraded' : 'Upgraded'} ${times(u.upgrades)}` : '', u.uploads ? `Code uploaded ${times(u.uploads)}` : ''].filter(Boolean).join(', ');
      const LEVEL = { ours: ['lvOurs', 'Ours'], listed: ['lvList', 'Official list'], known: ['lvKnown', '✓ Known'], unknown: ['lvNone', 'Not checked'] };
      const pill = a => { const [cls, word] = LEVEL[a.level] || LEVEL.unknown; return `<span class="lv ${cls}">${word}</span>`; };
      const ups = w.uploads.map(u => `<tr><td>${esc(when(u.at))}</td><td>${who(u.id, u.label)} ${pill(u.about)}<div class="kwLine">${esc(u.about.line)}</div></td><td>${what(u)}</td></tr>`);
      $('kwUp').innerHTML = sys.concat(ups).join('') || '<tr><td colspan="3" class="mute">No contracts were deployed or upgraded this week.</td></tr>';
      $('kwBusy').innerHTML = w.busiest.map((r, i) => `<tr><td>${i + 1}</td><td>${who(r.id, r.label)}</td><td>${num(r.n)}</td></tr>`).join('')
        || '<tr><td colspan="3" class="mute">No calls in this window.</td></tr>';
      const MN = window.AFPMarketNote;
      const payDay = w.payout ? new Date(w.payout.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
      $('kwFundGets').textContent = payDay ? 'Gets on ' + payDay : 'Gets next payout';
      $('kwFundBudget').textContent = w.payout ? `The ${payDay} payout can spend about ${num(w.payout.budget)} KOIN (our estimate, from what has come into the fund so far this month).` : '';
      const gets = p => !w.payout ? '<span class="mute">?</span>' : !p.plan ? '<span class="mute">Not running then</span>'
        : `<b>${num(p.plan.gets)}</b><div class="mute m">${esc(MN.PLAN_WORDS[p.plan.kind] || '')}</div>`;
      if (!w.fund) $('kwFund').innerHTML = '<tr><td colspan="5" class="mute">Could not read the Koinos Fund this time.</td></tr>';
      else $('kwFund').innerHTML = w.fund.map((p, i) => `<tr${p.replacedBy ? ' class="mute"' : ''}><td><details><summary><span class="mute">${i + 1}.</span> <b>${esc(p.title || 'Untitled')}</b>${p.isNew ? ' <span class="badge warn">New</span>' : ''}${p.status === 'upcoming' ? ' <span class="mute">(starts later)</span>' : ''}</summary><p class="mute">${esc(p.desc || '')}</p></details>`
        + (p.replacedBy ? `<div class="down m">Replaced by proposal #${num(p.replacedBy)}: its author asks voters to move their votes there.</div>` : '')
        + `${MN.voteUrl(p) ? ` <a class="kwVote" href="${MN.voteUrl(p)}" target="_blank" rel="noopener noreferrer">Vote</a>` : ''}</td>`
        + `<td>${num(p.votes)}</td><td class="hideS">${num(p.koinMonth)}</td><td>${gets(p)}</td><td class="hideS">${p.start ? esc(month(p.start)) : '?'} to ${p.end ? esc(month(p.end)) : '?'}</td></tr>`).join('')
        || '<tr><td colspan="5" class="mute">No open proposals right now.</td></tr>';
    } catch (e) {
      console.warn('koinos week', e);
      $('kwSum').textContent = 'Could not load this week\'s Koinos numbers. Try again in a few minutes.';
    }
  })();

  // 2) KoinDX trading (smaller section)
  (async () => {
    try {
      const txt = await (await fetch(STATS + 'koindx.jsonl' + bust)).text();
      const hist = txt.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
      const meta = {};
      for (let pg = 1; pg < 12; pg++) {
        const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
        for (const p of j.result || []) meta[p.id] = { s0: p.token0.symbol === 'koin' ? 'KOIN' : p.token0.symbol, s1: p.token1.symbol === 'koin' ? 'KOIN' : p.token1.symbol, t0: p.token0.id, t1: p.token1.id };
        if (!j.result || j.result.length < 100) break;
      }
      const w = window.AFPMarketNote.weekly(hist, meta, Date.now());
      if (!w) { $('mnSum').textContent = 'Not enough snapshots yet. Check back in a day.'; return; }
      $('mnSum').innerHTML = `<span><b>${usd(w.vol)}</b> traded on KoinDX</span><span><b>${w.tx.toLocaleString()}</b> trades</span><span class="mute">${esc(day(w.from))} to ${esc(day(w.to))}</span>${w.stale ? '<span class="down">Data is more than 3 days old</span>' : ''}`;
      $('mnRows').innerHTML = w.rows.slice(0, 5).map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b></td><td>${usd(r.vol)}</td><td>${r.tx.toLocaleString()}</td><td class="hideS">${usd(r.usd)}</td><td>${swapLink(r)}</td></tr>`).join('')
        || '<tr><td colspan="6" class="mute">No trades in this window.</td></tr>';
    } catch (e) {
      console.warn('market note', e);
      $('mnSum').textContent = 'Could not load KoinDX numbers. Try again in a few minutes.';
    }
  })();

  // 3) Trade Koinos order book (js/orderbook-watch.js): orders near the pool price with real money behind them
  (async () => {
    const W = window.OrderbookWatch, KP = window.KoinPrice;
    if (!W || !KP || !$('obSum')) return;
    try {
      const kp = await KP.read((m, p) => W.rpc(m, p));
      const pairs = [];
      try {
        for (let pg = 1; pg < 12; pg++) {
          const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
          for (const p of j.result || []) pairs.push({ t0: p.token0.id, t1: p.token1.id, s0: p.token0.symbol, s1: p.token1.symbol, d0: +p.token0.decimals, d1: +p.token1.decimals, r0: +p.reserve0, r1: +p.reserve1, usd: +p.reserveUSD || 0 });
          if (!j.result || j.result.length < 100) break;
        }
      } catch (e) { console.warn('order book: KoinDX prices', e); } // KOIN, vETH and the stablecoins still get a price
      const ref = W.refsFrom(kp, pairs);
      if (!ref[KP.KOIN]) throw new Error('no KOIN price');
      const { markets, books } = await W.read((m, p) => W.rpc(m, p), ref);
      const a = W.assess(markets, books, ref);
      const px = x => (x >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : x >= 1 ? x.toLocaleString('en-US', { maximumFractionDigits: 4 }) : x.toPrecision(3));
      const pct = d => (Math.abs(d) >= 1000 ? (d > 0 ? 'over 1000% above' : 'over 1000% below') : Math.abs(d) < 0.05 ? 'at pool price' : `${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}% ${d > 0 ? 'above' : 'below'}`);
      const cell = o => (!o ? '<span class="mute">none</span>' : `<b>${esc(px(o.price))}</b><div class="mute m">${esc(pct(o.diffPct))}, $${esc(o.sizeUsd >= 1 ? num(o.sizeUsd) : o.sizeUsd.toFixed(2))} left</div>`);
      $('obSum').innerHTML = `<span><b>${num(a.markets)}</b> markets</span><span><b>${num(a.priced)}</b> we can price</span><span><b>${num(a.withOrders)}</b> with orders</span>`
        + (a.usable ? `<span class="up"><b>${num(a.usable)}</b> with usable orders</span>` : '<span>No usable orders right now</span>')
        + (a.failed ? `<span class="down">${num(a.failed)} could not be read</span>` : '');
      $('obRows').innerHTML = a.rows.map(r => `<tr><td><b>${esc(r.pair)}</b></td><td>${esc(px(r.fair))}</td><td>${cell(r.bestAsk)}</td><td>${cell(r.bestBid)}</td><td>${r.usable ? `<span class="up">Yes, $${esc(num(r.usableUsd))}</span>` : '<span class="mute">No</span>'}</td></tr>`).join('')
        || '<tr><td colspan="5" class="mute">No orders in markets we can price.</td></tr>';
    } catch (e) {
      console.warn('order book', e);
      $('obSum').textContent = 'Could not read the order book. Try again in a few minutes.';
    }
  })();
})();
