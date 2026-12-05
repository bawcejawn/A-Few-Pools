// swap.html (the link to post on social media): keeps the address bar and the "Copy share link" button in step with
// the pair and amount picked in the box, so whatever the visitor copies opens the same box. The box itself is
// js/embed.js; this file never touches a wallet. Links use token symbols and only official tokens (AFPEmbed.shareUrl).
(() => {
  const E = window.AFPEmbed, $ = id => document.getElementById(id);
  if (!E || !$('ebBox') || !$('shCopy')) return;
  const link = () => E.shareUrl({ from: $('ebFrom').value, to: $('ebTo').value, amount: E.cleanAmount($('ebIn').value) });
  function sync() {
    // the same page on whatever site serves it (afewpools.com, or a test copy), so the address bar stays real
    try { const u = new URL(link()); history.replaceState(null, '', 'swap.html' + u.search); } catch (e) { /* ignore */ }
  }
  let msgTimer;
  const say = t => { $('shMsg').textContent = t; clearTimeout(msgTimer); msgTimer = setTimeout(() => { $('shMsg').textContent = ''; }, 4000); };
  for (const id of ['ebFrom', 'ebTo']) $(id).addEventListener('change', sync);
  $('ebIn').addEventListener('input', sync);
  $('ebFlip').addEventListener('click', () => setTimeout(sync, 0));
  $('shCopy').onclick = async () => {
    const l = link();
    try { await navigator.clipboard.writeText(l); say('Link copied. Paste it into your post.'); }
    catch (e) { say('Copy this link: ' + l); }
  };
  if (navigator.share) {
    $('shShare').hidden = false;
    $('shShare').onclick = () => {
      const f = E.findToken($('ebFrom').value), t = E.findToken($('ebTo').value);
      navigator.share({ title: 'Swap on A Few Pools', text: f && t ? `Swap ${f.sym} to ${t.sym} on A Few Pools` : 'Swap on A Few Pools', url: link() }).catch(() => {});
    };
  }
  sync();
})();
