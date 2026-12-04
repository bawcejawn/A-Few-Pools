// Price-chart history, kept between refreshes. The chart used to re-read a pool's whole account history (our pool:
// every entry, about 3.4 MB / 700 KB compressed) and look up the time of EVERY trade again, once a minute. Now the
// rows already read are kept (page memory and this browser's storage) and each refresh asks only for the entries
// after the newest one seen, then looks up times for the new rows only. Same approach as js/bottrades.js.
// Read-only; nothing here signs or sends. Runs in the browser (window.ChartHistory) and in Node (tests).
(function (g) {
  const STORE = 'afp-chart-hist-v1:';
  const OVERLAP = 3;   // re-read the newest few entries already seen, so a rolled-back block is noticed
  const CATCH = 100;   // entries per catch-up read; a full page means we fell too far behind: start over
  const KEEP = 6000;   // rows kept per address (newest)
  const MAX_SAVE = 1500000; // characters; a bigger copy stays in page memory only
  const MEM = {}, BUSY = {};
  const ADDR = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
  const INT = /^\d{1,60}$/;

  const storage = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };
  // seq 0 is left out of the node's JSON (protobuf default)
  const seqOf = v => (v.seq_num == null ? 0 : Number.isSafeInteger(+v.seq_num) ? +v.seq_num : -1);

  // a saved copy is only data from this browser, but check its shape anyway: an odd row is dropped, an odd file ignored
  function restore(address, key) {
    try {
      const st = storage(), j = st && JSON.parse(st.getItem(STORE + key) || 'null');
      if (!j || j.address !== address || !Number.isSafeInteger(j.seq) || !Array.isArray(j.rows)) return null;
      const rows = j.rows.flatMap(x => {
        if (!x || (x.k !== 's' && x.k !== 'w') || !Number.isSafeInteger(x.seq) || typeof x.id !== 'string' || !x.id || !Number.isSafeInteger(x.t)) return [];
        const r = { k: x.k, seq: x.seq, id: x.id, t: x.t };
        const addrs = x.k === 's' ? ['a', 'b'] : ['tin', 'tout'], nums = x.k === 's' ? ['ra', 'rb'] : ['ain', 'aout'];
        for (const f of addrs) { if (!ADDR.test(x[f])) return []; r[f] = x[f]; }
        for (const f of nums) { if (!INT.test(x[f])) return []; r[f] = BigInt(x[f]); }
        return [r];
      });
      return { seq: j.seq, rows };
    } catch (e) { return null; }
  }
  function save(address, key, c) {
    try {
      const st = storage(); if (!st) return;
      const rows = c.rows.map(({ tries, ...r }) => {
        const o = { ...r };
        for (const f of ['ra', 'rb', 'ain', 'aout']) if (f in o) o[f] = String(o[f]);
        return o;
      });
      const s = JSON.stringify({ address, seq: c.seq, rows });
      if (s.length <= MAX_SAVE) st.setItem(STORE + key, s); else st.removeItem(STORE + key);
    } catch (e) {}
  }

  // the newest `pages` x `size` entries, oldest first
  async function newest(call, address, pages, size) {
    const out = []; let seq = null;
    for (let p = 0; p < pages; p++) {
      const q = { address, limit: size, ascending: false, irreversible: false };
      if (seq != null) q.seq_num = String(seq);
      const vals = ((await call('account_history.get_account_history', q)) || {}).values || [];
      out.push(...vals);
      if (vals.length < size) break;
      seq = Math.min(...vals.map(seqOf)) - 1;
      if (seq < 0) break;
    }
    return out.sort((x, y) => seqOf(x) - seqOf(y));
  }

  // a row whose time can't be found (a rolled-back block) is looked up again 3 times at most, not every minute forever
  const untimed = rows => rows.filter(r => !r.t && (r.tries = (r.tries || 0) + 1) <= 3);

  async function update(address, key, o) {
    const { call, parse, stamp, pages = 1, size = 500 } = o;
    const c = MEM[key] || restore(address, key);
    let vals = null, from = 0;
    if (c) {
      from = Math.max(0, c.seq - OVERLAP + 1);
      try { vals = ((await call('account_history.get_account_history', { address, seq_num: String(from), limit: CATCH, ascending: true, irreversible: false })) || {}).values || []; } catch (e) { vals = null; }
      if (vals && vals.length >= CATCH) vals = null;
      // nothing at all, not even the entries already seen: a node that is behind, not a rollback. Keep what we have.
      if (vals && !vals.length) { await stamp(untimed(c.rows)); MEM[key] = c; return c; }
    }
    const fresh = !vals;
    if (fresh) vals = await newest(call, address, pages, size);
    let seq = fresh ? -1 : from - 1;
    for (const v of vals) seq = Math.max(seq, seqOf(v));
    const got = [];
    for (const v of vals) if (v.trx) for (const r of parse(v, seqOf(v))) got.push(r);
    if (!fresh) {
      // a re-read row takes its time back from the kept copy (no new lookup)
      const old = new Map(c.rows.filter(r => r.seq >= from).map(r => [r.id + '|' + r.seq + '|' + r.k, r]));
      for (const r of got) { const k = old.get(r.id + '|' + r.seq + '|' + r.k); if (k) { r.t = k.t; r.tries = k.tries; } }
    }
    // entries from `from` on come from this read (a rolled-back one is gone); older rows are kept as they were
    const rows = [...(fresh ? [] : c.rows.filter(r => r.seq < from)), ...got].slice(-KEEP);
    await stamp(untimed(rows));
    const next = { seq, rows };
    MEM[key] = next;
    save(address, key, next);
    return next;
  }

  // Rows for one address, oldest first. o = { call(method, params), parse(entry, seq) -> rows (each with k, seq, id),
  // stamp(rows) -> sets r.t on each it can, the first read takes `pages` pages of `size` entries (default 1 x 500) }.
  // Two callers at once share one read.
  // o.key: a name for this copy when one address is read two ways (default: the address)
  async function rows(address, o) {
    const key = o.key || address;
    if (!BUSY[key]) BUSY[key] = update(address, key, o).finally(() => { delete BUSY[key]; });
    return (await BUSY[key]).rows.slice();
  }
  // tests only: drop the kept rows
  const forget = () => { for (const k of Object.keys(MEM)) delete MEM[k]; for (const k of Object.keys(BUSY)) delete BUSY[k]; };

  g.ChartHistory = { rows, forget, STORE, OVERLAP, CATCH, KEEP };
})(typeof window !== 'undefined' ? window : globalThis);
