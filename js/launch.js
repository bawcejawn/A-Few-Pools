// Launch a pair (launch.html forwards to ./?view=launch, see js/views.js). Carl's rules (2026-12-06, js/launch-rules.js):
// - one side is KOIN or a token on the official list (js/official-tokens.js); the other side must pass the token check
//   (Koinos Tools launch template with its code locked, or on the "Verified by owner" list, or official);
// - the pool is created by the owner only (the pool contract allows nothing else): the launcher checks the token here
//   and sends the owner a link to this same page; with the owner wallet connected the page offers "Create this pool"
//   (empty, at the launch fee, 1%);
// - the launcher's first deposit sets the price. Under 10,000 KOIN worth on the base side it must be locked (longer the
//   less; 1,000 KOIN is the floor and needs a lifetime lock) in the liquidity lock contract (contracts/sharelock):
//   approve, add_liquidity (exact shares, so a deposit made first cancels it) and lock go in ONE transaction, so the
//   shares are never free in between;
// - an optional listing fee (SETTINGS.listingFeeKoin, 0 today) is a KOIN transfer to the fee wallet in that same
//   transaction.
// RED (it builds transactions). The pure parts are tested in tests/site/launch-page.test.js.
(function () {
  const isAddr = a => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(a || ''));
  const DAY = 86400000;
  // Audit AB-065 (2026-12-09): the live liquidity lock lets a contract running inside the launcher's own transaction
  // lock all their shares for good (lock() does not require a direct call), and it is sealed. No NEW lock goes to it;
  // its existing locks stay and work as before. A new lock contract with a direct-call rule comes after an outside check.
  const RETIRED_SHARELOCKS = Object.freeze(['14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U']);
  const LOCKS_CLOSED = 'This deposit needs a lock, and the liquidity lock contract is not live yet (new locks are paused while a safer one is built). Add 10,000 KOIN worth or more for now.';
  // the lock contract new locks may go to, or '' (none set, or retired)
  const openShareLock = a => (isAddr(a) && !RETIRED_SHARELOCKS.includes(String(a)) ? String(a) : '');

  // ---------- pure parts ----------
  // the link's token and base, only if they are addresses (nothing else from the address bar is used)
  function parseLink(search) {
    let q; try { q = new URLSearchParams(search || ''); } catch (e) { q = new URLSearchParams(''); }
    const token = q.get('token'), base = q.get('base');
    return { token: isAddr(token) ? token : '', base: isAddr(base) ? base : '' };
  }
  const requestLink = (token, base) => `https://afewpools.com/launch.html?token=${encodeURIComponent(token)}&base=${encodeURIComponent(base)}`;
  // the deposit's worth in KOIN, counted on the base side only (Carl: "10,000 KOIN for one side"); baseAmount = the
  // amount actually sent, as a plain number
  function koinWorth(baseIsKoin, baseAmount, pxBase, pxKoin) {
    const a = Number(baseAmount);
    if (!(a > 0)) return 0;
    if (baseIsKoin) return a;
    // a non-KOIN base is priced from pool prices that a swap made just before could move: count only 80% of it
    return pxBase > 0 && pxKoin > 0 ? a * pxBase / pxKoin * 0.8 : null; // null: no price, can't tell
  }
  // the locks the launcher may pick: the required one or any longer one (0 = no lock, Infinity = lifetime)
  function lockChoices(requiredDays) {
    const all = [0, 90, 180, 365, Infinity];
    return all.filter(d => d >= requiredDays);
  }
  const unlockMs = (days, now) => (days === Infinity ? '0' : String(Math.floor(now + days * DAY)));
  const isqrt = n => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  // shares an EMPTY pool mints for a first deposit (the pool contract: floor(sqrt(a*b)) - 1000 locked for good)
  const firstShares = (a, b) => { const r = isqrt(a * b); return r > 1000n ? r - 1000n : 0n; };
  // The calls of the launcher's first deposit, in order. p = { wallet, pool, base, token, amtBase, amtTok (BigInt raw),
  // lockDays (0 | days | Infinity), shareLock, listingFeeKoin, feeTo, koin, now }. Throws when it can't be done safely.
  // a launch-template token charges its tax on top of what it moves, so the approve must cover amount + tax
  const withTax = (amt, bps) => { const b = BigInt(Math.max(0, Math.min(1000, Math.floor(Number(bps) || 0)))); return amt + (amt * b + 9999n) / 10000n; };
  function planDeposit(p) {
    if (!isAddr(p.wallet) || !isAddr(p.pool) || !isAddr(p.base) || !isAddr(p.token) || p.base === p.token) throw new Error('Missing wallet, pool or token.');
    if (!(p.amtBase > 0n) || !(p.amtTok > 0n)) throw new Error('Enter both amounts.');
    const shares = firstShares(p.amtBase, p.amtTok);
    if (!shares) throw new Error('The first deposit is too small (sqrt of the two amounts must be above 1,000 units).');
    const calls = [
      { to: 'base', fn: 'approve', args: { owner: p.wallet, spender: p.pool, value: p.amtBase.toString() } },
      { to: 'token', fn: 'approve', args: { owner: p.wallet, spender: p.pool, value: withTax(p.amtTok, p.tokTaxBps).toString() } },
      { to: 'pool', fn: 'add_liquidity', args: { from: p.wallet, token_a: p.base, token_b: p.token, amount_a: p.amtBase.toString(), amount_b: p.amtTok.toString(), min_shares: shares.toString() } },
    ];
    if (p.lockDays) {
      if (!openShareLock(p.shareLock)) throw new Error(LOCKS_CLOSED);
      if (!(p.lockDays === Infinity || (p.lockDays > 0 && p.lockDays <= 36500))) throw new Error('Pick a lock length.');
      calls.push({ to: 'lock', fn: 'lock', args: { from: p.wallet, token_a: p.base, token_b: p.token, shares: shares.toString(), unlock_ms: unlockMs(p.lockDays, p.now), ...(p.lockDays === Infinity ? { confirm_lifetime: true } : {}) } });
    }
    const fee = Number(p.listingFeeKoin || 0);
    if (fee > 0) {
      if (!isAddr(p.feeTo) || !isAddr(p.koin)) throw new Error('The listing fee wallet is not set.');
      calls.push({ to: 'koin', fn: 'transfer', args: { from: p.wallet, to: p.feeTo, value: String(BigInt(Math.round(fee * 1e8))) } });
    }
    return { calls, shares };
  }
  // what the page says about the pool: none (ask the owner), empty (first deposit), live (add on the Pools page)
  function poolState(info) {
    if (!info || !info.exists) return 'none';
    return BigInt(info.total_shares || 0) === 0n && BigInt(info.reserve_a || 0) === 0n && BigInt(info.reserve_b || 0) === 0n ? 'empty' : 'live';
  }
  const core = { withTax, parseLink, requestLink, koinWorth, lockChoices, unlockMs, firstShares, planDeposit, poolState, DAY, RETIRED_SHARELOCKS, openShareLock };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }
  window.AFPLaunchPage = core;

  // ---------- the page ----------
  const $ = id => document.getElementById(id);
  const A = () => window.AFP;
  const L = () => window.AFPLaunch;
  const CFG = window.POOLS_CONFIG || {};
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const official = () => ((window.OFFICIAL_TOKENS || {}).koinos || []).filter(t => isAddr(t.id));
  const officialIds = () => official().map(t => t.id);
  let S = { base: '', token: '', tok: null, check: null, state: '', tax: 0, who: '', busy: false, seq: 0 };

  // copycats and the scam list (js/token-safety.js): a launch token whose symbol reads like an official one is refused
  const blockedWhy = t => {
    const off = officialIds().includes(t.id), S2 = window.AFPSafety;
    if (off) return null;
    if (!S2 || !S2.blockReason) return 'The token safety check did not load. Reload the page.';
    return S2.blockReason({ sym: t.sym, id: t.id, official: false, listed: false }, official().map(o => ({ sym: o.sym, id: o.id })));
  };
  const lockName = d => (d === Infinity ? 'Lifetime (never unlocks)' : d === 0 ? 'No lock' : d + ' days');
  function say(html, bad) { const n = $('lnNote'); n.innerHTML = html; n.classList.toggle('bad', !!bad); }

  // reads the raw on-chain symbol (lookupToken cleans it, which would hide look-alike letters)
  async function rawSymbol(id) {
    try { const c = new window.Contract({ id, abi: window.utils.tokenAbi, provider: A().provider }); return String(((await c.functions.symbol()).result || {}).value || ''); } catch (e) { return ''; }
  }
  async function check() {
    const my = ++S.seq;
    const base = $('lnBase').value, token = $('lnToken').value.trim();
    $('lnDeposit').hidden = true; $('lnRequest').hidden = true; $('lnCreate').hidden = true;
    S.check = null; S.state = '';
    const pair = L().checkPair(base, token, officialIds());
    if (!pair.ok) { say(esc(pair.reason), true); return; }
    say('Checking the token on the chain…');
    const r = await readAll(base, token);
    if (my !== S.seq) return; // a newer check started meanwhile
    S = { ...S, base, token, tok: r.tok, check: r.res, state: r.state, tax: r.tax, who: A().wallet || '' };
    const res = r.res, tok = r.tok;
    const kind = { official: 'Official token', owner: 'Verified by A Few Pools', template: 'Koinos Tools launch token, code locked' }[res.kind] || 'Not accepted';
    const lines = [`<b>${esc(tok.sym)}</b> · ${esc(token)} · ${tok.dec} decimals`, `Check: <b>${esc(kind)}</b>`]
      .concat(res.problems.map(p => '✗ ' + esc(p)), res.notes.map(n => '• ' + esc(n)));
    if (!res.ok) { say(lines.join('<br>') + '<br>This token can not be launched here.', true); return; }
    if (S.state === 'none') {
      lines.push('There is no pool for this pair yet. The owner creates it (empty, ' + (L().SETTINGS.launchFeeBps / 100) + '% trading fee). Send the owner the link below; once the pool exists, come back here and add the first liquidity right away.');
      $('lnLink').value = requestLink(token, base);
      $('lnRequest').hidden = false;
      $('lnCreate').hidden = !(A().wallet && A().wallet === (CFG.owner || ''));
    } else if (S.state === 'empty') {
      lines.push('The pool exists and is empty: your first deposit sets its price.');
      $('lnDeposit').hidden = false; paintDeposit();
    } else {
      lines.push('This pool already has liquidity. Add to it on the <a href="./#trade">Pools page</a>.');
    }
    say(lines.join('<br>'));
  }
  // everything the check needs, read from the chain for exactly this base and token
  async function readAll(base, token) {
    const tok = await A().lookupToken(token);
    const [info, raw, pool] = await Promise.all([L().readLaunchInfo(A().provider, window.Contract, token), rawSymbol(token), A().pool.functions.get_pool({ token_a: base, token_b: token }).then(x => x.result || {})]);
    const setSym = String((info.settings || {}).symbol || '');
    const blocked = blockedWhy({ ...tok, sym: raw || tok.sym }) || (setSym && setSym !== raw ? blockedWhy({ ...tok, sym: setSym }) : null) || (raw && !/^[\w.-]+$/.test(raw) ? 'Its symbol uses letters that can look like other letters. Not accepted.' : null);
    const res = L().checkToken({ ...info, official: officialIds().includes(token), blocked }, L().SETTINGS, L().OWNER_VERIFIED);
    const st = info.settings || {};
    return { tok, res, state: poolState(pool), tax: Math.max(Number(st.buy_tax_bps || 0), Number(st.sell_tax_bps || 0)) };
  }

  function baseTok() { return official().find(t => t.id === S.base) || null; }
  function depositState() {
    const b = baseTok(); if (!b || !S.tok) return null;
    const T = A().T, koinId = (T.KOIN || {}).id;
    const raw = (v, dec) => { try { return A().toRaw(v, dec); } catch (e) { return 0n; } };
    const amtBase = raw($('lnAmtBase').value, b.dec), amtTok = raw($('lnAmtTok').value, S.tok.dec);
    const px = (sym, id) => { try { return T[sym] && T[sym].id === id ? A().pxOf(sym) : 0; } catch (e) { return 0; } };
    const worth = koinWorth(S.base === koinId, A().fromRaw(amtBase, b.dec), px(b.sym, b.id), px('KOIN', koinId));
    const need = worth === null ? { ok: false, reason: 'No price for ' + b.sym + ' right now, so the KOIN worth can not be counted. Use KOIN as the base, or try again later.' } : L().requiredLock(worth, L().SETTINGS);
    return { b, amtBase, amtTok, worth, need };
  }
  function paintDeposit() {
    const d = depositState(); if (!d) return;
    $('lnBaseLbl').textContent = d.b.sym + ' amount'; $('lnTokLbl').textContent = S.tok.sym + ' amount';
    const sel = $('lnLock'), was = sel.value;
    const lockOpen = !!openShareLock(CFG.shareLock);
    const choices = d.need.ok ? lockChoices(d.need.days).filter(x => lockOpen || x === 0) : []; // no lock offered while locks are closed
    sel.innerHTML = choices.map(x => `<option value="${x === Infinity ? 'life' : x}">${lockName(x)}</option>`).join('');
    if ([...sel.options].some(o => o.value === was)) sel.value = was;
    const w = d.worth === null ? '?' : A().fmt(d.worth, 2);
    $('lnRule').textContent = d.need.ok
      ? `Worth about ${w} KOIN on the ${d.b.sym} side. ${d.need.days === 0 ? 'No lock needed (you may still choose one).' : 'Required lock: ' + lockName(d.need.days) + ' or longer.'}${d.need.days && !lockOpen ? ' New locks are paused while a safer lock contract is built: add 10,000 KOIN worth or more for now.' : ''}`
      : (d.need.reason || 'Not enough.');
    $('lnGo').disabled = !d.need.ok || S.busy || !(d.amtBase > 0n && d.amtTok > 0n) || ((pickedDays() > 0 || d.need.days > 0) && !lockOpen);
  }
  const pickedDays = () => { const v = $('lnLock').value; return v === 'life' ? Infinity : Number(v || 0); };

  async function deposit() {
    if (!A().wallet) { await A().ensureConnected(); if (!A().wallet) return; }
    const who = A().wallet;
    const d = depositState(); if (!d || !d.need.ok) throw new Error('Check the amounts first.');
    // one snapshot for the whole transaction: nothing typed or re-checked later can change these
    const base = S.base, token = S.token, tok = S.tok, b = d.b;
    const days = pickedDays();
    if (days < d.need.days) throw new Error('Pick the required lock or a longer one.');
    // read again: still the same token check, and the pool still empty
    const r = await readAll(base, token);
    if (!r.res.ok) throw new Error('The token no longer passes the check. Nothing was sent.');
    if (r.state !== 'empty') throw new Error('Someone added liquidity to this pool first, so it is no longer empty. Nothing was sent. Check it again.');
    const plan = planDeposit({ wallet: who, pool: A().CONTRACT, base, token, amtBase: d.amtBase, amtTok: d.amtTok, tokTaxBps: r.tax, lockDays: days, shareLock: openShareLock(CFG.shareLock), listingFeeKoin: L().SETTINGS.listingFeeKoin, feeTo: CFG.feeTo, koin: (A().T.KOIN || {}).id, now: Date.now() });
    const rows = [['Pool', `${b.sym} / ${tok.sym}`], ['You add', `${A().fmt(A().fromRaw(d.amtBase, b.dec), 8)} ${b.sym} + ${A().fmt(A().fromRaw(d.amtTok, tok.dec), 8)} ${tok.sym}`],
      ['Starting price', `1 ${tok.sym} = ${A().fmt(A().fromRaw(d.amtBase, b.dec) / A().fromRaw(d.amtTok, tok.dec), 8)} ${b.sym}`], ['Pool shares (exact)', plan.shares.toString()], ['Lock', lockName(days)]];
    if (r.tax) rows.push([tok.sym + ' tax', `up to ${r.tax / 100}% on top (the token's own rule)`]);
    if (days) rows.push(['Lock contract', CFG.shareLock], ['Unlocks', days === Infinity ? 'never' : new Date(Number(unlockMs(days, Date.now()))).toLocaleDateString()]);
    const fee = Number(L().SETTINGS.listingFeeKoin || 0); if (fee > 0) rows.push(['Listing fee', fee + ' KOIN to ' + CFG.feeTo]);
    const warn = days === Infinity ? 'A lifetime lock can never be undone: these shares stay in the pool for good. You can never take the tokens out.'
      : days ? 'Nobody can take locked shares out before the date: not you, not A Few Pools (as long as the pool contract is not upgraded).' : '';
    if (!(await A().review({ title: 'Add the first liquidity' + (days ? ' and lock it' : ''), intro: 'One transaction: your deposit sets the price' + (days ? ' and the new pool shares go straight into the lock' : '') + '. If anyone deposits first, it cancels and nothing moves.', rows, warn }))) return;
    if (A().wallet !== who) throw new Error('You switched wallets while the review box was open. Nothing was sent.');
    const Contract = window.Contract, provider = A().provider, TOKEN_ABI = window.utils && window.utils.tokenAbi;
    const target = { base: () => new Contract({ id: base, abi: TOKEN_ABI, provider }), token: () => new Contract({ id: token, abi: TOKEN_ABI, provider }), koin: () => new Contract({ id: (A().T.KOIN || {}).id, abi: TOKEN_ABI, provider }), pool: () => A().pool, lock: () => new Contract({ id: CFG.shareLock, abi: window.SHARELOCK_ABI, provider }) };
    A().addAbi(base); A().addAbi(token); if (days) A().addAbi(CFG.shareLock, window.SHARELOCK_ABI);
    const ops = [];
    for (const c of plan.calls) ops.push(await A().op(target[c.to](), c.fn, c.args));
    S.busy = true; paintDeposit();
    try { await A().send(ops, `Launch ${b.sym}/${tok.sym}: first liquidity${days ? ' + lock' : ''}`); }
    finally { S.busy = false; }
    await check();
  }

  async function create() {
    if (!A().wallet || A().wallet !== CFG.owner) throw new Error('Connect the owner wallet first.');
    if (!S.check || !S.check.ok || S.state !== 'none') throw new Error('Check the token first.');
    const fee = L().SETTINGS.launchFeeBps;
    const base = S.base, token = S.token, tok = S.tok, kind = S.check.kind, b = baseTok();
    if (!(await A().review({ title: `Create an empty ${b ? b.sym : ''}/${tok.sym} pool at ${fee / 100}%`, intro: 'Only the pool is created: no tokens leave your wallet. The launcher then adds the first liquidity (and the lock) on this page. Tell them to do it right away: until then anyone could make a tiny first deposit at a wrong price.', rows: [['Token', `${tok.sym} · ${token}`], ['Token check', kind], ['Base', `${b ? b.sym : ''} · ${base}`], ['Trading fee', fee / 100 + '%']] }))) return;
    if (A().wallet !== CFG.owner) throw new Error('You switched wallets while the review box was open. Nothing was sent.');
    await A().send([await A().op(A().pool, 'create_pool', { token_a: base, token_b: token, fee_bps: fee })], `Create launch pool ${b ? b.sym : ''}/${tok.sym}`);
    await check();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!$('launch') || window.AFP_VIEW !== 'launch' || !A() || !L()) return;
    $('lnBase').innerHTML = official().map(t => `<option value="${esc(t.id)}">${esc(t.sym)}</option>`).join('');
    const link = parseLink(location.search);
    if (link.base && officialIds().includes(link.base)) $('lnBase').value = link.base;
    if (link.token) $('lnToken').value = link.token;
    $('lnCheck').onclick = A().guarded(check);
    $('lnGo').onclick = A().guarded(deposit);
    $('lnCreateBtn').onclick = A().guarded(create);
    $('lnCopy').onclick = () => { try { navigator.clipboard.writeText($('lnLink').value); A().toast('Link copied.', 'ok', 3000); } catch (e) { $('lnLink').select(); } };
    for (const id of ['lnAmtBase', 'lnAmtTok']) $(id).addEventListener('input', paintDeposit);
    $('lnLock').addEventListener('change', paintDeposit);
    // re-check only when the connected wallet really changes (afp:wallet also fires on every refresh)
    window.addEventListener('afp:wallet', () => { const w = A().wallet || ''; if (S.check && w !== S.who && !S.busy) { S.who = w; check().catch(() => {}); } });
    if (link.token) A().guarded(check)();
  });
})();
