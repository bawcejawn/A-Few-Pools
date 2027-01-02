// User-launched pairs: the rules (Carl, 2026-12-06; plan doc "Plan: user-launched pairs and DAO voting").
// One place for the launch page, the Owner page, the pools list and the swap labels. Pure functions, no network,
// except readLaunchInfo, which only reads (contract metadata and the token's get_token_settings).
// Browser: window.AFPLaunch. Node (tests): module.exports. The bot keeps its own copy of the code list, the verified
// list and the read ABI (bot/src/launch-rules.js); a test keeps the two the same.
(function (root) {
  // Koinos Tools launch template (github.com/bawcejawn/Koinos-Tools, tools/token-launch, MIT): fixed supply (mint
  // always fails), nobody can be frozen, buy and sell tax at most 10% and only ever lowered, the pool always receives
  // what it priced (sell tax is taken on top). Only the build below is trusted: the first build (b3d5cf8e...) let owner
  // actions pass for app contracts the owner signed for, so it is left out on purpose.
  const TEMPLATE = Object.freeze({ name: 'koinos-tools-launch-token/1', code: Object.freeze(['f1e6c0ef417fec6c44ff50baf82dc7e466b1d73f4bf4760cb63570302bd33fc4']) });
  // Tokens Carl checked himself (Carl, 2026-12-06: "I can verify some tokens myself"). Each entry:
  // { sym, id, dec, taxBps: 0 (required: Carl checked that it has no buy or sell tax), code: '<64 hex: the code fingerprint Carl checked>', checked: 'YYYY-MM-DD', note }. They pass the
  // launch check, show "Verified by A Few Pools" and may be used in bot loops, but only while the token still runs
  // exactly that code (a token whose code changes after Carl checked it loses the label and leaves the loops). Add one in a pull request Carl merges. The owner can create a pair
  // without it (from the Owner page, two tokens with no tax); this list is only about what the public pages and the bot trust.
  const OWNER_VERIFIED = Object.freeze([]);
  // (Kept as a second way to open a pool; since 2026-12-31 ownersPool below opens the owner's pools by itself, so nothing needs adding.)
  // Pools the A Few Pools owner opened without the launch lock (Carl, 2026-12-21: "the owner should still be able to create
  // pools without the lock"). Each entry: { a: '<token address>', b: '<token address>', opened: 'YYYY-MM-DD' }, either
  // order; one token must be a site token. Add a pool only after the first deposit, by the owner or one of OWN_WALLETS, is on the chain. Added in a pull request Carl merges: the chain can't show who opened a pool (anyone can send the owner shares).
  // The first four: created, and first funded, by the owner wallet on 2026-12-22 (read on chain). KOIN 19GYj, UP 17t97; DRUGS
  // 1A7ix and MK 1HMmp run UP's token code (minted once, and that code never authorizes an upload).
  const OWNER_OPENED = Object.freeze([
    { a: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', b: '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', opened: '2026-12-22' }, // KOIN/DRUGS
    { a: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', b: '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca', opened: '2026-12-22' }, // KOIN/MK
    { a: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', b: '1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG', opened: '2026-12-22' }, // UP/DRUGS
    { a: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', b: '1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca', opened: '2026-12-22' }, // UP/MK
  ].map(Object.freeze));
  // Whose pool is it? The contract lets only the owner create pools, so a launch for someone else also starts as an empty
  // pool made by the owner. The Launch page creates those with launchFeeBps, a fee the Owner page never offers, and get_pool
  // tells it: that pool needs the launch minimum and the forever lock. EVERY other pool is A Few Pools' own: open to
  // everyone with no minimum and no lock, also when the owner leaves it empty (Carl, 2026-12-31). Only the owner can set a
  // pool's fee, so nobody else can take the mark off. A fee that could not be read counts as a launch (fail closed).
  // This is only the lock rule: the token checks (tax, look-alikes, code) don't look at it.
  const ownersPool = (feeBps, s = SETTINGS) => Number.isInteger(feeBps) && feeBps > 0 && Number.isInteger(s.launchFeeBps) && feeBps !== s.launchFeeBps;
  const openedByOwner = (a, b, list = OWNER_OPENED) => !!a && !!b && list.some(p => p && ((p.a === a && p.b === b) || (p.a === b && p.b === a)));
  // A Few Pools' own wallets besides the owner (Carl, 2026-12-22): on the Pools page they may fund a launch pool like the
  // owner, with no minimum and no lock. That only lets the wallet add: on this site a pool marked as a launch stays closed to everyone else's
  // deposits and to swaps until its locks meet the launch rule. Own wallets only, never a partner's or a launcher's.
  const OWN_WALLETS = Object.freeze(['18FJuoSUyrEXjWjmYzTcfd4ANPwY2vrxjR']); // the liquidity wallet
  const ownWallet = a => typeof a === 'string' && OWN_WALLETS.includes(a);
  // Carl's launch rule (2026-12-31, replaces the 5,000 KOIN, 80%, 12 months of 2026-12-21): a pool launched by someone else
  // needs 10,000 KOIN on the base side, and its INITIAL liquidity is locked forever. After that first deposit anyone adds and
  // withdraws freely (what they added). The owner may open a pool with no minimum and no lock. Amounts are KOIN worth on the base side (KOIN, or the KOIN value of an official-list token) at the
  // time of the first deposit. Change any of these with a pull request when the KOIN price moves.
  const SETTINGS = Object.freeze({
    minKoin: 10000,        // the smallest first deposit: this much KOIN (worth) plus the other token (Carl, 2026-12-31)
    refDepthKoin: 2500,    // a pool must hold this much KOIN before its price is used to check a pool A Few Pools opened
    lockBps: 10000,        // how much of the first deposit's pool shares is locked (all of it)
    lockDays: Infinity,    // for good: only a lifetime lock counts (a number = at least this many days)
    maxTaxBps: 0,          // highest buy or sell tax accepted for a new pair: none (launch rule, 2026-12-22; the template allows up to 1000)
    launchFeeBps: 101,     // trading fee of a pool launched for someone else (1.01%), and its MARK on the chain: see ownersPool
    listingFeeKoin: 0,     // none by default (Carl); the platform earns its share of the trading fee
    topPools: 10,          // how many launched pools the pools list shows before "Show all"
    requestEmail: '',      // where the Launch page's "Email my request" button sends pair requests ('' = button hidden; Carl picks the address)
  });
  // read-only ABI for the template's get_token_settings (trimmed copy of tools/token-launch/contract/launch-token-abi.json)
  const READ_ABI = {"methods":{"get_token_settings":{"argument":"token.empty_object","return":"token.token_settings","description":"Owner, taxes, tax wallet, code lock and counts of this launch token","entry_point":2230177722,"read_only":true,"entry-point":"0x84edcfba","read-only":true}},"koilib_types":{"nested":{"token":{"nested":{"empty_object":{"fields":{}},"token_settings":{"fields":{"name":{"type":"string","id":1},"symbol":{"type":"string","id":2},"decimals":{"type":"uint32","id":3},"owner":{"type":"bytes","id":4,"options":{"(koinos.btype)":"ADDRESS"}},"buy_tax_bps":{"type":"uint32","id":5},"sell_tax_bps":{"type":"uint32","id":6},"tax_to":{"type":"bytes","id":7,"options":{"(koinos.btype)":"ADDRESS"}},"code_locked":{"type":"bool","id":8},"initial_supply":{"type":"uint64","id":9,"options":{"jstype":"JS_STRING"}},"template":{"type":"string","id":10},"pool_count":{"type":"uint32","id":11},"exempt_count":{"type":"uint32","id":12},"max_tax_bps":{"type":"uint32","id":13}}}}}}}};

  const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
  const codeHex = h => String(h || '').toLowerCase().replace(/^0x/, '').replace(/^1220(?=[0-9a-f]{64}$)/, '');
  const templateCode = h => TEMPLATE.code.includes(codeHex(h));
  const verified = (id, list = OWNER_VERIFIED) => list.find(t => t && t.id === id) || null;

  // The lock a launcher must put on their first liquidity. koinWorth = KOIN worth of the base side.
  // { ok, days, bps (share of the first deposit), reason }
  function requiredLock(koinWorth, s = SETTINGS) {
    const k = Number(koinWorth);
    if (!Number.isFinite(k) || k < s.minKoin) return { ok: false, days: null, bps: s.lockBps, reason: `The first deposit must be worth at least ${s.minKoin.toLocaleString('en-US')} KOIN on the base side.` };
    return { ok: true, days: s.lockDays, bps: s.lockBps, reason: s.lockDays === Infinity ? `Lock ${s.lockBps === 10000 ? 'all' : s.lockBps / 100 + '%'} of it forever.` : `Lock ${s.lockBps / 100}% of it for at least ${lockText(s.lockDays)}.` };
  }
  const lockText = d => (d === 0 ? 'No lock' : d === Infinity ? 'Lifetime' : d === 365 ? '12 months' : `${d} days`);

  // Is `token` allowed in a launched pool, and may the bot loop through it?
  // info = { id, sym, official, blocked (reason or ''), hash (code fingerprint), uploadFlag (authorizes_upload_contract),
  //          settings (get_token_settings result or null), taxBps (the official list's own tax note, if any) }
  // -> { ok, kind: 'official' | 'owner' | 'template' | null, problems: [text], notes: [text], botOk, taxed (true: refused for its tax) }
  function checkToken(info, s = SETTINGS, list = OWNER_VERIFIED) {
    const problems = [], notes = [];
    const i = info || {};
    if (!isAddr(i.id)) return { ok: false, kind: null, problems: ['That is not a Koinos token address.'], notes, botOk: false };
    if (i.blocked) return { ok: false, kind: null, problems: [String(i.blocked)], notes, botOk: false };
    // the no-tax rule holds for every kind of token: the list's own tax note, and what the token itself reports
    const taxed = [i.taxBps, (i.settings || {}).buy_tax_bps, (i.settings || {}).sell_tax_bps, verified(i.id, list) && verified(i.id, list).taxBps !== 0 ? NaN : 0].some(x => !(Number(x ?? 0) <= s.maxTaxBps));
    if (taxed && (i.official || verified(i.id, list))) return { ok: false, kind: null, problems: ['It takes a tax on trades. A new pair needs a token with no buy tax and no sell tax.'], notes, botOk: false, taxed: true };
    if (i.official) return { ok: true, kind: 'official', problems, notes: ['On the official A Few Pools token list.'], botOk: true };
    const v = verified(i.id, list);
    if (v) {
      if (codeHex(i.hash) !== codeHex(v.code)) return { ok: false, kind: null, problems: ['Its code changed after A Few Pools checked it (or could not be read).'], notes, botOk: false };
      return { ok: true, kind: 'owner', problems, notes: [`Verified by A Few Pools${v.checked ? ` (${v.checked})` : ''}.`], botOk: true };
    }
    if (!templateCode(i.hash)) {
      problems.push('Not made with the Koinos Tools launch template (its code fingerprint does not match), and not verified by A Few Pools.');
      return { ok: false, kind: null, problems, notes, botOk: false };
    }
    const st = i.settings || null;
    if (!st) problems.push('Its settings could not be read.');
    else {
      if (st.template && st.template !== TEMPLATE.name) problems.push('It reports a different template name.');
      // the chain asks the token's own code before an upload only when the upload flag was switched on at upload time
      if (i.uploadFlag !== true) problems.push('Its code can be replaced without asking the token (upload permission flag is off).');
      if (st.code_locked !== true) problems.push('Its code is not locked yet: its owner could still upload new code. Lock it on Koinos Tools first.');
      const buy = Number(st.buy_tax_bps || 0), sell = Number(st.sell_tax_bps || 0);
      if (taxed) problems.push(`It has a tax (buy ${buy / 100}%, sell ${sell / 100}%). A new pair needs both at 0%: the token's owner can lower them to 0 for good, then check again.`);
      const dec = Number(st.decimals);
      if (!Number.isInteger(dec) || dec < 0 || dec > 18) problems.push('Its decimals look wrong.');
    }
    if (!problems.length) notes.push('Made with the Koinos Tools launch template, code locked: no new tokens can ever be made and nobody can be frozen.');
    const ok = !problems.length;
    const zeroTax = !!st && !Number(st.buy_tax_bps || 0) && !Number(st.sell_tax_bps || 0);
    return { ok, kind: ok ? 'template' : null, problems, notes, botOk: ok && zeroTax, taxed };
  }

  // A launched pair: base must be KOIN or an official-list token; the new token must be another address.
  function checkPair(baseId, tokenId, officialIds) {
    const off = new Set((officialIds || []).map(String));
    if (!off.has(String(baseId))) return { ok: false, reason: 'The base must be KOIN or a token on the official list.' };
    if (!isAddr(tokenId)) return { ok: false, reason: 'That is not a Koinos token address. It starts with 1 and has about 34 letters and numbers.' };
    if (tokenId === baseId) return { ok: false, reason: 'Pick a different token for the other side.' };
    return { ok: true, reason: '' };
  }

  // Read what checkToken needs, from the chain (read only). provider = koilib Provider; Contract = koilib Contract.
  async function readLaunchInfo(provider, Contract, id) {
    const out = { id, hash: '', uploadFlag: false, settings: null };
    const m = await provider.invokeGetContractMetadata(id);
    const meta = (m && m.value) || {};
    out.hash = codeHex(meta.hash); out.uploadFlag = meta.authorizes_upload_contract === true;
    if (templateCode(out.hash)) {
      const c = new Contract({ id, abi: READ_ABI, provider });
      const { result } = await c.functions.get_token_settings({});
      out.settings = result || null;
    }
    return out;
  }

  // Audit AB-117 (2026-12-18), AB-220 (2026-12-20): the lock rule lives only on the site (the pool contract has none), so
  // a launch pool is opened to everyone's deposits and swaps only when the ISSUED locks show the launch rule was met. A
  // launcher who seeds the pool straight from a wallet, with no lock or a tiny one, gets a pool that stays guarded.
  // worth: KOIN worth of the pool's base side now; total: the pool's total shares; locks: the Share lock's lock records
  // for THIS pair (get_locks, never get_pair_total: AB-105/AB-126); ownerOpened: the pool is A Few Pools' own (ownersPool, or on OWNER_OPENED).
  // Covered when locks of at least SETTINGS.lockDays hold SETTINGS.lockBps of a minimum launch (with room for a price fall, PRICE_ROOM),
  // or when Carl listed the pool. The owner's share balance is never proof: anyone can send shares to the owner.
  // What the chain can't tell: how big the first deposit was, and whose later liquidity is whose. So a launcher may still
  // add more afterwards without a lock, like anyone (Carl's rule), and one who works outside the site can lock a small
  // deposit and lift its worth with a swap. The answer to that is to SHOW what is locked, never to vouch for the launch:
  // pct is the share of ALL the pool's liquidity that is locked right now, shown in the pools list and, when it is low,
  // as a warning before a swap that buys the token (lockWarning).
  // -> { covered, ownerOpened, lockedWorth (KOIN worth locked now), pct (0-100, rounded down), any (something is locked),
  //      until (ms: most of what is locked stays locked at least until then; Infinity = for good, null = nothing locked),
  //      allForGood (every live lock is a lifetime lock), reason }
  // the locked worth moves with the price: a pool whose token fell stays open until its lock is worth less than half of
  // what a minimum launch locks (its base side then usually fell under the launch minimum as well)
  const PRICE_ROOM = 0.5;
  // the KOIN worth a launched pool's base side may fall to before the site guards it (every sale of the token takes base
  // out, so a pool launched with exactly the minimum is under it after the first one). First deposits need the full minimum.
  const openFloor = (s = SETTINGS) => (s.minKoin > 0 ? s.minKoin * (1 - PRICE_ROOM) : Infinity);
  // A frozen list (pairLocks makes them) can't change, so its answer is remembered for up to 10 seconds: a redraw asks many
  // times per pool, and thousands of locks on one pair must not slow each of them.
  const ANSWERS = new WeakMap();
  function lockCoverage(q = {}, s = SETTINGS) {
    if (!q.locks || !Object.isFrozen(q.locks)) return coverage(q, s);
    const key = [Number(q.worth), String(q.total || 0), q.ownerOpened === true, Math.floor(Number(q.now || Date.now()) / 10000), s.minKoin, s.lockBps, s.lockDays].join('|');
    let c = ANSWERS.get(q.locks);
    if (!c || c.key !== key) ANSWERS.set(q.locks, c = { key, out: coverage(q, s) });
    return { ...c.out };
  }
  function coverage({ worth, total, locks, now, ownerOpened }, s) {
    const w = Number(worth), t = BigInt(total || 0), none = { ownerOpened: false, lockedWorth: 0, pct: 0, any: false, until: null };
    if (!(w >= 0) || t <= 0n) return { covered: false, ...none, reason: 'The pool is empty or could not be read.' };
    // the Launch page adds two days to a lock of a year or more (js/launch.js unlockMs), so a proper one is never short of `days`
    const DAYMS = 86400000, at = Number(now || Date.now());
    // a broken setting never loosens the rule: no lock is then big or long enough
    const needWorth = s.lockBps > 0 && s.lockBps <= 10000 ? openFloor(s) * s.lockBps / 10000 : Infinity;
    const needDays = Number(s.lockDays) > 0 ? Number(s.lockDays) : Infinity;
    const long = l => l.lifetime || (Number(l.unlock_ms || 0) - Number(l.start_ms || 0)) / DAYMS >= needDays;
    const started = (locks || []).filter(l => l && Number(l.start_ms || 0) <= at && BigInt(l.shares || 0) > 0n);
    // still holding its shares: not withdrawn, and lifetime or not yet at its unlock date
    const live = started.filter(l => !l.withdrawn && (l.lifetime || Number(l.unlock_ms || 0) > at) && BigInt(l.shares) <= t);
    // a lock that ran its whole time did what the rule asks: the pool stays open (the page then shows 0% locked). AB-228:
    // not when it held far more shares than the pool has now: then it belonged to an earlier pool that was emptied. Room of
    // four times, because an honest launcher may take liquidity out after the 12 months, and the pool must stay open then
    const served = started.filter(l => !l.lifetime && Number(l.unlock_ms || 0) > 0 && Number(l.unlock_ms) <= at && BigInt(l.shares) <= t * 4n);
    const sum = arr => { const x = arr.reduce((a, l) => a + BigInt(l.shares), 0n); return x < t ? x : t; }; // never more than the whole pool
    const worthOf = sh => w * (Number(sh) / Number(t));
    const lockedNow = sum(live);
    const out = { ownerOpened: ownerOpened === true, lockedWorth: worthOf(lockedNow), pct: Number(lockedNow * 100n / t), any: lockedNow > 0n, allForGood: live.length > 0 && live.every(l => l.lifetime), until: mostUntil(live, lockedNow, t) };
    if (out.ownerOpened) return { covered: true, ...out, reason: 'Opened by A Few Pools.' };
    if (worthOf(sum([...live, ...served].filter(long))) >= needWorth) return { covered: true, ...out, reason: live.some(long) ? 'It has a lock of the size and length the launch rule asks for.' : 'Its launch lock has ended.' };
    return { covered: false, ...out, reason: live.length ? 'Its lock is smaller or shorter than the launch rule needs.' : 'Its liquidity was added without the required lock.' };
  }
  // when the locked part first falls under half of the pool (or, if less than half is locked, under half of what is locked
  // now). Not simply the first date: anyone can lock one share for a day, and that must not make a pool look about to open.
  function mostUntil(live, lockedNow, t) {
    if (lockedNow <= 0n) return null;
    const half = lockedNow * 2n >= t ? t : lockedNow, end = l => (l.lifetime ? Infinity : Number(l.unlock_ms));
    let left = live.reduce((a, l) => a + BigInt(l.shares), 0n);
    for (const l of [...live].sort((x, y) => (end(x) === end(y) ? 0 : end(x) < end(y) ? -1 : 1))) {
      left -= BigInt(l.shares);
      if (left * 2n < half) return end(l);
    }
    return Infinity;
  }
  // "80%", or "less than 1%" for a lock too small to round to anything ('' = nothing locked)
  const lockPct = c => (c.pct ? c.pct + '%' : c.any ? 'less than 1%' : '');
  const lockUntil = c => (c.allForGood ? 'for good' : c.until === Infinity ? 'most of it for good' : 'most of it until ' + new Date(c.until).toLocaleDateString());
  // what a buyer is told before a swap that buys a launched token ('' = nothing to say). c = lockCoverage's answer.
  function lockWarning(sym, c, now = Date.now()) {
    if (!c || c.ownerOpened || (c.pct >= 50 && (c.until === Infinity || c.until - now >= 30 * 86400000))) return '';
    if (!c.any) return `None of the ${sym} pool's liquidity is locked: the people who added it can take it out at any time, and then ${sym} may be hard or impossible to sell.`;
    const when = lockUntil(c);
    return c.pct >= 50 ? `The lock on the ${sym} pool ends soon: ${c.pct}% of its liquidity is locked, ${when}. After that it can be taken out, and ${sym} may be hard to sell.`
      : `Only ${lockPct(c)} of the ${sym} pool's liquidity is locked (${when}). The rest can be taken out at any time, and then ${sym} may be hard or impossible to sell.`.replace('Only less', 'Less');
  }
  // the lock records of one pair (either token order) out of a get_locks list. Each list is sorted by pair once and
  // remembered, so thousands of locks on other pairs cost nothing on every redraw. js/pools.js freezes the list it read and
  // makes a new one each time, so what is remembered never gets old.
  const BY_PAIR = new WeakMap(), pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  function pairLocks(locks, a, b) {
    if (!locks) return [];
    let m = BY_PAIR.get(locks);
    if (!m) {
      m = new Map();
      for (const l of locks) if (l) { const k = pairKey(l.token_a, l.token_b); if (m.has(k)) m.get(k).push(l); else m.set(k, [l]); }
      for (const x of m.values()) Object.freeze(x);
      if (Object.isFrozen(locks)) BY_PAIR.set(locks, m); // a list that can still change is never remembered
    }
    return m.get(pairKey(a, b)) || [];
  }
  const api = { TEMPLATE, OWNER_VERIFIED, OWNER_OPENED, openedByOwner, ownersPool, OWN_WALLETS, ownWallet, SETTINGS, READ_ABI, codeHex, templateCode, verified, requiredLock, openFloor, lockText, checkToken, checkPair, readLaunchInfo, lockCoverage, lockPct, lockUntil, lockWarning, pairLocks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPLaunch = api;
})(typeof window !== 'undefined' ? window : globalThis);
