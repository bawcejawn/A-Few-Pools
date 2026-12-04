// One menu and footer for every page. Add <script src="js/site-nav.js"></script> right after <body>.
(() => {
  const LINKS = [
    ['index.html', 'Pools'],
    ['rebalance.html', 'Rebalance'],
    ['route.html', 'Best route'],
    ['vhp.html', 'VHP chart'],
    ['holders.html', 'Holders'],
    ['tokens.html', 'Tokens'],
    ['explorer.html', 'Explorer'],
    ['bot.html', 'Bot'],
    ['market.html', 'This week'],
    ['learn.html', 'Learn'],
    ['terms.html', 'Terms'],
  ];
  // the home page's Rebalance view counts as rebalance.html (see js/views.js)
  const here = window.AFP_VIEW === 'rebalance' ? 'rebalance.html' : window.AFP_VIEW === 'owner' ? 'owner.html' : (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const css = `
.siteNav{position:relative;z-index:30;display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;padding:10px max(3vw,14px);background:rgba(15,17,21,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line,#262a33)}
.siteNav .brand{font-weight:700;font-size:15px;color:var(--ink,#e8eaee);text-decoration:none;letter-spacing:.2px;margin-right:6px;white-space:nowrap}
.siteNav .brand{display:inline-flex;align-items:center;gap:9px}
.siteNav .brand img{width:26px;height:26px;border-radius:7px;display:block}
.siteNav .links{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none}
.siteNav .links::-webkit-scrollbar{display:none}
.siteNav .links a{color:var(--mute,#8a909c);text-decoration:none;font-size:15px;padding:6px 10px;border-radius:7px;white-space:nowrap}
.siteNav .links a:hover{color:var(--ink,#e8eaee);background:#1b1f27}
.siteNav .links a[aria-current=page]{color:var(--ink,#e8eaee);background:#232733}
.siteNav .links a[data-owner]{display:none}
html[data-owner] .siteNav .links a[data-owner]{display:inline}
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
/* language picker (js/i18n.js); the phone app has it in the More sheet instead */
.siteNav .langPick{margin-left:auto;font:inherit;font-size:15px;padding:6px 8px;border-radius:9px;border:1px solid #3a4150;background:#1b1f27;color:var(--ink,#e8eaee);cursor:pointer}
.siteNav .langPick + .navW{margin-left:0}
html[lang=es] .siteNav{column-gap:10px}
html[lang=es] .siteNav .links a{padding:6px 6px}
@media(max-width:560px){.siteNav{gap:4px}.siteNav .brand{width:auto}.siteNav .links{order:3;width:100%}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const nav = document.createElement('nav');
  nav.className = 'siteNav'; nav.setAttribute('aria-label', 'Site');
  nav.innerHTML = `<a class="brand" href="./"><img src="img/logo-mark.svg" alt="" width="26" height="26">A Few Pools</a><div class="links">${LINKS.map(([h, t]) =>
    `<a href="${h === 'index.html' ? './' : h}"${h === here || (here === '' && h === 'index.html') ? ' aria-current="page"' : ''}>${t}</a>`).join('')}<a href="owner.html" data-owner${here === 'owner.html' ? ' aria-current="page"' : ''}>Owner</a></div>`;
  document.body.insertBefore(nav, document.body.firstChild);

  // Wallet button, top right, on every page. It shows the connected Koinos and Ethereum addresses. On the Pools page
  // it drives the page's own connect buttons; on the VHP page Kondor connects in place; elsewhere a choice opens the
  // Pools page and starts that wallet there (./?connect=...), so you only pick once.
  // Language picker: only when js/i18n.js is on the page. Language names stay in their own language.
  if (window.AFP_LANGS) {
    const lp = document.createElement('select');
    lp.className = 'langPick'; lp.setAttribute('translate', 'no'); lp.setAttribute('aria-label', 'Language / Idioma'); lp.title = 'Language / Idioma';
    lp.innerHTML = Object.entries(window.AFP_LANGS).map(([k, t]) => `<option value="${k}" title="${t}"${k === window.AFP_LANG ? ' selected' : ''}>${k.toUpperCase()}</option>`).join('');
    lp.onchange = () => window.AFP_setLang(lp.value);
    nav.appendChild(lp);
  }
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
