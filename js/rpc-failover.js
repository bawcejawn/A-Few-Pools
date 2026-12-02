// Koinos node reads that stay fast when a public node is slow or limits requests.
// koilib's Provider waits forever on a node that never answers, and after ANY error (even a contract's own
// "not found") it moves every later call to the next node and stays there. harden(provider, nodes) replaces
// provider.call so that:
//  - each request gets 8 seconds (big history reads 20, a transaction submit 30);
//  - only a node failure (timeout, network error, HTTP error, an answer that is not JSON-RPC) moves on to the
//    next node; an error from the chain itself (a contract refusing, a bad argument) is passed straight back;
//  - after a failover the page goes back to the first node a minute later;
//  - a transaction submit is NEVER sent twice: if it times out or the node fails, the error says it may still
//    have gone through, so the user checks before trying again.
(() => {
  const READ_MS = 8000, SEND_MS = 30000, BACK_AFTER_MS = 60000;
  const SENDS = new Set(['chain.submit_transaction']);
  // big history pages (up to 500 entries) take longer on a busy node: give them 20 seconds
  const SLOW = new Set(['account_history.get_account_history', 'transaction_store.get_transactions_by_id', 'block_store.get_blocks_by_id']);
  function harden(provider, nodes, opts = {}) {
    const list = [...new Set(nodes.filter(Boolean))];
    if (!provider || !list.length) return provider;
    const fetchFn = opts.fetch || ((...a) => fetch(...a));
    const now = opts.now || (() => Date.now());
    const readMs = opts.readMs || READ_MS, sendMs = opts.sendMs || SEND_MS, slowMs = opts.slowMs || 20000;
    const st = { at: 0, since: 0 };
    provider.rpcNodes = list;
    provider.call = async function (method, params) {
      const send = SENDS.has(method);
      if (st.at && now() - st.since > BACK_AFTER_MS) st.at = 0;
      const body = JSON.stringify({ id: Math.round(Math.random() * 1000), jsonrpc: '2.0', method, params });
      let last;
      for (let k = 0; k < list.length; k++) {
        const i = (st.at + k) % list.length, url = list[i];
        let json;
        const ctl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = setTimeout(() => ctl && ctl.abort(), send ? sendMs : SLOW.has(method) ? slowMs : readMs);
        try {
          // no custom headers: a plain POST like koilib's, so the browser needs no extra CORS round trip
          const r = await fetchFn(url, { method: 'POST', body, signal: ctl ? ctl.signal : undefined });
          // like koilib, a JSON-RPC answer counts whatever the HTTP status; anything else (a 429 page, HTML,
          // an empty body) is a node failure
          try { json = await r.json(); } catch (e) { if (e && e.name === 'AbortError') throw e; throw new Error(r.ok ? 'answered with something that is not JSON' : `HTTP ${r.status}`); }
          if (!json || (json.result === undefined && !json.error)) throw new Error(r.ok ? 'no answer' : `HTTP ${r.status}`);
        } catch (e) {
          const why = e && e.name === 'AbortError' ? 'did not answer in time' : String((e && e.message) || e).slice(0, 80);
          last = new Error(`The Koinos node ${url.replace(/^https?:\/\//, '')} ${why}.`);
          if (send) throw new Error(`The node did not confirm the transaction (${why}). It may still have gone through: check your activity or the explorer before sending it again.`);
          continue;
        } finally { clearTimeout(timer); }
        if (i !== st.at) { st.at = i; st.since = now(); }
        if (json.result !== undefined) return json.result;
        // an error from the chain itself: same message format as koilib, and no failover
        const { message, data } = json.error;
        if (!data) throw new Error(message);
        let dj; try { dj = JSON.parse(data); } catch (e) { dj = { data }; }
        throw new Error(JSON.stringify({ ...(message && { error: message }), ...dj }));
      }
      throw last || new Error('No Koinos node answered.');
    };
    return provider;
  }
  const api = { harden };
  if (typeof window !== 'undefined') window.AFPRpc = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
