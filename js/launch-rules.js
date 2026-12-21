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
  // { sym, id, dec, code: '<64 hex: the code fingerprint Carl checked>', checked: 'YYYY-MM-DD', note }. They pass the
  // launch check, show "Verified by A Few Pools" and may be used in bot loops, but only while the token still runs
  // exactly that code (a token whose code changes after Carl checked it loses the label and leaves the loops). Add one in a pull request Carl merges. The owner can create any pair from the Owner page
  // anyway; this list is only about what the public pages and the bot trust.
  const OWNER_VERIFIED = Object.freeze([]);
  // All amounts are KOIN worth on the base side (KOIN, or the KOIN value of an official-list token), at the time of
  // the first deposit. Carl set the two ends (10,000: no lock; 1,000: lifetime lock); the steps between are proposed.
  // Change any of these with a pull request when the KOIN price moves.
  const SETTINGS = Object.freeze({
    minKoin: 1000,
    noLockKoin: 10000,
    lockSteps: Object.freeze([ // checked from the top: the first step whose `from` the deposit reaches
      Object.freeze({ from: 10000, days: 0 }),
      Object.freeze({ from: 7500, days: 90 }),
      Object.freeze({ from: 5000, days: 180 }),
      Object.freeze({ from: 2500, days: 365 }),
      Object.freeze({ from: 1000, days: Infinity }), // lifetime: the shares never unlock
    ]),
    minLockedBps: 8000,    // a pool that needs a lock: at least this share of ALL its liquidity must be locked (80%, AB-220)
    minDaysLeft: 7,        // and only locks with at least this many days left count
    maxTaxBps: 500,        // highest buy or sell tax accepted (the template allows up to 1000); proposed, Carl to confirm
    launchFeeBps: 100,     // trading fee of a launched pool (1%)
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
  // { ok, days (0 = no lock needed, Infinity = lifetime), reason }
  function requiredLock(koinWorth, s = SETTINGS) {
    const k = Number(koinWorth);
    if (!Number.isFinite(k) || k < s.minKoin) return { ok: false, days: null, reason: `The first deposit must be worth at least ${s.minKoin.toLocaleString('en-US')} KOIN on the base side.` };
    const step = s.lockSteps.find(x => k >= x.from) || s.lockSteps[s.lockSteps.length - 1];
    return { ok: true, days: step.days, reason: step.days === 0 ? 'No lock needed.' : step.days === Infinity ? 'Lifetime lock: these shares can never be withdrawn.' : `Lock for at least ${step.days} days.` };
  }
  const lockText = d => (d === 0 ? 'No lock' : d === Infinity ? 'Lifetime' : `${d} days`);

  // Is `token` allowed in a launched pool, and may the bot loop through it?
  // info = { id, sym, official, blocked (reason or ''), hash (code fingerprint), uploadFlag (authorizes_upload_contract),
  //          settings (get_token_settings result or null) }
  // -> { ok, kind: 'official' | 'owner' | 'template' | null, problems: [text], notes: [text], botOk }
  function checkToken(info, s = SETTINGS, list = OWNER_VERIFIED) {
    const problems = [], notes = [];
    const i = info || {};
    if (!isAddr(i.id)) return { ok: false, kind: null, problems: ['That is not a Koinos token address.'], notes, botOk: false };
    if (i.blocked) return { ok: false, kind: null, problems: [String(i.blocked)], notes, botOk: false };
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
      if (buy > s.maxTaxBps || sell > s.maxTaxBps) problems.push(`Its tax is too high (buy ${buy / 100}%, sell ${sell / 100}%; at most ${s.maxTaxBps / 100}% each).`);
      else if (buy || sell) notes.push(`Tax on every buy ${buy / 100}% and sell ${sell / 100}% (it can only go down).`);
      const dec = Number(st.decimals);
      if (!Number.isInteger(dec) || dec < 0 || dec > 18) problems.push('Its decimals look wrong.');
    }
    if (!problems.length) notes.push('Made with the Koinos Tools launch template, code locked: no new tokens can ever be made and nobody can be frozen.');
    const ok = !problems.length;
    const zeroTax = !!st && !Number(st.buy_tax_bps || 0) && !Number(st.sell_tax_bps || 0);
    return { ok, kind: ok ? 'template' : null, problems, notes, botOk: ok && zeroTax };
  }

  // A launched pair: base must be KOIN or an official-list token; the new token must be another address.
  function checkPair(baseId, tokenId, officialIds) {
    const off = new Set((officialIds || []).map(String));
    if (!off.has(String(baseId))) return { ok: false, reason: 'The base must be KOIN or a token on the official list.' };
    if (!isAddr(tokenId) || tokenId === baseId) return { ok: false, reason: 'Pick a different token for the other side.' };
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
  // a launch pool is shown as properly launched, and opened to everyone's deposits and swaps, only when the ISSUED locks
  // meet it. A launcher who seeds the pool straight from a wallet, with no lock or a small one, gets a pool that stays
  // guarded ("Not locked").
  // worth: KOIN worth of the pool's base side now; total: the pool's total shares; locks: the Share lock's lock records
  // for THIS pair (get_locks, never get_pair_total: AB-105/AB-126). The rule: 10,000 KOIN worth or more needs no lock.
  // Otherwise the locks that count must do both:
  //   1. hold at least SETTINGS.minLockedBps of ALL the pool's shares (AB-220: counting only the KOIN worth locked let a
  //      launcher lock 1,000 KOIN worth for good, add 6,500 more unlocked, and pull that part after people bought), and
  //   2. be worth a lock step's amount and at least as long as that step asks (e.g. 2,500 KOIN worth for 365 days).
  // A lock counts while it holds its shares and has at least SETTINGS.minDaysLeft days left (AB-220: time left, unlock -
  // now, so nobody buys into a pool whose lock is about to end). Its length (unlock - start; lifetime = for good) decides
  // which step it can meet: the time left alone can't, or every dated lock would stop counting the day after it is made.
  // Liquidity others add without a lock lowers the locked share, so the Pools page refuses a deposit that would bring it
  // under the rule (js/pools.js lockRoomGuard).
  // -> { covered, step (the lock step met, or null), lockedWorth (KOIN worth of all counted locks), reason }
  const LOCK_SLACK_DAYS = 1;
  // the pool keeps 1,000 shares of the first deposit for good (Pool.ts MINIMUM_SHARES), so the Launch page locks a
  // hair less than the whole deposit; and a step amount moves with the price: 1% of slack on the step amount
  const STEP_SLACK = 0.01;
  function lockCoverage({ worth, total, locks, now } = {}, s = SETTINGS) {
    const w = Number(worth), t = BigInt(total || 0);
    if (!(w >= 0) || t <= 0n) return { covered: false, step: null, lockedWorth: 0, reason: 'The pool is empty or could not be read.' };
    if (w >= s.noLockKoin) return { covered: true, step: null, lockedWorth: 0, reason: 'Worth 10,000 KOIN or more: no lock needed.' };
    // the Launch page sets unlock = (its clock) + days, while the contract stamps start with the block time a little
    // later, so a proper lock is a few seconds to minutes short of `days`: one day of slack (LOCK_SLACK_DAYS)
    const DAYMS = 86400000;
    const len = l => (l.lifetime ? Infinity : (Number(l.unlock_ms || 0) - Number(l.start_ms || 0)) / DAYMS + LOCK_SLACK_DAYS);
    const at = Number(now || Date.now());
    // a missing or broken setting never loosens the rule: the whole pool, and the longest time left
    const minBps = Number.isInteger(s.minLockedBps) && s.minLockedBps > 0 && s.minLockedBps <= 10000 ? BigInt(s.minLockedBps) : 10000n;
    const minLeft = (Number(s.minDaysLeft) >= 0 ? Number(s.minDaysLeft) : Infinity) * DAYMS;
    const sharesOf = l => { const sh = BigInt(l.shares || 0); return sh > 0n && sh <= t ? sh : 0n; };
    // only locks still holding their shares: not withdrawn, started, and lifetime or not yet past their unlock date
    const inForce = (locks || []).filter(l => l && !l.withdrawn && Number(l.start_ms || 0) <= at && (l.lifetime || Number(l.unlock_ms || 0) > at));
    const list = inForce.filter(l => l.lifetime || Number(l.unlock_ms || 0) - at >= minLeft);
    const sum = arr => { const x = arr.reduce((a, l) => a + sharesOf(l), 0n); return x < t ? x : t; }; // never more than the whole pool
    const worthOf = sh => w * (Number(sh) / Number(t));
    const lockedWorth = worthOf(sum(list));
    const pct = sh => Number(sh * 1000n / t) / 10; // rounded down
    for (const st of s.lockSteps) {
      if (!(st.days > 0)) continue;
      const have = sum(list.filter(l => len(l) >= st.days));
      if (worthOf(have) >= st.from * (1 - STEP_SLACK) && have * 10000n >= t * minBps) return { covered: true, step: st, lockedWorth, reason: `${pct(have)}% of the pool, ${Math.floor(worthOf(have)).toLocaleString('en-US')} KOIN worth, locked for ${lockText(st.days).toLowerCase()}.` };
    }
    const need = Number(minBps) / 100, held = sum(list);
    const reason = !inForce.length ? 'Its liquidity was added without the required lock.'
      : !list.length ? `Its lock ends in less than ${s.minDaysLeft} days.`
        : held * 10000n < t * minBps ? `Only ${pct(held)}% of its liquidity is locked; the launch rule needs ${need}%.`
          : 'Its locks are smaller or shorter than the launch rule needs.';
    return { covered: false, step: null, lockedWorth, reason };
  }
  // the lock records of one pair (either token order) out of a get_locks list
  const pairLocks = (locks, a, b) => (locks || []).filter(l => l && ((l.token_a === a && l.token_b === b) || (l.token_a === b && l.token_b === a)));
  const api = { TEMPLATE, OWNER_VERIFIED, SETTINGS, READ_ABI, codeHex, templateCode, verified, requiredLock, lockText, checkToken, checkPair, readLaunchInfo, lockCoverage, pairLocks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPLaunch = api;
})(typeof window !== 'undefined' ? window : globalThis);
