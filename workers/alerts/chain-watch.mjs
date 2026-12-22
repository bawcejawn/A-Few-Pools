// Watch-only check of our Koinos contracts, run by the alerts worker's own cron every 5 minutes, so an upgrade
// announcement, a code upload or an owner change is emailed even while the bot (which has its own upgrade watch) is off.
// It only READS public chain data: no key, no wallet, nothing is ever sent to the chain. It does not stop an upload: with
// a contract's upgrade delay off, an announcement and an upload can land in one transaction, and the email comes after.
//
// Every run it reads, for each contract below: the code hash and permission flags, the open upgrade announcement, the
// owner and the proposed owner; and the history of the owner wallet and of each contract since the last run (the owner
// signs every announcement and pays every upload, so an upload that is put back between two runs is still seen). All
// changes of one run go out as ONE email. What was seen is saved only after that email really went out, so a refused
// email is tried again next run. A whole run reads ONE node, and only one whose newest block is recent and not older
// than what was already seen: a frozen node counts as no answer, never as "nothing changed".
// Known limit: a node whose history index (apart from its blocks) froze exactly where the last run ended can't be told from
// a quiet account; the direct reads above still see every change that is still there.
// A node that renumbered its history to a shorter one counts as failing for 2 hours; then it is picked up again.
export const TARGETS = [
  { id: 'pool', name: 'Pool', contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', owner: 'pool' },
  { id: 'baskets', name: 'Baskets', contract: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch', owner: 'settings', pendingField: 5 },
  { id: 'votes', name: 'Roadmap votes', contract: '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24', owner: 'settings', pendingField: 2 },
  { id: 'sharelock', name: 'Liquidity lock', contract: '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U', owner: null }, // no owner, no upgrades: code only
];
export const RPCS = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
// entry points of the read-only methods (js/poolabi.js, bot/src/baskets-abi.json, bot/src/votes-abi.json)
export const ENTRY = { get_owner: 0xecabdcbb, get_pending_owner: 0x9503bfb1, get_upgrade: 0xec69cae1, get_settings: 0xf2dddcff };
export const CHAIN = { timeoutMs: 15e3, freshMs: 10 * 60e3, overlap: 20, pages: 10, staleMs: 2 * 3600e3 };
const OWNER_PAGE = 'https://afewpools.com/owner.html';

// ---------- reading ----------

// one JSON-RPC call to one node
async function call(fetchFn, url, method, params) {
  try {
    const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(CHAIN.timeoutMs) });
    const j = await r.json();
    if (j && j.error) throw new Error(String(j.error.message || 'node error'));
    if (!j || typeof j.result !== 'object' || !j.result) throw new Error('empty answer');
    return j.result;
  } catch (e) { throw new Error(`${method}: ${String(e && e.message).slice(0, 100)}`); }
}
// a node's newest block height, or an error when that block is old (a stuck node, or a halted chain) or below `min`
async function freshHeight(fetchFn, url, now, min) {
  const h = await call(fetchFn, url, 'chain.get_head_info', {});
  const height = Number(h.head_topology && h.head_topology.height), at = Number(h.head_block_time);
  if (!Number.isSafeInteger(height) || height <= 0 || !(now - at < CHAIN.freshMs)) throw new Error('the node\'s newest block is old');
  if (height < min) throw new Error('the node is behind what was already seen');
  return height;
}

const bytes = b64 => Uint8Array.from(atob(String(b64 || '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hex = u => [...u].map(x => x.toString(16).padStart(2, '0')).join('');

// the fields of one protobuf message: number -> BigInt (varint) or bytes. Anything unexpected throws (a failed check).
export function fields(u) {
  const out = {}; let i = 0;
  const varint = () => { let v = 0n, s = 0n; for (;;) { if (i >= u.length || s > 63n) throw new Error('bad protobuf'); const b = u[i++]; v |= BigInt(b & 127) << s; if (b < 128) return v; s += 7n; } };
  while (i < u.length) {
    const tag = Number(varint()), type = tag & 7, no = tag >>> 3;
    if (type === 0) out[no] = varint();
    else if (type === 2) { const n = Number(varint()); if (i + n > u.length) throw new Error('bad protobuf'); out[no] = u.slice(i, i + n); i += n; }
    else throw new Error('bad protobuf');
  }
  return out;
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(u) {
  let n = 0n, s = ''; for (const b of u) n = n * 256n + BigInt(b);
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of u) { if (b) break; s = '1' + s; }
  return s;
}
// an address as its 25 bytes
export function unbase58(s) {
  let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const u = []; for (let i = 0; i < 25; i++) { u.unshift(Number(n & 255n)); n >>= 8n; }
  return Uint8Array.from(u);
}
const b64url = u => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_');
const address = u => (u && u.length ? base58(u) : '');

async function read(rpc, contract, method) {
  const r = await rpc( 'chain.read_contract', { contract_id: contract, entry_point: ENTRY[method], args: '' });
  return fields(bytes(r.result));
}

// what one contract looks like now. `before`: what it looked like last time. New code may answer nothing else any more
// (no get_owner, ...), so its code hash and flags are always reported: the unread rest keeps its old values, in `error`.
export async function look(rpc, t, before = null) {
  const r = await rpc('chain.invoke_system_call', { name: 'get_contract_metadata', args: b64url([10, 25, ...unbase58(t.contract)]) });
  const inner = fields(bytes(r.value))[1], meta = inner instanceof Uint8Array ? fields(inner) : {};
  const code = meta[1] instanceof Uint8Array ? hex(meta[1]).replace(/^1220(?=[0-9a-f]{64}$)/, '') : '';
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('no code hash');
  // fields 3, 4, 5: authorizes_call_contract, authorizes_transaction_application, authorizes_upload_contract
  const now = { code, flags: [3, 4, 5].map(n => (meta[n] === 1n ? 1 : 0)).join('') };
  if (!t.owner) return { now };
  try { return { now: { ...now, ...await roles(rpc, t) } }; } catch (e) { if (!before) throw e; return { now: { ...before, ...now }, error: e }; }
}
async function roles(rpc, t) {
  const out = {};
  if (t.owner === 'pool') {
    out.owner = address((await read(rpc, t.contract, 'get_owner'))[1]);
    out.pending = address((await read(rpc, t.contract, 'get_pending_owner'))[1]);
  } else {
    const s = await read(rpc, t.contract, 'get_settings');
    out.owner = address(s[1]); out.pending = address(s[t.pendingField]);
  }
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(out.owner)) throw new Error('no owner');
  // the pool's answer: announced, from, until, cancelled, code; Baskets' and Votes': announced, until, from, code
  const u = await read(rpc, t.contract, 'get_upgrade'), [from, until, code] = t.owner === 'pool' ? [2, 3, 5] : [3, 2, 4];
  out.announced = String(u[1] || 0n);
  out.window = [String(u[from] || u[1] || 0n), String(u[until] || 0n), u[code] instanceof Uint8Array ? hex(u[code]) : ''];
  return out;
}

const history = async (rpc, account, extra) => (await rpc('account_history.get_account_history', { address: account, irreversible: false, ...extra })).values || [];
const seqOf = v => Number(v.seq_num || 0);

const WATCHED_EVENT = /^(pool\.(upgrade_event|upgrade_delay_event|owner_event)|(baskets|votes)\.(upgrade_event|settings_event))$/;
// uploads to, and upgrade and owner events of, our contracts in one history entry
export function notesIn(v) {
  const t = v.trx, out = [];
  if (!t || !t.receipt || t.receipt.reverted) return out;
  const id = String((t.transaction && t.transaction.id) || ''), tx = /^0x1220[0-9a-f]{64}$/.test(id) ? id : `unreadable-${seqOf(v)}`;
  const of = id => TARGETS.find(x => x.contract === id);
  for (const o of (t.transaction && t.transaction.operations) || []) {
    const c = o.upload_contract && of(o.upload_contract.contract_id);
    if (c) out.push({ key: `${tx}:upload:${c.id}`, rank: 0, tx, title: `new code UPLOADED to ${c.name}` });
  }
  for (const e of t.receipt.events || []) {
    const c = of(e.source);
    if (!c || !WATCHED_EVENT.test(e.name)) continue;
    const kind = e.name.split('.')[1];
    out.push({ key: `${tx}:${kind}:${c.id}`, tx, ...{
      upgrade_event: { rank: 2, title: `${c.name} upgrade announced, cancelled or used` },
      upgrade_delay_event: { rank: 4, title: `${c.name} upgrade delay switched on` },
      owner_event: { rank: 1, title: `${c.name} owner change proposed or completed` },
      settings_event: { rank: 3, title: `${c.name} settings or owner changed` },
    }[kind] });
  }
  return out.filter((n, i) => out.findIndex(m => m.key === n.key) === i);
}

// the history of an account (an owner wallet, or a contract itself) since `h.next`. The last few entries are read again every time: a block that was replaced can
// put another transaction under a number already read. h: { next, seen } or null for a wallet not read before; quietStart:
// such a wallet's older entries are only remembered, not reported (they are reported for a wallet that just became owner).
export async function accountNotes(rpc, account, h, quietStart, mayBeEmpty, now) {
  const newest = await history(rpc, account, { limit: 1, ascending: false });
  if (!newest.length) { // an owner always has history, and history never gets shorter: never a silent skip
    if (mayBeEmpty && !(h && h.next)) return { notes: [], h: { next: 0, seen: [] } };
    throw new Error('history: empty answer');
  }
  const top = seqOf(newest[0]) + 1;
  if (h && top < h.next) {
    // history never gets shorter: this node's index is behind (try the other node). Still so after 2 hours: it was
    // renumbered, so go on from its newest entries instead of staying blind (what was told before is in `seen`)
    if (!(h.behindSince && now - h.behindSince > CHAIN.staleMs)) throw Object.assign(new Error('history: behind what was already read'), { behind: true });
    h = { ...h, next: top };
  }
  const from = Math.max(0, (h ? h.next ?? top : top) - CHAIN.overlap), found = [];
  let next = from;
  for (let p = 0; p < CHAIN.pages && next < top; p++) {
    const vals = await history(rpc, account, { seq_num: String(next), limit: 50, ascending: true });
    if (!vals.length) throw new Error('history: page missing');
    for (const v of vals) found.push(...notesIn(v));
    next = seqOf(vals[vals.length - 1]) + 1;
  }
  next = Math.max(next, h ? h.next : 0);
  const seen = (h && h.seen) || [], keys = found.map(n => n.key);
  return {
    notes: h || !quietStart ? found.filter(n => !seen.includes(n.key)) : [],
    // kept across runs (the newest 300): a node that is a little behind must not make old news look new again
    h: { next, seen: [...seen.filter(k => !keys.includes(k)), ...keys].slice(-300) },
  };
}

// ---------- telling ----------

const when = ms => new Date(Number(ms)).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' New York time';
const flagText = f => (f === '111' ? 'all three on' : `call=${f[0]} transaction=${f[1]} upload=${f[2]}`);

const announcement = s => `Announced: ${when(s.announced)}\nUpload allowed: ${when(s.window[0])} to ${when(s.window[1])}${s.window[2] ? `\nIt names this new code: ${s.window[2]}` : ''}`;

export function changes(t, a, b) {
  const out = [], add = (rank, title, text) => out.push({ rank, title, text });
  if (a.code !== b.code) add(0, `${t.name} CODE CHANGED`, `Old code: ${a.code}\nNew code: ${b.code}`);
  if (a.flags !== b.flags) add(0, `${t.name} permission flags changed`, `Before: ${flagText(a.flags)}\nNow: ${flagText(b.flags)}`);
  if (!t.owner) return out;
  if (a.owner !== b.owner) add(1, `${t.name} OWNER CHANGED`, `Before: ${a.owner}\nNow: ${b.owner}`);
  if (a.pending !== b.pending) add(1, b.pending ? `${t.name}: a new owner is proposed` : `${t.name}: the owner proposal is closed`, `Proposed owner: ${b.pending || 'none'}`);
  if (a.announced !== b.announced) add(2, b.announced !== '0' ? `${t.name} upgrade ANNOUNCED` : `${t.name} upgrade announcement closed`, b.announced !== '0' ? announcement(b) : 'It was cancelled, or an upload used it.');
  return out;
}

const describe = (t, s) => `${t.name} (${t.contract})\n  code ${s.code}, permission flags ${flagText(s.flags)}` +
  (t.owner ? `\n  owner ${s.owner}${s.pending ? `, PROPOSED owner ${s.pending}` : ''}\n  ${s.announced !== '0' ? `an upgrade IS ANNOUNCED (${when(s.announced)})` : 'no upgrade announced'}` : '');

const WHAT_TO_DO = `If you did this yourself, there is nothing to do.\n\nIF YOU DID NOT DO THIS:\n` +
  `1. Open ${OWNER_PAGE} with your owner wallet, press that contract's cancel button ("Cancel upgrade", "Cancel Baskets upgrade" or "Cancel Roadmap votes upgrade") and pause the pools.\n` +
  '2. If the code has NOT changed yet, take your liquidity out now (that works while paused too).\n' +
  '3. Keep the contract keys unplugged, and follow your emergency plan.\n4. Tell Claude.';

// one full look through one node: the new state and what to tell
async function lookAll(rpc, old, now) {
  const before = (old && old.targets) || {}, histories = (old && old.histories) || {};
  const st = { since: (old && old.since) || now, okAt: (old && old.okAt) || null, height: 0, failing: [], targets: { ...before }, histories: {} };
  const found = [], started = [], fail = (name, e) => { if (!st.failing.includes(name)) st.failing.push(name); console.log(`contract watch: ${name}: ${e.message}`); };
  // the owners known so far (also one that just handed over: its last moves), and a wallet whose last read failed
  const owners = new Set(Object.keys(histories).filter(a => histories[a].retry || TARGETS.some(t => (before[t.id] || {}).owner === a)));
  for (const t of TARGETS) {
    try {
      const a = before[t.id], { now: b, error } = await look(rpc, t, a);
      if (a) found.push(...changes(t, a, b)); else started.push(describe(t, b));
      st.targets[t.id] = b;
      if (b.owner) owners.add(b.owner);
      if (error) fail(t.name, error);
    } catch (e) { fail(t.name, e); }
  }
  const becameOwner = o => TARGETS.some(t => before[t.id] && before[t.id].owner !== o && st.targets[t.id].owner === o);
  const own = TARGETS.map(t => t.contract), notes = [];
  for (const a of new Set([...owners, ...own])) {
    const isOwn = own.includes(a), h = histories[a] || null;
    try { const r = await accountNotes(rpc, a, h, !becameOwner(a), isOwn, now); notes.push(...r.notes); st.histories[a] = r.h; }
    catch (e) {
      // next: null = a new owner's wallet not read yet: its newest entries are still to be told, not just remembered
      if (h || becameOwner(a)) st.histories[a] = { ...(h || { next: null, seen: [] }), retry: !isOwn, ...(e.behind ? { behindSince: (h && h.behindSince) || now } : {}) };
      fail(isOwn ? 'contract history' : 'owner history', e);
    }
  }
  // the same transaction is often listed under the owner and under the contract: told once
  const told = new Set(Object.values(histories).flatMap(h => h.seen));
  for (const n of notes) if (!told.has(n.key)) { told.add(n.key); found.push({ ...n, text: n.tx.startsWith('0x') ? `Transaction: https://koinosscan.com/tx/${n.tx}` : 'Its transaction id could not be read.' }); }
  return { st, found: found.sort((x, y) => x.rank - y.rank), started };
}

// store: { get(name), put(name, value) }; mail(title, text) -> true when the email really went out.
// Saved under 'contracts' ('chain' is the email allowance's own counter):
// { since, okAt, height, heightAt, failing, targets: { id: look }, histories: { account: { next, seen, retry, behindSince } } }
export async function chainWatch({ fetch: fetchFn, store, mail, now = Date.now() }) {
  const old = await store.get('contracts');
  // never go back to an older view of the chain; after 2 hours without an accepted node only the block's age counts (so one
  // wrong height can't stop the watch for good)
  const min = old && old.heightAt && now - old.heightAt < CHAIN.staleMs ? old.height || 0 : 0;
  let best = null;
  for (const url of RPCS) {
    let height;
    try { height = await freshHeight(fetchFn, url, now, min); } catch (e) { console.log(`contract watch: node ${RPCS.indexOf(url) + 1}: ${e.message}`); continue; }
    const r = await lookAll((method, params) => call(fetchFn, url, method, params), old, now);
    r.st.height = height; r.st.heightAt = now;
    if (!best || r.st.failing.length < best.st.failing.length) best = r;
    if (!best.st.failing.length) break;
  }
  // a watch that never worked yet says so at once, one time (later outages: the "NOT working" email after 2 hours)
  const neverRead = !(old && (old.troubleTold || Object.keys(old.targets).length));
  const trouble = failing => mail('Contract watch started, but can\'t read the chain yet', `The first look at your contracts did not work (failing: ${failing.join(', ')}). It tries again every 5 minutes, and emails "Contract watch is ON" when it works. Until then this worker does not fully watch your contracts.`);
  if (!best) { // nothing could be read: only note it, so the "NOT working" email can go out
    const failing = ['no node with a recent block'], told = neverRead && await trouble(failing);
    await store.put('contracts', { ...(old || { since: now, okAt: null, targets: {}, histories: {} }), failing, ...(told ? { troubleTold: true } : {}) });
    return { sent: [], failing: ['no node with a recent block'], started: 0 };
  }
  const { st, found, started } = best;
  if (!st.failing.length) st.okAt = now;
  let sent = true, troubleTold = !!(old && old.troubleTold);
  if (found.length) sent = await mail(`ALERT: ${found[0].title}${found.length > 1 ? ` (and ${found.length - 1} more)` : ''}`,
    found.map(f => `${f.title}\n${f.text}`).join('\n\n') + '\n\n' + WHAT_TO_DO + (started.length ? '\n\nNow also watched:\n' + started.join('\n') : ''));
  else if (started.length) sent = await mail('Contract watch is ON', 'This worker now checks these contracts every 5 minutes, also while the bot is off, and emails you about any upgrade announcement, code upload or owner change. It only reads.\n\n' + started.join('\n\n') + (st.failing.length ? `\n\nNot readable yet: ${st.failing.join(', ')}. It keeps trying.` : ''));
  else if (neverRead && st.failing.length) troubleTold = await trouble(st.failing); // refused: tried again next run, but what was seen is saved
  if (troubleTold) st.troubleTold = true;
  if (sent) await store.put('contracts', st);
  return { sent: sent ? found.map(f => f.title) : null, failing: st.failing, started: started.length };
}

// for the worker's half-hourly check and its daily email: is this watch itself working?
export function chainHealth(st, now) {
  if (!st) return { ok: false, text: 'not started yet' };
  const ok = now - (st.okAt || st.since) < CHAIN.staleMs;
  return { ok, text: `${st.okAt ? `last good check ${Math.round((now - st.okAt) / 60e3)} minutes ago` : 'no good check yet'}${st.failing && st.failing.length ? ` (failing: ${st.failing.join(', ')})` : ''}` };
}
