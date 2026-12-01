// Ethereum swaps from the pools page: ETH, USDT and USDC <-> vKOIN, with MetaMask, through Uniswap.
// Built to be boring and safe:
//  - Only four tokens (whitelisted addresses) and only Uniswap's official contracts (addresses pinned below,
//    from Uniswap's deployment docs). No token or contract address ever comes from user input or a website.
//  - Transactions are built with Uniswap's own libraries (RoutePlanner / V4Planner, Universal Router 2.0 format),
//    quoted with Uniswap's own on-chain quoters, and SIMULATED before MetaMask asks you to sign; if the
//    simulation fails, nothing is sent.
//  - Approvals are for the exact amount of this swap (never "unlimited"), and the Permit2 approval expires in 30 minutes.
//  - Every swap has a minimum you receive (your slippage limit) and a 20-minute deadline; otherwise it cancels.
//  - The 0.1% aggregator fee leaves as ETH to the operator's fee address, inside the same transaction.
(() => {
  const $ = id => document.getElementById(id);
  const CFG = window.POOLS_CONFIG || {};
  const LIB = 'vendor/ethkit-1.0.min.js';
  const RPC = 'https://ethereum-rpc.publicnode.com';
  const C = {
    UR: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', // Universal Router 2.0 (Uniswap docs)
    PERMIT2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
    QV3: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', // QuoterV2 (v3)
    QV4: ['0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1', '0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203'], // v4 Quoter (current, previous)
    WETH: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  };
  const ZERO = '0x0000000000000000000000000000000000000000';
  const MSG_SENDER = '0x0000000000000000000000000000000000000001', ADDRESS_THIS = '0x0000000000000000000000000000000000000002';
  const BAL = 1n << 255n; // "the router's whole balance" (Universal Router and v4 both use this value)
  const T = {
    ETH: { sym: 'ETH', addr: ZERO, dec: 18 },
    USDT: { sym: 'USDT', addr: '0xdAC17F958D2ee523a2206206994597C13D831ec7', dec: 6 },
    USDC: { sym: 'USDC', addr: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', dec: 6 },
    vKOIN: { sym: 'vKOIN', addr: '0xa50ad3a559A10f384a5bB2e27516f63E0B937b1A', dec: 8 },
  };
  const v3Addr = s => (s === 'ETH' ? C.WETH : T[s].addr);
  // Uniswap v4 vKOIN pools (1% fee, tick spacing 200, no hooks). Keys checked against the pool ids on-chain.
  const V4 = {
    USDT: { currency0: T.vKOIN.addr, currency1: T.USDT.addr, fee: 10000, tickSpacing: 200, hooks: ZERO },
    USDC: { currency0: T.USDC.addr, currency1: T.vKOIN.addr, fee: 10000, tickSpacing: 200, hooks: ZERO },
    ETH: { currency0: ZERO, currency1: T.vKOIN.addr, fee: 10000, tickSpacing: 200, hooks: ZERO },
  };
  // v3 fees: the deep stable/ETH pools and vKOIN/WETH 1%
  const V3FEE = { 'ETH-USDT': 500, 'ETH-USDC': 500, 'USDC-USDT': 100, 'ETH-vKOIN': 10000 };
  const v3fee = (a, b) => V3FEE[`${a}-${b}`] || V3FEE[`${b}-${a}`];

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let K = window.EthKit, ro = null; // EthKit (ethers + Uniswap planners), read-only provider
  async function kit() {
    if (!window.EthKit) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = LIB; s.onload = res; s.onerror = () => rej(new Error('Could not load the Ethereum library. Check your connection.')); document.head.appendChild(s); });
    K = window.EthKit; if (!ro) ro = new K.ethers.JsonRpcProvider(RPC, 1, { staticNetwork: true });
    return K;
  }
  const fmt = (raw, dec, max = 6) => { const x = Number(raw) / 10 ** dec; return x.toLocaleString(undefined, { maximumFractionDigits: x >= 1000 ? 2 : max }); };
  const toRaw = (s, dec) => { const [i, f = ''] = String(s).trim().split('.'); if (!/^\d*$/.test(i) || !/^\d*$/.test(f)) return 0n; return BigInt(i || '0') * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec) || '0'); };

  // ---------- routes: one or two legs, one side is always vKOIN ----------
  // leg: {v:3, path:[sym, sym, ...]} or {v:4, other: 'USDT'|'USDC'|'ETH', toV: bool (other -> vKOIN)}
  function routes(from, to) {
    const out = [];
    const X = from === 'vKOIN' ? to : from, buy = to === 'vKOIN';
    const viaV3 = m => ({ v: 3, path: buy ? [X, m] : [m, X] });
    const v4 = o => ({ v: 4, other: o, toV: buy });
    const v3vk = buy ? { v: 3, path: [X === 'ETH' ? 'ETH' : X, ...(X === 'ETH' ? [] : ['ETH']), 'vKOIN'] } : { v: 3, path: ['vKOIN', ...(X === 'ETH' ? [] : ['ETH']), X] };
    out.push([v3vk]);                                         // through the v3 vKOIN/WETH pool (one or two v3 hops)
    if (X !== 'ETH') out.push([v4(X)]);                      // straight through the v4 vKOIN/USDT or vKOIN/USDC pool (the v4 ETH pool is empty)
    for (const m of ['USDT', 'USDC']) if (m !== X) {          // swap X <-> USDT/USDC on a deep v3 pool, then the v4 vKOIN pool
      out.push(buy ? [viaV3(m), v4(m)] : [v4(m), viaV3(m)]);
    }
    return out;
  }
  const legIn = l => (l.v === 3 ? l.path[0] : l.toV ? l.other : 'vKOIN');
  const legOut = l => (l.v === 3 ? l.path[l.path.length - 1] : l.toV ? 'vKOIN' : l.other);
  const v3path = (syms) => { const types = [], vals = []; syms.forEach((s, i) => { if (i) { types.push('uint24'); vals.push(v3fee(syms[i - 1], s)); } types.push('address'); vals.push(v3Addr(s)); }); return K.ethers.solidityPacked(types, vals); };
  const v4key = l => V4[l.other];
  const zeroForOne = l => { const k = v4key(l); const inAddr = l.toV ? (l.other === 'ETH' ? ZERO : T[l.other].addr) : T.vKOIN.addr; return inAddr.toLowerCase() === k.currency0.toLowerCase(); };

  // ---------- quotes (Uniswap's on-chain quoters, read only) ----------
  const qv3 = () => new K.ethers.Contract(C.QV3, ['function quoteExactInput(bytes path,uint256 amountIn) returns (uint256 amountOut,uint160[],uint32[],uint256 gasEstimate)'], ro);
  const QV4ABI = ['function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)'];
  async function quoteLeg(l, amt) {
    if (amt <= 0n) return 0n;
    if (l.v === 3) return (await qv3().quoteExactInput.staticCall(v3path(l.path), amt))[0];
    let last;
    for (const a of C.QV4) {
      try { return (await new K.ethers.Contract(a, QV4ABI, ro).quoteExactInputSingle.staticCall({ poolKey: v4key(l), zeroForOne: zeroForOne(l), exactAmount: amt, hookData: '0x' }))[0]; }
      catch (e) { last = e; }
    }
    throw last;
  }
  async function quoteRoute(r, amt) { let x = amt; for (const l of r) x = await quoteLeg(l, x); return x; }
  const FEE_BPS = 10n;
  async function bestQuote(from, to, amt) {
    const feeTo = CFG.ethFeeTo || '';
    const fee = amt * FEE_BPS / 10000n, main = amt - fee;
    const res = await Promise.all(routes(from, to).map(async r => { try { return { r, out: await quoteRoute(r, main) }; } catch (e) { return null; } }));
    const ok = res.filter(x => x && x.out > 0n).sort((a, b) => (b.out > a.out ? 1 : -1));
    if (!ok.length) return null;
    // the fee in ETH (what the fee address receives)
    let feeEth = fee;
    if (from !== 'ETH') { try { feeEth = await quoteLeg({ v: 3, path: from === 'vKOIN' ? ['vKOIN', 'ETH'] : [from, 'ETH'] }, fee); } catch (e) { feeEth = 0n; } }
    return { from, to, amt, fee, main, feeEth, feeTo, best: ok[0].r, out: ok[0].out };
  }

  // ---------- the transaction (Universal Router 2.0) ----------
  function buildPlan(q, minOut, feeTo) {
    const { RoutePlanner, CommandType: CT, V4Planner, Actions: A } = K;
    const p = new RoutePlanner();
    const ethIn = q.from === 'ETH', ethOut = q.to === 'ETH';
    // 1) the 0.1% fee, as ETH to the fee address
    if (q.fee > 0n) {
      if (ethIn) p.addCommand(CT.TRANSFER, [ZERO, feeTo, q.fee.toString()]);
      else {
        p.addCommand(CT.V3_SWAP_EXACT_IN, [ADDRESS_THIS, q.fee.toString(), (q.feeMin || 0n).toString(), v3path(q.from === 'vKOIN' ? ['vKOIN', 'ETH'] : [q.from, 'ETH']), true]);
        p.addCommand(CT.UNWRAP_WETH, [feeTo, (q.feeMin || 0n).toString()]);
      }
    }
    // 2) the swap, leg by leg; money between legs stays in the router
    const legs = q.best;
    let inRouter = false; // is the next leg's input already in the router?
    if (ethIn && legs[0].v === 3) { p.addCommand(CT.WRAP_ETH, [ADDRESS_THIS, q.main.toString()]); inRouter = true; }
    legs.forEach((l, i) => {
      const last = i === legs.length - 1;
      const min = last ? minOut : 0n;
      if (l.v === 3) {
        const toRouter = !last || (last && ethOut);
        p.addCommand(CT.V3_SWAP_EXACT_IN, [toRouter ? ADDRESS_THIS : MSG_SENDER, (i === 0 && !inRouter ? q.main : i === 0 ? q.main : BAL).toString(), (last && !ethOut ? min : 0n).toString(), v3path(l.path), !inRouter]);
        if (last && ethOut) p.addCommand(CT.UNWRAP_WETH, [MSG_SENDER, min.toString()]);
        inRouter = true;
      } else {
        const v4 = new V4Planner(), key = v4key(l), zfo = zeroForOne(l);
        const cin = zfo ? key.currency0 : key.currency1, cout = zfo ? key.currency1 : key.currency0;
        const nativeIn = cin === ZERO;
        if (i === 0 && !inRouter && !nativeIn) {
          // first leg, paid by you (through Permit2)
          v4.addAction(A.SWAP_EXACT_IN_SINGLE, [{ poolKey: key, zeroForOne: zfo, amountIn: q.main.toString(), amountOutMinimum: min.toString(), hookData: '0x' }]);
          v4.addAction(A.SETTLE_ALL, [cin, q.main.toString()]);
        } else {
          // paid from what the router holds (ETH sent with the transaction, or the previous leg's output)
          v4.addAction(A.SETTLE, [cin, (i === 0 ? q.main : BAL).toString(), false]);
          v4.addAction(A.SWAP_EXACT_IN_SINGLE, [{ poolKey: key, zeroForOne: zfo, amountIn: '0', amountOutMinimum: min.toString(), hookData: '0x' }]);
        }
        if (last) v4.addAction(A.TAKE_ALL, [cout, min.toString()]);
        else v4.addAction(A.TAKE, [cout, ADDRESS_THIS, '0']);
        p.addCommand(CT.V4_SWAP, [v4.finalize()]);
        inRouter = true;
      }
    });
    return p;
  }
  const UR_ABI = ['function execute(bytes commands,bytes[] inputs,uint256 deadline) payable'];

  // ---------- wallet (MetaMask or any injected Ethereum wallet) ----------
  let ACC = null, signer = null, bp = null;
  async function connect() {
    if (!window.ethereum) throw new Error('No Ethereum wallet found. Install MetaMask, then reload this page.');
    await kit();
    if (window.TermsGate && !(await window.TermsGate.connect())) return null;
    const accs = await window.ethereum.request({ method: 'eth_requestAccounts' });
    if (!accs || !accs[0]) throw new Error('MetaMask did not share an account.');
    await mainnet();
    bp = new K.ethers.BrowserProvider(window.ethereum, 'any');
    signer = await bp.getSigner(); ACC = await signer.getAddress();
    return ACC;
  }
  async function mainnet() {
    const id = await window.ethereum.request({ method: 'eth_chainId' });
    if (id !== '0x1') {
      try { await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] }); }
      catch (e) { throw new Error('Switch MetaMask to Ethereum Mainnet to swap here.'); }
    }
  }
  const erc20 = (a, r) => new K.ethers.Contract(a, ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'], r);
  async function balanceOf(sym) { if (!ACC) return null; return sym === 'ETH' ? await ro.getBalance(ACC) : await erc20(T[sym].addr, ro).balanceOf(ACC); }

  // ---------- UI ----------
  let FROM = 'ETH', TO = 'vKOIN', Q = null, seq = 0, timer = null;
  const slipBps = () => BigInt(Math.round(Math.min(20, Math.max(0.1, +($('slip') && $('slip').value) || 0.5)) * 100));
  const opts = sel => Object.keys(T).map(s => `<option ${s === sel ? 'selected' : ''}>${s}</option>`).join('');
  function paint() {
    $('eFrom').innerHTML = opts(FROM); $('eTo').innerHTML = opts(TO);
  }
  async function render() {
    const my = ++seq;
    const amt = toRaw($('eIn').value, T[FROM].dec);
    $('eOut').value = ''; Q = null;
    if (!CFG.ethFeeTo) { $('eGo').disabled = true; $('eGo').textContent = 'Opening soon'; $('eInfo').innerHTML = '<span>Status</span><b>Ethereum swaps open once the fee address is set</b>'; }
    if (amt <= 0n) { $('eInfo').innerHTML = ''; if (CFG.ethFeeTo) { $('eGo').disabled = !!ACC; $('eGo').textContent = ACC ? 'Enter an amount' : 'Connect MetaMask'; } return; }
    $('eInfo').innerHTML = '<span>Route</span><b>Finding the best Uniswap price…</b>';
    try {
      await kit();
      const q = await bestQuote(FROM, TO, amt);
      if (my !== seq) return;
      if (!q) { $('eInfo').innerHTML = '<span>Route</span><b class="warn">No route right now</b>'; return; }
      Q = q;
      const min = q.out * (10000n - slipBps()) / 10000n;
      $('eOut').value = fmt(q.out, T[TO].dec, 8);
      const legs = q.best.map(l => (l.v === 3 ? `${l.path.join(' → ')} <span class="mute">(Uniswap v3)</span>` : `${legIn(l)} → ${legOut(l)} <span class="mute">(Uniswap v4, 1%)</span>`)).join(', then ');
      $('eInfo').innerHTML = `<span>Route</span><b style="white-space:normal;text-align:right">${legs}</b>
        <span>Aggregator fee</span><b>0.1% · ${fmt(q.fee, T[FROM].dec)} ${FROM}${FROM !== 'ETH' && q.feeEth ? ` <span class="mute">(≈ ${fmt(q.feeEth, 18, 6)} ETH)</span>` : ''}</b>
        <span>Minimum you get</span><b>${fmt(min, T[TO].dec, 8)} ${TO}</b>
        <span>Network cost</span><b>paid in ETH, shown by MetaMask</b>
        <span>Tokens</span><b><span class="okTag">✓ official addresses</span> <a href="tokens.html" target="_blank">check</a></b>`;
      if (CFG.ethFeeTo) { $('eGo').disabled = false; $('eGo').textContent = ACC ? `Swap ${FROM} → ${TO}` : 'Connect MetaMask'; }
    } catch (e) { if (my === seq) $('eInfo').innerHTML = `<span>Route</span><b class="warn">${esc(e.shortMessage || e.message || e)}</b>`; }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(render, 450); };

  async function bal() {
    if (!ACC) { $('eBal').textContent = ''; return; }
    try { const b = await balanceOf(FROM); $('eBal').textContent = `Balance: ${fmt(b, T[FROM].dec)} ${FROM} · ${ACC.slice(0, 6)}…${ACC.slice(-4)}`; } catch (e) {}
  }

  async function swap() {
    if (!ACC) { await connect(); await bal(); return render(); }
    if (!CFG.ethFeeTo || !K.ethers.isAddress(CFG.ethFeeTo)) throw new Error('Ethereum swaps are not open yet.');
    await mainnet();
    const amt = toRaw($('eIn').value, T[FROM].dec);
    const q = await bestQuote(FROM, TO, amt); // fresh quote at the moment you press Swap
    if (!q) throw new Error('No route right now.');
    const have = await balanceOf(FROM);
    if (have < amt) throw new Error(`Not enough ${FROM}: you have ${fmt(have, T[FROM].dec)}.`);
    const min = q.out * (10000n - slipBps()) / 10000n;
    const toast = (window.AFP && AFP.toast) || ((m) => console.log(m));
    const step = (t) => { $('eSteps').innerHTML = t; };
    const ethIn = FROM === 'ETH';
    // approvals: exact amount to Permit2, then Permit2 -> Universal Router for this amount, expiring in 30 min
    if (!ethIn) {
      const tok = erc20(T[FROM].addr, signer);
      const a = await erc20(T[FROM].addr, ro).allowance(ACC, C.PERMIT2);
      if (a < amt) {
        if (FROM === 'USDT' && a > 0n) { step('Step 1 of 3: USDT needs its old approval reset to 0 first. Confirm in MetaMask…'); await (await tok.approve(C.PERMIT2, 0n)).wait(); }
        step(`Step 1 of 3: approve exactly ${fmt(amt, T[FROM].dec)} ${FROM} for Uniswap's Permit2 contract. Confirm in MetaMask…`);
        await (await tok.approve(C.PERMIT2, amt)).wait();
      }
      const p2 = new K.ethers.Contract(C.PERMIT2, ['function allowance(address,address,address) view returns (uint160 amount,uint48 expiration,uint48 nonce)', 'function approve(address token,address spender,uint160 amount,uint48 expiration)'], signer);
      const cur = await p2.allowance(ACC, T[FROM].addr, C.UR);
      const now = Math.floor(Date.now() / 1000);
      if (cur.amount < amt || Number(cur.expiration) < now + 120) {
        step(`Step 2 of 3: let Uniswap's router use exactly ${fmt(amt, T[FROM].dec)} ${FROM} for the next 30 minutes. Confirm in MetaMask…`);
        await (await p2.approve(T[FROM].addr, C.UR, amt, now + 1800)).wait();
      }
    }
    const plan = buildPlan(q, min, CFG.ethFeeTo);
    const ur = new K.ethers.Contract(C.UR, UR_ABI, signer);
    const deadline = Math.floor(Date.now() / 1000) + 1200;
    const value = ethIn ? amt : 0n;
    const data = ur.interface.encodeFunctionData('execute', [plan.commands, plan.inputs, deadline]);
    // simulate first: if it would fail, stop here (nothing sent, nothing spent)
    step('Checking the swap with a simulation…');
    try { await ro.call({ from: ACC, to: C.UR, data, value }); }
    catch (e) { step(''); throw new Error('The swap would fail right now (' + (e.shortMessage || e.reason || 'reverted') + '). Nothing was sent. Try again, or raise the slippage limit.'); }
    step(`${ethIn ? '' : 'Step 3 of 3: '}swap ${fmt(amt, T[FROM].dec)} ${FROM} for at least ${fmt(min, T[TO].dec, 8)} ${TO}. Confirm in MetaMask…`);
    const tx = await signer.sendTransaction({ to: C.UR, data, value });
    step(`Sent. Waiting for Ethereum to confirm… <a href="https://etherscan.io/tx/${tx.hash}" target="_blank" rel="noopener">view</a>`);
    const rc = await tx.wait();
    step(rc && rc.status === 1 ? `Done: swapped ${fmt(amt, T[FROM].dec)} ${FROM} → ${TO}. <a href="https://etherscan.io/tx/${tx.hash}" target="_blank" rel="noopener">View on Etherscan</a>` : 'The swap did not go through (the price moved past your limit). Nothing was traded except network cost.');
    toast('Ethereum swap confirmed', 'ok');
    $('eIn').value = ''; await bal(); render();
  }

  // ---------- page wiring ----------
  document.addEventListener('DOMContentLoaded', () => {
    if (!$('swapE')) return;
    // Hidden from the public until MetaMask's site check clears this domain (it showed a phishing warning on
    // bawcejawn.github.io). Open with ?eth=1 to test. Set POOLS_CONFIG.ethPublic = true to show it to everyone.
    const q0 = new URLSearchParams(location.search);
    if (!CFG.ethPublic && q0.get('eth') !== '1') { const t = $('netTabs'); if (t) t.hidden = true; return; }
    paint();
    const tabs = document.querySelectorAll('#netTabs button');
    const show = n => { for (const b of tabs) b.classList.toggle('on', b.dataset.n === n); $('swapK').hidden = n !== 'k'; $('swapE').hidden = n !== 'e'; if (n === 'e') { render(); bal(); } };
    for (const b of tabs) b.onclick = () => show(b.dataset.n);
    const fix = changed => { if (FROM === TO || (FROM !== 'vKOIN' && TO !== 'vKOIN')) { if (changed === 'from') TO = FROM === 'vKOIN' ? 'ETH' : 'vKOIN'; else FROM = TO === 'vKOIN' ? 'ETH' : 'vKOIN'; } paint(); };
    $('eFrom').onchange = () => { FROM = $('eFrom').value; fix('from'); bal(); schedule(); };
    $('eTo').onchange = () => { TO = $('eTo').value; fix('to'); schedule(); };
    $('eFlip').onclick = () => { [FROM, TO] = [TO, FROM]; paint(); $('eIn').value = ''; bal(); render(); };
    $('eIn').addEventListener('input', schedule);
    $('eMax').onclick = async () => { const b = await balanceOf(FROM); if (b == null) return; let x = b; if (FROM === 'ETH') x = x > 3n * 10n ** 15n ? x - 3n * 10n ** 15n : 0n; $('eIn').value = String(Number(x) / 10 ** T[FROM].dec); render(); };
    const run = async () => { $('eGo').disabled = true; try { await swap(); } catch (e) { $('eSteps').innerHTML = `<span class="warn">${esc(e.shortMessage || e.message || e)}</span>`; } finally { $('eGo').disabled = false; } };
    $('eGo').onclick = run;
    if (window.ethereum && window.ethereum.on) { window.ethereum.on('accountsChanged', a => { ACC = a && a[0] ? K && K.ethers.getAddress(a[0]) : null; if (ACC && bp) bp.getSigner().then(s => { signer = s; }); bal(); render(); }); }
    if (q0.get('net') === 'ethereum' || q0.get('eth') === '1') show('e');
  });
  window.EthSwap = { routes, bestQuote: (...a) => kit().then(() => bestQuote(...a)), buildPlan: (...a) => buildPlan(...a), C, T };
})();
