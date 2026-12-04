// One menu and footer for every page. Add <script src="js/site-nav.js"></script> right after <body>.
(() => {
  // The top bar keeps the pages that move money; everything else sits in one "More" menu (the same list and order as
  // the phone app's More sheet in js/app.js). Carl asked for a less crowded bar on 2026-12-04.
  const LINKS = [
    ['index.html', 'Pools'],
    ['rebalance.html', 'Rebalance'],
    ['dust.html', 'Sweep dust'],
    ['route.html', 'Best route'],
    ['vhp.html', 'VHP chart'],
  ];
  const MORE = [
    ['market.html', 'This week', 'New contracts, Koinos Fund votes, KoinDX trading'],
    ['bot.html', 'Bot', 'Live status: is it watching, and why it is not trading'],
    ['holders.html', 'Holders', 'Who holds each token'],
    ['tokens.html', 'Tokens', 'Official tokens: check an address before you trade'],
    ['explorer.html', 'Explorer', 'Look up any address: balances and history'],
    ['learn.html', 'Learn', 'KOIN, VHP, mana and pools, explained simply'],
    ['terms.html', 'Terms', 'Terms of use and risks'],
  ];
  // the home page's views count as their own pages (see js/views.js)
  const VIEW_PAGE = { rebalance: 'rebalance.html', dust: 'dust.html', owner: 'owner.html' };
  const here = VIEW_PAGE[window.AFP_VIEW] || (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const css = `
.siteNav{position:relative;z-index:30;display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;padding:10px max(3vw,14px);background:rgba(15,17,21,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line,#262a33)}
.siteNav .brand{font-weight:700;font-size:15px;color:var(--ink,#e8eaee);text-decoration:none;letter-spacing:.2px;margin-right:6px;white-space:nowrap}
.siteNav .brand{display:inline-flex;align-items:center;gap:9px}
.siteNav .brand img{width:26px;height:26px;border-radius:7px;display:block}
.siteNav .navMore .menu.r{left:auto;right:0}
.siteNav .links{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none;min-width:0}
.siteNav .links::-webkit-scrollbar{display:none}
.siteNav .links a{color:var(--mute,#8a909c);text-decoration:none;font-size:15px;padding:6px 10px;border-radius:7px;white-space:nowrap}
.siteNav .links a:hover{color:var(--ink,#e8eaee);background:#1b1f27}
.siteNav .links a[aria-current=page]{color:var(--ink,#e8eaee);background:#232733}
.siteNav .navMore{position:relative;flex:none}
.siteNav .navMore>button{font:inherit;font-size:16px;color:var(--mute,#8a909c);background:none;border:0;padding:6px 10px;border-radius:7px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
.siteNav .navMore>button:hover,.siteNav .navMore>button[aria-expanded=true]{color:var(--ink,#e8eaee);background:#1b1f27}
.siteNav .navMore>button.cur{color:var(--ink,#e8eaee);background:#232733}
.siteNav .navMore>button svg{transition:transform .15s}
.siteNav .navMore>button[aria-expanded=true] svg{transform:rotate(180deg)}
.siteNav .navMore .menu{position:absolute;left:0;top:calc(100% + 6px);width:370px;max-width:calc(100vw - 20px);display:flex;flex-direction:column;gap:2px;padding:6px;background:#151820;border:1px solid #2c323e;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45);z-index:31}
.siteNav .navMore .menu[hidden]{display:none}
.siteNav .navMore .menu a{display:block;padding:8px 12px;border-radius:7px;color:var(--ink,#e8eaee);text-decoration:none;font-size:16px;font-weight:600}
.siteNav .navMore .menu a small{display:block;font-weight:400;color:var(--mute,#8a909c);font-size:14px;margin-top:1px}
.siteNav .navMore .menu a:hover,.siteNav .navMore .menu a:focus-visible{background:#232733}
.siteNav .navMore .menu a[aria-current=page]{background:#231f3d}
.siteNav .navMore .menu a[data-owner]{display:none}
html[data-owner] .siteNav .navMore .menu a[data-owner]{display:block}
.siteFoot{margin:40px max(3vw,14px) 26px;padding-top:14px;border-top:1px solid var(--line,#262a33);display:flex;flex-wrap:wrap;gap:8px 18px;font-size:14px;color:var(--mute,#8a909c)}
.siteFoot a{color:var(--mute,#8a909c)}
.siteFoot a:hover{color:var(--ink,#e8eaee)}
.siteNav .navW{margin-left:auto;position:relative}
.siteNav .navW>button,.siteNav .navW>a{display:inline-flex;align-items:center;gap:7px;font:inherit;font-size:15px;font-weight:600;padding:7px 13px;border-radius:9px;border:1px solid #3a4150;background:#1b1f27;color:var(--ink,#e8eaee);cursor:pointer;text-decoration:none;white-space:nowrap}
.siteNav .navW>button:hover,.siteNav .navW>a:hover{border-color:#566079}
.siteNav .navW .d{width:8px;height:8px;border-radius:50%;background:#5c6270}
.siteNav .navW.on .d{background:#3ecf8e}
.siteNav .navW .menu{position:absolute;right:0;top:calc(100% + 6px);min-width:220px;display:flex;flex-direction:column;gap:4px;padding:6px;background:#151820;border:1px solid #2c323e;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45)}
.siteNav .navW .menu[hidden]{display:none}
.siteNav .navW .menu button{font:inherit;font-size:15px;text-align:left;padding:9px 11px;border-radius:7px;border:0;background:none;color:var(--ink,#e8eaee);cursor:pointer}
.siteNav .navW .menu button:hover{background:#232733}
.siteNav .navW .menu small{display:block;color:var(--mute,#8a909c);font-size:13.5px}
@media(max-width:920px){.siteNav{gap:6px 10px}.siteNav .brand .bt{display:none}.siteNav .links a,.siteNav .navMore>button{padding:6px 8px}}
@media(max-width:560px){.siteNav{gap:4px}.siteNav .brand{width:auto}.siteNav .links{order:3;width:100%}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const nav = document.createElement('nav');
  nav.className = 'siteNav'; nav.setAttribute('aria-label', 'Site');
  const cur = h => (h === here || (here === '' && h === 'index.html') ? ' aria-current="page"' : '');
  const inMore = MORE.some(([h]) => h === here) || here === 'owner.html';
  nav.innerHTML = `<a class="brand" href="./"><img src="img/logo-mark.svg" alt="" width="26" height="26"><span class="bt">A Few Pools</span></a><div class="links">${LINKS.map(([h, t]) =>
    `<a href="${h === 'index.html' ? './' : h}"${cur(h)}>${t}</a>`).join('')}</div>`
    + `<div class="navMore"><button type="button" aria-haspopup="true" aria-expanded="false"${inMore ? ' class="cur"' : ''}>More<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`
    + `<div class="menu" hidden>${MORE.map(([h, t, d]) => `<a href="${h}"${cur(h)}>${t}<small>${d}</small></a>`).join('')}`
    + `<a href="owner.html" data-owner${cur('owner.html')}>Owner<small>Your owner tools: fees, pools, Baskets requests</small></a></div></div>`;
  document.body.insertBefore(nav, document.body.firstChild);
  {
    const mb = nav.querySelector('.navMore>button'), mm = nav.querySelector('.navMore .menu');
    const show = v => {
      mm.hidden = !v; mb.setAttribute('aria-expanded', String(v));
      // open to the left when there is no room on the right (narrow windows)
      if (v) { mm.classList.remove('r'); const r = mm.getBoundingClientRect(); if (r.right > innerWidth - 8) mm.classList.add('r'); }
    };
    mb.onclick = () => show(mm.hidden); // no stopPropagation: the wallet menu closes when this opens
    document.addEventListener('click', e => { if (!mm.hidden && !e.target.closest('.navMore')) show(false); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !mm.hidden) { show(false); mb.focus(); } });
  }

  // Wallet button, top right, on every page. It shows the connected Koinos and Ethereum addresses. On the Pools page
  // it drives the page's own connect buttons; on the VHP page Kondor connects in place; elsewhere a choice opens the
  // Pools page and starts that wallet there (./?connect=...), so you only pick once.
  const w = document.createElement('div'); w.className = 'navW'; nav.appendChild(w);
  const homeHere = here === 'index.html' || here === '';
  const vhpHere = here === 'vhp.html';
  const sh = a => a.slice(0, 5) + '…' + a.slice(-4);
  w.innerHTML = '<button type="button" aria-haspopup="true" aria-expanded="false"><span class="d"></span><span class="t">Connect wallet</span></button>'
    + '<div class="menu" role="menu" hidden><div class="mConn" hidden></div>'
    + '<button type="button" data-k="wConnect" data-go="kondor" role="menuitem">Kondor<small>Browser extension</small></button>'
    + '<button type="button" data-k="wConnectKV" data-go="vault" role="menuitem">KOIN Vault<small>Phone wallet with passkey approval</small></button>'
    + '<button type="button" data-k="wConnectWC" data-go="wc" role="menuitem">WalletConnect<small>Koinos WalletConnect wallets, e.g. Portal</small></button>'
    + '<button type="button" data-k="mm" data-go="mm" role="menuitem">MetaMask<small>Ethereum swaps through Uniswap</small></button>'
    + '<button type="button" data-k="wDisconnect" role="menuitem" hidden>Disconnect Koinos wallet</button>'
    + '<button type="button" data-k="mmOff" role="menuitem" hidden>Disconnect MetaMask</button></div>';
  {
    const b = w.querySelector('button'), m = w.querySelector('.menu');
    const open = v => { m.hidden = !v; b.setAttribute('aria-expanded', String(v)); };
    b.onclick = e => { e.stopPropagation(); open(m.hidden); };
    m.onclick = e => {
      const k = e.target.closest('[data-k]'); if (!k) return; open(false);
      const key = k.dataset.k;
      if (homeHere) {
        if (key === 'mm') return window.dispatchEvent(new CustomEvent('afp:metamask'));
        if (key === 'mmOff') return window.dispatchEvent(new CustomEvent('afp:eth-disconnect'));
        const el = document.getElementById(key); if (el) el.click(); return;
      }
      if (vhpHere && key === 'wConnect' && window.KW) return window.KW.guarded(window.KW.connect)();
      if (vhpHere && key === 'wDisconnect' && window.KW && window.KW.disconnect) return window.KW.disconnect();
      if (key === 'wDisconnect') { try { localStorage.removeItem('kc-wallet'); } catch (err) {} KA = null; return paintW(); }
      if (k.dataset.go) location.href = './?connect=' + k.dataset.go;
    };
    document.addEventListener('click', () => open(false));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
    let KA = null, EA = null, NET = 'koinos';
    if (!homeHere) { try { KA = localStorage.getItem('kc-wallet'); } catch (e) {} } // last Koinos wallet used on this browser
    window.addEventListener('afp:eth', e => { EA = (e.detail && e.detail.address) || null; paintW(); });
    window.addEventListener('afp:wallet', e => { KA = (e.detail && e.detail.address) || null; paintW(); });
    window.addEventListener('afp:net-shown', e => { NET = e.detail; paintW(); });
    // Owner link (top menu here, phone More menu in js/app.js): shown only while the owner wallet is connected. Pages
    // without js/pools-config.js remember the owner address the home page last saw. It is only a link: the owner tools
    // themselves still check the connected wallet (js/pools.js), so a wrong stored value shows a link and nothing more.
    function paintOwner() {
      const cfg = (window.POOLS_CONFIG || {}).owner;
      if (cfg) { try { localStorage.setItem('afp.owner', cfg); } catch (e) {} }
      let o = cfg; if (!o) { try { o = localStorage.getItem('afp.owner'); } catch (e) {} }
      const on = !!(KA && o && KA === o);
      document.documentElement.toggleAttribute('data-owner', on);
    }
    window.addEventListener('DOMContentLoaded', () => paintOwner());
    function paintW() {
      const a = NET === 'ethereum' ? (EA || KA) : (KA || EA);
      paintOwner();
      w.classList.toggle('on', !!a);
      w.querySelector('.t').textContent = a ? (KA && EA ? sh(a) + ' +1' : sh(a)) : 'Connect wallet';
      b.title = [KA && 'Koinos ' + KA, EA && 'Ethereum ' + EA].filter(Boolean).join('\n');
      const conn = m.querySelector('.mConn');
      conn.hidden = !KA && !EA;
      conn.innerHTML = (KA ? `<div><span>Koinos</span><b>${sh(KA)}</b></div>` : '') + (EA ? `<div><span>Ethereum</span><b>${sh(EA)}</b></div>` : '');
      m.querySelector('[data-k=wConnect]').hidden = !!KA;
      const wc = homeHere && document.getElementById('wConnectWC');
      m.querySelector('[data-k=wConnectWC]').hidden = !!KA || !!(wc && wc.hidden);
      m.querySelector('[data-k=wConnectKV]').hidden = !!KA;
      m.querySelector('[data-k=wDisconnect]').hidden = !KA;
      m.querySelector('[data-k=mm]').hidden = !!EA;
      m.querySelector('[data-k=mmOff]').hidden = !EA || !homeHere;
    }
    paintW();
  }

  const foot = document.createElement('footer');
  foot.className = 'siteFoot';
  foot.innerHTML = `<span>© ${new Date().getFullYear()} A Few Pools</span><a href="terms.html">Terms of Use</a><a href="https://github.com/bawcejawn/A-Few-Pools/blob/main/LICENSE" target="_blank" rel="noopener">License</a>
    <span>An access point to public smart contracts on Koinos. Not financial advice.</span>`;
  const place = () => document.body.appendChild(foot);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place); else place();
})();
