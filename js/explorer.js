// Explorer: look up any Koinos address. Shows its token balances and every token movement in its history,
// sortable and filterable, built straight from public chain data in the visitor's browser (nothing is stored).
(() => {
  const $ = id => document.getElementById(id);
  const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  const OT = window.OFFICIAL_TOKENS || { koinos: [], contracts: [] };
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', KOIN_OLD = '15DJN4a8SgrbGhhGksSBASiSYjGnMU8dGL';
  const valid = s => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s || '');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = a => (a && a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a || '');
  const fmt = (x, d = 4) => (Math.abs(x) >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : x.toLocaleString('en-US', { maximumFractionDigits: d }));
  const usd = x => (x >= 1 ? '$' + x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : x > 0 ? '$' + x.toFixed(x < 0.01 ? 4 : 2) : '—');

  async function rpc(method, params) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const url of NODES) {
        try {
          const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
          const j = await r.json();
          if (j.error) throw new Error(j.error.message || 'node error');
          return j.result;
        } catch (e) { last = e; }
      }
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
    }
    throw last;
  }
  // ---- base58 / protobuf ----
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58decode(s) {
    let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
    const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
    for (const c of s) { if (c === '1') bytes.unshift(0); else break; }
    return Uint8Array.from(bytes);
  }
  function b58encode(u8) {
    let n = 0n; for (const b of u8) n = n * 256n + BigInt(b);
    let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
    for (const b of u8) { if (b === 0) s = '1' + s; else break; }
    return s;
  }
  const unb64 = s => Uint8Array.from(atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const tob64 = u8 => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function fields(buf) {
    const f = {}; let i = 0;
    const varint = () => { let x, v = 0n, sh = 0n; do { x = buf[i++]; v |= BigInt(x & 0x7f) << sh; sh += 7n; } while (x & 0x80); return v; };
    while (i < buf.length) { const tag = Number(varint()), n = tag >> 3, w = tag & 7; if (w === 2) { const len = Number(varint()); f[n] = buf.subarray(i, i + len); i += len; } else if (w === 0) f[n] = varint(); else break; }
    return f;
  }
  async function read(id, ep, args = new Uint8Array(0)) { const r = await rpc('chain.read_contract', { contract_id: id, entry_point: ep, args: tob64(args) }); return fields(unb64(r && r.result)); }

  // ---- token info, prices, labels ----
  const META = {};
  for (const t of OT.koinos || []) META[t.id] = { sym: t.sym, dec: t.dec, official: true };
  META[KOIN_OLD] = { sym: 'KOIN', dec: 8 };
  async function meta(id) {
    if (META[id] && META[id].sym) return META[id];
    let sym = short(id), dec = 8;
    try { const f = await read(id, 0xb76a7ca1); if (f[1]) sym = new TextDecoder().decode(f[1]).slice(0, 16) || sym; } catch (e) {}
    try { const f = await read(id, 0xee80fd2f); if (f[1] !== undefined) dec = Number(f[1]); } catch (e) {}
    return (META[id] = { sym, dec });
  }
  // "Buy" next to official tokens: opens the swap prefilled (js/official-tokens.js buyLink)
  const buyBtn = id => { const u = OT.buyLink ? OT.buyLink(id) : ''; return u ? ` <a class="buyBtn" href="${esc(u)}">Buy</a>` : ''; };
  const LABELS = { '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ': 'A Few Pools bot', '1JpcbhG3PtPyDS8yumjoBC4EPHnN9tQVwQ': 'KoinCity staking contract', '1FT1D2jLKeeEFcfG5Zo7WKfYNHH9MMeK5N': 'KoinCity token lock contract' };
  for (const c of OT.contracts || []) if (c.net === 'koinos') LABELS[c.id] = c.name;
  for (const t of OT.koinos || []) LABELS[t.id] = `${t.sym} token contract`;
  const PRICE = {}; // token id -> USD, from each token's deepest KoinDX pair
  const DEPTH = {}; // token id -> { usd: that pair's liquidity in USD, pair: 'KOIN/VHP' }
  const SYMS = []; // { sym, id, u } for every token in a KoinDX pair, so a symbol can be searched
  let market = null;
  function loadMarket() {
    if (market) return market;
    return (market = (async () => {
      const best = {};
      try {
        for (let pg = 1; pg < 12; pg++) {
          const j = await (await fetch(`https://api.koindx.com/v2/pairs?pageSize=100&page=${pg}`)).json();
          for (const p of j.result || []) {
            const s0 = p.token0.symbol === 'koin' ? 'KOIN' : p.token0.symbol, s1 = p.token1.symbol === 'koin' ? 'KOIN' : p.token1.symbol;
            LABELS[p.id] = LABELS[p.id] || `KoinDX pool · ${s0}/${s1}`;
            const u = +p.reserveUSD;
            for (const [t, r, sym] of [[p.token0.id, +p.reserve0, s0], [p.token1.id, +p.reserve1, s1]]) {
              const id = t === 'koin' ? KOIN : t;
              if (u > 0 && r > 0 && (!best[id] || u > best[id].u)) best[id] = { u, px: u / 2 / r, pair: `${s0}/${s1}` };
              if (sym && u > 0) SYMS.push({ sym: String(sym), id, u });
            }
          }
          if (!j.result || j.result.length < 100) break;
        }
      } catch (e) { console.warn('koindx', e); }
      for (const [id, v] of Object.entries(best)) { PRICE[id] = v.px; DEPTH[id] = { usd: v.u, pair: v.pair }; }
      PRICE[KOIN_OLD] = PRICE[KOIN];
    })());
  }
  const label = a => LABELS[a] || '';

  // ---- token card (market cap) ----
  // Market cap = total supply (read from the token contract) x USD price (from the token's deepest KoinDX pool).
  // Koinos tokens have no standard "circulating supply", so total supply is used and labelled as such.
  const THIN_USD = 1000; // below this pool depth the price is easy to move, so say so
  function marketCap(supplyRaw, dec, px) {
    if (supplyRaw == null || !(px > 0)) return null;
    const supply = Number(supplyRaw) / 10 ** dec;
    return supply > 0 ? supply * px : null;
  }
  // symbol search: official list first, then the KoinDX token with the deepest pool
  function findBySymbol(q, official, syms) {
    const want = String(q || '').trim().toLowerCase();
    if (!want || want.length > 16) return null;
    const off = (official || []).filter(t => String(t.sym).toLowerCase() === want);
    if (off.length) return { id: off[0].id, others: 0 };
    const hits = {};
    for (const s of syms || []) if (s.sym.toLowerCase() === want && (!hits[s.id] || s.u > hits[s.id])) hits[s.id] = s.u;
    const ids = Object.keys(hits).sort((a, b) => hits[b] - hits[a]);
    return ids.length ? { id: ids[0], others: ids.length - 1 } : null;
  }
  async function tokenInfo(id) {
    let sym = '', name = '', dec = 8, supply = null;
    try { const f = await read(id, 0xb76a7ca1); if (f[1]) sym = new TextDecoder().decode(f[1]).slice(0, 16); } catch (e) {}
    if (!sym) return null; // not a token contract
    try { const f = await read(id, 0x82a3537f); if (f[1]) name = new TextDecoder().decode(f[1]).slice(0, 40); } catch (e) {}
    try { const f = await read(id, 0xee80fd2f); if (f[1] !== undefined) dec = Number(f[1]); } catch (e) {}
    try { const f = await read(id, 0xb0da3934); supply = f[1] !== undefined ? f[1] : 0n; } catch (e) {}
    const known = META[id];
    return { id, sym: (known && known.official && known.sym) || sym, name, dec, supply, official: !!(known && known.official) };
  }
  function tokenCard(t, px, depth) {
    const supply = t.supply == null ? null : Number(t.supply) / 10 ** t.dec;
    const cap = marketCap(t.supply, t.dec, px);
    const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
    const priceTxt = px > 0 ? `$${fmt(px, px < 0.01 ? 8 : 4)}` : 'unknown';
    const capTxt = cap != null ? usd(cap) : 'unknown';
    const src = px > 0 && depth
      ? `Price from the deepest KoinDX pool for this token (${esc(depth.pair)}, about ${usd(depth.usd)} in it).${depth.usd < THIN_USD ? ' <b>That pool is small, so this price and market cap can be far off.</b>' : ''}`
      : 'No KoinDX pool prices this token, so its price and market cap are unknown.';
    return `<div class="panel"><h2 style="margin:0 0 8px;font-size:18px">Token: ${esc(t.sym)}${t.official ? ' <span class="okTag">✓</span>' : ''}${t.name && t.name !== t.sym ? ` <span class="sub" style="font-weight:400">${esc(t.name)}</span>` : ''}${buyBtn(t.id)}</h2>
      <div class="scroll"><table class="xTab noCards" id="xCapTab"><tbody>
      ${row('Market cap', `<b>${capTxt}</b> <span class="sub">(total supply × price)</span>`)}
      ${row('Price', priceTxt)}
      ${row('Total supply', supply == null ? 'unknown' : `${fmt(supply)} ${esc(t.sym)}`)}
      </tbody></table></div>
      <p class="sub" style="margin:8px 0 0">${src} Total supply counts every token that exists, including any held by the creator, locked or sitting in pools.</p></div>`;
  }
  async function showToken(addr, run) {
    const box = $('xToken');
    const t = await tokenInfo(addr);
    if (run !== RUN) return;
    if (!t) { box.hidden = true; return; }
    await loadMarket();
    if (run !== RUN) return;
    box.innerHTML = tokenCard(t, PRICE[addr], DEPTH[addr]);
    box.hidden = false;
  }
  const who = a => (label(a) ? `<span class="lbl">${esc(label(a))}</span>` : `<a class="m" href="?a=${esc(a)}" title="${esc(a)}">${esc(short(a))}</a>`);

  // ---- history ----
  // one row per token that moved for this address in a transaction, with the transaction's kind
  function movements(events, me) {
    const m = {};
    const at = id => (m[id] = m[id] || { net: 0n, from: new Set(), to: new Set(), minted: 0n, burned: 0n });
    const isAddr = x => x instanceof Uint8Array && x.length === 25, isNum = x => typeof x === 'bigint';
    for (const e of events || []) {
      const name = String(e.name || '');
      if (!/(^|\.)(transfer|mint|burn)_event$/.test(name)) continue;
      let f; try { f = fields(unb64(e.data)); } catch (err) { continue; }
      if (/transfer_event$/.test(name)) {
        if (!isAddr(f[1]) || !isAddr(f[2]) || !isNum(f[3])) continue;
        const from = b58encode(f[1]), to = b58encode(f[2]), v = f[3];
        if (to === me && from !== me) { at(e.source).net += v; at(e.source).from.add(from); }
        if (from === me && to !== me) { at(e.source).net -= v; at(e.source).to.add(to); }
      } else if (/mint_event$/.test(name)) {
        if (!isAddr(f[1]) || !isNum(f[2])) continue;
        if (b58encode(f[1]) === me) { at(e.source).net += f[2]; at(e.source).minted += f[2]; }
      } else {
        if (!isAddr(f[1]) || !isNum(f[2])) continue;
        if (b58encode(f[1]) === me) { at(e.source).net -= f[2]; at(e.source).burned += f[2]; }
      }
    }
    return m;
  }
  async function txTimes(ids) {
    const blockOf = {}, ts = {}, out = {};
    for (let i = 0; i < ids.length; i += 50) {
      const r = await rpc('transaction_store.get_transactions_by_id', { transaction_ids: ids.slice(i, i + 50) });
      (r.transactions || []).forEach((t, k) => { blockOf[(t.transaction && t.transaction.id) || ids[i + k]] = (t.containing_blocks || [])[0]; });
    }
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))];
    for (let i = 0; i < bids.length; i += 50) {
      const r = await rpc('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
      for (const b of r.block_items || []) ts[b.block_id] = Number((b.block && b.block.header && b.block.header.timestamp) || 0);
    }
    for (const id of ids) out[id] = ts[blockOf[id]] || 0;
    return out;
  }

  // ---- state ----
  let ADDR = '', NEXT = null, TXS = 0, ROWS = [], RUN = 0;
  let SORT = { key: 'when', dir: -1 }, FILTER = { tok: '', kind: '' };
  const PAGES = 2; // 1,000 history entries per load

  async function loadPage(run) {
    const vals = [];
    for (let p = 0; p < PAGES && NEXT !== -1; p++) {
      const params = { address: ADDR, limit: 500, ascending: false, irreversible: false };
      if (NEXT != null) params.seq_num = String(NEXT);
      const r = await rpc('account_history.get_account_history', params);
      if (run !== RUN) return;
      const v = (r && r.values) || [];
      vals.push(...v);
      if (v.length < 500) { NEXT = -1; break; }
      NEXT = Math.min(...v.map(x => +x.seq_num)) - 1; if (NEXT < 0) NEXT = -1;
      status(`Reading history… ${vals.length.toLocaleString()} entries`);
    }
    const found = [];
    for (const v of vals) {
      if (!v.trx) continue;
      const mv = movements(v.trx.receipt && v.trx.receipt.events, ADDR);
      const ids = Object.keys(mv).filter(k => mv[k].net !== 0n);
      if (ids.length) found.push({ id: v.trx.transaction.id, mv, ids });
    }
    TXS += found.length;
    status(`Getting dates for ${found.length.toLocaleString()} transactions…`);
    const times = found.length ? await txTimes(found.map(x => x.id)) : {};
    if (run !== RUN) return;
    for (const x of found) {
      const parts = await Promise.all(x.ids.map(async id => ({ id, ...(await meta(id)), ...x.mv[id] })));
      const koin = parts.find(p => p.id === KOIN || p.id === KOIN_OLD);
      for (const p of parts) {
        const amt = Number(p.net) / 10 ** p.dec;
        const opp = parts.filter(o => o !== p && (o.net > 0n) !== (p.net > 0n));
        let kind, price = null, other = '';
        if (p.minted > 0n && p.net > 0n) kind = 'Minted';
        else if (p.burned > 0n && p.net < 0n) kind = 'Burned';
        else if (opp.length) {
          kind = p.net > 0n ? 'Bought' : 'Sold';
          other = opp.map(o => `${fmt(Math.abs(Number(o.net) / 10 ** o.dec))} ${o.sym}`).join(' + ');
          if (koin && koin !== p && opp.includes(koin)) price = Math.abs(Number(koin.net) / 1e8) / Math.abs(amt);
        } else kind = p.net > 0n ? 'Received' : 'Sent';
        const party = [...(p.net > 0n ? p.from : p.to)];
        ROWS.push({ when: times[x.id] || 0, tx: x.id, tok: p.id, sym: p.sym, amt, kind, price, other, party });
      }
    }
  }

  async function balances() {
    await loadMarket();
    const ids = new Set([...(OT.koinos || []).map(t => t.id), ...ROWS.map(r => r.tok)]);
    const a = b58decode(ADDR), args = Uint8Array.from([0x0a, a.length, ...a]);
    const out = [];
    await Promise.all([...ids].map(async id => {
      try {
        const f = await read(id, 0x5c721497, args), raw = f[1] || 0n;
        if (raw > 0n) { const m = await meta(id); const n = Number(raw) / 10 ** m.dec; out.push({ id, sym: m.sym, n, usd: PRICE[id] ? n * PRICE[id] : 0, official: !!m.official }); }
      } catch (e) {}
    }));
    out.sort((x, y) => y.usd - x.usd || y.n - x.n);
    $('xBal').innerHTML = out.length ? out.map(b => `<tr><td><b>${esc(b.sym)}</b>${b.official ? ' <span class="okTag">✓</span>' : ''}${buyBtn(b.id)}<div class="m sub">${esc(short(b.id))}</div></td><td>${fmt(b.n)}</td><td>${usd(b.usd)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="empty">No token balances found.</td></tr>';
    const tot = out.reduce((s, b) => s + b.usd, 0);
    $('xTotal').textContent = tot ? `≈ ${usd(tot)} in tokens with a KoinDX price` : '';
  }

  function byToken() {
    const t = {};
    for (const r of ROWS) {
      const x = t[r.tok] = t[r.tok] || { sym: r.sym, inQ: 0, outQ: 0, buyQ: 0, buyK: 0, sellQ: 0, sellK: 0, n: 0 };
      x.n++;
      if (r.amt > 0) x.inQ += r.amt; else x.outQ -= r.amt;
      if (r.price != null) { if (r.amt > 0) { x.buyQ += r.amt; x.buyK += r.amt * r.price; } else { x.sellQ -= r.amt; x.sellK -= r.amt * r.price; } }
    }
    const list = Object.entries(t).sort((a, b) => b[1].n - a[1].n);
    $('xTok').innerHTML = list.length ? list.map(([id, x]) => `<tr><td><b>${esc(x.sym)}</b></td><td>${x.n}</td><td>${fmt(x.inQ)}</td><td>${fmt(x.outQ)}</td>
      <td>${x.buyQ ? fmt(x.buyK / x.buyQ, 8) + ' KOIN' : '—'}</td><td>${x.sellQ ? fmt(x.sellK / x.sellQ, 8) + ' KOIN' : '—'}</td></tr>`).join('')
      : '<tr><td colspan="6" class="empty">No token movements found.</td></tr>';
    const sel = $('fTok'), cur = sel.value;
    sel.innerHTML = '<option value="">All tokens</option>' + list.map(([id, x]) => `<option value="${esc(id)}">${esc(x.sym)}</option>`).join('');
    sel.value = list.some(([id]) => id === cur) ? cur : '';
  }

  const SORTERS = { when: r => r.when, kind: r => r.kind, sym: r => r.sym.toLowerCase(), amt: r => Math.abs(r.amt), price: r => r.price ?? -1 };
  function paintRows() {
    const by = SORTERS[SORT.key];
    const list = ROWS.filter(r => (!FILTER.tok || r.tok === FILTER.tok) && (!FILTER.kind || r.kind === FILTER.kind))
      .sort((a, b) => { const x = by(a), y = by(b); return (x < y ? -1 : x > y ? 1 : 0) * SORT.dir || b.when - a.when; });
    document.querySelectorAll('#xAct th[data-sort]').forEach(th => {
      const on = th.dataset.sort === SORT.key;
      th.setAttribute('aria-sort', on ? (SORT.dir < 0 ? 'descending' : 'ascending') : 'none');
      th.querySelector('.arr').textContent = on ? (SORT.dir < 0 ? '▼' : '▲') : '';
    });
    const MAX = 1000;
    $('xRows').innerHTML = list.length ? list.slice(0, MAX).map(r => `<tr>
      <td>${r.when ? esc(new Date(r.when).toISOString().replace('T', ' ').slice(0, 16)) : '—'}</td><td>${esc(r.kind)}</td><td><b>${esc(r.sym)}</b></td>
      <td class="${r.amt > 0 ? 'pos' : 'neg'}">${r.amt > 0 ? '+' : ''}${fmt(r.amt)}</td>
      <td>${r.price != null ? fmt(r.price, 8) : ''}</td><td>${esc(r.other)}</td>
      <td>${r.party.slice(0, 2).map(who).join(' ')}${r.party.length > 2 ? ' …' : ''}</td>
      <td><a href="https://koinosscan.com/tx/${esc(r.tx)}" target="_blank" rel="noopener noreferrer">view</a></td></tr>`).join('')
      : '<tr><td colspan="8" class="empty">Nothing to show.</td></tr>';
    $('xCount').textContent = `${list.length.toLocaleString()} movement${list.length === 1 ? '' : 's'}${list.length > MAX ? ` (showing the first ${MAX.toLocaleString()})` : ''} in ${TXS.toLocaleString()} transactions`;
    $('xMore').hidden = NEXT === -1;
  }

  const status = t => { $('xStatus').textContent = t; };
  async function lookup(addr, push) {
    addr = (addr || '').trim();
    let note = '';
    if (!valid(addr)) {
      await loadMarket();
      const hit = findBySymbol(addr, OT.koinos, SYMS);
      if (!hit) { status('That is not a Koinos address (they start with 1 and are 26-35 letters and numbers), and no token on KoinDX uses that symbol.'); return; }
      if (hit.others) note = `${hit.others + 1} tokens use the symbol ${addr.toUpperCase()}; showing the one with the deepest KoinDX pool. Paste a contract address to pick another.`;
      addr = hit.id;
    }
    const run = ++RUN;
    ADDR = addr; NEXT = null; TXS = 0; ROWS = [];
    $('xAddr').value = addr;
    if (push) history.pushState(null, '', '?a=' + addr);
    $('xOut').hidden = false;
    $('xWho').innerHTML = `<span class="m">${esc(addr)}</span>${label(addr) ? ` <span class="lbl">${esc(label(addr))}</span>` : ''} <a href="https://koinosscan.com/address/${esc(addr)}" target="_blank" rel="noopener noreferrer">KoinosScan</a>`;
    $('xBal').innerHTML = '<tr><td colspan="3" class="empty">Loading…</td></tr>'; $('xTok').innerHTML = ''; $('xRows').innerHTML = '';
    $('xToken').hidden = true; $('xToken').innerHTML = '';
    status(note);
    showToken(addr, run).catch(e => console.warn('token card', e));
    try {
      loadMarket().then(() => { if (run === RUN && label(addr)) $('xWho').innerHTML = `<span class="m">${esc(addr)}</span> <span class="lbl">${esc(label(addr))}</span> <a href="https://koinosscan.com/address/${esc(addr)}" target="_blank" rel="noopener noreferrer">KoinosScan</a>`; });
      await loadPage(run); if (run !== RUN) return;
      byToken(); paintRows(); status(note); await balances();
    } catch (e) { if (run === RUN) status('Could not read this address right now: ' + (e.message || e) + '. Try again in a minute.'); }
  }
  async function more() {
    const run = RUN; $('xMore').disabled = true;
    try { await loadPage(run); if (run === RUN) { byToken(); paintRows(); status(''); } } catch (e) { status('Could not load more: ' + (e.message || e)); }
    $('xMore').disabled = false;
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('xForm').onsubmit = e => { e.preventDefault(); lookup($('xAddr').value, true); };
    $('xMore').onclick = more;
    $('fTok').onchange = () => { FILTER.tok = $('fTok').value; paintRows(); };
    $('fKind').onchange = () => { FILTER.kind = $('fKind').value; paintRows(); };
    document.querySelectorAll('#xAct th[data-sort] button').forEach(b => b.onclick = () => {
      const k = b.parentElement.dataset.sort; SORT = { key: k, dir: SORT.key === k ? -SORT.dir : (k === 'when' || k === 'amt' ? -1 : 1) }; paintRows();
    });
    document.addEventListener('click', e => { const a = e.target.closest('#xRows a.m'); if (a) { e.preventDefault(); lookup(new URL(a.href).searchParams.get('a'), true); scrollTo(0, 0); } });
    addEventListener('popstate', () => { const a = new URLSearchParams(location.search).get('a'); if (valid(a)) lookup(a, false); });
    const a = new URLSearchParams(location.search).get('a');
    if (valid(a)) lookup(a, false);
  });
  if (window.AFP_TEST === true) window.AFPExplorerTest = { marketCap, findBySymbol, tokenCard };
})();
