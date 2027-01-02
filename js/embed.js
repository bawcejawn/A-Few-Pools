// Swap box for other sites (embed.html). A partner site shows it in an iframe; it never connects a wallet and never
// signs. It shows a rough "you get about" from the KOIN price median (js/koinprice.js) and a button that opens the
// real swap on A Few Pools in a new tab, filled in with ?from=&to=&amount=. The user connects and signs there.
// Why not swap inside the frame: most wallets don't work inside another site's frame, and the site refuses to sign
// when framed (js/terms-gate.js, AB-034 clickjacking). Safety: only official Koinos tokens can be chosen; a link
// with any other token falls back to the default pair (the swap page ignores unofficial tokens too).
// Runs in the browser (window.AFPEmbed) and in Node for tests (globalThis.AFPEmbed).
(function (g) {
  const SITE = 'https://afewpools.com/';
  const DEFAULT_FROM = 'KOIN', DEFAULT_TO = 'vUSDT';
  const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  const READ_MS = 8000;

  const list = () => (g.OFFICIAL_TOKENS && g.OFFICIAL_TOKENS.koinos) || [];
  // a token given by symbol (any case) or address; only official Koinos tokens count
  function findToken(x) {
    const s = String(x || '').trim().toLowerCase();
    if (!s || s.length > 64) return null;
    return list().find(t => t.sym.toLowerCase() === s || t.id.toLowerCase() === s) || null;
  }
  // a plain positive decimal number, at most 8 decimals; anything else = no amount
  function cleanAmount(x) {
    const s = String(x == null ? '' : x).trim();
    if (!/^\d{1,15}(\.\d{1,8})?$/.test(s) || !(+s > 0)) return '';
    return s.replace(/^0+(?=\d)/, '');
  }
  // settings from the iframe's address: ?from=KOIN&to=vUSDT&amount=10&theme=light
  // ?in= and ?out= mean the same as ?from= and ?to= (the Koinos Tools picture book's links use them)
  function parse(search) {
    let q; try { q = new URLSearchParams(search || ''); } catch (e) { q = new URLSearchParams(''); }
    let from = findToken(q.get('from') || q.get('in')) || findToken(DEFAULT_FROM);
    let to = findToken(q.get('to') || q.get('out')) || findToken(DEFAULT_TO);
    if (from && to && from.id === to.id) to = findToken(from.sym === DEFAULT_TO ? DEFAULT_FROM : DEFAULT_TO);
    return { from, to, amount: cleanAmount(q.get('amount')), theme: q.get('theme') === 'light' ? 'light' : 'dark' };
  }
  // the address of the real swap, always on afewpools.com, with token addresses (never symbols)
  function swapUrl(from, to, amount, site = SITE) {
    const u = new URL(site);
    if (from) u.searchParams.set('from', from.id);
    if (to) u.searchParams.set('to', to.id);
    const a = cleanAmount(amount);
    if (a) u.searchParams.set('amount', a);
    u.hash = 'trade';
    return u.href;
  }
  const MIN_POOL_USD = 100; // a KOIN/token pool holding less than this (both sides, in $) gives no estimate
  // US dollar value of one token, from a KoinPrice.read() result; null when unknown.
  // kp.rates (KoinPrice.koinRates()) prices tokens with only a KOIN pool (VHP, UP, RLE, KOINDX) through KOIN.
  function usdOf(tok, kp) {
    if (!tok) return null;
    if (tok.sym === 'vUSDT' || tok.sym === 'vUSDC') return 1;
    if (!kp) return null;
    if (tok.sym === 'KOIN') return kp.price > 0 ? kp.price : null;
    if (tok.sym === 'vETH') return kp.ethUsd > 0 ? kp.ethUsd : null;
    const r = kp.rates && kp.rates[tok.id];
    if (r && kp.price > 0 && !kp.thin && r.koin > 0 && 2 * r.koinSide * kp.price >= MIN_POOL_USD) return r.koin * kp.price;
    return null;
  }
  // per token, the rate of whichever pool holds more KOIN: KoinDX's or ours (Carl, 2027-01-02)
  function deeper(kdx, own) {
    const out = { ...kdx };
    for (const [id, r] of Object.entries(own || {})) if (!out[id] || r.koinSide >= out[id].koinSide) out[id] = r;
    return out;
  }
  // rough amount out: value in dollars, before price impact and fees. null when a price is missing or thin.
  function estimate(amount, from, to, kp) {
    const a = +cleanAmount(amount);
    if (!(a > 0) || !from || !to) return null;
    if (from.id === to.id) return a;
    const pf = usdOf(from, kp), pt = usdOf(to, kp);
    if (!(pf > 0) || !(pt > 0)) return null;
    if (kp && kp.thin && (from.sym === 'KOIN' || to.sym === 'KOIN')) return null;
    return a * pf / pt;
  }
  function fmt(x) {
    if (!(x > 0)) return '';
    const d = x >= 1000 ? 2 : x >= 1 ? 4 : 6;
    return x.toLocaleString('en-US', { maximumFractionDigits: d });
  }
  // the code a partner pastes: one iframe, with the settings in its address
  function embedCode(opts = {}, site = SITE) {
    const u = new URL('embed.html', site);
    const from = findToken(opts.from), to = findToken(opts.to), a = cleanAmount(opts.amount);
    if (from) u.searchParams.set('from', from.sym);
    if (to) u.searchParams.set('to', to.sym);
    if (a) u.searchParams.set('amount', a);
    if (opts.theme === 'light') u.searchParams.set('theme', 'light');
    const src = u.href.replace(/&/g, '&amp;');
    return `<iframe src="${src}" title="Swap on A Few Pools" width="360" height="420" style="border:0;max-width:100%" loading="lazy"></iframe>`;
  }

  // the link to post on social media: afewpools.com/swap.html with the pair (symbols) and amount, the same box as a page
  function shareUrl(opts = {}, site = SITE) {
    const u = new URL('swap.html', site);
    const from = findToken(opts.from), to = findToken(opts.to), a = cleanAmount(opts.amount);
    if (from) u.searchParams.set('from', from.sym);
    if (to && (!from || to.id !== from.id)) u.searchParams.set('to', to.sym);
    if (a) u.searchParams.set('amount', a);
    return u.href;
  }

  // Koinos JSON-RPC read with a timeout; tries the next node only when a node fails
  async function rpc(method, params, fetchFn = (...x) => fetch(...x)) {
    let last;
    for (const node of NODES) {
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ac ? setTimeout(() => ac.abort(), READ_MS) : null;
      try {
        const r = await fetchFn(node, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: ac ? ac.signal : undefined });
        if (!r.ok) throw new Error('node answered ' + r.status);
        const j = await r.json();
        if (j && j.error) throw Object.assign(new Error(j.error.message || 'read failed'), { chain: true });
        if (!j || !('result' in j)) throw new Error('not a JSON-RPC answer');
        return j.result;
      } catch (e) {
        if (e.chain) throw e; // the chain itself refused: another node will say the same
        last = e;
      } finally { if (t) clearTimeout(t); }
    }
    throw last || new Error('no node answered');
  }

  g.AFPEmbed = { SITE, NODES, findToken, cleanAmount, parse, swapUrl, usdOf, deeper, estimate, fmt, embedCode, shareUrl, rpc };

  // ---------- the box (browser only) ----------
  if (typeof document === 'undefined' || !document.getElementById('ebBox')) return;
  const $ = id => document.getElementById(id);
  const st = parse(location.search);
  document.documentElement.dataset.theme = st.theme;
  let KP = null;

  const opts = sel => {
    $(sel).innerHTML = '';
    for (const t of list()) { const o = document.createElement('option'); o.value = t.id; o.textContent = t.sym; $(sel).appendChild(o); }
  };
  opts('ebFrom'); opts('ebTo');
  $('ebFrom').value = st.from ? st.from.id : '';
  $('ebTo').value = st.to ? st.to.id : '';
  $('ebIn').value = st.amount;

  function render() {
    const from = findToken($('ebFrom').value), to = findToken($('ebTo').value), amt = $('ebIn').value;
    const same = from && to && from.id === to.id;
    const est = same ? null : estimate(amt, from, to, KP);
    $('ebOut').textContent = est != null ? '≈ ' + fmt(est) : '';
    $('ebOutSym').textContent = est != null && to ? to.sym : '';
    $('ebNote').textContent = same ? 'Pick two different tokens.'
      : !cleanAmount(amt) ? 'Type an amount to see an estimate.'
      : est != null ? 'Rough estimate. The exact amount and every fee are shown on A Few Pools before you sign.'
      : KP === null ? 'Loading prices…' : 'The exact amount is shown on A Few Pools before you sign.';
    const go = $('ebGo');
    go.href = swapUrl(from, to, amt);
    go.setAttribute('aria-disabled', same ? 'true' : 'false');
  }
  $('ebFrom').addEventListener('change', render);
  $('ebTo').addEventListener('change', render);
  $('ebIn').addEventListener('input', render);
  $('ebFlip').addEventListener('click', () => { const f = $('ebFrom').value; $('ebFrom').value = $('ebTo').value; $('ebTo').value = f; render(); });
  $('ebGo').addEventListener('click', e => { if ($('ebGo').getAttribute('aria-disabled') === 'true') e.preventDefault(); });
  render();

  async function prices() {
    try {
      const call = (m, p) => rpc(m, p);
      const [kp, rates, own] = await Promise.all([g.KoinPrice.read(call), g.KoinPrice.koinRates ? g.KoinPrice.koinRates(call).catch(() => ({})) : {},
        g.KoinPrice.ownRates ? g.KoinPrice.ownRates(call).catch(() => ({})) : {}]);
      KP = kp ? Object.assign(kp, { rates: deeper(rates, own) }) : false;
    } catch (e) { KP = false; }
    render();
  }
  prices();
  setInterval(prices, 60000);
})(typeof window !== 'undefined' ? window : globalThis);
