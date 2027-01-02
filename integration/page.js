// Drives the pools page (index.html) in a headless DOM against the local chain left running by run.js (KEEP_NODE=1).
// Kondor is replaced by a stand-in that signs with the test account's key, so every button press
// builds, signs and sends a real transaction exactly as the page does in a browser.
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole, requestInterceptor } = require('jsdom');
const { Provider, Signer, Contract } = require('koilib');
const { LocalKoinos } = require('@roamin/local-koinos');

const ROOT = path.join(__dirname, '..');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'deploy.json'), 'utf8'));
const TOKEN_ABI = require('./fixtures/kcs4-token-abi.json');
const POOL_ABI = require('../contracts/pool/build/pool-abi.json');
const provider = new Provider([D.rpc]);
const results = []; let failures = 0;
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  page: ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 60000, what = 'condition') { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) {} await sleep(300); } throw new Error('timed out waiting for ' + what); }
const balance = async (id, who) => BigInt((await new Contract({ id, abi: TOKEN_ABI, provider }).functions.balance_of({ owner: who })).result?.value || 0);

function fakeKondor(wif) {
  const signer = Signer.fromWif(wif); signer.provider = provider;
  return `window.kondor = {
    getAccounts: async () => [{ address: ${JSON.stringify(signer.address)}, name: 'test' }],
    // AB-073: the page signs with the wallet (no broadcast), checks the signed transaction, then sends it itself
    getSigner: () => ({ sendTransaction: (tx, opts) => window.__send(tx, opts), signTransaction: (tx) => window.__sign(tx) }),
  };`;
}

// A page read that was still waiting when the test closed its window (a balance refresh, for example) resumes with no
// document and throws outside the page. A real browser stops a closed tab's scripts, so only that case is ignored:
// it must come from the site's own js/ files, after at least one page was closed, and be a read of a missing document
// (document.getElementById on undefined: an open window always has a document, so a live page can't hit this).
// Anything else still stops the test with exit code 1.
const closedPages = new Set();
let pinChecks = 0; // AB-116 pin checks the page ran (js/code-pin.js check(), before every page send)
process.on('uncaughtException', (e) => {
  const fromPage = /file:\/\/[^\s)]*\/js\/[\w.-]+\.js/.test(String(e && e.stack));
  if (closedPages.size && fromPage && /^Cannot read properties of undefined \(reading 'getElementById'\)$/.test(String(e && e.message))) {
    console.log('  [closed page] ignored a late read after its window closed:', String(e.message).slice(0, 160));
    return;
  }
  console.error(e); process.exit(1);
});

async function openPage(wif) {
  const signer = Signer.fromWif(wif); signer.provider = provider;
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.cause?.stack || e.detail?.stack || e.message)));
  vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
  vc.on('warn', (...a) => console.log('  [page warn]', a.map(String).join(' ').slice(0, 300)));
  vc.on('log', (...a) => console.log('  [page log]', a.map(String).join(' ').slice(0, 300)));
  // jsdom 31 has no ResourceLoader, and its request interceptors see only http(s) loads, not file:// ones. So the page's
  // own files load from disk; the wallet script tag becomes the stand-in and the charts tag an empty script (charts
  // need a canvas, jsdom has none), both in the HTML before parsing; every network subresource (script, style, image) loads empty.
  const loader = requestInterceptor(() => new Response('', { headers: { 'Content-Type': 'application/javascript' } }));
  const swapTag = (h, re, body) => { const n = (h.match(re) || []).length; if (n !== 1) throw new Error(`index.html: expected one ${re} script tag, found ${n}`); return h.replace(re, () => `<script>${body}</script>`); };
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  html = swapTag(html, /<script src="vendor\/kondor-js-[^"]+"><\/script>/g, fakeKondor(wif));
  html = swapTag(html, /<script src="vendor\/lightweight-charts-[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, {
    url: 'file://' + path.join(ROOT, 'index.html'), runScripts: 'dangerously', resources: { interceptors: [loader] }, virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w) {
      w.TextDecoder = require('util').TextDecoder; w.TextEncoder = require('util').TextEncoder; w.crypto = require('crypto').webcrypto;
      // keep the test on the local chain: no KoinDX market data or token list from mainnet
      w.fetch = (u, ...a) => (/koindx\.com/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ result: [], tokens: [] }))) : fetch(u, ...a));
      w.POOLS_CONFIG_OVERRIDE = {
        rpc: D.rpc, rpcBackups: [], routeAvoid: [D.koin], contract: D.pool, koinUsdPool: '',
        tokens: [
          { sym: 'KOIN', id: D.koin, dec: 8 }, { sym: 'vETH', id: D.tokens.tETH, dec: 8 },
          { sym: 'vUSDT', id: D.tokens.tUSDT, dec: 8, usd: 1 }, { sym: 'vUSDC', id: D.tokens.tUSDC, dec: 8, usd: 1 },
        ],
      };
      // the stand-in for Kondor's signer: sign with the test key and broadcast
      w.__sends = 0; // how often the page asked the wallet to sign or send
      w.__sign = async (tx) => { w.__sends++; return JSON.parse(JSON.stringify(await signer.signTransaction(JSON.parse(JSON.stringify(tx))))); };
      w.__send = async (tx) => {
        w.__sends++;
        const signed = await signer.signTransaction(JSON.parse(JSON.stringify(tx)));
        const { receipt } = await provider.sendTransaction(signed, true);
        return { transaction: signed, receipt };
      };
      // the page waits for blocks with koilib's "byBlock", which the local chain supports
    },
  });
  const w = dom.window;
  // jsdom 31 returns while blocking scripts still load: wait for the whole document before using its elements
  if (w.document.readyState === 'loading') await new Promise(r => w.document.addEventListener('DOMContentLoaded', r, { once: true }));
  const toastLog = [];
  new w.MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.textContent) { toastLog.push(n.textContent); console.log('  [toast]', n.textContent.slice(0, 200)); } })))
    .observe(w.document.getElementById('toasts'), { childList: true });
  await waitFor(() => w.KP && w.document.getElementById('pBody').textContent.includes('/'), 60000, 'pools to load');
  // AB-116: every page send first checks the pool's code fingerprint against js/code-pin.js. The local chain (v1.0.2)
  // cannot show code fingerprints, so the page would fail closed here. Stand in for the node with the fingerprint of the
  // pool build run.js uploaded (contracts/pool/build/release/pool.wasm), and only for that address: the pin check itself
  // runs unchanged, so a pool build missing from the pins still fails this test.
  const proto = w.Provider.prototype, readMeta = proto.invokeGetContractMetadata;
  const POOL_SHA = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'contracts', 'pool', 'build', 'release', 'pool.wasm'))).digest('hex');
  const TOKEN_SHA = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'fixtures', 'kcs4-token.wasm'))).digest('hex');
  proto.invokeGetContractMetadata = async function (id) {
    // the same stand-in for the three test tokens (run.js uploaded fixtures/kcs4-token.wasm), once the test asks for it:
    // "Create a pool" reads a token's code to learn its tax, and must refuse while the node can't show it
    const isToken = Object.values(D.tokens).includes(id);
    if (isToken && !w.__showTokenCode) throw new Error('the node could not show this token\'s code (stand-in)');
    let r = null; try { r = await readMeta.call(this, id); } catch (e) { if (isToken && /attempted to call unknown rpc/.test(String(e && e.message))) return { value: { hash: '0x1220' + TOKEN_SHA } }; if (id !== D.pool) throw e; console.log('  [code pin] the local node could not read the pool metadata:', String(e && e.message).slice(0, 120)); }
    if (id === D.pool && !(r && r.value && r.value.hash)) return { value: Object.assign({}, r && r.value, { hash: '0x1220' + POOL_SHA, authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true }) }; // flags as the live pool has them
    return r;
  };
  // the reviewed addresses (AB-201) are mainnet's: here the local pool's address stands in for the reviewed pool address
  const pinCheck = w.AFPCodePin.check, local = { ...w.AFPCodePin.ADDRESSES, contract: [D.pool] };
  w.AFPCodePin.check = function (p, ops, cfg, pins) { pinChecks++; return pinCheck.call(this, p, ops, cfg, pins, local); };
  // approve every review dialog automatically
  const timer = setInterval(() => {
    const m = w.document.getElementById('modal'); if (m && !m.hidden) m.querySelector('.mOk').click();
    // and the Terms of Use dialog (asked on every connect)
    const tg = w.document.getElementById('tg-agree');
    if (tg && !tg.checked) { tg.checked = true; tg.dispatchEvent(new w.Event('change')); w.document.querySelector('.tg-ok').click(); }
  }, 200);
  return { w, toastLog, $: id => w.document.getElementById(id), signer, errors, close: () => { clearInterval(timer); closedPages.add(w); w.close(); } };
}
const set = (el, v) => { el.value = v; el.dispatchEvent(new el.ownerDocument.defaultView.Event('input')); el.dispatchEvent(new el.ownerDocument.defaultView.Event('change')); };
// file:// pages have no localStorage in jsdom, so watch the page's own toasts instead
const confirmed = (pg, re) => pg.toastLog.some(x => re.test(x) && /confirmed/.test(x));

async function main() {
  const lk = new LocalKoinos();
  await lk.startBlockProduction(); // run.js exited; produce blocks for the page's transactions
  // ---- trader: connect, swap, add + remove liquidity ----
  const t = current = await openPage(D.trader);
  t.w.console.error = (...a) => console.log('  [page error]', a.map(x => x && x.stack ? x.stack : String(x)).join(' ').slice(0, 600));
  t.$('wConnect').click();
  await waitFor(() => !t.$('wInfo').hidden, 30000, 'wallet connect');
  check('wallet connects', true);
  check('pools table shows the 5 pools', (t.$('pBody').textContent.match(/%/g) || []).length >= 5, t.$('pBody').textContent.slice(0, 120));

  // (vUSDT -> vETH: the local chain's KOIN build has no approve, mainnet KOIN does)
  // the token picker: choose "You pay", then "You receive"
  // the picker lists what is loaded when it opens: wait until the swap box has its tokens (it then preselects vUSDT)
  const t0 = Date.now(); await waitFor(() => /vUSDT/.test(t.$('sToBtn').textContent), 60000, 'the swap box to load its tokens');
  console.log('  swap box ready after', Date.now() - t0, 'ms');
  const pickTok = async (btn, id) => {
    t.$(btn).click();
    const row = await waitFor(() => t.w.document.querySelector(`#tpList .tpRow[data-id="${id}"]`), 15000, 'token row ' + id);
    row.click();
  };
  await pickTok('sFromBtn', D.tokens.tUSDT); await pickTok('sToBtn', D.tokens.tETH); set(t.$('sIn'), '2');
  await waitFor(() => !t.$('sGo').disabled && /A Few Pools/.test(t.$('sInfo').textContent), 20000, 'swap button');
  check('aggregator fee waived (pool fees still apply) when the route uses A Few Pools', /Waived: route uses A Few Pools \(pool fees above still apply\)/.test(t.$('sInfo').textContent), t.$('sInfo').textContent.slice(0, 200));
  const ethBefore = await balance(D.tokens.tETH, t.signer.address);
  console.log('  swap button:', t.$('sGo').textContent, 'from/to', t.$('sFromBtn').textContent, t.$('sToBtn').textContent);
  t.$('sGo').click();
  await waitFor(() => confirmed(t, /^Swap/), 90000, 'swap confirmation');
  const gotEth = (await balance(D.tokens.tETH, t.signer.address)) - ethBefore;
  check('swap from the page delivers tokens', gotEth > 0n, { tETH: Number(gotEth) / 1e8 });

  // pools list as token_a/token_b in byte order, which depends on the random test token addresses
  const ethUsdt = [...t.$('lPool').options].map(o => o.value).find(v => v.includes('vETH') && v.includes('vUSDT'));
  set(t.$('lPool'), ethUsdt);
  await sleep(300);
  const p = t.w.KP.pools.find(x => x.A + '/' + x.B === t.$('lPool').value);
  set(t.$('lA'), p.A === 'vETH' ? '0.001' : '30');
  await waitFor(() => !t.$('lGo').disabled, 10000, 'add button');
  t.$('lGo').click();
  await waitFor(() => confirmed(t, /^Add liquidity/), 90000, 'add confirmation');
  await waitFor(() => t.w.KP.pools.find(x => x.A + '/' + x.B === t.$('lPool').value)?.mine > 0n, 30000, 'shares to show');
  check('add liquidity from the page mints shares', true);
  // AB-146(3): the deposit ends with approve(pool, 0) for both tokens: nothing stays approved to the pool
  const allowed = async (id) => BigInt((await new Contract({ id, abi: TOKEN_ABI, provider }).functions.allowance({ owner: t.signer.address, spender: D.pool })).result?.value || 0);
  const leftA = await allowed(D.tokens.tETH), leftB = await allowed(D.tokens.tUSDT);
  check('AB-146(3): no allowance to the pool left after a page deposit', leftA === 0n && leftB === 0n, { vETH: String(leftA), vUSDT: String(leftB) });

  t.w.document.querySelector('.tabs button[data-t="remove"]').click();
  set(t.$('rPct'), '100');
  await waitFor(() => !t.$('rGo').disabled, 10000, 'remove button');
  t.$('rGo').click();
  await waitFor(() => confirmed(t, /^Remove/), 90000, 'remove confirmation');
  await waitFor(() => t.w.KP.pools.find(x => x.A + '/' + x.B === t.$('lPool').value)?.mine === 0n, 30000, 'shares to clear');
  check('remove liquidity from the page returns all shares', true);
  // AB-031: emergency exit (hold vUSDT), then claim the recorded vUSDT, both from the page
  t.w.document.querySelector('.tabs button[data-t="add"]').click();
  set(t.$('lA'), p.A === 'vETH' ? '0.001' : '30');
  await waitFor(() => !t.$('lGo').disabled, 10000, 'add button (again)');
  t.$('lGo').click();
  await waitFor(() => t.w.KP.pools.find(x => x.A + '/' + x.B === t.$('lPool').value)?.mine > 0n, 90000, 'shares to show (again)');
  t.w.document.querySelector('.tabs button[data-t="remove"]').click();
  set(t.$('rPct'), '100');
  set(t.$('rHold'), 'vUSDT');
  const usdt0 = await balance(D.tokens.tUSDT, t.signer.address), eth0 = await balance(D.tokens.tETH, t.signer.address);
  await waitFor(() => !t.$('rExit').disabled, 10000, 'exit button');
  t.$('rExit').click();
  await waitFor(() => confirmed(t, /^Emergency exit/), 90000, 'exit confirmation');
  await waitFor(() => t.w.KP.pools.find(x => x.A + '/' + x.B === t.$('lPool').value)?.mine === 0n, 30000, 'shares to clear after exit');
  check('emergency exit from the page pays vETH now and does not move vUSDT', (await balance(D.tokens.tETH, t.signer.address)) > eth0 && (await balance(D.tokens.tUSDT, t.signer.address)) === usdt0);
  const balBtn = await waitFor(() => t.w.document.querySelector('#rClaimBody [data-claimbal="vUSDT"]'), 40000, 'recorded vUSDT row');
  check('the page lists the recorded vUSDT', !t.$('rClaimBox').hidden && /vUSDT/.test(t.$('rClaimBody').textContent), t.$('rClaimBody').textContent);
  balBtn.click();
  await waitFor(() => confirmed(t, /^Claim recorded vUSDT/), 90000, 'claim confirmation');
  check('claim from the page pays the recorded vUSDT to the wallet', (await balance(D.tokens.tUSDT, t.signer.address)) > usdt0);
  await waitFor(() => t.$('rClaimBox').hidden, 40000, 'recorded list to clear');
  check('owner panel hidden for a trader', t.$('ownerBox').hidden);
  check('the page checked the pool code pin before its sends (AB-116)', pinChecks > 0, { checks: pinChecks });
  check('no page errors (trader)', !t.errors.length, t.errors.slice(0, 3));
  await waitFor(() => !t.w.document.body.classList.contains('txbusy'), 120000, 'the trader page to finish'); await sleep(3000); // let refreshes end
  t.close();

  // ---- owner: claim fees, create a pool ----
  const o = current = await openPage(D.owner);
  o.$('wConnect').click();
  await waitFor(() => !o.$('ownerBox').hidden, 30000, 'owner panel');
  check('owner panel shows for the owner', true);
  const claimBtn = await waitFor(() => o.w.document.querySelector('[data-claim]'), 30000, 'a claim button');
  const key = claimBtn.dataset.claim;
  const [a] = key.split('/');
  const koinBefore = await balance(D.koin, o.signer.address);
  // the page redraws this table on every refresh: click the button that is there now, a replaced one does nothing
  o.w.document.querySelector(`#feeBody [data-claim="${key}"]`).click();
  await waitFor(() => confirmed(o, /^Claim/), 90000, 'claim confirmation');
  const claimed = (await balance(D.koin, o.signer.address)) - koinBefore;
  check('owner claims fees from the page', a !== 'KOIN' || claimed > 0n, { pool: key, koin: Number(claimed) / 1e8 });

  const idle = () => waitFor(() => !o.w.document.body.classList.contains('txbusy'), 120000, 'the page to finish its transaction');
  await idle(); // the claim's after-send refresh (more chain reads since AB-116/117) must end before the next send
  set(o.$('cA'), 'vUSDT'); set(o.$('cB'), 'vUSDC'); set(o.$('cFee'), '30');
  set(o.$('cAmtA'), '100'); set(o.$('cAmtB'), '120'); // AB-006: the pool is created and filled in one transaction
  // a token whose code can't be read: refused, nothing signed or sent, and no pool is made
  const sends = o.w.__sends;
  o.$('cGo').click();
  const refusal = await waitFor(() => o.toastLog.find(x => /Could not read vUSDT's settings from the chain, so its tax is not known/.test(x)), 30000, 'the unread tax to stop the create');
  await idle();
  const none = (await new Contract({ id: D.pool, abi: POOL_ABI, provider }).functions.get_pool({ token_a: D.tokens.tUSDT, token_b: D.tokens.tUSDC })).result;
  check('a token whose tax can\'t be read stops "Create a pool": nothing is signed or sent', !!refusal && sends > 0 && o.w.__sends === sends && !(none && none.exists), { before: sends, after: o.w.__sends, pool: none });
  o.w.__showTokenCode = true;
  o.$('cGo').click();
  await waitFor(() => o.w.KP.pools.some(x => (x.A + x.B).includes('vUSDT') && (x.A + x.B).includes('vUSDC')), 90000, 'new pool');
  const np = o.w.KP.pools.find(x => (x.A + x.B).includes('vUSDT') && (x.A + x.B).includes('vUSDC'));
  check('owner creates a pool with its first deposit in one transaction (vUSDT/vUSDC 0.3%)', np && BigInt(np.total || 0) > 0n, np && { total: String(np.total) });
  const lpAddr = Signer.fromWif(D.lp).address;
  set(o.$('fsAddr'), lpAddr);
  await idle(); o.$('fsGo').click();
  // AB-211: from pool v5 the setting waits 24 hours; the page shows it and can cancel it
  await waitFor(() => confirmed(o, /^Name auto-claim/), 90000, 'fee settings confirmation');
  const waitFs = async () => (await new Contract({ id: D.pool, abi: POOL_ABI, provider }).functions.get_pending_fee_settings()).result || {};
  const fsr = await waitFs();
  check('owner names the bot as fee collector from the page (it waits 24 hours)', fsr.collector === lpAddr && fsr.fee_to === lpAddr && Number(fsr.allowed_from) > Date.now(), fsr);
  await waitFor(() => /^Waiting: collector/.test(o.$('fsWaitNow').textContent) && !o.$('fsCancel').disabled, 60000, 'the waiting fee setting on the page');
  await idle(); o.$('fsCancel').click();
  await waitFor(() => confirmed(o, /^Cancel the waiting fee/), 90000, 'cancel confirmation');
  check('owner cancels the waiting setting from the page', !Number((await waitFs()).allowed_from || 0)); await idle();
  // v2 owner panel: pool fees within the caps, pause, announce / cancel an upgrade
  const PC = new Contract({ id: D.pool, abi: POOL_ABI, provider });
  const T = sym => ({ KOIN: D.koin, vETH: D.tokens.tETH, vUSDT: D.tokens.tUSDT, vUSDC: D.tokens.tUSDC })[sym];
  await waitFor(() => !o.$('v2Box').hidden, 30000, 'v2 owner controls');
  check('v2 owner controls show on a v2 contract', true);
  const fp = o.w.KP.pools.find(x => x.A + '/' + x.B === [...o.$('pfPool').options][0].value);
  set(o.$('pfPool'), fp.A + '/' + fp.B); set(o.$('pfFee'), '2.5'); set(o.$('pfOwner'), '15');
  o.$('pfGo').click();
  await waitFor(() => confirmed(o, /^Set fees/), 90000, 'set fees confirmation'); await idle();
  let gp = (await PC.functions.get_pool({ token_a: T(fp.A), token_b: T(fp.B) })).result;
  check('owner changes a pool fee and owner cut from the page (2.5% / 15%)', +gp.fee_bps === 250 && +gp.owner_share_bps === 1500, { fee: gp.fee_bps, os: gp.owner_share_bps });
  const toasts0 = o.toastLog.length;
  set(o.$('pfFee'), '3.5'); o.$('pfGo').click();
  await waitFor(() => o.toastLog.length > toasts0, 15000, 'cap refusal');
  check('the page refuses a fee above 3% before anything is signed', /between 0.01% and 3%/.test(o.toastLog.slice(toasts0).join(' ')));
  o.errors.splice(0, o.errors.length, ...o.errors.filter(e => !/between 0.01% and 3%/.test(e))); // that refusal is expected
  set(o.$('pfFee'), '1'); set(o.$('pfOwner'), '10'); o.$('pfGo').click();
  await waitFor(async () => +((await PC.functions.get_pool({ token_a: T(fp.A), token_b: T(fp.B) })).result.fee_bps) === 100, 90000, 'fees back');
  check('fees set back to 1% / 10%', true);
  await idle(); o.$('pzGo').click();
  await waitFor(async () => !!((await PC.functions.get_paused()).result || {}).value, 90000, 'pause');
  check('owner pauses from the page', true);
  await idle(); await waitFor(() => /Resume/.test(o.$('pzGo').textContent), 60000, 'resume button');
  o.$('pzGo').click();
  await waitFor(async () => !((await PC.functions.get_paused()).result || {}).value, 90000, 'resume');
  check('owner resumes from the page', true);
  await idle(); o.$('upAnnounce').click();
  await waitFor(async () => Number(((await PC.functions.get_upgrade()).result || {}).announced_at || 0) > 0, 90000, 'announce');
  check('owner announces an upgrade from the page', true);
  await idle(); await waitFor(() => /Upgrade announced/.test(o.$('upNow').textContent) && !o.$('upCancel').disabled, 60000, 'announced status');
  o.$('upCancel').click();
  await waitFor(async () => !Number(((await PC.functions.get_upgrade()).result || {}).announced_at || 0), 90000, 'cancel');
  check('owner cancels it from the page', true);
  check('the page has no button to switch the 48-hour delay on (one way, done later on purpose)', !o.w.document.body.innerHTML.includes('enable_upgrade_delay') && !((await PC.functions.get_upgrade_delay()).result || {}).value);
  // (the one refusal this test asked for above is reported as an error too; anything else, or a second one, still fails)
  const asked = o.errors.findIndex(x => /^Error: Could not read vUSDT's settings from the chain, so its tax is not known\. Try again in a moment\.$/.test(x.split('\n')[0]));
  const others = o.errors.filter((x, i) => i !== asked);
  check('no page errors (owner)', !others.length, others.slice(0, 3));
  o.close();
}

let current = null;
main().catch(e => {
  const toasts = current ? [...current.w.document.querySelectorAll('.toast')].map(x => x.textContent) : [];
  check('page flow finished', false, { error: String(e.message || e), toasts, errors: current ? current.errors.slice(0, 3) : [] });
}).finally(() => {
  fs.writeFileSync(path.join(__dirname, 'page-report.json'), JSON.stringify({ passed: results.length - failures, failed: failures, results }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### Pools page test: ${results.length - failures} passed, ${failures} failed\n\n` + results.map(r => `- ${r.ok ? '✅' : '❌'} ${r.name}`).join('\n') + '\n');
  console.log(`\npage: ${results.length - failures} passed, ${failures} failed`);
  if (!process.env.KEEP_NODE) { try { new LocalKoinos().stopNode(); } catch (e) {} }
  process.exit(failures ? 1 : 0);
});
