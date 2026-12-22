// Roadmap thumbs (contracts/votes, address in POOLS_CONFIG.votes): a thumb up or down on each "Coming next" item of
// the Roadmap view (index.html #roadmap, ./?view=roadmap). One vote per wallet per item; tapping your own thumb again
// takes the vote back. An item the owner made token-weighted (contract rule mode 1) counts each voter's balance of an
// official token and shows token amounts (labelled advisory: balances count as of each vote until someone recounts);
// an item weighted by a token not on the official list shows no thumbs. Only items the owner opened take votes
// (AB-049): an item that is not open shows no thumbs (a vote you already have there can still be taken back). Totals are read from the contract for everyone; a vote is shown in the review box first and
// signed in your wallet (it moves no tokens and costs only a little mana). Nothing shows until the contract is set.
(() => {
  const CFG = Object.assign({}, window.POOLS_CONFIG || {}, window.POOLS_CONFIG_OVERRIDE || {});
  const ID = CFG.votes;
  const $ = id => document.getElementById(id);
  const A = () => window.AFP;
  const ITEM = /^[a-z0-9-]{1,32}$/;
  const NAMES = { 1: 'Thumbs up', 2: 'Thumbs down', 0: 'No vote' };
  let C = null, S = { totals: {}, mine: {}, who: null, at: 0 }, loading = null;

  const items = () => [...document.querySelectorAll('#roadmap li[data-item]')].filter(li => ITEM.test(li.dataset.item));
  const titleOf = li => ((li.querySelector('b') || {}).textContent || li.dataset.item).trim();
  const num = v => { const n = Number(v || 0); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };
  const big = v => { try { const b = BigInt(String(v || '0')); return b > 0n ? b : 0n; } catch (e) { return 0n; } };
  const tokenOf = id => (((window.OFFICIAL_TOKENS || {}).koinos) || []).find(t => t.id === id) || null;
  // a raw token amount (BigInt) in whole tokens, at most 2 decimals, with thousands commas
  const amt = (raw, dec) => {
    const d = 10n ** BigInt(dec), whole = raw / d, frac = dec ? String(((raw % d) * 100n) / d).padStart(2, '0').replace(/0+$/, '') : '';
    return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
  };

  async function load(force) {
    if (!C) return;
    if (loading) { await loading; if (!force) return; }
    const who = A().wallet || null;
    if (!force && who === S.who && Date.now() - S.at < 60000) return;
    const ids = items().map(li => li.dataset.item).slice(0, 20);
    if (!ids.length) return;
    const p = loading = (async () => {
      try {
        const t = ((await C.functions.get_tallies({ ids })).result || {}).tallies || [];
        const totals = {};
        for (const x of t) {
          if (!ITEM.test(String(x.item || ''))) continue;
          const tok = num(x.mode) === 1 ? tokenOf(x.token) : null;
          totals[x.item] = { up: big(x.up), down: big(x.down), mode: num(x.mode), token: tok, open: x.open === true };
        }
        const mine = {};
        if (who) await Promise.all(ids.map(async id => { mine[id] = num(((await C.functions.get_vote({ voter: who, item: id })).result || {}).value); }));
        S = { totals, mine, who, at: Date.now() };
      } catch (e) { console.warn('roadmap votes', e); }
    })();
    try { await p; } finally { if (loading === p) loading = null; }
    paint();
  }

  function paint() {
    if (!C) return;
    if ($('rmVoteHow')) $('rmVoteHow').hidden = false;
    const busy = !!(A() && A().W && A().W.busy);
    for (const li of items()) {
      const id = li.dataset.item, t = S.totals[id] || { up: 0n, down: 0n, mode: 0, token: null, open: false }, m = S.who && S.who === A().wallet ? S.mine[id] || 0 : 0;
      let box = li.querySelector('.rmVote');
      if (!t.open && !m) { if (box) box.remove(); continue; } // not open for votes (AB-049)
      if (t.mode !== 0 && !t.token) { if (box) box.remove(); continue; } // weighted by a token this page doesn't know
      if (!box) { box = document.createElement('div'); box.className = 'rmVote'; li.appendChild(box); }
      const label = n => t.token ? amt(n, t.token.dec) + ' ' + t.token.sym : n.toString() + (n === 1n ? ' vote' : ' votes');
      const btn = (c, icon, n) => `<button type="button" data-c="${c}" aria-pressed="${m === c}" aria-label="${c === 1 ? 'Thumbs up' : 'Thumbs down'}: ${label(n)}${t.token ? ' (advisory)' : ''}${m === c ? ' (your vote, tap to take it back)' : ''}"${busy || (!t.open && m !== c) ? ' disabled' : ''}><span aria-hidden="true">${icon}</span>${t.token ? A().esc(label(n)) : n.toString()}</button>`;
      box.innerHTML = btn(1, '👍', t.up) + btn(2, '👎', t.down) + (t.token ? '<small class="rmAdv">advisory</small> <small class="rmAdv">not recounted: coins count as they were when each vote was last counted</small>' : '');
    }
  }

  // AB-200: the item's rule read from the contract right now (never the page's copy). A vote on a token item runs that
  // token's code inside your own transaction, so the token must be official and the one the review screen named.
  // Throws when the node does not answer: a vote is never sent on a rule that could not be read.
  async function readRule(id) {
    let x = null;
    try { x = (((await C.functions.get_tallies({ ids: [id] })).result || {}).tallies || []).find(t => t.item === id); } catch (e) { x = null; }
    if (!x) throw new Error('The rule of this item could not be read from the chain. Nothing was sent. Try again in a minute.');
    const mode = num(x.mode);
    return { mode, open: x.open === true, tokenId: mode ? String(x.token || '') : '', token: mode === 1 ? tokenOf(x.token) : null };
  }

  async function vote(li, c) {
    if (!(await A().ensureConnected())) return;
    const id = li.dataset.item;
    if (!ITEM.test(id)) return;
    await load(true);
    const rule = await readRule(id);
    const was = S.mine[id] || 0, choice = was === c ? 0 : c, tok = rule.token;
    if (rule.mode && !tok) return; // weighted by a token this page doesn't know: never voted on from here
    if (choice && !rule.open) return; // only open items take votes (AB-049); taking a vote back always works
    const ok = await A().review({ title: choice ? 'Vote on the Roadmap' : 'Take your vote back',
      intro: tok
        ? 'Each wallet votes once on this item, and the vote counts how much ' + tok.sym + ' the wallet holds when it votes (anyone can recount it later if the tokens move), so the totals are advisory. You can change it or take it back any time. Stored on chain. Uses a little mana; no fee and no tokens move.'
        : 'One vote per wallet per item, also for an empty wallet; you can change it or take it back any time. Stored on chain. Uses a little mana; no fee and no tokens move.',
      rows: [['Item', titleOf(li)], ['Your vote', NAMES[choice]], ...(was && choice ? [['Was', NAMES[was]]] : [])] });
    if (!ok) return;
    if (choice) { // AB-200: read again just before the wallet opens (taking a vote back calls no token). The wallet can stay open for
      // minutes: what closes that gap is the contract, where an open item's rule can't change
      const now = await readRule(id);
      if (!now.open || now.mode !== rule.mode || now.tokenId !== rule.tokenId) { await load(true); throw new Error('How votes count on this item changed since you opened this screen. Nothing was sent. Check the item again before you vote.'); }
    }
    await A().send([await A().op(C, 'vote', { voter: A().wallet, item: id, choice })], choice ? 'Roadmap vote: ' + titleOf(li) : 'Roadmap vote taken back');
    await load(true);
  }

  function init() {
    if (!ID || !window.VOTES_ABI || !$('roadmap') || window.AFP_VIEW !== 'roadmap') return;
    if (!window.AFP) return setTimeout(init, 300);
    C = new Contract({ id: ID, abi: JSON.parse(JSON.stringify(window.VOTES_ABI)), provider: A().provider });
    $('roadmap').addEventListener('click', e => {
      const b = e.target.closest('.rmVote button[data-c]'), li = b && b.closest('li[data-item]');
      if (li) A().guarded(vote)(li, Number(b.dataset.c));
    });
    if (A().onRefresh) A().onRefresh.push(() => { if ((A().wallet || null) !== S.who) load(true); else paint(); });
    setInterval(() => load(false), 60000);
    load(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  if (window.AFP_TEST === true) window.AFPVotesTest = { load: f => load(f), paint: () => paint(), vote: (li, c) => vote(li, c), set: s => { S = Object.assign(S, s); }, get: () => S, setC: c => { C = c; } };
})();
