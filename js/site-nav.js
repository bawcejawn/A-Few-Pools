// One menu and footer for every page. Add <script src="js/site-nav.js"></script> right after <body>.
(() => {
  const LINKS = [
    ['index.html', 'Pools'],
    ['route.html', 'Best route'],
    ['vhp.html', 'VHP chart'],
    ['holders.html', 'Holders'],
    ['tokens.html', 'Tokens'],
    ['bot.html', 'Bot'],
    ['terms.html', 'Terms'],
  ];
  const here = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const css = `
.siteNav{position:relative;z-index:30;display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;padding:10px max(3vw,14px);background:rgba(15,17,21,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line,#262a33)}
.siteNav .brand{font-weight:700;font-size:15px;color:var(--ink,#e8eaee);text-decoration:none;letter-spacing:.2px;margin-right:6px;white-space:nowrap}
.siteNav .brand{display:inline-flex;align-items:center;gap:9px}
.siteNav .brand img{width:26px;height:26px;border-radius:7px;display:block}
.siteNav .links{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none}
.siteNav .links::-webkit-scrollbar{display:none}
.siteNav .links a{color:var(--mute,#8a909c);text-decoration:none;font-size:14px;padding:6px 10px;border-radius:7px;white-space:nowrap}
.siteNav .links a:hover{color:var(--ink,#e8eaee);background:#1b1f27}
.siteNav .links a[aria-current=page]{color:var(--ink,#e8eaee);background:#232733}
.siteFoot{margin:40px max(3vw,14px) 26px;padding-top:14px;border-top:1px solid var(--line,#262a33);display:flex;flex-wrap:wrap;gap:8px 18px;font-size:12.5px;color:var(--mute,#8a909c)}
.siteFoot a{color:var(--mute,#8a909c)}
.siteFoot a:hover{color:var(--ink,#e8eaee)}
@media(max-width:560px){.siteNav{gap:4px}.siteNav .brand{width:100%}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const nav = document.createElement('nav');
  nav.className = 'siteNav'; nav.setAttribute('aria-label', 'Site');
  nav.innerHTML = `<a class="brand" href="./"><img src="img/logo-mark.svg" alt="" width="26" height="26">A Few Pools</a><div class="links">${LINKS.map(([h, t]) =>
    `<a href="${h === 'index.html' ? './' : h}"${h === here || (here === '' && h === 'index.html') ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</div>`;
  document.body.insertBefore(nav, document.body.firstChild);

  const foot = document.createElement('footer');
  foot.className = 'siteFoot';
  foot.innerHTML = `<span>© ${new Date().getFullYear()} A Few Pools</span><a href="terms.html">Terms of Use</a><a href="https://github.com/bawcejawn/A-Few-Pools/blob/main/LICENSE" target="_blank" rel="noopener">License</a>
    <span>An access point to public smart contracts on Koinos. Not financial advice.</span>`;
  const place = () => document.body.appendChild(foot);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place); else place();
})();
