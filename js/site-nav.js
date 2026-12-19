// One menu and footer for every page. Add <script src="js/site-nav.js"></script> right after <body>.
(() => {
  // The top bar keeps the pages that move money; everything else sits in one "More" menu (the same list and order as
  // the phone app's More sheet in js/app.js). Carl asked for a less crowded bar on 2026-12-04.
  const LINKS = [
    ['index.html', 'Pools'],
    ['rebalance.html', 'Rebalance'],
    ['baskets.html', 'Baskets'],
    ['dust.html', 'Sweep dust'],
    ['vhp.html', 'VHP chart'],
  ];
  // Carl (2026-12-09): Baskets moved up next to Rebalance, Best route moved down into More
  const MORE = [
    ['route.html', 'Best route', 'The cheapest way to buy KOIN: every swap and bridge compared'],
    ['bot.html', 'Bot', 'Live status: is it watching, and why it is not trading'],
    ['tokens.html', 'Tokens', 'Find a token: price, pools and the real address'],
    ['learn.html', 'Learn', 'KOIN, VHP, mana and pools, explained simply'],
    ['roadmap.html', 'Roadmap', 'What we have built and what is coming next'],
    ['launch.html', 'Launch a pair', 'Open a pool for your token (checked tokens only)'],
    ['escrow.html', 'Escrow swap', 'Trade Koinos tokens with anyone, safely, in one step'],
    ['cross-chain.html', 'Cross-chain swap', 'Swap KOIN for coins on other chains, with no bridge'],
    ['swap-box.html', 'Swap box for your site', 'Put a KOIN swap box on your own website'],
    // Holders came back here (Carl 2026-12-09: "it was excellent"): verified tokens first, then any token by address
    ['holders.html', 'Holders', 'Who holds each token'],
    // KoinCity stakes, Explorer and This week moved there (Carl 2026-12-07); js/to-manaworks.js holds its address
    ['https://koinos-tools.pages.dev/', 'More Koinos tools', 'Wallet history, KoinCity stakes, this week on Koinos'],
    ['terms.html', 'Terms', 'Terms of use and risks'],
    ['privacy.html', 'Privacy', 'What this site keeps and what it never collects'],
    ['licenses.html', 'Third-party licenses', 'The free libraries this site uses and their licenses'],
  ];
  // the home page's views count as their own pages (see js/views.js)
  const VIEW_PAGE = { rebalance: 'rebalance.html', baskets: 'baskets.html', dust: 'dust.html', owner: 'owner.html', roadmap: 'roadmap.html', launch: 'launch.html' };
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
.siteNav .navMore .menu{position:absolute;left:0;top:calc(100% + 6px);width:400px;max-width:calc(100vw - 20px);display:flex;flex-direction:column;gap:0;padding:6px;background:#151820;border:1px solid #2c323e;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45);z-index:31}
.siteNav .navMore .menu[hidden]{display:none}
/* More menu: bright bold title, calmer description, a line between items (Carl: title and text blended) */
.siteNav .navMore .menu a{display:block;padding:11px 14px 11px 13px;border-left:3px solid transparent;border-radius:8px;color:#fff;text-decoration:none;font-size:16.5px;font-weight:650;line-height:1.3;letter-spacing:.005em;position:relative}
.siteNav .navMore .menu a+a::before{content:'';position:absolute;left:14px;right:14px;top:0;border-top:1px solid #232835}
.siteNav .navMore .menu a small{display:block;font-weight:400;color:#a3abbc;font-size:14.5px;line-height:1.4;margin-top:4px;letter-spacing:0}
.siteNav .navMore .menu a:hover,.siteNav .navMore .menu a:focus-visible{background:#20253a;border-left-color:var(--acc,#7c5cff)}
.siteNav .navMore .menu a:hover small,.siteNav .navMore .menu a:focus-visible small{color:#c6cbd8}
.siteNav .navMore .menu a:hover::before,.siteNav .navMore .menu a:hover+a::before,.siteNav .navMore .menu a:focus-visible::before,.siteNav .navMore .menu a:focus-visible+a::before{border-top-color:transparent}
.siteNav .navMore .menu a[aria-current=page]{background:#231f3d;border-left-color:var(--acc,#7c5cff)}
.siteNav .navMore .menu a.getApp{background:linear-gradient(135deg,rgba(124,92,255,.22),rgba(95,123,255,.14));border:1px solid #3a3570;margin-bottom:4px}
.siteNav .navMore .menu a.getApp+a::before{border-top-color:transparent}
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
.siteNav .navW .menu .psNote{margin:-2px 0 4px;padding:0 11px;font-size:13.5px;color:var(--mute,#8a909c)}
.siteNav .navW .menu .psNote a{color:var(--ink,#e8eaee)}
.siteNav .navW .mAccts{display:flex;flex-direction:column;gap:2px;padding-bottom:6px;margin-bottom:4px;border-bottom:1px solid var(--line,#262a33)}
.siteNav .navW .mAccts[hidden]{display:none}
.siteNav .navW .mAccts .h{font-size:13.5px;color:var(--mute,#8a909c);padding:4px 11px 2px}
.siteNav .navW .mAccts button{display:flex;align-items:center;gap:10px}
.siteNav .navW .mAccts .ck{width:16px;flex:none;color:#3ecf8e;font-weight:700}
.siteNav .navW .mAccts .nm{flex:1;min-width:0;white-space:nowrap}
.siteNav .navW .menu:has(.mAccts:not([hidden])){min-width:300px}
.siteNav .navW .mAccts .ad{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;color:var(--mute,#8a909c)}
.siteNav .navW .mAccts .tag{font-size:13px;padding:1px 7px;border-radius:6px;background:#232733;color:var(--ink,#e8eaee);margin-left:6px}
.siteNav .navW .mAccts button[aria-checked=true]{background:#1d2230}
@media(max-width:920px){.siteNav{gap:6px 10px}.siteNav .brand .bt{display:none}.siteNav .links a,.siteNav .navMore>button{padding:6px 8px}}
/* language picker (js/i18n.js); the phone app has it in the More sheet instead */
.siteNav .langPick{margin-left:auto;font:inherit;font-size:15px;padding:6px 8px;border-radius:9px;border:1px solid #3a4150;background:#1b1f27;color:var(--ink,#e8eaee);cursor:pointer}
.siteNav .langPick + .navW{margin-left:0}
html[lang=es] .siteNav{column-gap:10px}
html[lang=es] .siteNav .links a{padding:6px 6px}
.siteNav .unitPick{margin-left:auto;display:inline-flex;border:1px solid #3a4150;border-radius:9px;overflow:hidden;flex:none}
.siteNav .unitPick button{font:inherit;font-size:14px;font-weight:600;padding:6px 10px;border:0;background:#1b1f27;color:var(--mute,#8a909c);cursor:pointer}
.siteNav .unitPick button[aria-pressed=true]{background:#2a2f45;color:var(--ink,#e8eaee)}
.siteNav .unitPick + .navW,.siteNav .langPick + .unitPick{margin-left:0}
@media(max-width:560px){.siteNav{gap:4px}.siteNav .brand{width:auto}.siteNav .links{order:3;width:100%}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const nav = document.createElement('nav');
  nav.className = 'siteNav'; nav.setAttribute('aria-label', 'Site');
  const cur = h => (h === here || (here === '' && h === 'index.html') ? ' aria-current="page"' : '');
  const inMore = MORE.some(([h]) => h === here) || here === 'owner.html' || here === 'install.html';
  nav.innerHTML = `<a class="brand" href="./"><img src="img/logo-mark.svg" alt="" width="26" height="26"><span class="bt">A Few Pools</span></a><div class="links">${LINKS.map(([h, t]) =>
    `<a href="${h === 'index.html' ? './' : h}"${cur(h)}>${t}</a>`).join('')}</div>`
    + `<div class="navMore"><button type="button" aria-haspopup="true" aria-expanded="false"${inMore ? ' class="cur"' : ''}>More<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`
    // "Get the phone app" sits on its own above the pages, highlighted, like the Install button at the top of the phone
    // More sheet (Carl, 2026-12-04: visitors could not find a way to install the app)
    + `<div class="menu" hidden><a href="install.html" class="getApp"${cur('install.html')}>Get the phone app<small>Install A Few Pools on your phone. Free, no app store</small></a>${MORE.map(([h, t, d]) => `<a href="${h}"${cur(h)}>${t}<small>${d}</small></a>`).join('')}`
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
  // Language picker: only when js/i18n.js is on the page. Language names stay in their own language.
  if (window.AFP_LANGS) {
    const lp = document.createElement('select');
    lp.className = 'langPick'; lp.setAttribute('translate', 'no'); lp.setAttribute('aria-label', 'Language / Idioma'); lp.title = 'Language / Idioma';
    lp.innerHTML = Object.entries(window.AFP_LANGS).map(([k, t]) => `<option value="${k}" title="${t}"${k === window.AFP_LANG ? ' selected' : ''}>${k.toUpperCase()}</option>`).join('');
    lp.onchange = () => window.AFP_setLang(lp.value);
    nav.appendChild(lp);
  }
  // KOIN / USD values (Carl, 2026-12-15): only on pages that show values (they load js/koin-value.js). The choice is
  // kept in this browser (js/koin-value.js) and every page that shows values follows it. The phone app has it in the
  // More sheet (js/app.js).
  if (window.KoinValue) {
    const uv = document.createElement('div');
    uv.className = 'unitPick'; uv.setAttribute('role', 'group'); uv.setAttribute('aria-label', 'Show values in'); uv.title = 'Show values in KOIN or in US dollars';
    uv.innerHTML = ['KOIN', 'USD'].map(u => `<button type="button" data-unit="${u}" translate="no">${u}</button>`).join('');
    const paintU = () => uv.querySelectorAll('[data-unit]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.unit === window.KoinValue.get())));
    uv.onclick = e => { const b = e.target.closest('[data-unit]'); if (b) window.KoinValue.set(b.dataset.unit); };
    addEventListener('afp:unit', paintU); paintU();
    nav.appendChild(uv);
  }
  const w = document.createElement('div'); w.className = 'navW'; nav.appendChild(w);
  const homeHere = here === 'index.html' || here === '';
  const vhpHere = here === 'vhp.html';
  const sh = a => a.slice(0, 5) + '…' + a.slice(-4);
  w.innerHTML = '<button type="button" aria-haspopup="true" aria-expanded="false"><span class="d"></span><span class="t">Connect wallet</span></button>'
    + '<div class="menu" role="menu" hidden><div class="mAccts" role="group" aria-label="Koinos accounts" hidden></div><div class="mConn" hidden></div>'
    + '<button type="button" data-k="wConnect" data-go="kondor" role="menuitem">Kondor<small>Browser extension</small></button>'
    + '<button type="button" data-k="wConnectKV" data-go="vault" role="menuitem">KOIN Vault<small>Phone wallet with passkey approval</small></button>'
    + '<button type="button" data-k="wConnectPS" data-go="pocket" role="menuitem">Use Pocket Signer<small>Free web signer in its own tab, for phones</small></button>'
    + '<p class="psNote">Pocket Signer is a separate free tool. <a href="https://pocket-signer.pages.dev/legal.html" target="_blank" rel="noopener noreferrer">Its terms and privacy</a>.</p>'
    + '<button type="button" data-k="mm" data-go="mm" role="menuitem">MetaMask<small>Ethereum swaps through Uniswap</small></button>'
    + '<button type="button" data-k="wAdd" role="menuitem" hidden>Add another account<small>Another account from the same wallet</small></button>'
    + '<button type="button" data-k="wDisconnect" role="menuitem" hidden>Disconnect Koinos wallet</button>'
    + '<button type="button" data-k="mmOff" role="menuitem" hidden>Disconnect MetaMask</button></div>';
  {
    const b = w.querySelector('button'), m = w.querySelector('.menu');
    const open = v => { m.hidden = !v; b.setAttribute('aria-expanded', String(v)); };
    b.onclick = e => { e.stopPropagation(); if (m.hidden) paintW(); open(m.hidden); };
    m.onclick = e => {
      const ac = e.target.closest('[data-acct]'); if (ac) { open(false); return switchTo(ac.dataset.acct); }
      const k = e.target.closest('[data-k]'); if (!k) return; open(false);
      const key = k.dataset.k;
      // "Add another account" asks the wallet again (the page's Accounts button). Pages without a wallet box send you to
      // the Pools page, which restores the account you were using and asks there.
      // Pages that connect in place (window.AFP_CONNECT, e.g. the Escrow swap): Kondor and "Add another account" stay here
      const kind = { wConnect: 'kondor', wAdd: 'add', mm: 'mm', mmOff: 'mm-off' }[key];
      if (kind && !homeHere && !vhpHere && here_(kind)) return window.AFP_CONNECT(kind);
      if (key === 'wAdd') { const sw = (homeHere || vhpHere) && document.getElementById('wSwitch'); if (sw) return sw.click(); location.href = './?connect=add'; return; }
      if (homeHere) {
        if (key === 'mm') return window.dispatchEvent(new CustomEvent('afp:metamask'));
        if (key === 'mmOff') return window.dispatchEvent(new CustomEvent('afp:eth-disconnect'));
        const el = document.getElementById(key); if (el) el.click(); return;
      }
      if (vhpHere && key === 'wConnect' && window.KW) return window.KW.guarded(window.KW.connect)();
      if (vhpHere && key === 'wDisconnect' && window.KW && window.KW.disconnect) return window.KW.disconnect();
      if (key === 'wDisconnect') { try { localStorage.removeItem('kc-wallet'); } catch (err) {} KA = null; paintW(); if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:wallet', { detail: { address: null } })); return; }
      if (k.dataset.go) location.href = './?connect=' + k.dataset.go;
    };
    document.addEventListener('click', () => open(false));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
    // a page that connects in place lists the kinds it handles (window.AFP_CONNECT.kinds); the rest work as on other pages
    const here_ = kind => typeof window.AFP_CONNECT === 'function' && Array.isArray(window.AFP_CONNECT.kinds) && window.AFP_CONNECT.kinds.includes(kind);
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
    // ---- account switcher: every Koinos account this browser has connected (kept in kc-accounts by the Pools and VHP
    // pages), on every page. Switching only changes which address the site shows and uses; the wallet still asks you to
    // approve every transaction, so a wrong or stale address here can never sign anything.
    const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
    function accounts() {
      let list = []; try { list = JSON.parse(localStorage.getItem('kc-accounts') || '[]'); } catch (e) {}
      list = (Array.isArray(list) ? list : []).filter(a => a && isAddr(a.address)).map(a => ({ address: a.address, name: typeof a.name === 'string' ? a.name.slice(0, 40) : '' }));
      if (isAddr(KA) && !list.some(a => a.address === KA)) list.unshift({ address: KA, name: '' });
      return list;
    }
    const known = a => { const c = window.POOLS_CONFIG || {}; let o = c.owner; if (!o) { try { o = localStorage.getItem('afp.owner'); } catch (e) {} }
      return a === o ? 'Owner' : c.feeTo && a === c.feeTo ? 'Bot' : ''; };
    function switchTo(addr) {
      if (!isAddr(addr) || addr === KA) return;
      // Pools and VHP pages: use their own account list, so balances and transactions follow the switch
      const sel = (homeHere || vhpHere) && document.getElementById('wPick');
      if (sel && Array.from(sel.options || []).some(o => o.value === addr)) { sel.value = addr; sel.dispatchEvent(new Event('change')); return; }
      try { localStorage.setItem('kc-wallet', addr); } catch (e) {}
      if (homeHere || vhpHere) return location.reload(); // the page restores the saved account on load
      KA = addr; paintW();
      if (window.dispatchEvent && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:wallet', { detail: { address: addr } }));
    }
    window.AFPNav = { accounts, switchTo };
    function paintAccts() {
      const box = m.querySelector('.mAccts'), list = KA ? accounts() : [];
      box.hidden = !list.length;
      if (!list.length) return;
      const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      box.innerHTML = `<div class="h">${list.length > 1 ? 'Koinos account in use (tap to switch)' : 'Koinos account'}</div>` + list.map((a, i) => {
        const on = a.address === KA, tag = known(a.address);
        return `<button type="button" role="menuitemradio" aria-checked="${on}" data-acct="${esc(a.address)}" title="${esc(a.address)}"><span class="ck">${on ? '✓' : ''}</span>`
          + `<span class="nm">${esc(a.name || 'Account ' + (i + 1))}${tag ? `<span class="tag">${tag}</span>` : ''}</span><span class="ad">${esc(sh(a.address))}</span></button>`;
      }).join('');
    }
    function paintW() {
      const a = NET === 'ethereum' ? (EA || KA) : (KA || EA);
      paintOwner();
      w.classList.toggle('on', !!a);
      w.querySelector('.t').textContent = a ? (KA && EA ? sh(a) + ' +1' : sh(a)) : 'Connect wallet';
      b.title = [KA && 'Koinos ' + KA, EA && 'Ethereum ' + EA].filter(Boolean).join('\n');
      const conn = m.querySelector('.mConn');
      conn.hidden = !EA; // the Koinos account is shown in the account list above
      conn.innerHTML = EA ? `<div><span>Ethereum</span><b>${sh(EA)}</b></div>` : '';
      paintAccts();
      m.querySelector('[data-k=wAdd]').hidden = !KA;
      m.querySelector('[data-k=wConnect]').hidden = !!KA;
      m.querySelector('[data-k=wConnectKV]').hidden = !!KA;
      m.querySelector('[data-k=wConnectPS]').hidden = !!KA; m.querySelector('.psNote').hidden = !!KA;
      m.querySelector('[data-k=wDisconnect]').hidden = !KA;
      m.querySelector('[data-k=mm]').hidden = !!EA;
      m.querySelector('[data-k=mmOff]').hidden = !EA || !(homeHere || here_('mm-off'));
    }
    paintW();
  }

  const foot = document.createElement('footer');
  foot.className = 'siteFoot';
  foot.innerHTML = `<span>© ${new Date().getFullYear()} A Few Pools</span><a href="install.html">Get the phone app</a><a href="terms.html">Terms of Use</a><a href="privacy.html">Privacy</a><a href="licenses.html">Third-party licenses</a><a href="swap-box.html">Swap box for your site</a><a href="press.html">For listing sites</a><a href="https://github.com/bawcejawn/A-Few-Pools/blob/main/LICENSE" target="_blank" rel="noopener">License</a>
    <span>An access point to public smart contracts on Koinos. Not financial advice.</span>`;
  const place = () => document.body.appendChild(foot);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place); else place();
})();
