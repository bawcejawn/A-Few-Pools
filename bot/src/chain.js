// Koinos chain access for the bot: reads, transaction building, signing.
// Reuses the page's ABIs and loop math so the bot and the page always agree.
const path = require('path');
globalThis.window = globalThis;
require(path.join(__dirname, '../../js/abi.js'));
require(path.join(__dirname, '../../js/loopcore.js'));
const { Provider, Contract, Signer, Transaction, utils } = require('koilib');

const ADDR = {
  PERIPHERY: '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s',
  KOIN: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK',
  VHP: '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq',
  VHP_PAIR: '1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1',
};
const contractAddr = id => (id === 'koin' ? ADDR.KOIN : id === 'vhp' ? ADDR.VHP : id);
const tokenName = addr => (addr === ADDR.KOIN ? 'koin' : addr === ADDR.VHP ? 'vhp' : addr);
const GUARD_ABI = require(path.join(__dirname, '../guard/bot-guard-abi.json'));
const { discover: discoverPools } = require('./pool-discovery');
const POOL_ABI = require(path.join(__dirname, '../../contracts/pool/build/pool-abi.json'));
// the Baskets contract's ABI: read-only use in the upgrade watch (get_upgrade, baskets.upgrade_event); AB-047.
// A copy inside the bot folder (a test keeps it equal to contracts/baskets/build/baskets-abi.json): the installed
// update-bot.bat copies only the bot folder and three named files, so a file elsewhere would be missing on the PC
const BASKETS_ABI = require('./baskets-abi.json');
// the Roadmap votes contract's ABI, the same way (AB-067: the watch covers Votes; a test keeps it equal to the build)
const VOTES_ABI = require('./votes-abi.json');
const LAUNCH = require('./launch-rules');
const { decodeEscrowEvent } = require('./escrow-events');
// our own pools are addressed as "own:<poolContract>:<tokenA>:<tokenB>" (tokens as contract addresses)
const isOwn = id => typeof id === 'string' && id.startsWith('own:');
const ownParts = id => { const [, c, a, b] = id.split(':'); return { c, a, b }; };

// AB-070: a pool.oracle_object (uint64 fields as strings) as { cum: price_a total (BigInt, Q64.64 seconds), time: s }
function decodeOracle(r) {
  if (!r) throw new Error('no oracle answer');
  return { cum: (BigInt(r.price_a_hi || 0) << 64n) | BigInt(r.price_a_lo || 0), time: Number(r.time_s || 0) };
}

// token.transfer_args {from=1, to=2, value=3} as raw protobuf bytes
function encodeTransfer(from, to, value) {
  const out = [];
  const varint = v => { v = BigInt(v); while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } out.push(Number(v)); };
  const bytes = (f, b) => { out.push((f << 3) | 2); varint(b.length); out.push(...b); };
  bytes(1, utils.decodeBase58(from)); if (to) bytes(2, utils.decodeBase58(to));
  out.push((3 << 3) | 0); varint(value);
  return new Uint8Array(out);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Errors that mean "this node had a bad moment", not "the chain said no".
// "context deadline exceeded" is a Koinos node's own timeout (seen 2026-12-05 on Carl's local node): retry it, never
// treat it as a refusal (that would park a good pool for 5 min, or a good loop or fee token for 30 min).
const HISTORY_URLS = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
const TRANSPORT = /invalid json|unexpected token|fetch failed|failed to fetch|ECONN|ETIMEDOUT|EAI_AGAIN|socket|network|timeout|deadline exceeded|<html|\b5\d\d\b|429|too many/i;

// AB-084: koilib's Provider.call uses fetch with NO deadline, so a node that accepts the connection and then trickles
// bytes keeps a read pending for good (and with it the upgrade watch). Every call of a real provider gets a deadline:
// 60 s to send a transaction, 30 s for everything else. koilib only moves to the next node in its own catch, which a
// still-pending request never reaches, so resilient() moves on itself after a timeout. A transaction send that timed
// out is NOT sent again (it may already be in a block): the error says so. (The abandoned request is left to the
// socket; the caller is never held by it.)
const DEADLINE = { callMs: 30e3, submitMs: 60e3 };
function timed(provider) {
  const raw = provider.call.bind(provider);
  provider.call = (method, params) => {
    let timer;
    const ms = method === 'chain.submit_transaction' ? DEADLINE.submitMs : DEADLINE.callMs;
    return Promise.race([raw(method, params), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`node timeout: no answer to ${method} in ${ms / 1000} s`), { nodeTimeout: true })), ms); if (timer.unref) timer.unref(); })])
      .finally(() => clearTimeout(timer));
  };
  return provider;
}

// Node failover: koilib moves to the next node on an error; we retry with backoff instead of giving up,
// so a public node's hiccup (rate limit page, 502) just rolls over to the next node.
function resilient(provider, tries = 4) {
  timed(provider);
  const raw = provider.call.bind(provider);
  provider.onError = () => true; // let us decide
  provider.call = async (method, params) => {
    let last, retried = false;
    for (let i = 0; i < Math.max(tries, provider.rpcNodes.length + 1); i++) {
      const node = provider.currentNodeId;
      try { return await raw(method, params); } catch (e) {
        last = e;
        // a real chain error (e.g. not enough mana): the node was fine, stay on it. W9a: after a transaction send that
        // failed on a node's hiccup, the next node's "nonce" answer may mean the first node took it after all: say so
        if (!TRANSPORT.test(String(e && e.message || e))) { provider.currentNodeId = node; if (retried && e && typeof e === 'object') e.retriedSubmit = true; throw e; }
        if (method === 'chain.submit_transaction') retried = true;
        if (e && e.nodeTimeout) {
          provider.currentNodeId = (node + 1) % provider.rpcNodes.length; // the hung node never got to koilib's own catch
          if (method === 'chain.submit_transaction') throw new Error(e.message + ' (not sent again: it may still go through; check the transaction before retrying)');
        }
        await sleep(Math.min(8000, 300 * 3 ** i));
      }
    }
    throw last;
  };
  return provider;
}

// a contract's get_upgrade answer as the watch reads it. Baskets v3 / Votes (RUN 5 AB-116) answer allowed_from
// (24 hours after the announcement); Baskets v2 and older Votes have none: their upload is allowed at once.
function upgradeView(kind, u0) {
  return kind !== 'pool' && u0 ? { ...u0, allowed_from: u0.allowed_from || u0.announced_at } : u0;
}

// AB-133: every transaction names Koinos mainnet itself. koilib would otherwise ask the node which chain it is on, so
// a node could have the bot sign for a chain of its own choosing. (opts.chainId: only the local test chain sets it.)
const MAINNET_ID = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';

// tiny protobuf varint reader (raw contract reads and event data)
function pbRead(buf) {
  const o = {}; let i = 0;
  const vr = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
  while (i < buf.length) {
    const k = Number(vr()), f = k >> 3, t = k & 7;
    if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break;
  }
  return o;
}

// a transaction header's nonce (value_type, uint64_value = field 5, base64url) <-> BigInt
function nonceOf(b64) { const d = pbRead(Buffer.from(utils.decodeBase64url(String(b64 || '')))); if (typeof d[5] !== 'bigint') throw new Error('unreadable nonce'); return d[5]; }
function nonceB64(n) {
  const out = [0x28]; let v = BigInt(n);
  while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } out.push(Number(v));
  return utils.encodeBase64url(new Uint8Array(out));
}

// a transaction's net token moves: the addresses that only gained (see poolMoves). null when there are none
function txGains(events) {
  const net = new Map(), sources = new Set();
  for (const e of events || []) {
    if (!e || typeof e.source !== 'string') continue;
    if (e.name !== 'token.transfer_event') { sources.add(e.source); continue; }
    if (!e.data) continue;
    let d; try { d = pbRead(Buffer.from(e.data, 'base64')); } catch (x) { continue; }
    const v = typeof d[3] === 'bigint' ? d[3] : 0n;
    if (!v) continue;
    const add = (raw, sign) => {
      if (!raw || !raw.length) return;
      const a = utils.encodeBase58(new Uint8Array(raw));
      const m = net.get(a) || new Map(); m.set(e.source, (m.get(e.source) || 0n) + sign * v); net.set(a, m);
    };
    add(d[1], -1n); add(d[2], 1n);
  }
  const out = {};
  for (const [a, m] of net) {
    if (sources.has(a)) continue;
    const vals = [...m.values()];
    if (vals.some(v => v < 0n) || !vals.some(v => v > 0n)) continue;
    out[a] = {}; for (const [t, v] of m) if (v > 0n) out[a][t] = v;
  }
  return Object.keys(out).length ? out : null;
}

// AB-098: what one transaction moved for one owner in one token, from its receipt's transfer events (in minus out).
// null when the receipt has no events to read (unknown, never taken as 0)
function netTransfer(events, owner, token) {
  if (!Array.isArray(events) || !owner) return null;
  const src = contractAddr(token);
  let net = 0n;
  for (const e of events) {
    if (!e || e.source !== src || e.name !== 'token.transfer_event' || !e.data) continue;
    let d; try { d = pbRead(Buffer.from(e.data, 'base64')); } catch (x) { return null; }
    if (typeof d[3] !== 'bigint') return null; // a cut-off event is unreadable, never a 0
    const v = d[3];
    const who = raw => (raw && raw.length ? utils.encodeBase58(new Uint8Array(raw)) : null);
    if (who(d[2]) === owner) net += v;
    if (who(d[1]) === owner) net -= v;
  }
  return net;
}

function makeChain(rpcUrls, verifyUrls = [], { spreadUrls = [], chainId = MAINNET_ID } = {}) {
  const provider = resilient(new Provider(rpcUrls));
  // 2026-12-21: after the first node took a transaction, the same signed transaction also goes to these nodes, so it
  // reaches more block producers sooner (chain data: each producer puts first the copy it heard of first). Never
  // before the first node took it (a copy refused there is never spread), never retried, and any answer is ignored:
  // the copies are the same transaction, so at most one can ever land.
  const spreaders = [...new Set((Array.isArray(spreadUrls) ? spreadUrls : []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u) && u !== rpcUrls[0]))].map(u => ({ url: u, p: timed(new Provider([u])) }));
  const verifiers = verifyUrls.map(u => resilient(new Provider([u]), 2));
  // AB-079: the first node in the list only, never failing over (the fee-conversion minimum comes from it)
  const primary = rpcUrls.length > 1 ? resilient(new Provider([rpcUrls[0]]), 2) : provider;
  // 2026-12-30 (speed): a pool's or token's contract reader is built once per node set and kept. Building one parses
  // the whole ABI, and a block pass built about a hundred (a fifth of its time). A reader keeps no state between
  // reads: each read still goes to the node as before
  const readers = new WeakMap();
  const kept = (prov, key, make) => {
    let m = readers.get(prov);
    if (!m) readers.set(prov, (m = new Map()));
    let c = m.get(key);
    if (!c) { if (m.size >= 5000) m.clear(); m.set(key, (c = make())); }
    return c;
  };
  const poolC = (c, prov = provider) => kept(prov, 'pool:' + c, () => new Contract({ id: c, abi: POOL_ABI, provider: prov }));
  const periphery = new Contract({ id: ADDR.PERIPHERY, abi: globalThis.PERIPHERY_ABI, provider });
  const tokenC = (id, prov = provider) => kept(prov, 'token:' + contractAddr(id), () => new Contract({ id: contractAddr(id), abi: globalThis.TOKEN_ABI, provider: prov }));

  const pb = pbRead; // tiny protobuf varint reader for raw contract reads
  const read = async (contract_id, entry_point, prov = provider) => {
    const r = await prov.call('chain.read_contract', { contract_id, entry_point, args: '' });
    return pb(Buffer.from((r && r.result) || '', 'base64url'));
  };
  // reserves of a KoinDX pair or one of our pools, as { a: token0/token_a reserve, b: token1/token_b reserve }
  async function reservesVia(prov, pair) {
    if (isOwn(pair)) {
      const { c, a, b } = ownParts(pair);
      const { result } = await poolC(c, prov).functions.get_pool({ token_a: a, token_b: b });
      if (!result || !result.exists) return { a: 0n, b: 0n, feeBps: 0, tokenA: null };
      // ownerShareBps (2026-12-22): the part of the fee our pool sets aside for the owner (the rest stays in the
      // reserves), so the bot can carry the pool exactly as a swap leaves it (protobuf leaves out a 0)
      return { a: BigInt(result.reserve_a || 0), b: BigInt(result.reserve_b || 0), feeBps: result.fee_bps, ownerShareBps: Number(result.owner_share_bps || 0), tokenA: result.token_a };
    }
    const d = await read(pair, 0x6d0c5abf, prov);
    return { a: BigInt(d[2] || 0n), b: BigInt(d[3] || 0n) };
  }

  const api = {
    provider, utils, ADDR,
    async head() {
      // drift back to your own node (the first one) whenever it is healthy again
      if (provider.currentNodeId !== 0 && Date.now() - (this._lastPrimaryTry || 0) > 60e3) {
        this._lastPrimaryTry = Date.now();
        const was = provider.currentNodeId;
        provider.currentNodeId = 0;
        try { const h0 = await provider.getHeadInfo(); if (Date.now() - Number(h0.head_block_time) < 90e3) return (this.lastHead = { height: Number(h0.head_topology.height), id: h0.head_topology.id, time: Number(h0.head_block_time), node: provider.rpcNodes[0] }); } catch (e) {}
        provider.currentNodeId = was;
      }
      let h = await provider.getHeadInfo();
      // a node that stopped syncing still answers; if its head is old, move to the next node
      for (let i = 1; i < provider.rpcNodes.length && Date.now() - Number(h.head_block_time) > 90e3; i++) {
        provider.currentNodeId = (provider.currentNodeId + 1) % provider.rpcNodes.length;
        h = await provider.getHeadInfo();
      }
      // kept as lastHead: the head of this block, for reads that go with it (W3 pool moves)
      return (this.lastHead = { height: Number(h.head_topology.height), id: h.head_topology.id, time: Number(h.head_block_time), node: provider.rpcNodes[provider.currentNodeId] });
    },
    get node() { return provider.rpcNodes[provider.currentNodeId]; },
    // W3: every pool whose reserves changed in blocks fromHeight..head (at most 20 blocks), read from the blocks'
    // receipts in ONE call: KoinDX pairs say their new reserves in a core.sync_event (field 1 = reserve0, field 2 =
    // reserve1) after every swap, add and remove, whoever sent it (the router or the pair directly). Map pool -> { a, b }
    // (the last value in the range). Reverted transactions change nothing and are skipped. Other contracts that happen
    // to emit an event with that name only cause an extra re-check (the bot reads every pool on chain before trading).
    async poolMoves(fromHeight, head) {
      const out = new Map();
      // W4/W6: who moved each pool (the mana payer of the transaction, its block and id), oldest first, so the bot can
      // tell which gaps it lost and to whom. Only what the receipts already hold: no extra read.
      out.movers = [];
      // 2026-12-21: what each pool-moving transaction really netted, from its token transfers: per address that only
      // gained (never lost a token, and is not itself a contract that emitted an event, like a pool), token -> raw
      // amount. So "the other bot took X" is what it got, not what the bot had priced the gap at.
      out.gains = new Map(); // tx id -> { address: { token: bigint } }
      if (!head || !head.id || !(head.height >= fromHeight)) return out;
      const start = Math.max(fromHeight, head.height - 19);
      const r = await provider.call('block_store.get_blocks_by_height', { head_block_id: head.id, ancestor_start_height: String(start), num_blocks: head.height - start + 1, return_block: false, return_receipt: true });
      for (const it of (r && r.block_items) || []) {
        const height = Number(it.block_height);
        for (const tr of ((it.receipt && it.receipt.transaction_receipts) || [])) {
          if (tr.reverted) continue;
          if (typeof tr.id === 'string' && (tr.events || []).some(e => e && e.name === 'core.sync_event')) { const g = txGains(tr.events); if (g) out.gains.set(tr.id, g); }
          for (const e of tr.events || []) {
            if (e.name !== 'core.sync_event' || typeof e.source !== 'string' || !e.data) continue;
            const d = pb(Buffer.from(e.data, 'base64'));
            // a reserve of 0 is left out of the bytes (protobuf): a pool drained on one side still counts
            if (typeof d[1] === 'bigint' || typeof d[2] === 'bigint') {
              out.set(e.source, { a: typeof d[1] === 'bigint' ? d[1] : 0n, b: typeof d[2] === 'bigint' ? d[2] : 0n });
              if (typeof tr.payer === 'string' && Number.isFinite(height)) out.movers.push({ pool: e.source, payer: tr.payer, height, tx: typeof tr.id === 'string' ? tr.id : undefined });
            }
          }
        }
      }
      return out;
    },
    // token0 / token1 raw reserves (BigInt)
    async reserves(pair) { return reservesVia(provider, pair); },
    // AB-079: reserves and token0 read from the primary node only (no failover), for a minimum that a fallback
    // node can't set
    async primaryPool(pair) {
      const r = await reservesVia(primary, pair);
      if (isOwn(pair)) return { a: r.a, b: r.b, token0: r.tokenA, feeBps: r.feeBps };
      // AB-134: both of the pair's tokens (get_tokens: field 1 token0, field 2 token1), from the same read
      const d = await read(pair, 0x7d5b5ed7, primary);
      return { a: r.a, b: r.b, token0: utils.encodeBase58(new Uint8Array(d[1])), token1: d[2] ? utils.encodeBase58(new Uint8Array(d[2])) : null };
    },
    async token0(pair) {
      if (isOwn(pair)) return (await reservesVia(provider, pair)).tokenA;
      const d = await read(pair, 0x7d5b5ed7); return utils.encodeBase58(new Uint8Array(d[1]));
    },
    // AB-134: a KoinDX pair's second token (null for our own pools, which name both tokens in their address)
    async token1(pair) {
      if (isOwn(pair)) return null;
      const d = await read(pair, 0x7d5b5ed7); return d[2] ? utils.encodeBase58(new Uint8Array(d[2])) : null;
    },
    // Cross-check pools against every verify node (e.g. your other local nodes).
    // ok only if every node that answers reports exactly the same reserves, and at least `need` nodes answered in total.
    async verify(pairs, expected, need = 1) {
      if (!verifiers.length) return { ok: true, sources: 1, note: 'no verify nodes configured' };
      let answered = 1; const bad = [];
      for (const v of verifiers) {
        try {
          for (let i = 0; i < pairs.length; i++) {
            const r = await reservesVia(v, pairs[i]);
            if (r.a !== expected[i].a || r.b !== expected[i].b) bad.push({ pair: pairs[i], node: v.rpcNodes ? v.rpcNodes[0] : '?' });
          }
          answered++;
        } catch (e) { /* node down: does not count either way */ }
      }
      return { ok: bad.length === 0 && answered >= need, sources: answered, bad };
    },
    // is our pool contract paused (pool.get_paused)? One switch for every pool in the contract: swaps and deposits
    // stop, withdrawals and owner-fee claims still work. An unset flag reads as an empty answer (= not paused).
    async poolPaused(contract) { const d = await read(contract, 0x567d3980, primary); return d[1] === 1n; },
    // our pools: list the configured pairs with their live state
    async ownPools(contract, pairs) {
      const out = [];
      // 2026-12-30 (speed): the pools are read together (they were read one after another, each waiting for the last);
      // the list keeps the same order, and a read that fails still fails the whole call, as before
      const ids = pairs.map(([a, b]) => `own:${contract}:${contractAddr(a)}:${contractAddr(b)}`);
      // (16 at a time, as the loop search reads pools, so a long list can't burst a public node)
      const res = [];
      for (let i = 0; i < ids.length; i += 16) res.push(...await Promise.all(ids.slice(i, i + 16).map(id => reservesVia(provider, id))));
      for (const [i, [a, b]] of pairs.entries()) {
        const id = ids[i], r = res[i];
        if (!r.tokenA || r.a === 0n || r.b === 0n) continue;
        const tA = tokenName(r.tokenA), tB = tokenName(r.tokenA === contractAddr(a) ? contractAddr(b) : contractAddr(a));
        out.push({ id, venue: 'own', feeBps: r.feeBps, t0: tA, t1: tB, d0: 8, d1: 8, r0: Number(r.a) / 1e8, r1: Number(r.b) / 1e8, usd: 1e9 });
      }
      return out;
    },
    // every pool the owner created, read from the owner wallet's history (pool.pool_created_event), so pools
    // added from the Owner panel are found without editing config. Uses public nodes: a block-producer node
    // usually has no account history. Newest history first, then forward from the position kept in `state`
    // (src/pool-discovery.js, the same file the website uses: a test keeps the two copies identical).
    async discoverOwnPairs(contract, historyUrls = ['https://api.koinos.io', 'https://api.koinosblocks.com'], state = {}) {
      const { result: o } = await poolC(contract).functions.get_owner();
      const owner = o && o.value; if (!owner) return [];
      const hist = resilient(new Provider(historyUrls), 2);
      const pc = poolC(contract);
      return discoverPools({ call: (m, p) => hist.call(m, p), decode: e => pc.decodeEvent(e), owner, contract, state });
    },
    // a page of an account's history from public nodes (the local block-producer node usually keeps none)
    async accountHistory(address, seq, limit = 500, historyUrls = ['https://api.koinos.io', 'https://api.koinosblocks.com']) {
      if (!this._hist) this._hist = resilient(new Provider(historyUrls), 2);
      const params = { address, limit, ascending: true, irreversible: true };
      if (seq != null) params.seq_num = String(seq);
      const r = await this._hist.call('account_history.get_account_history', params);
      return (r && r.values) || [];
    },
    // AB-046: read one transaction and its receipt from the bot's own node (the FIRST "rpc" node in config.json,
    // with no fail-over to the other nodes), not from the public history nodes, so a lying history node can't make
    // the bot book a fee that never arrived. The block must be final and on the main chain (the block at that
    // height seen from the head is the same block).
    // Which block holds the transaction: your node's transaction store if it runs one; a block-producer node often
    // doesn't (Koinos' own setup for producers leaves it out, and the call then times out with "context deadline
    // exceeded"), so the public history nodes are asked instead. That answer is only a hint: the transaction and its
    // receipt are always taken from the block as YOUR node's block store holds it, so a wrong hint can only make a
    // fee wait or be skipped, never booked.
    // { state: 'ok', trx } | { state: 'missing' } (no such transaction) | { state: 'later' } (not final yet, or no
    // receipt). A failed read (node down) throws: the caller tries again later.
    // { final: false } (W9a, a send that timed out): a transaction in a block on the main chain counts at once, without
    // waiting for the block to become final; the receipt then says whether it went through or reverted.
    async confirmedTx(id, { final = true } = {}) {
      const own = this._own || (this._own = resilient(new Provider([rpcUrls[0]]), 3)); // retries YOUR node only
      let blocks = null, ownHasIt = false;
      if (!(this._noTxStoreUntil > Date.now())) {
        try {
          // asked once, no retries: a node without a transaction store only times out again
          const once = this._ownOnce || (this._ownOnce = timed(new Provider([rpcUrls[0]])));
          const r = await once.call('transaction_store.get_transactions_by_id', { transaction_ids: [id] });
          const t = r && Array.isArray(r.transactions) ? r.transactions.find(x => x && x.transaction && x.transaction.id === id) : null;
          blocks = t ? (t.containing_blocks || []) : [];
          ownHasIt = !!t;
        } catch (e) {
          // no transaction store on your node (or it can't answer): use the hints for the next hour
          this._noTxStoreUntil = Date.now() + 3600e3;
        }
      }
      // not on your node's transaction store (or it has none, or started after this transaction): ask for a hint
      if (!blocks || !blocks.length) {
        const hist = this._hintHist || (this._hintHist = resilient(new Provider(this.historyUrls || HISTORY_URLS), 2));
        const r = await hist.call('transaction_store.get_transactions_by_id', { transaction_ids: [id] });
        const t = r && Array.isArray(r.transactions) ? r.transactions.find(x => x && x.transaction && x.transaction.id === id) : null;
        blocks = t ? (t.containing_blocks || []) : [];
      }
      blocks = blocks.filter(b => typeof b === 'string' && /^0x[0-9a-f]{1,200}$/i.test(b)).slice(0, 5);
      if (!blocks.length) return { state: ownHasIt ? 'later' : 'missing' }; // your node has it, in no block yet: wait
      const [b, hi] = await Promise.all([
        own.call('block_store.get_blocks_by_id', { block_ids: blocks, return_block: true, return_receipt: true }),
        own.call('chain.get_head_info', {}),
      ]);
      const lib = BigInt((hi && hi.last_irreversible_block) || 0);
      const headId = hi && hi.head_topology && hi.head_topology.id;
      let seen = false;
      for (const it of (b && b.block_items) || []) {
        const trx = it && it.block && (it.block.transactions || []).find(x => x && x.id === id);
        const rc = it && it.receipt && (it.receipt.transaction_receipts || []).find(x => x && x.id === id);
        if (!trx) continue; // your node's copy of this block doesn't hold it (a wrong hint)
        seen = true;
        if (!rc) continue;
        if (!headId || (final && BigInt(it.block_height || 0) > lib)) return { state: 'later' };
        const main = await own.call('block_store.get_blocks_by_height', { head_block_id: headId, ancestor_start_height: String(it.block_height), num_blocks: 1, return_block: false, return_receipt: false });
        const m = main && main.block_items && main.block_items[0];
        if (!m || m.block_id !== it.block_id) continue; // a block of a fork that lost
        return { state: 'ok', height: String(it.block_height), trx: { transaction: trx, receipt: rc } };
      }
      return { state: seen ? 'later' : 'missing' };
    },
    // owner fees waiting in each of our pools
    async ownFees(contract, pairs) {
      const out = [];
      for (const [a, b] of pairs) {
        const { result: r } = await poolC(contract, primary).functions.get_pool({ token_a: contractAddr(a), token_b: contractAddr(b) });
        if (!r || !r.exists) continue;
        out.push({ tokenA: r.token_a, tokenB: r.token_b, feesA: BigInt(r.owner_fees_a || 0), feesB: BigInt(r.owner_fees_b || 0),
          reserveA: BigInt(r.reserve_a || 0), reserveB: BigInt(r.reserve_b || 0), totalShares: BigInt(r.total_shares || 0) });
      }
      return out;
    },
    // AB-070: the pool's time-weighted price totals (get_oracle): token_a's price in token_b, summed over time (Q64.64
    // per second). Two readings give the average price between them, which one trade can't fake.
    // AB-093: read from the first rpc node only (no failover): a fallback node never decides a reinvest
    async poolOracle(contract, tokenA, tokenB) {
      const { result: r } = await poolC(contract, primary).functions.get_oracle({ token_a: contractAddr(tokenA), token_b: contractAddr(tokenB) });
      return decodeOracle(r);
    },
    // holdToken (v5, AB-050): that token's fees stay owed in the pool and only the other token is paid (a frozen token)
    async claimOp(contract, tokenA, tokenB, to, holdToken) {
      const args = { token_a: tokenA, token_b: tokenB, to };
      if (holdToken) args.hold_token = holdToken;
      const { operation } = await poolC(contract).functions.claim_owner_fees(args, { onlyOperation: true });
      return operation;
    },
    // the pool contract's version (get_version); 0 when it can't be read. hold_token exists from v5 on: older code
    // ignores the field, so the bot sends it only to v5 or later.
    async poolVersion(contract) {
      try { return Number(((await poolC(contract, primary).functions.get_version()).result || {}).value || 0); } catch (e) { return 0; }
    },
    async addLiquidityOp(contract, from, tokenA, tokenB, amountA, amountB, minShares, sharesTo) {
      const args = { from, token_a: tokenA, token_b: tokenB, amount_a: amountA.toString(), amount_b: amountB.toString(), min_shares: minShares.toString() };
      if (sharesTo) args.shares_to = sharesTo;
      const { operation } = await poolC(contract).functions.add_liquidity(args, { onlyOperation: true });
      return operation;
    },
    // ---- a token's code fingerprint (read-only): sha256 of its uploaded code as lower-case hex, without the 0x and
    // multihash (1220) prefixes; '' when the node gives none. Used for CODE_TOKENS in bot.js. ----
    // AB-133: safety reads (code pins, contract checks, owner fees, peg balances, receipts) come from the first rpc
    // node only: a fallback node that lies could otherwise answer the pinned hash for changed code
    async codeHash(contract) {
      const r = await primary.invokeGetContractMetadata(contract);
      const h = String((r && r.value && r.value.hash) || '').toLowerCase().replace(/^0x/, '').replace(/^1220(?=[0-9a-f]{64}$)/, '');
      return /^[0-9a-f]{64}$/.test(h) ? h : '';
    },
    // ---- launched-pair tokens (read-only): code fingerprint, upload permission flag and, for the Koinos Tools
    // launch template only, its get_token_settings (read with our own trimmed ABI, never one read from the chain) ----
    async launchInfo(contract) {
      const r = await primary.invokeGetContractMetadata(contract);
      const v = (r && r.value) || {};
      const hash = String(v.hash || '').toLowerCase().replace(/^0x/, '').replace(/^1220(?=[0-9a-f]{64}$)/, '');
      const out = { hash: /^[0-9a-f]{64}$/.test(hash) ? hash : '', uploadFlag: v.authorizes_upload_contract === true, settings: null };
      if (LAUNCH.TEMPLATE_CODE.includes(out.hash)) {
        const { result } = await new Contract({ id: contract, abi: LAUNCH.READ_ABI, provider: primary }).functions.get_token_settings({});
        out.settings = result || null;
      }
      return out;
    },
    // AB-056: does this address have contract code (a token, pool or other contract, not a plain wallet)? A failed
    // read throws: the caller refuses to send.
    async isContract(addr) {
      // mainnet nodes answer the metadata system call. Only a private local test chain (localhost) lacks it ("unknown
      // rpc"); there, and only there, ask the node to run a read on that address: a plain wallet gives exactly
      // {"error":"contract does not exist","code":102} with no logs. Anything else counts as a contract or throws, so a
      // failure is never read as "wallet" (the caller then refuses and sends nothing).
      try {
        const r = await primary.invokeGetContractMetadata(addr);
        return !!(r && r.value && r.value.hash && String(r.value.hash).replace(/^0x/, '').length > 0);
      } catch (e) {
        if (!/unknown rpc/i.test(String(e && e.message || e)) || !rpcUrls.every(u => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(u))) throw e;
      }
      try { await primary.call('chain.read_contract', { contract_id: addr, entry_point: 0, args: '' }); return true; } catch (e) {
        let j = null; try { j = JSON.parse(String(e && e.message || '')); } catch (x) {}
        if (j && j.error === 'contract does not exist' && j.code === 102 && (!j.logs || j.logs.length === 0)) return false;
        if (j && typeof j.code === 'number' && j.code !== 102 && !/unknown rpc|deadline|internal server error/i.test(String(j.error) + String(j.data || ''))) return true;
        throw e;
      }
    },
    // ---- pool upgrade watch (read-only) ----
    // the announced upgrade (get_upgrade) plus the contract's code hash and permission flags
    // kind 'baskets': the Baskets contract (v2's get_upgrade has no allowed_from: an upload is allowed at once; v3 has one)
    // kind 'votes': the Roadmap votes contract (same get_upgrade shape as Baskets); kind 'sharelock': the liquidity
    // lock, which has no owner and no upgrade window at all (only its code hash and flags are watched)
    async upgradeState(contract, _unused, kind = 'pool') {
      let u = null;
      // AB-171: the escrow is watched by its code, flags and events (its announcements arrive as escrow.upgrade_event)
      if (kind !== 'sharelock' && kind !== 'escrow') {
        const c = kind === 'baskets' || kind === 'votes' ? new Contract({ id: contract, abi: kind === 'votes' ? VOTES_ABI : BASKETS_ABI, provider: primary }) : poolC(contract, primary);
        const { result: u0 } = await c.functions.get_upgrade();
        u = upgradeView(kind, u0);
      }
      let meta = null;
      // AB-133: the first node only. A failed read is a failed check (the watch says so), never "no change"
      let last = null;
      try { const r = await primary.invokeGetContractMetadata(contract); if (r && r.value) meta = r.value; } catch (e) { last = e; }
      for (const m of meta ? [] : ['contract_meta_store.get_contract_meta', 'chain.get_contract_meta']) {
        try { const r = await primary.call(m, { contract_id: contract }); if (r && r.meta) { meta = r.meta; break; } } catch (e) { last = last || e; }
      }
      if (!meta && last) throw last;
      const hex = h => (!h ? '' : /^0x/i.test(String(h)) ? String(h).slice(2) : /^(1220)?[0-9a-f]{64}$/i.test(String(h)) ? String(h) : Buffer.from(String(h).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('hex')).toLowerCase().replace(/^1220/, '');
      return {
        announcedAt: String((u && u.announced_at) || '0'), allowedFrom: String((u && u.allowed_from) || '0'), allowedUntil: String((u && u.allowed_until) || '0'),
        hash: meta ? hex(meta.hash) : '',
        named: hex(u && u.code_sha256), // RUN 5 AB-123: the code an announcement names (pool v5, Baskets v3, Votes)
        flags: meta ? ['authorizes_call_contract', 'authorizes_transaction_application', 'authorizes_upload_contract'].map(k => `${k.replace('authorizes_', '')}=${!!meta[k]}`).join(' ') : '',
      };
    },
    // upgrade-related events of the pool contract, from its history after `seq` (null: just return where history
    // ends now). Not irreversible on purpose: an alert should be early (a forked-out one only means a false alarm).
    // AB-067: `opts.contract` reads ANOTHER account's history (the contract's owner, who pays every upload and whose
    // history lists it even when the contract's own history does not) for uploads to and upgrade events of `contract`
    async upgradeEvents(account, seq, historyUrls = ['https://api.koinos.io', 'https://api.koinosblocks.com'], opts = {}) {
      const contract = opts.contract || account;
      const hist = this._uhist || (this._uhist = resilient(new Provider(historyUrls || ['https://api.koinos.io', 'https://api.koinosblocks.com']), 2));
      const pc = poolC(contract), bc = new Contract({ id: contract, abi: BASKETS_ABI, provider }), vc = new Contract({ id: contract, abi: VOTES_ABI, provider });
      if (seq == null) {
        const r = await hist.call('account_history.get_account_history', { address: account, limit: 1, ascending: false, irreversible: false });
        const v = ((r && r.values) || [])[0];
        // no answer: keep 'unknown' (null) so the next check doesn't replay the whole history as new alerts
        return { events: [], next: v ? Number(v.seq_num || 0) + 1 : null };
      }
      const events = []; let next = seq;
      for (let page = 0; page < 10; page++) {
        const r = await hist.call('account_history.get_account_history', { address: account, seq_num: String(next), limit: 500, ascending: true, irreversible: false });
        const vals = (r && r.values) || [];
        for (const v of vals) {
          const t = v.trx; if (!t || !t.receipt) continue;
          // new code uploaded to the contract (that transaction lands in its history too)
          for (const o of ((t.transaction && t.transaction.operations) || [])) {
            if (o.upload_contract && o.upload_contract.contract_id === contract && !t.receipt.reverted) events.push({ name: 'upload_contract', tx: t.transaction.id, seq: Number(v.seq_num || 0), args: {} });
          }
          for (const e of (t.receipt.events || [])) {
            if (e.source !== contract || !/^(pool\.(upgrade_event|upgrade_delay_event|owner_event|share_lock_event|share_lock_announce_event|guardian_event|limits_event|paused_event|token_paused_event|fee_settings_event|fee_settings_announce_event|pool_fees_event)|(baskets|votes)\.(upgrade_event|settings_event)|votes\.rule_event|escrow\.parked_event|escrow\.(upgrade_event|owner_event|guardian_event|settings_event|pause_event))$/.test(e.name)) continue;
            let args = {}; if (e.name.startsWith('escrow.')) args = decodeEscrowEvent(e.name, e.data); else try { args = (await (e.name.startsWith('baskets.') ? bc : e.name.startsWith('votes.') ? vc : pc).decodeEvent(e)).args || {}; } catch (err) { args = { decodeFailed: true }; }
            events.push({ name: e.name, tx: t.transaction && t.transaction.id, seq: Number(v.seq_num || 0), args });
          }
        }
        if (vals.length) next = Number(vals[vals.length - 1].seq_num || 0) + 1;
        if (vals.length < 500) break;
      }
      return { events, next };
    },
    // AB-067: who owns a watched contract (the pool's get_owner, Baskets' and Votes' get_settings). The share lock has
    // no owner: null. An answer that is not an address throws (the check counts as failed, never as "no owner").
    async getOwner(contract, kind = 'pool') {
      // AB-171: the escrow's events name the escrow itself, so its own history is enough (no escrow ABI in the bot)
      if (kind === 'sharelock' || kind === 'escrow') return null;
      const o = kind === 'pool' ? ((await poolC(contract, primary).functions.get_owner()).result || {}).value
        : ((await new Contract({ id: contract, abi: kind === 'votes' ? VOTES_ABI : BASKETS_ABI, provider: primary }).functions.get_settings()).result || {}).owner;
      if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(o || ''))) throw new Error(`could not read the ${kind} contract's owner`);
      return String(o);
    },
    async feeSettings(contract) { return (await poolC(contract, primary).functions.get_fee_settings()).result || {}; },
    // ---- Bot Guard (koinosbox SmartWalletAllowance on the bot's own address) ----
    // One allowance per spend in THIS transaction: exactly this token, only its transfer, only when called by
    // `caller` (KoinDX router or our pool), and used up by the first such call. The router/pool makes that call
    // at the very start of the swap, from the amount in the bot's own top-level operation, before any other
    // token's code runs, so a second request (e.g. from a scam token in the route) finds nothing and is refused.
    // (No value/to in the allowance: tokens like KOIN don't pass call data to the authority check.)
    async guardAllowanceOp(bot, token, caller /* , to, value: enforced by the router/pool operation itself */) {
      const { operation } = await new Contract({ id: bot, abi: GUARD_ABI, provider }).functions.set_allowance({
        type: 1 /* transfer_token */, contract_id: contractAddr(token), entry_point: 0x27f576ca, caller,
      }, { onlyOperation: true });
      return operation;
    },
    // does the bot's address carry the guard?
    // strict (the bot's read at start and its re-reads): a failed read throws, so a node hiccup never looks like "Guard removed"
    // AB-093: from the first rpc node only (no failover): one fallback node's answer never switches the Guard
    async guardActive(bot, { strict = false } = {}) {
      try { const r = await primary.invokeGetContractMetadata(bot); return !!(r && r.value && r.value.authorizes_call_contract && r.value.hash); } catch (e) { if (strict) throw e; return false; }
    },
    async ownSwapOp(contract, from, tokenIn, tokenOut, amountIn, minOut) {
      const { operation } = await poolC(contract).functions.swap({
        from, token_in: contractAddr(tokenIn), token_out: contractAddr(tokenOut), amount_in: amountIn.toString(), min_out: minOut.toString(),
      }, { onlyOperation: true });
      return operation;
    },
    async balance(token, owner) {
      const { result } = await tokenC(token).functions.balanceOf({ owner });
      return BigInt((result && result.value) || 0);
    },
    // AB-133: a balance that a safety check relies on (the peg check's "the pair really holds it"), first node only
    async primaryBalance(token, owner) {
      const { result } = await tokenC(token, primary).functions.balanceOf({ owner });
      return BigInt((result && result.value) || 0);
    },
    async mana(owner) { return BigInt(await provider.getAccountRc(owner)); },
    async allowance(token, owner, spender) {
      const { result } = await tokenC(token).functions.allowance({ owner, spender: spender || ADDR.PERIPHERY });
      return BigInt((result && result.value) || 0);
    },
    async approveOp(token, owner, value, spender) {
      const { operation } = await tokenC(token).functions.approve({ owner, spender: spender || ADDR.PERIPHERY, value: value.toString() }, { onlyOperation: true });
      return operation;
    },
    async swapOp(owner, amountIn, amountOutMin, pathIds) {
      const { operation } = await periphery.functions.swap_tokens_in({
        from: owner, receiver: owner, amountIn: amountIn.toString(), amountOutMin: amountOutMin.toString(), path: pathIds,
      }, { onlyOperation: true });
      return operation;
    },
    async transferOp(token, from, to, value) {
      const { operation } = await tokenC(token).functions.transfer({ from, to, value: value.toString() }, { onlyOperation: true });
      return operation;
    },
    // Sign and send ops as one transaction, then wait for the block.
    // rc_limit is only a ceiling: the chain charges what the transaction really uses. 4-hop loops with the
    // Bot Guard need more than a plain swap (measured up to ~8 KOIN for 5 hops), so allow up to 20 KOIN of mana. The
    // node adds up the ceilings of all the bot's pending transactions, so a smaller ceiling leaves room for the next one.
    // one transaction at a time from this bot: two sent together (a loop while a fee claim is still pending)
    // would pick the same nonce and the second is refused ("invalid account nonce")
    // opts.after (2026-12-22): a transaction the node has just taken and that is still waiting for its block. This one
    // gets the next nonce and goes out NOW, right behind it, instead of after its block (the node counts pending
    // nonces). Later sends wait for both. opts.onSubmitted(signed): called once the node has taken this transaction.
    send(signer, ops, maxManaRaw, opts = {}) {
      const queuedAt = Date.now(); // speed log (2026-12-22): how long a send waited behind an earlier one
      opts = { ...(opts || {}), queuedAt };
      if (opts.after) {
        const run = this._send(signer, ops, maxManaRaw, opts);
        this._queue = Promise.allSettled([this._queue || Promise.resolve(), run]);
        return run;
      }
      const run = this._queue = (this._queue || Promise.resolve()).catch(() => {}).then(() => this._send(signer, ops, maxManaRaw, opts));
      return run;
    },
    // Try the transaction on the node WITHOUT broadcasting it (nothing is sent, nothing is charged) and return the
    // mana it really used. Used by withdraw-bot.bat / rescue-bot.bat to set a ceiling from a real measurement.
    async measureMana(signer, ops, ceilingRaw = 2000000000n) {
      const owner = signer.getAddress();
      const rc = await api.mana(owner);
      const half = rc / 2n;
      const rcLimit = (half < ceilingRaw ? half : ceilingRaw).toString();
      const tx = await Transaction.prepareTransaction({ header: { chain_id: chainId, rc_limit: rcLimit, payer: owner }, operations: ops.filter(Boolean) }, provider, owner);
      const signed = await signer.signTransaction(tx);
      const { receipt } = await provider.sendTransaction(signed, false);
      if (!receipt || receipt.rpc_error) throw new Error('the node did not answer the test run');
      if (receipt.reverted) throw new Error('the test run was refused: ' + JSON.stringify(receipt.logs || []).slice(0, 200));
      if (!/^\d+$/.test(String(receipt.rc_used || ''))) throw new Error('the node did not say how much mana it needs');
      return BigInt(receipt.rc_used);
    },
    // W1: wait until a transaction is in a block, looking every waitPollMs (250 ms) instead of koilib's once a second,
    // so the bot's next loop (which needs the pools as this one left them) starts sooner. Each new block is read once.
    // Throws after timeoutMs (the caller treats that as "sent, not yet confirmed", as before).
    // AB-098: the block is read WITH its receipts, and the answer says whether the transaction reverted in that block
    // (a trade that landed first can make a loop that passed the node's test run fail in the block). A block whose
    // receipts don't name the transaction counts as not found yet (never as a success).
    waitPollMs: 250,
    // sinceHeight: the last block known to be from BEFORE the send (blocks after it are searched); unknown = the head
    // at the first look minus one. A node hiccup while waiting is retried until the time is up.
    async waitIncluded(txId, timeoutMs = 60000, sinceHeight) {
      const end = Date.now() + timeoutMs;
      let seen = Number.isFinite(sinceHeight) ? sinceHeight : null, noReceipt = 0;
      while (Date.now() < end) {
        try {
          const hi = await primary.getHeadInfo(); // AB-133: receipts (reverted or not) from the first node only
          const h = Number(hi.head_topology.height);
          if (seen == null) seen = h - 1; // the block being built may already hold it
          if (h > seen) {
            const from = Math.max(seen + 1, h - 19);
            const r = await primary.call('block_store.get_blocks_by_height', { head_block_id: hi.head_topology.id, ancestor_start_height: String(from), num_blocks: h - from + 1, return_block: true, return_receipt: true });
            let missing = false;
            for (const it of (r && r.block_items) || []) {
              if (!((it.block && it.block.transactions) || []).some(t => t && t.id === txId)) continue;
              const rc = ((it.receipt && it.receipt.transaction_receipts) || []).find(x => x && x.id === txId);
              if (!rc) { missing = true; break; } // in the block but no receipt from this node: look again next poll
              return { blockId: it.block_id, blockNumber: Number(it.block_height), reverted: rc.reverted === true, receipt: rc };
            }
            // a node that keeps giving the block without its receipts: stop early, the send counts as not yet
            // confirmed and the late check books it from the receipt (never a 60 s stall for every transaction)
            if (missing) { if (++noReceipt >= 3) throw new Error('the node gives the block without receipts'); await sleep(this.waitPollMs); continue; }
            seen = h;
          }
        } catch (e) { if (!TRANSPORT.test(String(e && e.message || e))) throw e; }
        await sleep(this.waitPollMs);
      }
      throw new Error(`transaction not in a block after ${timeoutMs} ms`);
    },
    // the extra nodes a taken transaction is also handed to, and how many took / refused a copy (for the window)
    spreadNodes: spreaders.map(x => x.url),
    spreadStats: { sent: 0, ok: 0, failed: 0 },
    // returns when every copy has an answer (never rejects); kept on the signed transaction (not sent: not enumerable)
    // so a transaction chained behind it can hand out its own copies only after these
    spread(signed) {
      const all = [];
      for (const { p } of spreaders) {
        this.spreadStats.sent++;
        all.push(Promise.resolve().then(() => p.call('chain.submit_transaction', { transaction: signed, broadcast: true }))
          .then(() => { this.spreadStats.ok++; }, () => { this.spreadStats.failed++; }));
      }
      const done = Promise.all(all);
      try { Object.defineProperty(signed, 'spreadDone', { value: done, enumerable: false }); } catch (e) { /* frozen: no wait */ }
      return done;
    },
    async _send(signer, ops, maxManaRaw = 2000000000n, opts = {}) {
      // timing (window and ledger only): queueMs = waited behind an earlier send of the bot, submitMs = from here until
      // the node took it (mana and nonce reads, signing, the node's test run), toBlockMs = from then to its block
      const t0 = Date.now(), timing = { queueMs: opts && opts.queuedAt ? t0 - opts.queuedAt : 0 };
      try { return await this._sendTimed(signer, ops, maxManaRaw, opts, timing, t0); }
      catch (e) {
        if (timing.submitMs == null) timing.submitMs = Date.now() - t0; // refused: how long the refusal took
        if (e && typeof e === 'object') { try { e.timing = timing; } catch (x) { /* frozen */ } }
        throw e;
      }
    },
    async _sendTimed(signer, ops, maxManaRaw, opts, timing, t0) {
      const owner = signer.getAddress();
      const rc = await api.mana(owner);
      // never reserve more than half the mana for one transaction, so the next one (e.g. sending VHP to the
      // producer right after a buy) still fits while the first is pending
      const half = rc / 2n;
      const rcLimit = (half < maxManaRaw ? half : maxManaRaw).toString();
      const header = { chain_id: chainId, rc_limit: rcLimit, payer: owner };
      if (opts && opts.after) header.nonce = nonceB64(nonceOf(opts.after.header && opts.after.header.nonce) + 1n);
      const tx = await Transaction.prepareTransaction({ header, operations: ops.filter(Boolean) }, provider, owner);
      const signed = await signer.signTransaction(tx);
      let receipt;
      try { ({ receipt } = await provider.sendTransaction(signed, true)); }
      catch (e) {
        // W9a: the node did not answer in time (or the line dropped), but the transaction may already be in a block.
        // Say which transaction it was, so the bot can look it up and book it once instead of losing it.
        const msg = String(e && e.message ? e.message : e);
        // also a refusal from a second node after the first had a hiccup (it may be "nonce": the first took it)
        if (TRANSPORT.test(msg) || (e && e.retriedSubmit)) throw Object.assign(new Error(msg), { txId: signed.id, maybeSent: true });
        throw e;
      }
      if (receipt && receipt.reverted) throw new Error('transaction reverted (min-return not met); nothing traded');
      timing.submitMs = Date.now() - t0;
      const tTook = Date.now();
      // chained behind another transaction: the other nodes get this one only after they had the first (each copy
      // answered, at most 3 s), so none of them sees the second nonce before the first. Our own node took both already.
      if (opts && opts.after && opts.after.spreadDone) { let t; await Promise.race([opts.after.spreadDone, new Promise(r => { t = setTimeout(r, 3000); if (t.unref) t.unref(); })]); clearTimeout(t); }
      this.spread(signed);
      if (opts && typeof opts.onSubmitted === 'function') { try { opts.onSubmitted(signed); } catch (e) { /* the caller's hook never stops this send */ } }
      let included = true, inBlock = null;
      // the transaction can't be in a block the bot had already seen before it priced this loop
      try { inBlock = await this.waitIncluded(signed.id, 60000, this.lastHead && this.lastHead.height); } catch (e) { included = false; /* sent, not yet confirmed */ }
      timing.toBlockMs = Date.now() - tTook;
      // AB-098: what counts is the receipt in the block, not the node's test run at submission
      if (inBlock && inBlock.reverted) throw Object.assign(new Error(`transaction reverted in its block ${inBlock.blockNumber} (a trade that landed first changed the pools); nothing traded, only the mana was used`), { txId: signed.id, revertedInBlock: true, block: inBlock.blockNumber });
      return { id: signed.id, receipt: inBlock && inBlock.receipt ? inBlock.receipt : receipt, included, block: inBlock ? inBlock.blockNumber : undefined, timing };
    },
  };
  return api;
}

function loadSigner(wif) {
  if (!wif) throw new Error('No bot key. Run "npm run keygen" and put the key in bot.key (see README).');
  return Signer.fromWif(wif.trim());
}

module.exports = { MAINNET_ID, nonceOf, nonceB64, txGains, netTransfer, upgradeView, TRANSPORT, DEADLINE, encodeTransfer, GUARD_ABI, timed, resilient, makeChain, loadSigner, ADDR, LoopCore: globalThis.LoopCore, isOwn, ownParts, contractAddr, decodeOracle };
