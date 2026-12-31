// Watch-only check of our Koinos contracts, run by the alerts worker's own cron every 5 minutes, so an upgrade
// announcement, a code upload or an owner change is emailed even while the bot (which has its own upgrade watch) is off.
// It only READS public chain data: no key, no wallet, nothing is ever sent to the chain. It does not stop an upload: with
// a contract's upgrade delay off, an announcement and an upload can land in one transaction, and the email comes after.
//
// Every run it reads, for each contract below: the code hash and permission flags, the open upgrade announcement, the
// owner and the proposed owner; and the history of the owner wallet and of each contract since the last run (the owner
// signs every announcement and pays every upload, so an upload that is put back between two runs is still seen). All
// changes of one run go out as ONE email. What was seen is saved only after that email really went out, so a refused
// email is tried again next run.
// The pool's other owner switches are told too: fee wallet, Share lock and guardian (now and waiting), pool fees, pause,
// token pause and limits. An email with nothing but pauses, resumes and limits has its own smaller allowance, so many of
// them can't use up the one for code, owner and settings changes; one that has to wait goes out with the next.
// For the tokens in TARGETS (codeOnly): the code hash and flags, every run.
// A whole run reads ONE node, and only one whose newest block is recent and not older
// than what was already seen: a frozen node counts as no answer, never as "nothing changed".
// Known limit: a node whose history index (apart from its blocks) froze exactly where the last run ended can't be told from
// a quiet account; the direct reads above still see every change that is still there.
// A node that renumbered its history to a shorter one counts as failing for 2 hours; then it is picked up again, and its
// newest 300 entries are read once more, so what happened meanwhile is told (some of it may be old news).
// AB-222: after a good look at one node, the other one is asked how the contracts look too. If they differ on two runs in a
// row, that is emailed (once per difference): one of the two is wrong, or shows an old state.
export const TARGETS = [
  { id: 'pool', name: 'Pool', contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', owner: 'pool' },
  { id: 'baskets', name: 'Baskets', contract: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch', owner: 'settings', pendingField: 5 },
  { id: 'votes', name: 'Roadmap votes', contract: '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24', owner: 'settings', pendingField: 2 },
  { id: 'sharelock', name: 'Liquidity lock', contract: '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U', owner: null }, // no owner, no upgrades: code only
  // tokens in our pools whose contract can be updated by its makers
  { id: 'koindx', name: 'KOINDX token', contract: '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', owner: null, codeOnly: true },
  { id: 'veth', name: 'vETH token', contract: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', owner: null, codeOnly: true },
  { id: 'vusdt', name: 'vUSDT token', contract: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', owner: null, codeOnly: true },
  { id: 'vusdc', name: 'vUSDC token', contract: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', owner: null, codeOnly: true },
  { id: 'flour', name: 'FLOUR token', contract: '13bm6b223bAnXrUfWHSpx6u3RR2eUs1zrb', owner: null, codeOnly: true },
];
export const RPCS = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
// entry points of the read-only methods (js/poolabi.js, bot/src/baskets-abi.json, bot/src/votes-abi.json)
export const ENTRY = { get_owner: 0xecabdcbb, get_pending_owner: 0x9503bfb1, get_upgrade: 0xec69cae1, get_settings: 0xf2dddcff,
  // the pool's switches: the first three since v4 or before, the others only from v5
  get_version: 0xe67e6685, get_fee_settings: 0xe0779895, get_paused: 0x567d3980,
  get_pending_fee_settings: 0x8467b492, get_share_lock: 0xce729dec, get_pending_share_lock: 0x66a046a9, get_guardian: 0x0a844de8 };
export const CHAIN = { timeoutMs: 15e3, freshMs: 10 * 60e3, overlap: 20, pages: 10, staleMs: 2 * 3600e3, reread: 300, blockMs: 3000, spareBlocks: 400, nearBlocks: 60, aheadMs: 60e3, lagRuns: 6 };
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
// a node's newest block { height, at }, or an error when that block is old (a stuck node, or a halted chain), from the
// future, or below `min`
async function freshHead(fetchFn, url, now, min, max = Infinity) {
  const h = await call(fetchFn, url, 'chain.get_head_info', {});
  const height = Number(h.head_topology && h.head_topology.height), at = Number(h.head_block_time);
  if (!Number.isSafeInteger(height) || height <= 0 || !(now - at < CHAIN.freshMs)) throw new Error('the node\'s newest block is old');
  if (at - now > CHAIN.aheadMs) throw new Error('the node\'s newest block is from the future');
  if (height > max) throw new Error('the node names a block that can not exist yet');
  if (height < min) throw new Error('the node is behind what was already seen');
  return { height, at };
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
  let all, error;
  try { all = { ...now, ...await roles(rpc, t) }; } catch (e) { if (!before) throw e; all = { ...before, ...now }; error = e; }
  if (t.owner === 'pool') {
    try { all.switches = await switches(rpc, t); }
    catch (e) { if (before && before.switches) all.switches = before.switches; error = error || e; }
  }
  return error ? { now: all, error } : { now: all };
}
// the pool's owner switches, each as text ('' = none; a waiting one ends in " @from-to", its times in ms, see shown()).
// The contract writes "none" as an empty field, not as a missing one, so only a readable address counts
async function switches(rpc, t) {
  const get = m => read(rpc, t.contract, m), out = {};
  const feeText = f => (address(f[1]) || address(f[2]) ? `fee wallet ${address(f[1]) || 'none'}, collector ${address(f[2]) || 'none'}` : '');
  const version = Number((await get('get_version'))[1] || 0n), v5 = version >= 5;
  if (!version) throw new Error('no version');
  const times = (from, to) => ` @${from || 0n}-${to || 0n}`;
  out.fees = feeText(await get('get_fee_settings'));
  out.paused = (await get('get_paused'))[1] ? 'PAUSED' : '';
  const pf = v5 ? await get('get_pending_fee_settings') : {}, pl = v5 ? await get('get_pending_share_lock') : {};
  out.nextFees = feeText(pf) && feeText(pf) + times(pf[3], pf[4]);
  out.lock = v5 ? address((await get('get_share_lock'))[1]) : '';
  out.nextLock = address(pl[1]) && address(pl[1]) + times(pl[2], pl[3]);
  out.guardian = v5 ? address((await get('get_guardian'))[1]) : '';
  return out;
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
// the pool's owner switches: [rank, what to say about the event's own fields]. Rank LOW and up: the smaller allowance.
// (settings that Votes' owner switches: an item opened for votes, and what its votes count)
const LOW = 7, pct = v => `${Number(v || 0n) / 100}%`, or = (u, none) => address(u) || none;
const feeWords = d => `Fee wallet: ${or(d[1], 'none')}\nCollector: ${or(d[2], 'none')}`;
const SWITCH_EVENT = {
  'pool.fee_settings_event': [3, 'fee wallet settings changed', feeWords],
  'pool.fee_settings_announce_event': [3, 'fee wallet change announced or dropped', d => (address(d[1]) || address(d[2]) ? feeWords(d) + `\nCan be switched on${span(d[3], d[4])}` : 'No fee wallet change is waiting any more.')],
  'pool.share_lock_event': [3, 'Share lock contract changed', d => `Share lock: ${or(d[1], 'none (switched off)')}`],
  'pool.share_lock_announce_event': [3, 'Share lock change announced or dropped', d => (address(d[1]) ? `Next Share lock: ${address(d[1])}\nCan be switched on${span(d[2], d[3])}` : 'No Share lock change is waiting any more.')],
  'pool.guardian_event': [3, 'guardian changed', d => `Guardian (can only pause): ${or(d[1], 'none (removed)')}`],
  'pool.pool_fees_event': [5, 'pool fees changed', d => `Pool: ${or(d[1], '?')} / ${or(d[2], '?')}\nSwap fee: ${pct(d[3])}, now ${pct(d[4])}\nOwner share of it: ${pct(d[5])}, now ${pct(d[6])}`],
  'pool.paused_event': [LOW, 'paused or resumed', d => (d[1] ? 'Swaps and deposits were PAUSED.' : 'Swaps and deposits were resumed.')],
  'pool.token_paused_event': [LOW, 'token paused or resumed', d => `Token ${or(d[1], '?')} was ${d[2] ? 'PAUSED' : 'resumed'}, by ${or(d[3], '?')}`],
  'votes.rule_event': [3, 'item opened for votes', d => `Item: ${d[1] instanceof Uint8Array ? new TextDecoder().decode(d[1]).replace(/[^a-z0-9-]/g, '?').slice(0, 32) : '?'}\n${Number(d[2] || 0n) ? `Votes count the voter's balance of the token ${or(d[3], '?')}.` : 'One wallet, one vote.'}`],
  'pool.limits_event': [LOW, 'safety limits changed', d => `Outflow: ${d[1] ? pct(d[1]) : 'off'}\nPrice move: ${d[2] ? pct(d[2]) : 'off'}\nWindow: ${Number(d[3] || 0n) ? Number(d[3]) / 60 + ' minutes' : 'one hour'}`],
};
// uploads to, and upgrade, owner and switch events of, our contracts in one history entry
export function notesIn(v) {
  const t = v.trx, out = [], nth = {};
  if (!t || !t.receipt || t.receipt.reverted) return out;
  const id = String((t.transaction && t.transaction.id) || ''), tx = /^0x1220[0-9a-f]{64}$/.test(id) ? id : `unreadable-${seqOf(v)}`;
  const of = id => TARGETS.find(x => x.contract === id);
  for (const o of (t.transaction && t.transaction.operations) || []) {
    const c = o.upload_contract && of(o.upload_contract.contract_id);
    if (c) out.push({ key: `${tx}:upload:${c.id}`, rank: 0, tx, title: `new code UPLOADED to ${c.name}`, token: !!c.codeOnly });
  }
  for (const e of t.receipt.events || []) {
    const c = of(e.source);
    if (!c) continue;
    const sw = e.name.startsWith(c.id + '.') && Object.hasOwn(SWITCH_EVENT, e.name) && SWITCH_EVENT[e.name];
    if (sw) { // one transaction can hold the same event more than once (pause, then resume): each one counts
      const n = nth[e.name] = (nth[e.name] ?? -1) + 1;
      let detail; try { detail = sw[2](fields(bytes(e.data))); } catch (x) { detail = 'Its new values could not be read: look at the Owner page.'; }
      out.push({ key: `${tx}:${e.name.split('.')[1]}:${c.id}${n ? '#' + n : ''}`, tx, rank: sw[0], title: `${c.name} ${sw[1]}`, detail, added: true });
      continue;
    }
    if (!WATCHED_EVENT.test(e.name)) continue;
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
    if (mayBeEmpty && !(h && h.next)) return { notes: [], h: { v: 3, next: 0, seen: [] } };
    throw new Error('history: empty answer');
  }
  const top = seqOf(newest[0]) + 1;
  let back = CHAIN.overlap;
  if (h && top < h.next) {
    // history never gets shorter: this node's index is behind (try the other node). Still so after 2 hours: it was
    // renumbered, so go on from its newest entries instead of staying blind (what was told before is in `seen`)
    if (!(h.behindSince && now - h.behindSince > CHAIN.staleMs)) throw Object.assign(new Error('history: behind what was already read'), { behind: true });
    h = { ...h, next: top }; back = CHAIN.reread;
  }
  const from = Math.max(0, (h ? h.next ?? top : top) - back), found = [];
  let next = from;
  for (let p = 0; p < CHAIN.pages && next < top; p++) {
    const vals = await history(rpc, account, { seq_num: String(next), limit: 50, ascending: true });
    if (!vals.length) throw new Error('history: page missing');
    for (const v of vals) for (const n of notesIn(v)) found.push({ ...n, seq: seqOf(v) });
    next = seqOf(vals[vals.length - 1]) + 1;
  }
  next = Math.max(next, h ? h.next : 0);
  const seen = (h && h.seen) || [], keys = found.map(n => n.key);
  return {
    // `v`: a history saved before the switches (none) or opened items (2) were watched: the ones in entries already read then are old news
    notes: h || !quietStart ? found.filter(n => !seen.includes(n.key) && !(n.added && h && (!h.v || (h.v < 3 && n.key.includes(':rule_event:'))) && n.seq < (h.next ?? 0))) : [],
    // kept across runs (the newest 300): a node that is a little behind must not make old news look new again
    h: { v: 3, next, seen: [...seen.filter(k => !keys.includes(k)), ...keys].slice(-300) },
  };
}

// ---------- telling ----------

const when = ms => new Date(Number(ms)).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' New York time';
// ", from ... to ..." for a waiting change
const span = (from, to) => `, from ${when(from || 0n)} to ${when(to || 0n)}`;
const shown = s => String(s).replace(/ @(\d+)-(\d+)$/, (m, from, to) => span(from, to));
const flagText = f => (f === '111' ? 'all three on' : `call=${f[0]} transaction=${f[1]} upload=${f[2]}`);

const announcement = s => `Announced: ${when(s.announced)}\nUpload allowed: ${when(s.window[0])} to ${when(s.window[1])}${s.window[2] ? `\nIt names this new code: ${s.window[2]}` : ''}`;

export function changes(t, a, b) {
  const out = [], add = (rank, title, text) => out.push({ rank, title, text });
  const SWITCH = { fees: ['fee wallet settings changed', 3], nextFees: ['waiting fee wallet change', 3], lock: ['Share lock contract changed', 3], nextLock: ['waiting Share lock change', 3], guardian: ['guardian changed', 3], paused: [b.switches && b.switches.paused ? 'is PAUSED' : 'is running again', LOW] };
  if (a.code !== b.code) add(0, `${t.name} CODE CHANGED`, `Old code: ${a.code}\nNew code: ${b.code}`);
  if (a.flags !== b.flags) add(0, `${t.name} permission flags changed`, `Before: ${flagText(a.flags)}\nNow: ${flagText(b.flags)}`);
  if (!t.owner) return out;
  if (a.owner !== b.owner) add(1, `${t.name} OWNER CHANGED`, `Before: ${a.owner}\nNow: ${b.owner}`);
  if (a.pending !== b.pending) add(1, b.pending ? `${t.name}: a new owner is proposed` : `${t.name}: the owner proposal is closed`, `Proposed owner: ${b.pending || 'none'}`);
  if (a.announced !== b.announced) add(2, b.announced !== '0' ? `${t.name} upgrade ANNOUNCED` : `${t.name} upgrade announcement closed`, b.announced !== '0' ? announcement(b) : 'It was cancelled, or an upload used it.');
  // (a.switches is missing the first time they are read: nothing to compare with)
  if (a.switches && b.switches) for (const [k, [title, rank]] of Object.entries(SWITCH)) if (a.switches[k] !== b.switches[k])
    add(rank, `${t.name} ${title}`, k === 'paused' ? 'Withdrawals always work.' : `Before: ${shown(a.switches[k] || 'none')}\nNow: ${shown(b.switches[k] || 'none')}`);
  return out;
}

const describe = (t, s) => `${t.name} (${t.contract})\n  code ${s.code}, permission flags ${flagText(s.flags)}` +
  (t.owner ? `\n  owner ${s.owner}${s.pending ? `, PROPOSED owner ${s.pending}` : ''}\n  ${s.announced !== '0' ? `an upgrade IS ANNOUNCED (${when(s.announced)})` : 'no upgrade announced'}` : '') +
  (s.switches ? `\n  ${s.switches.fees || 'no fee wallet'}\n  Share lock ${s.switches.lock || 'none'}, guardian ${s.switches.guardian || 'none'}, ${s.switches.paused || 'running'}` +
    (s.switches.nextFees ? `\n  WAITING fee change: ${shown(s.switches.nextFees)}` : '') + (s.switches.nextLock ? `\n  WAITING Share lock: ${shown(s.switches.nextLock)}` : '') : '');

const WHAT_TO_DO = `If you did this yourself, there is nothing to do.\n\nIF YOU DID NOT DO THIS:\n` +
  `1. Open ${OWNER_PAGE} with your owner wallet, press that contract's cancel button ("Cancel upgrade", "Cancel Baskets upgrade" or "Cancel Roadmap votes upgrade") and pause the pools. Put back a fee wallet, Share lock or guardian you did not choose.\n` +
  '2. If the code has NOT changed yet, take your liquidity out now (that works while paused too).\n' +
  '3. Keep the contract keys unplugged, and follow your emergency plan.\n4. Tell Claude.';

const SPLIT = 'THE TWO NODES DISAGREE: one of them is wrong or shows an old state. This does not say that a contract changed. ' +
  'Do nothing on the chain yet: ask Claude to compare the nodes, and wait with swaps, deposits and uploads until they agree.';

const TOKEN_CHANGED = `A TOKEN'S CONTRACT CHANGED: its makers can do this, and it can be a normal update, but the token may work differently now.\n` +
  `1. If you don't know why it changed, open ${OWNER_PAGE} with your owner wallet and pause the pools (withdrawals keep working).\n2. Ask Claude to check the new code before you resume.`;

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
      if (a) found.push(...changes(t, a, b).map(c => ({ ...c, token: !!t.codeOnly }))); else started.push(describe(t, b));
      st.targets[t.id] = b;
      if (b.owner) owners.add(b.owner);
      if (error) fail(t.name, error);
    } catch (e) { fail(t.name, e); }
  }
  const becameOwner = o => TARGETS.some(t => before[t.id] && before[t.id].owner !== o && st.targets[t.id].owner === o);
  const own = TARGETS.filter(t => !t.codeOnly).map(t => t.contract), notes = [];
  for (const a of new Set([...owners, ...own])) {
    const isOwn = own.includes(a), h = histories[a] || null;
    try { const r = await accountNotes(rpc, a, h, !becameOwner(a), isOwn, now); notes.push(...r.notes); st.histories[a] = r.h; }
    catch (e) {
      // next: null = a new owner's wallet not read yet: its newest entries are still to be told, not just remembered
      if (h || becameOwner(a)) st.histories[a] = { ...(h || { v: 3, next: null, seen: [] }), retry: !isOwn, ...(e.behind ? { behindSince: (h && h.behindSince) || now } : {}) };
      fail(isOwn ? 'contract history' : 'owner history', e);
    }
  }
  // the same transaction is often listed under the owner and under the contract: told once
  const told = new Set(Object.values(histories).flatMap(h => h.seen));
  for (const n of notes) if (!told.has(n.key)) { told.add(n.key); found.push({ ...n, text: (n.detail ? n.detail + '\n' : '') + (n.tx.startsWith('0x') ? `Transaction: https://koinosscan.com/tx/${n.tx}` : 'Its transaction id could not be read.') }); }
  return { st, found: found.sort((x, y) => x.rank - y.rank), started };
}

// what two nodes are compared on: { name: text }. `all` false: only what can be read whatever the code answers
const SWITCHES = { fees: 'fee wallet', nextFees: 'next fee wallet', lock: 'Share lock', nextLock: 'next Share lock', guardian: 'guardian', paused: 'paused' };
function compared(x, all) {
  const out = { code: x.code, flags: x.flags };
  if (!all) return out;
  Object.assign(out, { owner: x.owner, pending: x.pending, announced: x.announced, 'announced upload': (x.window || []).join(' ') });
  if (x.switches) for (const k of Object.keys(SWITCHES)) out[SWITCHES[k]] = shown(x.switches[k] || '');
  return out;
}
// AB-222: how the other node sees the same contracts. st.split: { target id (or 'blocks'): { key, n: runs in a row, or
// 'told' } }. A node that is down has no say: what could not be compared keeps its entry, and only a real "they agree" ends
// it. A node whose blocks are far from the first one's is not compared either, but that itself is told: at the second run
// when the block numbers don't fit the blocks' own times (one of the two is making them up), else after lagRuns runs.
async function disagreement(fetchFn, used, st, old, now) {
  const found = []; st.split = { ...(old && old.split) };
  // counts one difference; true when it is to be told now
  const again = (id, key, runs) => {
    const was = st.split[id];
    if (!was || was.key !== key) { st.split[id] = { key, n: 1 }; return false; }
    if (was.n === 'told') return false;
    st.split[id] = { key, n: was.n + 1 >= runs ? 'told' : was.n + 1 };
    return st.split[id].n === 'told';
  };
  for (const url of RPCS) {
    if (url === used) continue;
    const rpc = (method, params) => call(fetchFn, url, method, params);
    let head; try { head = await freshHead(fetchFn, url, now, 0); } catch (e) { continue; }
    const apart = Math.abs(head.height - st.height), fits = Math.abs(head.at - st.headAt) / CHAIN.blockMs;
    if (apart > CHAIN.nearBlocks) {
      if (again('blocks', 'blocks', apart - fits > CHAIN.nearBlocks ? 2 : CHAIN.lagRuns)) found.push({ rank: 1, split: true, title: 'the two Koinos nodes disagree about the newest block', text: `Different answers for several checks in a row, so your contracts can not be compared on both.\n${RPCS.map(u => `${new URL(u).host}: block ${u === used ? st.height : head.height}`).join('\n')}` });
      continue;
    }
    delete st.split.blocks;
    for (const t of TARGETS) {
      const a = st.targets[t.id]; if (!a) continue;
      let r; try { r = await look(rpc, t, a); } catch (e) { continue; } // (what it can't answer keeps the value of `a`)
      const all = !st.failing.includes(t.name), x = compared(a, all), y = compared(r.now, all), was = st.split[t.id];
      const parts = Object.keys(x).filter(k => k in y && x[k] !== y[k]);
      if (!parts.length) { if (!r.error && all) delete st.split[t.id]; continue; }
      // the same words whichever node was read first
      const says = k => RPCS.map(u => (u === used ? x : y)[k] || 'none'), keys = parts.map(k => `${k}=${says(k).join('|')}`);
      // told before, and now only a part of it could be compared: still the same difference
      if ((r.error || !all) && was && was.n === 'told' && keys.every(k => was.key.split('; ').includes(k))) continue;
      if (again(t.id, keys.join('; '), 2)) found.push({ rank: 1, split: true, title: `the two Koinos nodes disagree about ${t.name}`, text: `Different answers for two checks in a row.\n${parts.map(k => `${k}: ${says(k).map((v, i) => `${v} (${new URL(RPCS[i]).host})`).join(', ')}`).join('\n')}\nLook at the contract: https://koinosscan.com/address/${t.contract}` });
    }
  }
  return found;
}

// store: { get(name), put(name, value) }; mail(title, text, small) -> true when the email really went out (small: only
// pauses, resumes and limits, from their own allowance).
// Saved under 'contracts' ('chain' is the email allowance's own counter):
// { since, okAt, height, headAt, heightAt, failing, targets: { id: look }, histories: { account: { next, seen, retry, behindSince } } }
export async function chainWatch({ fetch: fetchFn, store, mail, now = Date.now() }) {
  const old = await store.get('contracts');
  // never go back to an older view of the chain; after 2 hours without an accepted node only the block's age counts (so one
  // wrong height can't stop the watch for good)
  const min = old && old.heightAt && now - old.heightAt < CHAIN.staleMs ? old.height || 0 : 0;
  // and never believe a height the chain can't have reached since then: it would shut out every honest node
  const max = min ? old.height + Math.ceil(Math.max(0, now - old.heightAt) / CHAIN.blockMs) * 2 + CHAIN.spareBlocks : Infinity;
  let best = null, used = null;
  for (const url of RPCS) {
    let head;
    try { head = await freshHead(fetchFn, url, now, min, max); } catch (e) { console.log(`contract watch: node ${RPCS.indexOf(url) + 1}: ${e.message}`); continue; }
    const r = await lookAll((method, params) => call(fetchFn, url, method, params), old, now);
    r.st.height = head.height; r.st.headAt = head.at; r.st.heightAt = now;
    if (!best || r.st.failing.length < best.st.failing.length) { best = r; used = url; }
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
  const split = await disagreement(fetchFn, used, st, old, now);
  found.push(...split); found.sort((x, y) => x.rank - y.rank);
  let sent = true, troubleTold = !!(old && old.troubleTold);
  if (found.length) sent = await mail(`ALERT: ${found[0].title}${found.length > 1 ? ` (and ${found.length - 1} more)` : ''}`,
    found.map(f => `${f.title}\n${f.text}`).join('\n\n') + '\n\n' + [found.some(f => !f.token && !f.split) && WHAT_TO_DO, found.some(f => f.token) && TOKEN_CHANGED, found.some(f => f.split) && SPLIT].filter(Boolean).join('\n\n') + (started.length ? '\n\nNow also watched:\n' + started.join('\n') : ''), !started.length && found[0].rank >= LOW);
  else if (started.length) sent = await mail('Contract watch is ON', 'This worker now checks these contracts every 5 minutes, also while the bot is off, and emails you about any upgrade announcement, code upload, owner change or change of the pool\'s settings, and about new code of the tokens listed here. It only reads.\n\n' + started.join('\n\n') + (st.failing.length ? `\n\nNot readable yet: ${st.failing.join(', ')}. It keeps trying.` : ''));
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
