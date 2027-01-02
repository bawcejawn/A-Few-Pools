// Plain-words messages for mana problems (and a swap refused for its minimum) when a transaction is sent (swap, liquidity, VHP buy, Rebalance, Sweep dust,
// Baskets). The node's own words ("insufficient pending account resources", code 104, "insufficient rc"...) mean
// nothing to most people, so js/pools.js and js/wallet.js pass every send error through explain() first.
// Mana and KOIN-locked messages say "Nothing was traded", not "sent": a transaction that runs out of mana can still be
// in a block (reverted, some mana used). Text only: nothing here builds, signs or sends anything. Spanish lines are in js/i18n-es.js.
// tests/site/mana-msg.test.js covers every case.
(() => {
  const n2 = x => (Math.floor(Math.max(0, Number(x) || 0) * 100) / 100).toFixed(2);
  const num = x => typeof x === 'number' && isFinite(x);

  // the "not enough mana" message, also used by the check before signing (ctx.mana = KOIN of mana the wallet has now)
  // Each full sentence is written out once so js/i18n-es.js can match it (tests/site/i18n.test.js checks that).
  function low(ctx = {}) {
    const have = num(ctx.mana) ? n2(ctx.mana) : null, need = num(ctx.need) && ctx.need > 0 ? n2(ctx.need) : null;
    if (have && need) return `Not enough mana to send this. Nothing was traded. Your wallet has about ${have} KOIN of mana. This needs about ${need} KOIN of mana. Mana comes from the KOIN in your wallet and refills by itself over about 5 days. Wait a while, or add a little KOIN, then try again.`;
    if (have) return `Not enough mana to send this. Nothing was traded. Your wallet has about ${have} KOIN of mana. A swap usually needs about 3 KOIN of mana. Mana comes from the KOIN in your wallet and refills by itself over about 5 days. Wait a while, or add a little KOIN, then try again.`;
    if (need) return `Not enough mana to send this. Nothing was traded. This needs about ${need} KOIN of mana. Mana comes from the KOIN in your wallet and refills by itself over about 5 days. Wait a while, or add a little KOIN, then try again.`;
    return 'Not enough mana to send this. Nothing was traded. A swap usually needs about 3 KOIN of mana. Mana comes from the KOIN in your wallet and refills by itself over about 5 days. Wait a while, or add a little KOIN, then try again.';
  }

  // returns a plain message for a mana-related or below-the-minimum send error, or null (then the original error is shown)
  function explain(err, ctx = {}) {
    const m = String((err && err.message) || err || '');
    // the node is still counting mana for a transaction that is not in a block yet (code 104): lasts a few minutes
    // (refused before it is in a block, so nothing was sent). Matched on the words only: other errors also use code 104.
    if (/insufficient pending account resources/i.test(m))
      return 'Your wallet\'s mana is still recharging from your last transaction. Nothing was sent. Try again in about 5 minutes.';
    // a second send before the first one is in a block
    if (/invalid (account )?nonce|nonce (was |is )?already used/i.test(m))
      return 'Your last transaction is still going through. Nothing new was sent. Wait about a minute, check your activity list, then try again.';
    // the KOIN being moved is itself paying for mana (Koinos rule: KOIN moves only with its mana full)
    if (/insufficient mana for transfer/i.test(m)) {
      if (num(ctx.mana)) return `Part of your KOIN is busy paying for mana, so it can't move yet. Nothing was traded. You can move about ${n2(ctx.mana - (num(ctx.keep) ? ctx.keep : 5))} KOIN right now (the Max button picks that for you). Or wait: mana refills by itself over about 5 days.`;
      return 'Part of your KOIN is busy paying for mana, so it can\'t move yet. Nothing was traded. Try a smaller amount (the Max button picks what can move now). Or wait: mana refills by itself over about 5 days.';
    }
    // a pool refused because the result would be under the minimum (A Few Pools' own words: "below min_out")
    if (/below min_out/i.test(m))
      return 'The price moved past your slippage limit, so the swap was refused. Nothing was traded. Try again for a fresh price. If it keeps happening, raise the slippage limit a little.';
    if (/insufficient[ _](rc|mana)|not enough mana|exceeds? (the )?rc|rc[ _]limit (is )?(too low|exceeded)/i.test(m)) return low(ctx);
    return null;
  }

  const api = { explain, low };
  if (typeof window !== 'undefined') window.AFPManaMsg = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
