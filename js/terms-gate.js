// Terms gate: before a wallet connects (every time) the user must tick "I agree" to the Terms of Use. Transactions
// only ask if this browser has never agreed to the current version. Nothing is sent anywhere; the date of agreement is kept
// in this browser only.
(() => {
  const VERSION = '1.14';
  const KEY = 'afp-terms';
  let agreedThisVisit = false;
  const agreedBefore = () => { try { return (JSON.parse(localStorage.getItem(KEY) || 'null') || {}).version === VERSION; } catch (e) { return false; } };

  const css = `
.tg-back{position:fixed;inset:0;background:rgba(5,6,8,.72);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px}
.tg-box{background:#171a20;border:1px solid #2b303b;border-radius:12px;max-width:560px;width:100%;max-height:92vh;overflow:auto;padding:20px 22px;color:#e8eaee;font:16px/1.6 Inter,system-ui,"Segoe UI",Roboto,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.5)}
.tg-box h2{margin:0 0 6px;font-size:19px}
.tg-box p{margin:6px 0;color:#c9ced6}
.tg-box ul{margin:8px 0 12px;padding-left:20px}
.tg-box li{margin:5px 0;color:#c9ced6}
.tg-box a{color:#ff7a1a}
.tg-chk{display:flex;gap:10px;align-items:flex-start;margin:14px 0 6px;padding:10px 12px;border:1px solid #2b303b;border-radius:8px;background:#12151a;cursor:pointer}
.tg-chk input{margin-top:3px;width:18px;height:18px;accent-color:#ff7a1a;flex:none}
.tg-row{display:flex;gap:10px;justify-content:flex-end;margin-top:14px}
.tg-row button{font:inherit;font-size:15px;border-radius:8px;padding:9px 16px;cursor:pointer;border:1px solid #2b303b;background:#232733;color:#e8eaee}
.tg-row button.tg-ok{background:#ff7a1a;border-color:#ff7a1a;color:#111;font-weight:600}
.tg-row button:disabled{opacity:.4;cursor:not-allowed}
.tg-meta{font-size:13.5px;color:#8a909c}`;

  function ask() {
    return new Promise(resolve => {
      if (!document.getElementById('tg-style')) { const s = document.createElement('style'); s.id = 'tg-style'; s.textContent = css; document.head.appendChild(s); }
      const back = document.createElement('div');
      back.className = 'tg-back';
      back.setAttribute('role', 'dialog'); back.setAttribute('aria-modal', 'true'); back.setAttribute('aria-labelledby', 'tg-title');
      back.innerHTML = `<div class="tg-box" translate="no">
        <h2 id="tg-title">Before you connect</h2>
        <p>This website is only an access point to public smart contracts on the Koinos blockchain. By continuing you confirm that:</p>
        <ul>
          <li>The site never holds your keys or tokens. Every transaction is signed by you in your own wallet and runs on the blockchain, not on this website, and the contracts can be used without it.</li>
          <li>Nothing here is financial advice. Trading and providing liquidity can lose some or all of your money, and transactions generally can't be reversed.</li>
          <li>The pool contract's code can be replaced by the operator (an on-chain announcement from its owner wallet plus the contract key, held offline), currently with no waiting period; the contract key can not move pool tokens directly. If a pool token is frozen, an emergency exit pays out the other token and keeps the frozen one claimable by you. The operator also receives a share of pool fees and runs an automated trading bot on these markets. Every swap pays the trading fee of each pool it uses, including A Few Pools pools. Swaps that don't use an A Few Pools pool, including all Ethereum swaps, can also pay a 0.1% aggregator fee (of what you pay, or of what you receive; Terms section 7A says which). All fees are shown before you sign.</li>
          <li>You use the site at your own risk; the operator's liability is limited, and disputes go to individual arbitration under South Carolina law, with no class actions or jury trials.</li>
          <li>You are 18 or older, not subject to sanctions, and using the site lawfully where you are.</li>
        </ul>
        <label class="tg-chk"><input type="checkbox" id="tg-agree"><span>I have read and agree to the <a href="terms.html" target="_blank" rel="noopener">Terms of Use</a> (version ${VERSION}), including the risk disclosures and the arbitration agreement.</span></label>
        <div class="tg-meta">Asked every time a wallet connects. Your agreement is kept only in this browser.</div>
        <div class="tg-row"><button type="button" class="tg-no">Cancel</button><button type="button" class="tg-ok" disabled>Agree and continue</button></div>
      </div>`;
      document.body.appendChild(back);
      const chk = back.querySelector('#tg-agree'), ok = back.querySelector('.tg-ok'), no = back.querySelector('.tg-no');
      chk.addEventListener('change', () => { ok.disabled = !chk.checked; });
      const done = v => {
        back.remove(); document.removeEventListener('keydown', esc);
        if (v) { agreedThisVisit = true; try { localStorage.setItem(KEY, JSON.stringify({ version: VERSION, at: new Date().toISOString() })); } catch (e) {} }
        resolve(v);
      };
      const esc = e => { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', esc);
      ok.addEventListener('click', () => done(chk.checked));
      no.addEventListener('click', () => done(false));
      setTimeout(() => chk.focus(), 30);
    });
  }

  // AB-034: inside a frame (another site laying its own buttons over ours: clickjacking) the gate never opens and
  // always answers "not agreed", so no wallet connects and nothing is sent. GitHub Pages can't send a header that
  // forbids framing, so the page checks for itself.
  const framed = () => { try { return window.top !== window.self; } catch (e) { return true; } };

  window.TermsGate = {
    version: VERSION,
    framed,
    // every wallet connection asks again
    connect: () => (framed() ? Promise.resolve(false) : ask()),
    // before a transaction: no question if the user already agreed to THIS version (when connecting, this visit or
    // earlier in this browser); otherwise it asks. Callers treat a missing gate as "not agreed".
    beforeSend: () => (framed() ? Promise.resolve(false) : agreedThisVisit || agreedBefore() ? Promise.resolve(true) : ask()),
  };
})();
