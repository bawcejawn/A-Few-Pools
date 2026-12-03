// First-visit steps on the home page (idea #24): shown until the visitor hides them or connects a wallet once.
// Page text only: the "try a swap" link just pre-fills the swap box, which still asks the wallet to sign.
(() => {
  const KEY = 'afp.welcomeDone';
  const get = () => { try { return localStorage.getItem(KEY); } catch (e) { return '1'; } };
  const done = () => { try { localStorage.setItem(KEY, '1'); } catch (e) {} };
  document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('welcome'); if (!box) return;
    const q = new URLSearchParams(location.search);
    // hide for returning visitors and when the page was opened from a swap link
    if (get() === '1' || q.get('from') || q.get('to')) return;
    box.hidden = false;
    document.getElementById('welX').addEventListener('click', () => { done(); box.hidden = true; });
    document.getElementById('welTry').addEventListener('click', () => done());
    // once a wallet is connected, the steps have done their job
    const t = setInterval(() => { if (window.AFP && window.AFP.wallet) { done(); box.hidden = true; clearInterval(t); } }, 3000);
  });
})();
