// Launch a pair (launch.html forwards to ./?view=launch, see js/views.js). Carl's rules (2026-12-06, js/launch-rules.js):
// - one side is KOIN or a token on the official list (js/official-tokens.js); the other side must pass the token check
//   (Koinos Tools launch template with its code locked, or on the "Verified by owner" list, or official);
// - the pool is created by the owner only (the pool contract allows nothing else): the launcher checks the token here
//   and sends the owner a link to this same page; with the owner wallet connected the page offers "Create this pool"
//   (empty, at the launch fee, 1%);
// - the launcher's first deposit sets the price. It must be worth at least 10,000 KOIN on the base side, and it is locked
//   forever (Carl, 2026-12-31; both in js/launch-rules.js SETTINGS) in the liquidity lock contract (contracts/sharelock);
//   the owner wallet may add any amount, without a lock:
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
  const LOCKS_CLOSED = 'This deposit needs a lock, and the liquidity lock contract is not live yet (new locks are paused while a safer one is built). New pairs can be launched once it is live.';
  // the lock contract new locks may go to, or '' (none set, or retired)
  const openShareLock = a => (isAddr(a) && !RETIRED_SHARELOCKS.includes(String(a)) ? String(a) : '');

  // ---------- pure parts ----------
  // the link's token and base, only if they are addresses (nothing else from the address bar is used)
  function parseLink(search) {
    let q; try { q = new URLSearchParams(search || ''); } catch (e) { q = new URLSearchParams(''); }
    const token = q.get('token'), base = q.get('base');
    return { token: isAddr(token) ? token : '', base: isAddr(base) ? base : '' };
  }
  // ---- pair requests (Carl 2026-12-08: new pairs stay request-only; the request carries every detail he needs) ----
  // Everything in a request comes from a stranger's link: it is only ever shown as text (escaped), never run, and it
  // decides nothing. The token and base are re-checked on the chain when the link is opened; the amounts and the lock
  // are a plan, not a promise (the real deposit is checked again on this page).
  const REQ_LOCKS = ['0', '90', '180', '365', 'life'];
  const REQ_MAX = { name: 60, contact: 80, note: 400, site: 120 };
  const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const amountOk = v => /^\d{1,15}(\.\d{1,18})?$/.test(String(v || ''));
  function siteOk(v) {
    const t = String(v || '').trim();
    if (!t || t.length > REQ_MAX.site || !/^https:\/\/[^\s<>"']+$/i.test(t)) return '';
    try { const u = new URL(t); return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password ? u.href : ''; } catch (e) { return ''; }
  }
  function parseRequest(search) {
    let q; try { q = new URLSearchParams(search || ''); } catch (e) { q = new URLSearchParams(''); }
    const { token, base } = parseLink(search);
    const amtBase = amountOk(q.get('ab')) ? q.get('ab') : '', amtTok = amountOk(q.get('at')) ? q.get('at') : '';
    const lock = REQ_LOCKS.includes(q.get('lock')) ? q.get('lock') : '';
    const r = { token, base, amtBase, amtTok, lock, name: clean(q.get('name'), REQ_MAX.name), site: siteOk(q.get('site')), contact: clean(q.get('contact'), REQ_MAX.contact), note: clean(q.get('note'), REQ_MAX.note) };
    r.isRequest = !!(token && base && (amtBase || amtTok || lock || r.name || r.site || r.contact || r.note));
    return r;
  }
  function requestUrl(r) {
    if (!isAddr(r.token) || !isAddr(r.base)) throw new Error('Pick the base and paste the token address first.');
    const q = new URLSearchParams({ token: r.token, base: r.base });
    if (r.amtBase) { if (!amountOk(r.amtBase)) throw new Error('The base amount is not a plain number.'); q.set('ab', r.amtBase); }
    if (r.amtTok) { if (!amountOk(r.amtTok)) throw new Error('The token amount is not a plain number.'); q.set('at', r.amtTok); }
    if (r.lock) { if (!REQ_LOCKS.includes(String(r.lock))) throw new Error('Pick a lock.'); q.set('lock', String(r.lock)); }
    if (r.site) { const s = siteOk(r.site); if (!s) throw new Error('The website must start with https://'); q.set('site', s); }
    for (const k of ['name', 'contact', 'note']) { const v = clean(r[k], REQ_MAX[k]); if (v) q.set(k, v); }
    return 'https://afewpools.com/launch.html?' + q.toString();
  }
  // the email for a request: a plain-text summary plus the link (mailto only; the address is the site's own setting)
  function requestMail(to, r, baseSym, tokSym) {
    if (!/^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(String(to || ''))) return '';
    const lk = lockFromParam(r.lock);
    const body = [`Pair: ${baseSym} / ${tokSym}`, `Token: ${r.token}`, `Plans to add: ${r.amtBase || '?'} ${baseSym} + ${r.amtTok || '?'} ${tokSym}`,
      `Lock: ${lk === null ? 'not given' : lk === Infinity ? 'lifetime' : lk === 0 ? 'no lock' : lk + ' days'}`, `Project: ${clean(r.name, REQ_MAX.name) || 'not given'}`,
      `Website: ${siteOk(r.site) || 'not given'}`, `Contact: ${clean(r.contact, REQ_MAX.contact) || 'not given'}`, `Note: ${clean(r.note, REQ_MAX.note) || 'none'}`, '', `Open the request: ${requestUrl(r)}`].join('\n');
    return `mailto:${to}?subject=${encodeURIComponent(`Pair request: ${baseSym}/${tokSym}`)}&body=${encodeURIComponent(body)}`;
  }
  // what the page offers after a check: 'refuse' | 'request' (+ create for the owner) | 'deposit' | 'live'
  function launchStep({ ok, blocked, state, wallet, owner, viewingRequest }) {
    if (!ok && (blocked || state !== 'none')) return { step: 'refuse', create: false, form: false };
    if (state === 'none') {
      const isOwner = !!(wallet && owner && wallet === owner);
      return { step: 'request', create: !!(ok && isOwner), form: !(isOwner && viewingRequest) };
    }
    return { step: state === 'empty' ? 'deposit' : state === 'own' ? 'own' : state === 'dust' ? 'dust' : 'live', create: false, form: false };
  }
  // official tokens without a tax note: only these may be the base of a new pair
  const untaxed = list => (list || []).filter(t => t && Number(t.taxBps || 0) === 0);
  const lockFromParam = v => (v === 'life' ? Infinity : v === '' || v == null ? null : Number(v));
  const lockParam = d => (d === Infinity ? 'life' : String(d));
  const requestLink = (token, base) => `https://afewpools.com/launch.html?token=${encodeURIComponent(token)}&base=${encodeURIComponent(base)}`;
  // the deposit's worth in KOIN, counted on the base side only (Carl: 10,000 KOIN plus the other token); baseAmount = the
  // amount actually sent, as a plain number
  function koinWorth(baseIsKoin, baseAmount, pxBase, pxKoin, depthKoin) {
    const a = Number(baseAmount);
    if (!(a > 0)) return 0;
    if (baseIsKoin) return a;
    // a non-KOIN base is priced from pool prices that a swap made just before could move: count only 80% of it
    if (!(pxBase > 0 && pxKoin > 0)) return null; // null: no price, can't tell
    const w = a * pxBase / pxKoin * 0.8;
    // AB-112: the pool that priced the base must hold at least that much KOIN. A thin pool (10 KOIN) pushed up by a
    // swap could otherwise claim any worth; to claim W KOIN here, W KOIN has to sit in the pricing pool.
    if (depthKoin !== undefined && !(Number(depthKoin) >= w)) return null;
    return w;
  }
  // the locks the launcher may pick: the required one or any longer one (0 = no lock, Infinity = lifetime)
  function lockChoices(requiredDays) {
    const all = [0, 90, 180, 365, Infinity];
    return all.filter(d => d >= requiredDays);
  }
  // a lock of a year or more gets two days extra, so "at least 12 months" stays true over a leap day and a slow clock
  const unlockMs = (days, now) => (days === Infinity ? '0' : String(Math.floor(now + (days >= 365 ? days + 2 : days) * DAY)));
  const isqrt = n => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  // shares an EMPTY pool mints for a first deposit (the pool contract: floor(sqrt(a*b)) - 1000 locked for good)
  const firstShares = (a, b) => { const r = isqrt(a * b); return r > 1000n ? r - 1000n : 0n; };
  // The calls of the launcher's first deposit, in order. p = { wallet, pool, base, token, amtBase, amtTok (BigInt raw),
  // lockDays (0 | days | Infinity), lockBps (how much of the new shares is locked, rounded up), shareLock, listingFeeKoin, feeTo, koin, now }. Throws when it can't be done safely.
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
    let locked = 0n;
    if (p.lockDays) {
      if (!openShareLock(p.shareLock)) throw new Error(LOCKS_CLOSED);
      if (!(p.lockDays === Infinity || (p.lockDays > 0 && p.lockDays <= 36500))) throw new Error('Pick a lock length.');
      if (!(Number.isInteger(p.lockBps) && p.lockBps > 0 && p.lockBps <= 10000)) throw new Error('The share to lock is not set.');
      locked = (shares * BigInt(p.lockBps) + 9999n) / 10000n;
      calls.push({ to: 'lock', fn: 'lock', args: { from: p.wallet, token_a: p.base, token_b: p.token, shares: locked.toString(), unlock_ms: unlockMs(p.lockDays, p.now), ...(p.lockDays === Infinity ? { confirm_lifetime: true } : {}) } });
    }
    const fee = Number(p.listingFeeKoin || 0);
    if (fee > 0) {
      if (!isAddr(p.feeTo) || !isAddr(p.koin)) throw new Error('The listing fee wallet is not set.');
      calls.push({ to: 'koin', fn: 'transfer', args: { from: p.wallet, to: p.feeTo, value: String(BigInt(Math.round(fee * 1e8))) } });
    }
    return { calls, shares, locked };
  }
  // what the page says about the pool: none (ask the owner), empty (first deposit), live (add on the Pools page)
  // 'dust' (AB-071): someone put a speck into the empty pool from outside the site (below 1 whole base token) to skip the
  // launch minimum and lock, or to block the launch. The Pools page keeps refusing non-owner deposits to it, and the
  // Launch page asks the launcher to tell the owner. (A contract rule for the first deposit is queued for the next
  // pool version.)
  // info is get_pool({ token_a: base, token_b: token }): reserve_a is the base side (every base has 8 decimals); less
  // than 1 whole base token is dust (the launch minimum is far above it)
  // AB-071 rest: with koinPerBase (the base token's chain KOIN price; 1 for KOIN) the rule is the Pools page's: 'dust'
  // until the base side is worth half the launch minimum (openFloor: room for a price drop after the launch), and with no
  // price it stays 'dust' (fail closed). Known limit: a launched pool whose base side later falls below that counts as 'dust' again,
  // so outside deposits go back through the owner; funds are never at risk.
  const LAUNCH_DUST_BASE = 100000000n;
  function poolState(info, koinPerBase, floor = 5000) {
    if (!info || !info.exists) return 'none';
    if (BigInt(info.total_shares || 0) === 0n && BigInt(info.reserve_a || 0) === 0n && BigInt(info.reserve_b || 0) === 0n) return 'empty';
    if (koinPerBase === undefined) return BigInt(info.reserve_a || 0) < LAUNCH_DUST_BASE ? 'dust' : 'live';
    const worth = Number(BigInt(info.reserve_a || 0)) / 1e8 * Number(koinPerBase);
    return !(Number(koinPerBase) > 0) || worth < floor ? 'dust' : 'live';
  }
  // A Few Pools' own pool (js/launch-rules.js ownersPool) is no launch: 'own' while it is empty, else 'live'. null = look on
  const ownState = (info, ownersPool) => (info && info.exists && ownersPool(Number(info.fee_bps)) ? (BigInt(info.total_shares || 0) === 0n ? 'own' : 'live') : null);
  const core = { ownState, withTax, parseLink, requestLink, parseRequest, requestUrl, lockFromParam, lockParam, requestMail, launchStep, untaxed, REQ_MAX, koinWorth, lockChoices, unlockMs, firstShares, planDeposit, poolState, DAY, RETIRED_SHARELOCKS, openShareLock };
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
    // a copy of a token already launched here is refused too, not only a copy of an official token (AB-075)
    const launched = Object.values((A() && A().T) || {}).filter(k => k && isAddr(k.id) && k.id !== t.id && !officialIds().includes(k.id)).map(k => ({ sym: String(k.sym).split('·')[0], id: k.id }));
    return S2.blockReason({ sym: t.sym, id: t.id, official: false, listed: false }, [...official().map(o => ({ sym: o.sym, id: o.id })), ...launched]);
  };
  const lockName = d => (d === Infinity ? 'Lifetime (never unlocks)' : d === 0 ? 'No lock' : d === 365 ? '12 months' : d + ' days');
  const lockRule = need => need.days === Infinity
    ? `${need.bps === 10000 ? 'All' : need.bps / 100 + '%'} of it is locked forever: you can never take ${need.bps === 10000 ? 'it' : 'that part'} out again, nor the trading fees it collects.`
    : `${need.bps / 100}% of it is locked for ${lockName(need.days)} or longer; the rest stays yours to move.`;
  const lockNeeds = days => (days === Infinity ? 'a lock that never ends' : `a lock of ${lockName(days)} or longer`);
  function say(html, bad) { const n = $('lnNote'); n.innerHTML = html; n.classList.toggle('bad', !!bad); }

  // reads the raw on-chain symbol (lookupToken cleans it, which would hide look-alike letters)
  async function rawSymbol(id) {
    try { const c = new window.Contract({ id, abi: window.utils.tokenAbi, provider: A().provider }); return String(((await c.functions.symbol()).result || {}).value || ''); } catch (e) { return ''; }
  }
  async function check() {
    const my = ++S.seq;
    const base = $('lnBase').value, token = $('lnToken').value.trim();
    $('lnDeposit').hidden = true; $('lnRequest').hidden = true; $('lnCreate').hidden = true; $('lnLinkBox').hidden = true; $('lnReqView').hidden = true;
    S.check = null; S.state = ''; S.lock = null;
    const pair = L().checkPair(base, token, untaxed(official()).map(t => t.id));
    if (!pair.ok) { say(esc(pair.reason), true); return; }
    say('Checking the token on the chain…');
    let r;
    try { r = await readAll(base, token); } catch (e) {
      if (my !== S.seq) return;
      say('Could not read this token from the chain just now. Check the address and try again.', true); // never leave "Checking..." on the page
      throw e; // guarded() shows the reason
    }
    if (my !== S.seq) return; // a newer check started meanwhile
    S = { ...S, base, token, tok: r.tok, check: r.res, state: r.state, lock: r.lock || null, tax: r.tax, who: A().wallet || '' };
    const res = r.res, tok = r.tok;
    const kind = { official: 'Official token', owner: 'Verified by A Few Pools', template: 'Koinos Tools launch token, code locked' }[res.kind] || 'Not accepted';
    const lines = [`<b>${esc(tok.sym)}</b> · ${esc(token)} · ${tok.dec} decimals`, `Check: <b>${esc(kind)}</b>`]
      .concat(res.problems.map(p => '✗ ' + esc(p)), res.notes.map(n => '• ' + esc(n)));
    paintRequestView(res, tok);
    const st = launchStep({ ok: res.ok, blocked: !!r.blocked, state: S.state, wallet: A().wallet || '', owner: CFG.owner || '', viewingRequest: REQ.isRequest && REQ.token === token && REQ.base === base });
    if (st.step === 'refuse') { say(lines.join('<br>') + '<br>This token can not be launched here.', true); return; }
    if (st.step === 'request') {
      lines.push(res.ok
        ? 'There is no pool for this pair yet. A Few Pools opens it (empty, ' + (L().SETTINGS.launchFeeBps / 100) + '% trading fee) after a look at your request. Fill in the request below and send us the link; once the pool exists, come back here and add the first liquidity right away.'
        : 'This token does not pass the automatic check, so it can only be opened if A Few Pools checks it by hand and adds it to the verified list. A token with a buy tax or a sell tax is not accepted. You can still send a request below.');
      paintRequest();
      $('lnRequest').hidden = !st.form;
      $('lnCreate').hidden = !st.create;
      say(lines.join('<br>'), !res.ok);
      return;
    } else if (st.step === 'deposit') {
      lines.push('The pool exists and is empty: your first deposit sets its price.');
      $('lnDeposit').hidden = false; paintDeposit();
    } else if (st.step === 'own') {
      lines.push('This pool was opened by A Few Pools itself and is still empty. Anyone can add the first liquidity on the <a href="./#trade">Pools page</a>, with no minimum and no lock. That first deposit sets the starting price.');
    } else if (st.step === 'dust') {
      lines.push('This pool holds less than the site needs for a launched pool: either someone put a small amount in from outside the site, or a launched pool shrank (its price fell or liquidity was taken out). It can not be launched the normal way. Nothing was sent. The site can not undo that: until a first-deposit rule is added to the pool contract (planned for its next version), this pair can not be launched here and the pool stays closed to other deposits on the site. Tell the A Few Pools owner.');
    } else if (S.lock && !S.lock.covered) {
      // AB-117: liquidity went in without the required lock (straight from a wallet, not through this page)
      lines.push('This pool has liquidity, but it was added without the lock the launch rules require (' + esc(S.lock.reason) + ') Its launcher could take that liquidity out at any time, so the site marks it "Not locked" and does not add to it or trade through it. If you launched it, lock the part the rules ask for (or tell the A Few Pools owner).');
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
    const res = L().checkToken({ ...info, official: officialIds().includes(token), taxBps: (official().find(t => t.id === token) || {}).taxBps, blocked }, L().SETTINGS, L().OWNER_VERIFIED);
    const st = info.settings || {};
    const bt = official().find(t => t.id === base), T = A().T || {};
    // same rule as the Pools page (AB-071); AB-220: the price counts only from a pool at least that deep in KOIN (a new first deposit needs a deeper one: koinWorth)
    const priced = bt && A().chainKoin && T[bt.sym] && T[bt.sym].id === base && (!A().chainKoinDepth || A().chainKoinDepth(bt.sym) >= L().openFloor());
    const kpb = !bt ? 0 : base === (T.KOIN || {}).id ? 1 : (priced ? A().chainKoin(bt.sym) : 0);
    // AB-117: a pool with liquidity counts as launched only when its locks meet the launch rule (the Pools page's check)
    const known = (A().pools || []).find(p => T[p.A] && T[p.B] && ((T[p.A].id === base && T[p.B].id === token) || (T[p.A].id === token && T[p.B].id === base)));
    const lock = known && A().lockState ? A().lockState(known) : null;
    return { tok, res, blocked: blocked || (res.taxed ? 'It has a buy or sell tax.' : null), lock, state: ownState(pool, L().ownersPool) || (lock && lock.ownerOpened ? 'live' : poolState(pool, kpb, L().openFloor())), tax: Math.max(Number(st.buy_tax_bps || 0), Number(st.sell_tax_bps || 0)) };
  }

  function baseTok() { return official().find(t => t.id === S.base) || null; }
  function depositState() {
    const b = baseTok(); if (!b || !S.tok) return null;
    const T = A().T, koinId = (T.KOIN || {}).id;
    const raw = (v, dec) => { try { return A().toRaw(v, dec); } catch (e) { return 0n; } };
    const amtBase = raw($('lnAmtBase').value, b.dec), amtTok = raw($('lnAmtTok').value, S.tok.dec);
    const px = (sym, id) => { try { return T[sym] && T[sym].id === id && A().chainKoin ? A().chainKoin(sym) : 0; } catch (e) { return 0; } }; // AB-112: KOIN per token read from the chain (pool reserves), never the KoinDX API
    const dk = sym => { try { return A().chainKoinDepth ? A().chainKoinDepth(sym) : 0; } catch (e) { return 0; } }; // KOIN in the pool that priced it
    const worth = koinWorth(S.base === koinId, A().fromRaw(amtBase, b.dec), px(b.sym, b.id), px('KOIN', koinId), dk(b.sym));
    const need = worth === null ? { ok: false, reason: 'No price for ' + b.sym + ' right now from a pool deep enough to back this amount, so the KOIN worth can not be counted. Use KOIN as the base, or try again later.' } : L().requiredLock(worth, L().SETTINGS);
    // the owner opens a pool with no minimum and no lock (Carl, 2026-12-31)
    if (A().wallet && A().wallet === CFG.owner) return { b, amtBase, amtTok, worth, need: { ok: true, days: 0, bps: L().SETTINGS.lockBps, reason: '' } };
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
      ? `Worth about ${w} KOIN on the ${d.b.sym} side. ${d.need.days === 0 ? 'You are the owner: no minimum and no lock needed (you may still choose a lock). But this pool was made as a launch for someone else: without the forever lock it stays closed to others on the site until you change its fee in "Pool fees" on the Owner page. For a pool of your own, use "Create a pool" there.' : lockRule(d.need)}${d.need.days && !lockOpen ? ' New locks are paused while a safer lock contract is built, so this deposit can be made once it is live.' : ''}`
      : (d.need.reason || 'Not enough.');
    $('lnGo').disabled = !d.need.ok || S.busy || !(d.amtBase > 0n && d.amtTok > 0n) || ((pickedDays() > 0 || d.need.days > 0) && !lockOpen);
  }
  const pickedDays = () => { const v = $('lnLock').value; return v === 'life' ? Infinity : Number(v || 0); };

  // ---------- pair requests ----------
  // the request this page was opened with (from the address bar); shown as plain text only
  let REQ = parseRequest('');
  function paintRequestView(res, tok) {
    const b = baseTok();
    if (!REQ.isRequest || REQ.token !== S.token || REQ.base !== S.base) { $('lnReqView').hidden = true; return; }
    const lk = lockFromParam(REQ.lock);
    const rows = [
      ['Pair', `${b ? b.sym : '?'} / ${tok.sym}`],
      ['Token check', res.ok ? 'Passes' : 'Does not pass (needs a check by hand)'],
      ['Plans to add', `${REQ.amtBase || '?'} ${b ? b.sym : ''} + ${REQ.amtTok || '?'} ${tok.sym}`],
      ['Lock', lk === null ? 'Not given' : lockName(lk)],
      ['Fits the rules', fitsRules(REQ, lk)],
      ['Project', REQ.name || 'Not given'],
      ['Website', REQ.site ? REQ.site + ' (not checked; type it yourself rather than trusting it)' : 'Not given'],
      ['Contact', REQ.contact || 'Not given'],
      ['Note', REQ.note || 'None'],
    ];
    $('lnReqRows').innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
    $('lnReqView').hidden = false;
  }
  // does the requested plan meet the minimum and the required lock? (a hand-made link can claim anything)
  function fitsRules(q, lk) {
    if (!q.amtBase) return 'Unknown: no amount given';
    const b = baseTok(), T = A().T, koinId = (T.KOIN || {}).id;
    const px = (sym, id) => { try { return T[sym] && T[sym].id === id && A().chainKoin ? A().chainKoin(sym) : 0; } catch (e) { return 0; } }; // AB-112: KOIN per token read from the chain (pool reserves), never the KoinDX API
    const dk = sym => { try { return A().chainKoinDepth ? A().chainKoinDepth(sym) : 0; } catch (e) { return 0; } }; // KOIN in the pool that priced it
    const worth = b ? koinWorth(S.base === koinId, q.amtBase, px(b.sym, b.id), px('KOIN', koinId), dk(b.sym)) : null;
    if (worth === null) return 'Unknown: no price for the base right now';
    const need = L().requiredLock(worth, L().SETTINGS);
    if (!need.ok) return 'No: ' + need.reason;
    if (lk === null || lk < need.days) return `No: about ${A().fmt(worth, 2)} KOIN needs ${lockNeeds(need.days)}`;
    return `Yes: about ${A().fmt(worth, 2)} KOIN, lock ${lockName(lk)}`;
  }
  function requestState() {
    const b = baseTok(); if (!b) return null;
    const T = A().T, koinId = (T.KOIN || {}).id, v = $('lnRqBase').value.trim();
    const px = (sym, id) => { try { return T[sym] && T[sym].id === id && A().chainKoin ? A().chainKoin(sym) : 0; } catch (e) { return 0; } }; // AB-112: KOIN per token read from the chain (pool reserves), never the KoinDX API
    const dk = sym => { try { return A().chainKoinDepth ? A().chainKoinDepth(sym) : 0; } catch (e) { return 0; } }; // KOIN in the pool that priced it
    const worth = v ? koinWorth(S.base === koinId, v, px(b.sym, b.id), px('KOIN', koinId), dk(b.sym)) : 0;
    const need = !v ? null : worth === null ? { ok: false, reason: 'No price for ' + b.sym + ' right now, so the KOIN worth can not be counted yet.' } : L().requiredLock(worth, L().SETTINGS);
    return { b, worth, need };
  }
  function paintRequest() {
    const d = requestState(); if (!d || !S.tok) return;
    $('lnRqBaseLbl').textContent = d.b.sym + ' you plan to add'; $('lnRqTokLbl').textContent = S.tok.sym + ' you plan to add';
    const sel = $('lnRqLock'), was = sel.value;
    const req = d.need && d.need.ok ? d.need.days : 0;
    sel.innerHTML = lockChoices(req).map(x => `<option value="${lockParam(x)}">${lockName(x)}</option>`).join('');
    if ([...sel.options].some(o => o.value === was)) sel.value = was;
    $('lnRqRule').textContent = !d.need ? 'Enter the ' + d.b.sym + ' amount to see the lock the rules need.'
      : d.need.ok ? `Worth about ${A().fmt(d.worth, 2)} KOIN on the ${d.b.sym} side. ${lockRule(d.need)}${d.need.days && !openShareLock(CFG.shareLock) ? ' New locks are paused while a safer lock contract is built, so this deposit can only be made once locks reopen. You can still send the request now.' : ''}`
      : (d.need.reason || 'Not enough.');
    $('lnRqRule').classList.toggle('bad', !!(d.need && !d.need.ok));
  }
  function makeRequest() {
    if (!S.tok || S.state !== 'none') throw new Error('Check the token first.');
    const d = requestState();
    if (!d || !d.need) throw new Error('Enter the amount you plan to add.');
    if (!d.need.ok) throw new Error(d.need.reason || 'The amount is under the minimum.');
    const picked = lockFromParam($('lnRqLock').value);
    if (picked === null || picked < d.need.days) { paintRequest(); throw new Error('Pick the required lock or a longer one: ' + lockName(d.need.days) + '.'); }
    if (!$('lnRqName').value.trim()) throw new Error('Enter your project name.');
    if (!$('lnRqContact').value.trim()) throw new Error('Tell us how we can reach you.');
    const r = { token: S.token, base: S.base, amtBase: $('lnRqBase').value.trim(), amtTok: $('lnRqTok').value.trim(), lock: $('lnRqLock').value, name: $('lnRqName').value, site: $('lnRqSite').value.trim(), contact: $('lnRqContact').value, note: $('lnRqNote').value };
    $('lnLink').value = requestUrl(r);
    const mail = requestMail(L().SETTINGS.requestEmail, r, (baseTok() || {}).sym || '?', S.tok.sym);
    $('lnMail').hidden = !mail; if (mail) $('lnMail').href = mail;
    $('lnLinkBox').hidden = false;
    A().toast('Your request link is ready: copy it and send it to A Few Pools.', 'ok', 4000);
  }

  async function deposit() {
    if (!A().wallet) { await A().ensureConnected(); if (!A().wallet) return; }
    const who = A().wallet;
    const d = depositState(); if (!d || !d.need.ok) throw new Error('Check the amounts first.');
    // one snapshot for the whole transaction: nothing typed or re-checked later can change these
    const base = S.base, token = S.token, tok = S.tok, b = d.b;
    const days = pickedDays();
    if (days < d.need.days) throw new Error('Pick the required lock or a longer one.');
    await A().upgradeCheck('pool'); // AB-099: no new deposit (or lock) while a pool upgrade is announced
    // read again: still the same token check, and the pool still empty
    const r = await readAll(base, token);
    if (!r.res.ok) throw new Error('The token no longer passes the check. Nothing was sent.');
    if (r.state !== 'empty') throw new Error('Someone added liquidity to this pool first, so it is no longer empty. Nothing was sent. Check it again.');
    const plan = planDeposit({ wallet: who, pool: A().CONTRACT, base, token, amtBase: d.amtBase, amtTok: d.amtTok, tokTaxBps: r.tax, lockDays: days, lockBps: L().SETTINGS.lockBps, shareLock: openShareLock(CFG.shareLock), listingFeeKoin: L().SETTINGS.listingFeeKoin, feeTo: CFG.feeTo, koin: (A().T.KOIN || {}).id, now: Date.now() });
    const rows = [['Pool', `${b.sym} / ${tok.sym}`], ['You add', `${A().fmt(A().fromRaw(d.amtBase, b.dec), 8)} ${b.sym} + ${A().fmt(A().fromRaw(d.amtTok, tok.dec), 8)} ${tok.sym}`],
      ['Starting price', `1 ${tok.sym} = ${A().fmt(A().fromRaw(d.amtBase, b.dec) / A().fromRaw(d.amtTok, tok.dec), 8)} ${b.sym}`], ['Pool shares (exact)', plan.shares.toString()], ['Lock', days ? `${plan.locked.toString()} of those shares (${L().SETTINGS.lockBps / 100}%), ${lockName(days)}` : lockName(days)]];
    if (r.tax) rows.push([tok.sym + ' tax', `up to ${r.tax / 100}% on top (the token's own rule)`]);
    if (days) rows.push(['Lock contract', CFG.shareLock], ['Unlocks', days === Infinity ? 'never' : new Date(Number(unlockMs(days, Date.now()))).toLocaleDateString()]);
    const fee = Number(L().SETTINGS.listingFeeKoin || 0); if (fee > 0) rows.push(['Listing fee', fee + ' KOIN to ' + CFG.feeTo]);
    const warn = days === Infinity ? 'A lifetime lock can never be undone: the locked shares stay in the pool for good. You can never take those tokens out.'
      : days ? 'Nobody can take locked shares out before the date: not you, not A Few Pools (as long as the pool contract is not upgraded).' : '';
    if (!(await A().review({ title: 'Add the first liquidity' + (days ? ' and lock it' : ''), intro: 'One transaction: your deposit sets the price' + (days ? ` and ${L().SETTINGS.lockBps / 100}% of the new pool shares go straight into the lock` : '') + '. If anyone deposits first, it cancels and nothing moves.', rows, warn }))) return;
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
    // read again right before sending: the first check may be minutes old
    const now = await readAll(base, token);
    if (!now.res.ok || now.blocked || now.state !== 'none') throw new Error('The token no longer passes the check, or the pool exists already. Nothing was sent.');
    if (A().wallet !== CFG.owner) throw new Error('You switched wallets while the review box was open. Nothing was sent.');
    await A().send([await A().op(A().pool, 'create_pool', { token_a: base, token_b: token, fee_bps: fee })], `Create launch pool ${b ? b.sym : ''}/${tok.sym}`);
    await check();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!$('launch') || window.AFP_VIEW !== 'launch' || !A() || !L()) return;
    $('lnBase').innerHTML = untaxed(official()).map(t => `<option value="${esc(t.id)}">${esc(t.sym)}</option>`).join('');
    const link = parseLink(location.search);
    if (link.base && untaxed(official()).some(t => t.id === link.base)) $('lnBase').value = link.base;
    if (link.token) $('lnToken').value = link.token;
    REQ = parseRequest(location.search);
    if (REQ.isRequest) { // fill the form with the request, so the sender can fix and re-make it
      $('lnRqBase').value = REQ.amtBase; $('lnRqTok').value = REQ.amtTok; $('lnRqName').value = REQ.name;
      $('lnRqSite').value = REQ.site; $('lnRqContact').value = REQ.contact; $('lnRqNote').value = REQ.note;
      if (REQ.lock) $('lnRqLock').innerHTML = `<option value="${esc(REQ.lock)}" selected></option>`;
    }
    $('lnRqMake').onclick = A().guarded(async () => makeRequest());
    $('lnRqBase').addEventListener('input', paintRequest);
    for (const id of ['lnRqBase', 'lnRqTok', 'lnRqLock', 'lnRqName', 'lnRqSite', 'lnRqContact', 'lnRqNote']) $(id).addEventListener('input', () => { $('lnLinkBox').hidden = true; });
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
