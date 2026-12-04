// swap-box.html: lets a partner pick the starting tokens, amount and look of the swap box, shows a live preview and the
// one-line iframe code to paste. The code always points at afewpools.com (js/embed.js embedCode); the preview loads
// this site's own embed.html so it also works on a test copy.
(() => {
  const E = window.AFPEmbed, $ = id => document.getElementById(id);
  if (!E || !$('sbFrom')) return;
  const toks = (window.OFFICIAL_TOKENS && window.OFFICIAL_TOKENS.koinos) || [];
  for (const sel of ['sbFrom', 'sbTo']) for (const t of toks) {
    const o = document.createElement('option'); o.value = t.sym; o.textContent = t.sym; $(sel).appendChild(o);
  }
  $('sbFrom').value = 'KOIN'; $('sbTo').value = 'vUSDT';
  let timer;
  function update() {
    if ($('sbFrom').value === $('sbTo').value) $('sbTo').value = $('sbFrom').value === 'vUSDT' ? 'KOIN' : 'vUSDT';
    const amt = E.cleanAmount($('sbAmt').value);
    const opts = { from: $('sbFrom').value, to: $('sbTo').value, amount: amt, theme: $('sbTheme').value };
    $('sbCode').value = E.embedCode(opts);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const u = new URL('embed.html', location.href);
      const live = new URL(E.embedCode(opts).match(/src="([^"]+)"/)[1].replace(/&amp;/g, '&'));
      u.search = live.search;
      if ($('sbPrev').src !== u.href) $('sbPrev').src = u.href;
    }, 300);
  }
  for (const id of ['sbFrom', 'sbTo', 'sbTheme']) $(id).addEventListener('change', update);
  $('sbAmt').addEventListener('input', update);
  $('sbCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('sbCode').value); $('sbCopied').textContent = 'Copied.'; }
    catch (e) { $('sbCode').select(); $('sbCopied').textContent = 'Press Ctrl+C to copy.'; }
    setTimeout(() => { $('sbCopied').textContent = ''; }, 3000);
  };
  update();
})();
