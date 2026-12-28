// Share button on the Pools page swap box (Roadmap "Share button on the swap box", idea #2 "share-trade button").
// Once the box has a quote, "Share this swap" shows a link, a QR code and Copy / Share… / Post on X. Right after a
// swap from this box goes through, the same panel opens with a ready-to-post line ("I just swapped 10 KOIN for vUSDT
// on A Few Pools"). The link is the swap.html share link (js/embed.js shareUrl): token symbols and the amount only,
// official tokens only, and never a wallet address. This file only reads the box (symbols on the token buttons, the
// amount typed) and the site's own activity list; it never touches a wallet or a transaction (js/swap.js is unchanged).
// Runs in the browser (window.AFPSwapShare) and in Node for tests (globalThis.AFPSwapShare).
(function (g) {
  const E = () => g.AFPEmbed;
  const tr = s => (typeof g.AFP_t === 'function' ? g.AFP_t(s) : s);
  const fill = (s, ...v) => v.reduce((x, y, i) => x.split('{' + i + '}').join(y), s);
  const ARM_MS = 5 * 60 * 1000; // a swap that hasn't gone through 5 minutes after the click doesn't get the panel

  // the pair and amount to share, or null when a token is not official (a share link can only carry official tokens)
  function pick(fromSym, toSym, amount) {
    const e = E(); if (!e) return null;
    const from = e.findToken(fromSym), to = e.findToken(toSym);
    if (!from || !to || from.id === to.id) return null;
    return { from, to, amount: e.cleanAmount(amount) };
  }
  // the line to post. done = after the swap went through
  function message(p, done) {
    if (done && p.amount) return fill(tr('I just swapped {0} {1} for {2} on A Few Pools'), p.amount, p.from.sym, p.to.sym);
    if (done) return fill(tr('I just swapped {0} for {1} on A Few Pools'), p.from.sym, p.to.sym);
    return fill(tr('Swap {0} for {1} on A Few Pools'), p.from.sym, p.to.sym);
  }
  const link = p => E().shareUrl({ from: p.from.sym, to: p.to.sym, amount: p.amount });
  const xUrl = (text, url) => 'https://x.com/intent/tweet?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(url);

  // Did the swap armed by the click on the swap button go through? acts = the site's activity list (newest first,
  // js/pools.js logAct: {t, label, id, status}). The swap box labels its sends "Swap <amount> <from> → <to>".
  // Returns 'done', 'failed' or null (not yet / not this swap).
  function swapResult(acts, armed, now) {
    if (!armed || !Array.isArray(acts)) return null;
    if (now - armed.t > ARM_MS) return 'failed';
    const want = ` ${armed.from} → ${armed.to}`;
    const a = acts.find(x => x && x.t >= armed.t - 1000 && typeof x.label === 'string' && x.label.startsWith('Swap ') && x.label.endsWith(want));
    if (!a) return null;
    if (a.status === 'confirmed') return 'done';
    // nobody could say whether it went through: never announce it as done
    if (a.status === 'reverted' || a.status === 'sent (not yet confirmed)') return 'failed';
    return null; // still 'sent': waiting for the block
  }

  g.AFPSwapShare = { pick, message, link, xUrl, swapResult, ARM_MS };

  // ---------- the panel (browser only) ----------
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  function start() {
    if (!$('sShare') || !$('sSharePanel') || !$('sGo') || !E()) return;
    let mode = null; // null = closed, 'quote' = follows the box, 'done' = after a swap (fixed)
    let shown = null, armed = null, msgTimer, QR = null;
    const sym = id => ($(id).textContent || '').trim();
    const now = () => pick(sym('sFromBtn'), sym('sToBtn'), $('sIn').value);
    const quoted = () => !!$('sOut').value && +$('sOut').value > 0 && !$('sGo').disabled;
    const say = t => { $('sShareMsg').textContent = t; clearTimeout(msgTimer); msgTimer = setTimeout(() => { $('sShareMsg').textContent = ''; }, 4000); };
    const loadQr = () => QR || (QR = new Promise((res, rej) => {
      if (g.qrcode) return res();
      const sc = document.createElement('script'); sc.src = 'vendor/qrcode-generator-1.4.4.js';
      sc.onload = res; sc.onerror = () => { QR = null; rej(new Error('no qr')); }; document.head.appendChild(sc);
    }));
    function paint(p, done) {
      shown = p;
      const url = link(p), text = message(p, done);
      $('sShareTitle').textContent = tr(done ? 'Your swap went through. Tell a friend?' : 'Share this swap');
      $('sShareSay').textContent = text; $('sShareSay').hidden = !done;
      $('sShareLink').value = url;
      $('sShareX').href = xUrl(text, url);
      $('sShareQr').innerHTML = ''; $('sShareQrNote').hidden = true;
      loadQr().then(() => {
        if (shown !== p) return;
        const q = g.qrcode(0, 'M'); q.addData(url); q.make();
        $('sShareQr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); $('sShareQrNote').hidden = false;
      }).catch(() => { /* the link and buttons still work without the QR code */ });
    }
    function open(p, done) { mode = done ? 'done' : 'quote'; paint(p, done); $('sSharePanel').hidden = false; $('sShare').hidden = true; }
    function close() { mode = null; shown = null; $('sSharePanel').hidden = true; sync(); }
    // keep the button (and an open quote panel) in step with the box
    function sync() {
      const p = quoted() ? now() : null;
      if (mode === 'quote') {
        if (!p) return close();
        if (!shown || p.from.id !== shown.from.id || p.to.id !== shown.to.id || p.amount !== shown.amount) paint(p, false);
        return;
      }
      if (mode === 'done') return;
      $('sShare').hidden = !p;
    }
    $('sShare').onclick = () => { const p = now(); if (p) open(p, false); };
    $('sShareClose').onclick = close;
    $('sShareCopy').onclick = async () => {
      const t = mode === 'done' ? $('sShareSay').textContent + ' ' + $('sShareLink').value : $('sShareLink').value;
      try { await navigator.clipboard.writeText(t); say(tr(mode === 'done' ? 'Copied. Paste it into your post.' : 'Link copied')); }
      catch (e) { $('sShareLink').select(); say(tr('Select the link and copy it.')); }
    };
    if (navigator.share) {
      $('sShareNative').hidden = false;
      $('sShareNative').onclick = () => { if (shown) navigator.share({ title: 'A Few Pools', text: message(shown, mode === 'done'), url: link(shown) }).catch(() => {}); };
    }
    // a change in the box: the token buttons, the amount, or the swap button's label (it says "Swap" once quoted)
    const mo = new MutationObserver(() => sync());
    for (const id of ['sFromBtn', 'sToBtn', 'sGo']) mo.observe($(id), { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    $('sIn').addEventListener('input', () => { if (mode === 'done') close(); else sync(); });
    // the swap button: remember what is being swapped, then open the panel once the site's activity list shows it done
    $('sGo').addEventListener('click', () => {
      const p = now();
      armed = p ? { t: Date.now(), from: p.from.sym, to: p.to.sym, p } : null;
    }, true);
    const check = () => {
      if (!armed) return;
      let acts = []; try { acts = JSON.parse(localStorage.getItem('kp-activity') || '[]'); } catch (e) { /* none */ }
      const r = swapResult(acts, armed, Date.now());
      if (r === 'done') { const p = armed.p; armed = null; open(p, true); }
      else if (r === 'failed') armed = null;
    };
    const hook = () => { if (g.AFP && g.AFP.onRefresh) g.AFP.onRefresh.push(check); else setTimeout(hook, 300); };
    hook();
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
