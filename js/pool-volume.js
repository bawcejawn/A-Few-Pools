// 24-hour volume scan for the home page (js/pools.js loadVolume). Read only: it never signs or sends anything.
// 2026-12-08: the old scan read the contract's whole recent history (up to 500 entries) and then looked up the time
// of EVERY swap in it, all-time, block by block. That is a few hundred lookups that grow with every trade, and one
// slow or failed node answer anywhere meant no number at all ("—" for Volume, "…" in every pool row).
// Now: read newest first in small pages and look up only the time of each page's OLDEST entry. While that is inside
// the 24 hours, every swap on the page counts without a lookup; only the one page that crosses the 24-hour line has
// its swaps timed one by one. A quiet day costs about 3 calls.
(() => {
  // time (ms) of each transaction id, from the block that holds it
  async function txTimes(call, ids) {
    const blockOf = {}, ts = {};
    for (let i = 0; i < ids.length; i += 50) {
      const r = await call('transaction_store.get_transactions_by_id', { transaction_ids: ids.slice(i, i + 50) });
      ((r && r.transactions) || []).forEach((t, k) => { blockOf[(t.transaction && t.transaction.id) || ids[i + k]] = (t.containing_blocks || [])[0]; });
    }
    const bids = [...new Set(Object.values(blockOf).filter(Boolean))];
    for (let i = 0; i < bids.length; i += 50) {
      const r = await call('block_store.get_blocks_by_id', { block_ids: bids.slice(i, i + 50), return_block: true, return_receipt: false });
      for (const b of (r && r.block_items) || []) ts[b.block_id] = Number((b.block && b.block.header && b.block.header.timestamp) || 0);
    }
    const out = {}; for (const id of ids) out[id] = ts[blockOf[id]] || 0; return out;
  }

  // call(method, params) -> node answer; swapsOf(values) -> [{ id, ... }] for the swap events in those history entries.
  // Returns the swaps made at or after `cutoff` (ms).
  async function scan({ call, contract, cutoff, swapsOf, pageSize = 100, maxPages = 30 }) {
    const out = [];
    let seq = null;
    for (let page = 0; page < maxPages; page++) {
      const params = { address: contract, limit: pageSize, ascending: false, irreversible: false };
      if (seq != null) params.seq_num = String(seq);
      const r = await call('account_history.get_account_history', params);
      const vals = ((r && r.values) || []).filter(v => v && v.seq_num != null);
      if (!vals.length) break;
      const swaps = swapsOf(vals);
      const oldest = vals.reduce((m, v) => (+v.seq_num < +m.seq_num ? v : m), vals[0]);
      const oldId = oldest.trx && oldest.trx.transaction && oldest.trx.transaction.id;
      const tOld = oldId ? (await txTimes(call, [oldId]))[oldId] : 0;
      if (tOld && tOld >= cutoff) {
        out.push(...swaps); // the whole page is inside the 24 hours
      } else {
        // this page crosses the 24-hour line (or its oldest time is unknown): time its swaps one by one
        const times = swaps.length ? await txTimes(call, [...new Set(swaps.map(x => x.id))]) : {};
        for (const x of swaps) if (times[x.id] >= cutoff) out.push(x);
        break;
      }
      if (vals.length < pageSize) break;
      seq = +oldest.seq_num - 1; if (seq < 0) break;
    }
    return out;
  }

  const api = { scan, txTimes };
  if (typeof window !== 'undefined') window.AFPVolume = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
