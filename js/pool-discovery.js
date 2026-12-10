// Finds every pool the owner created from the owner wallet's history (pool.pool_created_event from our contract).
// The NEWEST history is read first, so a new pool shows even if someone pads the owner's history with thousands
// of junk entries; older history is read forward from a saved position, at most 20 pages per call, so every pool
// is found in the end and each page load reads only a few pages. Pools in pools-config.js always show anyway.
// Events are decoded with the pool ABI (koilib's decodeEvent), never with a hand-made reader.
// Browser: window.AFPDiscover. Node (tests): module.exports.
(function (root) {
  const NEWEST_PAGES = 2, FORWARD_PAGES = 20, LIMIT = 500;
  // call(method, params) -> node answer; decode(event) -> koilib decoded event; state: { seq, pairs } (kept by the caller)
  const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
  // a saved state is used only if it is well formed and belongs to this owner; otherwise start over
  function clean(state, owner) {
    const ok = state && typeof state === 'object' && state.owner === owner && Number.isSafeInteger(state.seq) && state.seq >= 0
      && Array.isArray(state.pairs) && state.pairs.every(p => Array.isArray(p) && p.length === 2 && isAddr(p[0]) && isAddr(p[1]));
    if (!ok) return { owner, seq: 0, pairs: [], at: {} };
    // a state saved before positions were kept (AB-075) is read again from the start, so every pool gets its position
    if (state.pairs.length && !(state.at && typeof state.at === 'object' && state.pairs.every(p => Number.isSafeInteger(state.at[p[0] + '/' + p[1]])))) return { owner, seq: 0, pairs: [], at: {} };
    const at = {};
    if (state.at && typeof state.at === 'object' && !Array.isArray(state.at)) {
      for (const [k, n] of Object.entries(state.at)) if (Number.isSafeInteger(n) && n >= 0 && /^1\w+\/1\w+$/.test(k)) at[k] = n;
    }
    return { owner, seq: state.seq, pairs: state.pairs.map(p => [p[0], p[1]]), at };
  }
  // call(method, params) -> node answer; decode(event) -> koilib decoded event; state: { owner, seq, pairs } (kept by
  // the caller and updated in place). If the node fails, the pools already saved are returned (pools are never removed).
  async function discover({ call, decode, owner, contract, state = {} }) {
    const st = clean(state, owner);
    const pairs = st.pairs;
    const seen = new Set(pairs.map(p => p.join('/')));
    // when each pool was created (the owner history position): pools are returned OLDEST first, so when two
    // launched tokens share a symbol the plain name and ?pool= links stay with the pool created first (AB-075)
    const at = new Map(Object.entries(st.at || {}));
    const seqOf = v => { const n = Number(v.seq_num || 0); return Number.isSafeInteger(n) && n >= 0 ? n : 0; };
    const take = async vals => {
      for (const v of vals) for (const e of ((v.trx && v.trx.receipt && v.trx.receipt.events) || [])) {
        if (e.source !== contract || e.name !== 'pool.pool_created_event') continue;
        let d; try { d = await decode(e); } catch (err) { continue; }
        const a = d && d.args && d.args.token_a, b = d && d.args && d.args.token_b;
        if (!isAddr(a) || !isAddr(b)) continue;
        const k = a + '/' + b, n = seqOf(v);
        if (!at.has(k) || n < at.get(k)) at.set(k, n);
        if (!seen.has(k)) { seen.add(k); pairs.push([a, b]); }
      }
    };
    try {
      // 1) newest first, back to where the forward read already got to
      let before = null, newest = -1;
      for (let page = 0; page < NEWEST_PAGES; page++) {
        const params = { address: owner, limit: LIMIT, ascending: false, irreversible: false };
        if (before != null) params.seq_num = String(before);
        const r = await call('account_history.get_account_history', params);
        const vals = (r && r.values) || [];
        if (page === 0 && vals.length) newest = seqOf(vals[0]);
        await take(vals);
        const last = vals.length ? seqOf(vals[vals.length - 1]) : 0;
        if (vals.length < LIMIT || last <= st.seq || last === 0) break;
        before = last - 1;
      }
      // 2) forward from the saved position (never past the newest entry this check saw; a node that returns no
      // newest page never moves the saved position back)
      const cap = Math.max(newest + 1, st.seq);
      let seq = st.seq;
      for (let page = 0; page < FORWARD_PAGES; page++) {
        const r = await call('account_history.get_account_history', { address: owner, seq_num: String(seq), limit: LIMIT, ascending: true, irreversible: false });
        const vals = (r && r.values) || [];
        await take(vals);
        if (vals.length) seq = Math.min(seqOf(vals[vals.length - 1]) + 1, cap);
        if (vals.length < LIMIT || seq >= cap) break;
      }
      st.seq = seq;
    } catch (e) {
      if (!pairs.length) throw e;
    }
    // oldest first; a pool with no known position (an older saved state) keeps its place after the known ones
    const order = pairs.map((p, i) => ({ p, i, n: at.has(p.join('/')) ? at.get(p.join('/')) : Infinity }));
    order.sort((x, y) => (x.n - y.n) || (x.i - y.i));
    st.pairs = order.map(o => o.p);
    st.at = Object.fromEntries([...at].filter(([k]) => seen.has(k)));
    for (const k of Object.keys(state)) delete state[k];
    Object.assign(state, st);
    return st.pairs.map(p => [p[0], p[1]]);
  }
  const api = { discover };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPDiscover = api;
})(typeof window !== 'undefined' ? window : this);
