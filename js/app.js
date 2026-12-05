// A Few Pools as a phone app: bottom tab bar, "More" sheet, one screen at a time on the Pools page,
// tables as cards, and the "Install app" button. Loaded on every page right after site-nav.js.
// Nothing here signs, sends or reads a wallet; it only arranges the page.
(() => {
  const here = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  // the home page's Rebalance view (js/views.js) is its own page: the phone tab bar links leave it for the Pools view
  const onHome = (here === 'index.html' || here === '') && window.AFP_VIEW !== 'rebalance' && window.AFP_VIEW !== 'owner' && window.AFP_VIEW !== 'dust' && window.AFP_VIEW !== 'baskets' && window.AFP_VIEW !== 'roadmap' && window.AFP_VIEW !== 'koincity';
  const mq = q => (window.matchMedia ? window.matchMedia(q) : { matches: false });
  const phone = mq('(max-width: 760px)');
  const standalone = () => mq('(display-mode: standalone)').matches || navigator.standalone === true;
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  const $ = id => document.getElementById(id);

  // ---------- offline helper (installable app) ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {}));
  }

  // ---------- icons ----------
  const svg = p => `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
  const I = {
    trade: svg('<path d="M7 7h11l-3-3"/><path d="M17 17H6l3 3"/>'),
    liquidity: svg('<path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11z"/><path d="M12 11v6M9 14h6"/>'),
    pools: svg('<circle cx="9" cy="13" r="5"/><circle cx="16" cy="8" r="3.5"/>'),
    route: svg('<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6"/>'),
    more: svg('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>'),
    chart: svg('<path d="M4 19V5M4 19h16"/><path d="M7 15l4-4 3 3 5-6"/>'),
    people: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5.8M17.5 19a5 5 0 0 0-2-4"/>'),
    coin: svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v8M9.5 10.2c.5-1 1.4-1.4 2.5-1.4 1.5 0 2.5.8 2.5 1.8 0 2.4-5 1.2-5 3.6 0 1 1 1.8 2.5 1.8 1.1 0 2-.4 2.5-1.4"/>'),
    bot: svg('<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>'),
    doc: svg('<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/>'),
    search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
    rebalance: svg('<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>'),
    week: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>'),
    dust: svg('<path d="M14 4 9.5 12.5"/><path d="M6.5 12.5h6l1.5 7.5H5z"/><path d="M17 15h3M18 18.5h2.5M16.5 11.5h2"/>'),
    basket: svg('<path d="M4 10h16l-1.6 9.2a1.5 1.5 0 0 1-1.5 1.3H7.1a1.5 1.5 0 0 1-1.5-1.3z"/><path d="M8.5 10 11 4M15.5 10 13 4M9.5 14v3M14.5 14v3"/>'),
    book: svg('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>'),
    install: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19h14"/>'),
  };

  // ---------- styles that only this file needs (the rest is in css/app.css) ----------
  if (!document.querySelector('link[href^="css/app.css"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/app.css'; document.head.appendChild(l);
  }

  // ---------- bottom tab bar ----------
  const TABS = [
    ['trade', 'Trade', I.trade, './#trade'],
    ['liquidity', 'Liquidity', I.liquidity, './#liquidity'],
    ['pools', 'Pools', I.pools, './#pools'],
    ['route', 'Route', I.route, 'route.html'],
  ];
  const bar = document.createElement('nav');
  bar.className = 'appBar'; bar.setAttribute('aria-label', 'App');
  bar.innerHTML = TABS.map(([k, t, ic, href]) => `<a href="${href}" data-tab="${k}">${ic}<span>${t}</span></a>`).join('')
    + `<button type="button" data-tab="more" aria-haspopup="dialog" aria-expanded="false">${I.more}<span>More</span></button>`;

  // ---------- "More" sheet ----------
  // the same pages, in the same order, as the top menu (js/site-nav.js): money pages first, then its "More" menu
  const MORE = [
    ['rebalance.html', 'Rebalance', 'One token into a Basket of up to 10', I.rebalance],
    ['dust.html', 'Sweep dust', 'Sell small leftover balances into one token', I.dust],
    ['vhp.html', 'VHP chart', 'Buy VHP for less than burning', I.chart],
    ['baskets.html', 'Baskets', 'Ready-made mixes: find one, buy it in one go', I.basket],
    ['market.html', 'This week', 'New contracts, Koinos Fund votes, KoinDX trading', I.week],
    ['bot.html', 'Bot', 'Live status: is it watching, and why it is not trading', I.bot],
    ['holders.html', 'Holders', 'Who holds each token', I.people],
    ['tokens.html', 'Official tokens', 'Check an address before you trade', I.coin],
    ['explorer.html', 'Explorer', 'Look up any address: balances and history', I.search],
    ['./#lookup', 'Check an address', 'Any wallet\'s liquidity in our pools, no wallet needed', I.liquidity],
    ['learn.html', 'Learn', 'KOIN, VHP, mana and pools, explained simply', I.book],
    ['roadmap.html', 'Roadmap', 'What we have built and what is coming next', I.route],
    ['koincity.html', 'KoinCity stakes', 'Your KoinCity stakes and locks: unstake and claim', I.coin],
    ['swap-box.html', 'Swap box for your site', 'Put a KOIN swap box on your own website', I.trade],
    ['terms.html', 'Terms', 'Terms of use and risks', I.doc],
    // shown only while the owner wallet is connected (html[data-owner], set by js/site-nav.js)
    ['owner.html', 'Owner', 'Your owner tools: fees, pools, Baskets requests', I.doc, 1],
  ];
  const sheet = document.createElement('div');
  sheet.className = 'appSheet'; sheet.hidden = true;
  sheet.innerHTML = `<div class="appSheetBack" data-close></div>
    <div class="appSheetBox" role="dialog" aria-modal="true" aria-label="More">
      <div class="appGrab" aria-hidden="true"></div>
      <button type="button" class="appInstall" hidden>${I.install}<span><b>Install the app</b><small>One tap. No app store.</small></span></button>
      <div class="appMore">${MORE.map(([h, t, d, ic, own]) => `<a href="${h}"${own ? ' data-owner' : ''}${h === here || (h === 'rebalance.html' && window.AFP_VIEW === 'rebalance') || (h === 'dust.html' && window.AFP_VIEW === 'dust') || (h === 'baskets.html' && window.AFP_VIEW === 'baskets') || (h === 'roadmap.html' && window.AFP_VIEW === 'roadmap') || (h === 'owner.html' && window.AFP_VIEW === 'owner') || (h === 'koincity.html' && window.AFP_VIEW === 'koincity') ? ' aria-current="page"' : ''}>${ic}<span><b>${t}</b><small>${d}</small></span></a>`).join('')}</div>
      ${window.AFP_LANGS ? `<div class="appLang" translate="no" role="group" aria-label="Language / Idioma">${Object.entries(window.AFP_LANGS).map(([k, t]) => `<button type="button" data-lang="${k}"${k === window.AFP_LANG ? ' aria-pressed="true"' : ' aria-pressed="false"'}>${t}</button>`).join('')}</div>` : ''}
      <button type="button" class="appClose" data-close>Close</button>
    </div>`;

  const openSheet = v => {
    sheet.hidden = !v;
    bar.querySelector('[data-tab=more]').setAttribute('aria-expanded', String(v));
    document.documentElement.classList.toggle('appLock', v);
    if (v) (sheet.querySelector('.appInstall:not([hidden])') || sheet.querySelector('.appMore a:not([data-owner])')).focus();
  };
  bar.querySelector('[data-tab=more]').onclick = () => openSheet(sheet.hidden);
  sheet.addEventListener('click', e => { if (e.target.closest('[data-close], .appMore a')) openSheet(false); });
  sheet.addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (b && window.AFP_setLang && b.dataset.lang !== window.AFP_LANG) window.AFP_setLang(b.dataset.lang); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) openSheet(false); });

  // ---------- install ----------
  let deferred = null;
  const iosSafari = /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
  const installBtn = sheet.querySelector('.appInstall');
  const showInstall = () => {
    const can = !standalone() && (deferred || iosSafari);
    installBtn.hidden = !can;
    document.querySelectorAll('.appInstallLink').forEach(b => { b.hidden = !can; });
    const banner = $('appBanner');
    if (banner) banner.hidden = !can || store.get('afp.installDismissed') === '1';
  };
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; showInstall(); });
  addEventListener('appinstalled', () => { deferred = null; showInstall(); });
  async function install() {
    if (deferred) { deferred.prompt(); try { await deferred.userChoice; } catch (e) {} deferred = null; showInstall(); openSheet(false); return; }
    if (iosSafari) iosHelp();
  }
  function iosHelp() {
    openSheet(false);
    const d = document.createElement('div'); d.className = 'appSheet';
    d.innerHTML = `<div class="appSheetBack" data-close></div><div class="appSheetBox" role="dialog" aria-modal="true" aria-label="Install on iPhone">
      <div class="appGrab" aria-hidden="true"></div>
      <h2 class="appH">Install on iPhone</h2>
      <ol class="appSteps"><li>Tap the <b>Share</b> button <span class="appShare" aria-hidden="true">${svg('<path d="M12 15V3M8 7l4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/>')}</span> at the bottom of Safari.</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. A Few Pools now opens like an app.</li></ol>
      <button type="button" class="appClose" data-close>Got it</button></div>`;
    d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.remove(); });
    document.body.appendChild(d); d.querySelector('.appClose').focus();
  }
  installBtn.onclick = install;
  document.addEventListener('click', e => { if (e.target.closest('.appInstallLink')) { e.preventDefault(); install(); } });

  // ---------- Pools page: one screen at a time on a phone ----------
  const VIEWS = ['trade', 'liquidity', 'pools'];
  function viewFromHash() {
    const h = location.hash.replace('#', '');
    if (h === 'list' || h === 'stats' || h === 'charts' || h === 'acts') return 'pools';
    if (h === 'positions' || h === 'lookup' || h === 'earn') return 'liquidity'; // 'earn': links from the first app version
    return VIEWS.includes(h) ? h : 'trade';
  }
  function setView(v, scroll) {
    if (!onHome) return;
    document.body.dataset.view = v;
    bar.querySelectorAll('[data-tab]').forEach(a => {
      if (a.dataset.tab === 'more') return;
      if (a.dataset.tab === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (scroll === false) return;
    // sections inside a view (#positions, #lookup) are scrolled to, not the top of the view
    const sub = ['positions', 'lookup'].includes(location.hash.slice(1)) && $(location.hash.slice(1));
    if (sub) sub.scrollIntoView({ block: 'start' });
    else if (phone.matches) scrollTo(0, 0);
    else {
      const el = v === 'liquidity' ? document.querySelector('.liqCell') : v === 'pools' ? $('list') : document.querySelector('.swapCell');
      if (el && location.hash) el.scrollIntoView({ block: 'start' });
    }
  }
  if (onHome) {
    addEventListener('hashchange', () => setView(viewFromHash()));
    bar.addEventListener('click', e => {
      const a = e.target.closest('a[data-tab]'); if (!a || !VIEWS.includes(a.dataset.tab)) return;
      e.preventDefault();
      if (location.hash !== '#' + a.dataset.tab) location.hash = a.dataset.tab; else setView(a.dataset.tab);
    });
  } else {
    const cur = bar.querySelector(`[data-tab="${here === 'route.html' ? 'route' : 'more'}"]`);
    if (cur && cur.tagName === 'A') cur.setAttribute('aria-current', 'page');
  }

  // pool row buttons: "Trade" fills the swap with that pair, "Add" picks the pool in the liquidity form
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-pool-act]'); if (!b) return;
    const a = b.dataset.a, c = b.dataset.b;
    if (b.dataset.poolAct === 'trade') {
      if (window.AFPSwapSetPair) window.AFPSwapSetPair(a, c);
      location.hash = 'trade'; setView('trade');
      setTimeout(() => { const i = $('sIn'); if (i) i.focus({ preventScroll: true }); }, 60);
    } else {
      const sel = $('lPool');
      if (sel) { sel.value = a + '/' + c; sel.dispatchEvent(new Event('change')); }
      const add = document.querySelector('.liqCell .tabs [data-t=add]'); if (add) add.click();
      location.hash = 'liquidity'; setView('liquidity');
      setTimeout(() => { const i = $('lA'); if (i) i.focus({ preventScroll: true }); }, 60);
    }
  });

  // ---------- tables become cards on a phone ----------
  function label(table) {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.replace(/[▲▼]/g, '').trim());
    if (!heads.length) return;
    table.classList.add('appCards');
    table.querySelectorAll('tbody tr').forEach(tr => {
      let i = 0;
      for (const td of tr.children) {
        if (!td.hasAttribute('data-label') && heads[i]) td.setAttribute('data-label', heads[i]);
        i += td.colSpan || 1;
      }
    });
  }
  function watchTables() {
    document.querySelectorAll('main table, .sec table, .panel table').forEach(t => {
      if (t.closest('.noCards') || t.classList.contains('noCards')) return;
      label(t);
      const body = t.tBodies[0];
      if (body && !body._appWatch) { body._appWatch = true; new MutationObserver(() => label(t)).observe(body, { childList: true, subtree: true }); }
    });
  }

  // ---------- slippage: a one-line setting that opens on tap ----------
  function slipSummary() {
    const s = $('slip'), out = $('slipShow');
    if (!s || !out) return;
    const paint = () => { out.textContent = (s.value || '0.5') + '%'; };
    s.addEventListener('input', paint); s.addEventListener('change', paint); paint();
  }

  // ---------- start ----------
  function start() {
    document.body.appendChild(bar);
    document.body.appendChild(sheet);
    document.body.classList.add('hasAppBar');
    if (standalone()) document.documentElement.classList.add('appStandalone');
    if (onHome) setView(viewFromHash(), false);
    const banner = $('appBanner');
    if (banner) banner.addEventListener('click', e => {
      if (e.target.closest('[data-dismiss]')) { store.set('afp.installDismissed', '1'); banner.hidden = true; }
    });
    if (onHome) watchTables();
    slipSummary(); showInstall();
    // arrived from another page's wallet menu (./?connect=kondor|vault|wc|mm|add): press that one connect button, once
    // ("add" is the Accounts button: share another account from the wallet). Only these five fixed values do anything; the parameter is removed from the address bar straight away.
    if (onHome) {
      const q = new URLSearchParams(location.search), cw = q.get('connect');
      if (cw) {
        q.delete('connect'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
        const id = { kondor: 'wConnect', vault: 'wConnectKV', wc: 'wConnectWC', add: 'wSwitch' }[cw];
        setTimeout(() => { const el = id && $(id); if (el) el.click(); else if (cw === 'mm') window.dispatchEvent(new CustomEvent('afp:metamask')); }, 800);
      }
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
