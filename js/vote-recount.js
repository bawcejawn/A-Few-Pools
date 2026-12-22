// Owner page, "Check the result" of a Roadmap vote. On an item weighted by a token the contract counts each wallet's
// balance as it was when that wallet voted, until someone calls recount for it. So before a result is used, this counts
// it again without sending anything: every voter from the contract's own history, each with the balance it holds now.
// The answer is `complete` only when the voters found add up exactly to the contract's own totals; otherwise the page
// says not to use it. One-wallet items need no recount (each wallet is one vote, also an empty one).
// Browser: window.AFPVoteCount and the button. Node (tests): module.exports.
(function (root) {
  const MAX_PAGES = 400, AT_ONCE = 8;
  const big = v => { try { const b = BigInt(String(v || '0')); return b > 0n ? b : 0n; } catch (e) { return 0n; } };
  const num = v => { const n = Number(v || 0); return Number.isSafeInteger(n) && n >= 0 ? n : 0; };
  // f over the list, a few at a time, answers in the list's order
  async function each(list, f) {
    const out = [];
    for (let i = 0; i < list.length; i += AT_ONCE) out.push(...await Promise.all(list.slice(i, i + AT_ONCE).map(f)));
    return out;
  }
  // everyone who ever voted on the item. A node gives fewer entries a page than asked, so only an empty page is the end.
  async function voters({ call, decode, id, item }) {
    const out = new Set();
    let seq = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await call('account_history.get_account_history', { address: id, seq_num: String(seq), limit: 50, ascending: true, irreversible: false });
      const vals = (r && r.values) || [];
      if (!vals.length) break;
      for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
        if (e.source !== id || e.name !== 'votes.vote_event') continue;
        const a = (await decode(e)).args || {};
        if (a.item === item && a.voter) out.add(a.voter);
      }
      const next = Math.max(...vals.map(v => num(v.seq_num))) + 1;
      if (next <= seq) break; // the node repeats itself
      seq = next;
    }
    return [...out];
  }
  const same = (a, b) => big(a.up) === big(b.up) && big(a.down) === big(b.down) && num(a.voters) === num(b.voters);

  // reads: call(method, params), decode(event), tally(), vote(wallet), balance(token, wallet)
  async function count(q) {
    const t = await q.tally(), mode = num(t.mode);
    const out = { mode, token: t.token || '', open: t.open === true, was: { up: big(t.up), down: big(t.down) }, up: big(t.up), down: big(t.down), voters: num(t.voters), changed: 0, complete: true };
    if (mode === 0 || !out.voters) return out;
    if (mode !== 1) return { ...out, complete: false };
    const found = await voters(q);
    const cast = (await each(found, async who => { const v = await q.vote(who); return { who, value: num(v.value), weight: big(v.weight) }; })).filter(v => v.value === 1 || v.value === 2);
    const bal = async v => { const b = await q.balance(out.token, v.who); if (!/^\d+$/.test(String(b))) throw new Error('A balance could not be read. Try again in a minute.'); return BigInt(b); };
    // read twice, the second time from the other end, and the lower one counts: coins sent from wallet to wallet while
    // the balances are being read must not be seen in each of them
    const first = await each(cast, bal), second = (await each([...cast].reverse(), bal)).reverse();
    const sum = (value, f) => cast.reduce((s, v, i) => (v.value === value ? s + f(v, i) : s), 0n);
    const now = (v, i) => (first[i] < second[i] ? first[i] : second[i]);
    const known = { up: sum(1, v => v.weight), down: sum(2, v => v.weight), voters: cast.length };
    out.up = sum(1, now); out.down = sum(2, now);
    out.changed = cast.filter((v, i) => now(v, i) !== v.weight).length;
    // as many voters as the contract counts, with the same weights (nobody missing), and nobody voted meanwhile
    out.complete = same(known, t) && same(t, await q.tally());
    return out;
  }

  const amt = (raw, dec) => {
    const d = 10n ** BigInt(dec), frac = dec ? String(((raw % d) * 100n) / d).padStart(2, '0').replace(/0+$/, '') : '';
    return (raw / d).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
  };
  // what the Owner page says about it; tok = the official token of a weighted item
  function words(r, tok) {
    const wallets = r.voters === 1 ? '1 wallet' : r.voters + ' wallets';
    if (!r.voters) return r.open ? 'Nobody has voted on this item yet.' : 'This item is not open for votes, and nobody has voted on it.';
    if (r.mode === 0) return `${r.up} up, ${r.down} down, from ${wallets}. One wallet is one vote: empty wallets count too, and one person can have many. Read it as a hint, not as a head count.`;
    if (!tok) return 'Do not use this result: this item counts a token that is not on the official list.';
    if (!r.complete) return 'Do not use this result yet: not every voter could be counted (the node left some out, or someone voted just now). Try again in a minute.';
    const a = x => amt(x, tok.dec) + ' ' + tok.sym;
    return `Counted now: ${a(r.up)} up, ${a(r.down)} down, from ${wallets}. ` + (r.changed
      ? `The Roadmap shows ${a(r.was.up)} up and ${a(r.was.down)} down: ${r.changed} of them hold a different amount than when they voted. Use the numbers counted now.`
      : 'The Roadmap shows the same.');
  }

  const api = { count, words };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.AFPVoteCount = api;

  async function check() {
    const A = root.AFP, id = (Object.assign({}, root.POOLS_CONFIG || {}, root.POOLS_CONFIG_OVERRIDE || {})).votes, $ = x => document.getElementById(x);
    const item = String($('vtItem').value || '').trim();
    if (!/^[a-z0-9-]{1,32}$/.test(item)) throw new Error('The item id must be 1 to 32 characters: a-z, 0-9 and -.');
    if (!id || !root.VOTES_ABI) throw new Error('This page does not know the Roadmap votes contract.');
    const c = new Contract({ id, abi: JSON.parse(JSON.stringify(root.VOTES_ABI)), provider: A.provider });
    const official = t => ((root.OFFICIAL_TOKENS || {}).koinos || []).find(x => x.id === t) || null;
    const res = async p => (await p).result || {};
    const say = s => { $('vtCheckOut').textContent = s; };
    $('vtCheckBtn').disabled = true; say('Counting every voter. This can take a minute.');
    try {
      const r = await count({ id, item,
        call: (m, p) => A.provider.call(m, p), decode: e => c.decodeEvent(e),
        tally: async () => { const t = ((await res(c.functions.get_tallies({ ids: [item] }))).tallies || []).find(x => x.item === item); if (!t) throw new Error('The votes could not be read. Try again in a minute.'); return t; },
        vote: who => res(c.functions.get_vote({ voter: who, item })),
        // a node answers an empty balance with no value at all; a failed read throws
        balance: async (token, who) => (official(token) ? String((await res(new Contract({ id: token, abi: root.TOKEN_ABI, provider: A.provider }).functions.balanceOf({ owner: who }))).value || '0') : '0') });
      say(item + ': ' + words(r, official(r.token)));
    } catch (e) { say('Do not use a result yet: the count did not finish. ' + String((e && e.message) || e)); } finally { $('vtCheckBtn').disabled = false; }
  }
  const init = () => { const b = document.getElementById('vtCheckBtn'); if (b) b.onclick = () => check().catch(e => { document.getElementById('vtCheckOut').textContent = String((e && e.message) || e); }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : this);
