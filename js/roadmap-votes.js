// Roadmap thumbs (contracts/votes, address in POOLS_CONFIG.votes): a thumb up or down on each "Coming next" item of
// the Roadmap view (index.html #roadmap, ./?view=roadmap). One vote per wallet per item; tapping your own thumb again
// takes the vote back. Totals are read from the contract for everyone; a vote is shown in the review box first and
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
        for (const x of t) if (ITEM.test(String(x.item || ''))) totals[x.item] = { up: num(x.up), down: num(x.down) };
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
      const id = li.dataset.item, t = S.totals[id] || { up: 0, down: 0 }, m = S.who && S.who === A().wallet ? S.mine[id] || 0 : 0;
      let box = li.querySelector('.rmVote');
      if (!box) { box = document.createElement('div'); box.className = 'rmVote'; li.appendChild(box); }
      const btn = (c, icon, n) => `<button type="button" data-c="${c}" aria-pressed="${m === c}" aria-label="${c === 1 ? 'Thumbs up' : 'Thumbs down'}: ${n} ${n === 1 ? 'vote' : 'votes'}${m === c ? ' (your vote, tap to take it back)' : ''}"${busy ? ' disabled' : ''}><span aria-hidden="true">${icon}</span>${n}</button>`;
      box.innerHTML = btn(1, '👍', t.up) + btn(2, '👎', t.down);
    }
  }

  async function vote(li, c) {
    if (!(await A().ensureConnected())) return;
    const id = li.dataset.item;
    if (!ITEM.test(id)) return;
    await load(true);
    const was = S.mine[id] || 0, choice = was === c ? 0 : c;
    const ok = await A().review({ title: choice ? 'Vote on the Roadmap' : 'Take your vote back',
      intro: 'One vote per wallet per item; you can change it or take it back any time. Stored on chain. Uses a little mana; no fee and no tokens move.',
      rows: [['Item', titleOf(li)], ['Your vote', NAMES[choice]], ...(was && choice ? [['Was', NAMES[was]]] : [])] });
    if (!ok) return;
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
