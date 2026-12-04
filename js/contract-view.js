// Contract viewer (contract.html?a=<address>): a plain-words look at any Koinos contract. It never asks for a
// signature: there is no wallet code on the page. Its functions from the contract's own ABI (look-ups vs actions),
// one-tap look-ups that need no input, and its recent transactions decoded into sentences.
// SECURITY: the ABI is written by whoever deployed the contract. We never hand it to koilib/protobufjs (their decoder
// builds code from type names, which would let a hostile ABI run script here); this file reads the protobuf bytes
// itself, treating the ABI only as data, and the page's CSP has no 'unsafe-eval'.
(function (root) {
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{25,35}$/;
  const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
  const okName = n => typeof n === 'string' && NAME.test(n) && !['__proto__', 'constructor', 'prototype'].includes(n);
  const dotted = n => typeof n === 'string' && n.length <= 200 && n.split('.').every(okName);
  // Koinos ABIs come in two spellings (entry_point / "entry-point" hex, read_only / "read-only"); koilib wants the first.
  function normalizeAbi(abi) {
    const methods = {};
    for (const [n, m] of Object.entries((abi && abi.methods) || {})) {
      if (!okName(n) || !m || typeof m !== 'object') continue;
      const ep = m.entry_point != null ? Number(m.entry_point) : parseInt(String(m['entry-point'] || ''), 16);
      if (!Number.isFinite(ep)) continue;
      methods[n] = { entry_point: ep, read_only: !!(m.read_only || m['read-only']), argument: dotted(m.argument) ? m.argument : '', return: dotted(m.return) ? m.return : '' };
    }
    // events: name -> argument type (both checked as dotted names; used only as data by decode())
    const events = Object.create(null);
    for (const [n, ev] of Object.entries((abi && abi.events) || {})) if (dotted(n) && ev && dotted(ev.argument)) events[n] = ev.argument;
    return { methods, events, types: abi && abi.koilib_types && typeof abi.koilib_types === 'object' ? abi.koilib_types : null };
  }
  const humanize = n => { const s = String(n).replace(/^get_/, 'look up ').replace(/_/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
  // A best guess from the function's name only. The contract's code may do something else: we say so on the page.
  const HINTS = [
    [/^(transfer|send)/, 'Sends tokens from one address to another.'],
    [/^approve$|allowance/, 'Lets another address spend tokens for you.'],
    [/^mint/, 'Creates new tokens.'],
    [/^burn/, 'Destroys tokens.'],
    [/swap/, 'Trades one token for another.'],
    [/(add|deposit|stake)/, 'Puts tokens into the contract.'],
    [/(remove|withdraw|unstake|redeem|collect|claim)/, 'Takes tokens or rewards out of the contract.'],
    [/(owner|admin)/, 'About who owns or controls the contract.'],
    [/upgrade/, 'About replacing the contract\'s code.'],
    [/^authorize/, 'Koinos asks this when something is done in the contract\'s name; it answers yes or no.'],
    [/vote/, 'Casts or changes a vote.'],
    [/(config|settings|setting)/, 'About the contract\'s settings.'],
    [/^(init|initialize)$/, 'One-time setup after the contract is deployed.'],
    [/(pause|unpause)/, 'Stops or restarts the contract.'],
  ];
  function describe(n, readOnly) {
    const name = String(n).toLowerCase();
    if (readOnly) {
      if (/balance/.test(name)) return 'A free look-up of a balance. It changes nothing.';
      if (/^(name|symbol|decimals|total_supply)$/.test(name)) return 'A free look-up of the token\'s basic details. It changes nothing.';
      return 'A free look-up. It changes nothing.';
    }
    for (const [re, t] of HINTS) if (re.test(name)) return t + ' Needs a wallet signature.';
    return 'Changes something on the chain. Needs a wallet signature.';
  }
  const short = s => (B58.test(s) ? s.slice(0, 5) + '…' + s.slice(-4) : s);
  // A short "key value, key value" line from decoded arguments or results.
  function summarize(v, max = 160) {
    if (v == null) return '';
    if (typeof v !== 'object') return String(short(String(v))).slice(0, max);
    if (Array.isArray(v)) return `[${v.length} item${v.length === 1 ? '' : 's'}]`;
    const parts = [];
    for (const [k, x] of Object.entries(v)) {
      const val = x == null ? '' : Array.isArray(x) ? `[${x.length} item${x.length === 1 ? '' : 's'}]` : typeof x === 'object' ? '{…}' : short(String(x));
      parts.push(`${k.replace(/_/g, ' ')} ${val.length > 40 ? val.slice(0, 40) + '…' : val}`);
      if (parts.length >= 5) { parts.push('…'); break; }
    }
    const s = parts.join(', ');
    return s.length > max ? s.slice(0, max) + '…' : s;
  }
  // methods list for the page: look-ups first, then actions; names checked
  function functionsOf(abi) {
    const a = normalizeAbi(abi);
    return Object.entries(a.methods).map(([n, m]) => ({ n, title: humanize(n), ro: m.read_only, ep: m.entry_point, what: describe(n, m.read_only) }))
      .sort((x, y) => (y.ro - x.ro) || x.n.localeCompare(y.n));
  }

  // ---- protobuf reading without code generation ----
  const B58A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58(bytes) { let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = B58A[Number(n % 58n)] + s; n /= 58n; } for (const x of bytes) { if (x !== 0) break; s = '1' + s; } return s; }
  function fromB64(str) {
    const t = String(str || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
    if (typeof atob === 'function') { const bin = atob(t + '='.repeat((4 - t.length % 4) % 4)); return Uint8Array.from(bin, c => c.charCodeAt(0)); }
    return Uint8Array.from(Buffer.from(t, 'base64'));
  }
  // wire format -> [{f, w, v}] ; v = BigInt for varint/fixed, Uint8Array for bytes. Throws on bad input.
  function wire(buf) {
    const out = []; let i = 0;
    const vr = () => { let r = 0n, sh = 0n, b; do { if (i >= buf.length || sh > 63n) throw new Error('bad varint'); b = buf[i++]; r |= BigInt(b & 127) << sh; sh += 7n; } while (b & 128); return r & 0xFFFFFFFFFFFFFFFFn; };
    while (i < buf.length) {
      const k = vr(), f = Number(k >> 3n), w = Number(k & 7n);
      if (!f) throw new Error('bad field');
      if (w === 0) out.push({ f, w, v: vr() });
      else if (w === 2) { const l = Number(vr()); if (i + l > buf.length) throw new Error('bad length'); out.push({ f, w, v: buf.subarray(i, i + l) }); i += l; }
      else if (w === 1 || w === 5) { const n = w === 1 ? 8 : 4; if (i + n > buf.length) throw new Error('bad fixed'); let v = 0n; for (let j = n - 1; j >= 0; j--) v = (v << 8n) | BigInt(buf[i + j]); out.push({ f, w, v }); i += n; }
      else throw new Error('bad wire type');
      if (out.length > 500) throw new Error('too many fields');
    }
    return out;
  }
  const printable = b => { try { const s = new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, ''); return /^[\x20-\x7E\u00A0-\uFFFF\n\t]*$/.test(s) ? s : null; } catch (e) { return null; } };
  const asBytes = b => (b.length === 25 && b[0] === 0 ? b58(b) : b.length <= 48 ? 'bytes ' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('').slice(0, 64) : `${b.length} bytes`);
  // look up a message or enum in koilib_types by full dotted name, or relative to the package it is used from
  function findType(types, name, from) {
    if (!types || typeof name !== 'string' || !name) return null;
    const walk = path => { let node = types; for (const part of path) { if (!okName(part) || !node || typeof node.nested !== 'object' || !Object.prototype.hasOwnProperty.call(node.nested, part)) return null; node = node.nested[part]; } return node && typeof node === 'object' ? node : null; };
    const parts = name.replace(/^\./, '').split('.');
    const pkg = String(from || '').split('.').slice(0, -1);
    for (let k = pkg.length; k >= 0; k--) { const t = walk(pkg.slice(0, k).concat(parts)); if (t && (t.fields || t.values)) return { t, full: pkg.slice(0, k).concat(parts).join('.') }; }
    return null;
  }
  // enum number -> name, built once per enum (safe integers only, at most 500 names)
  const ENUMS = new WeakMap();
  function enumMap(t) {
    if (ENUMS.has(t)) return ENUMS.get(t);
    const m = Object.create(null); let k = 0;
    if (t.values && typeof t.values === 'object') for (const [n, x] of Object.entries(t.values)) { if (k++ >= 500) break; if (okName(n) && Number.isSafeInteger(x) && !(String(x) in m)) m[String(x)] = n; }
    ENUMS.set(t, m); return m;
  }
  const PACKED = new Set(['int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'bool', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64', 'double', 'float']);
  function packed(b, type) {
    const fixed = { fixed32: 5, sfixed32: 5, float: 5, fixed64: 1, sfixed64: 1, double: 1 }[type];
    const w = fixed || 0, pre = [];
    // re-use the wire reader by putting a field-1 key before each value
    let i = 0; const out = [];
    while (i < b.length) {
      if (out.length >= 500) break;
      if (w === 0) { let j = i; while (j < b.length && (b[j] & 128)) j++; if (j >= b.length || j - i > 9) throw new Error('bad varint'); pre.push(8, ...b.subarray(i, j + 1)); i = j + 1; }
      else { const n = w === 1 ? 8 : 4; if (i + n > b.length) throw new Error('bad fixed'); pre.push(w === 1 ? 9 : 13, ...b.subarray(i, i + n)); i += n; }
      out.push(0);
    }
    return wire(Uint8Array.from(pre)).map(e => scalar(type, e, null));
  }
  const SCALAR = new Set(['int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'bool', 'string', 'bytes', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64', 'double', 'float']);
  function scalar(type, e, opts) {
    if (e.w === 2) {
      if (type === 'string') return printable(e.v) ?? asBytes(e.v);
      if (opts && e.v.length <= 64 && /ADDRESS|CONTRACT_ID/.test(String(opts['(koinos.btype)'] || ''))) return b58(e.v);
      return asBytes(e.v);
    }
    let v = e.v;
    if (type === 'bool') return v !== 0n;
    if (type === 'sint32' || type === 'sint64') v = (v >> 1n) ^ -(v & 1n);
    if (type === 'int32' || type === 'sfixed32') { v &= 0xFFFFFFFFn; if (v >= 1n << 31n) v -= 1n << 32n; }
    if ((type === 'int64' || type === 'sfixed64') && v >= 1n << 63n) v -= 1n << 64n;
    if (type === 'uint32' || type === 'fixed32') v &= 0xFFFFFFFFn;
    if (type === 'double' || type === 'float') { const dv = new DataView(new ArrayBuffer(8)); if (type === 'double') { dv.setBigUint64(0, v, true); return String(dv.getFloat64(0, true)); } dv.setUint32(0, Number(v), true); return String(dv.getFloat32(0, true)); }
    return v.toString();
  }
  // decode bytes with the ABI's type when we can find it, else best effort without names
  function decode(bytes, types, typeName, depth = 0) {
    const es = wire(bytes);
    const out = {};
    const T = findType(types, typeName, typeName);
    const fields = {};
    if (T && T.t.fields && typeof T.t.fields === 'object') for (const [n, fd] of Object.entries(T.t.fields)) if (okName(n) && fd && Number.isInteger(fd.id)) fields[fd.id] = { n, type: fd.type, rule: fd.rule, options: fd.options && typeof fd.options === 'object' ? fd.options : null };
    for (const e of es) {
      const fd = fields[e.f];
      const key = fd ? fd.n : 'field_' + e.f;
      let v;
      if (fd && fd.rule === 'repeated' && e.w === 2 && PACKED.has(fd.type)) { // packed list of numbers
        let list; try { list = packed(e.v, fd.type); } catch (x) { list = [asBytes(e.v)]; }
        if (!Array.isArray(out[key])) out[key] = [];
        out[key].push(...list.slice(0, 500)); continue;
      }
      if (fd && SCALAR.has(fd.type)) v = scalar(fd.type, e, fd.options);
      else if (fd) {
        const sub = findType(types, fd.type, T.full);
        if (sub && sub.t.values && e.w === 0) { const en = enumMap(sub.t), k = BigInt.asIntN(32, e.v).toString(); v = k in en ? en[k] : e.v.toString(); }
        else if (e.w === 2 && depth < 6) { try { v = decode(e.v, types, sub ? sub.full : '', depth + 1); } catch (x) { v = asBytes(e.v); } }
        else v = e.w === 2 ? asBytes(e.v) : e.v.toString();
      } else if (e.w === 2) {
        const p = e.v.length === 25 && e.v[0] === 0 ? null : printable(e.v);
        if (p != null && p.length) v = p;
        else if (e.v.length === 25 && e.v[0] === 0) v = b58(e.v);
        else { try { v = depth < 6 && e.v.length ? decode(e.v, null, '', depth + 1) : asBytes(e.v); } catch (x) { v = asBytes(e.v); } }
      } else v = e.v.toString();
      if (fd && fd.rule === 'repeated') { if (!Array.isArray(out[key])) out[key] = []; out[key].push(v); }
      else out[key] = v;
    }
    return out;
  }
  const api = { decode, fromB64, b58, findType, okName, normalizeAbi, humanize, describe, summarize, functionsOf, valid: s => typeof s === 'string' && B58.test(s) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPContractView = api;
})(typeof window !== 'undefined' ? window : globalThis);

// page wiring (browser only)
if (typeof document !== 'undefined' && document.getElementById('cvFns')) (() => {
  const V = window.AFPContractView;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = s => s.slice(0, 5) + '…' + s.slice(-4);
  const when = ms => new Date(+ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const id = new URLSearchParams(location.search).get('a') || '';
  const form = $('cvForm');
  form.addEventListener('submit', e => { e.preventDefault(); const v = $('cvAddr').value.trim(); if (V.valid(v)) location.search = '?a=' + encodeURIComponent(v); else $('cvAddr').setCustomValidity('Not a Koinos address'); });
  $('cvAddr').addEventListener('input', () => $('cvAddr').setCustomValidity(''));
  if (!V.valid(id)) { $('cvHead').textContent = 'Paste a Koinos contract address above, or open one from the This week page.'; return; }
  $('cvAddr').value = id;
  // plain JSON-RPC over fetch, first node then the backup; no library, nothing that can sign
  const RPC = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  async function call(method, params) {
    let last;
    for (const url of RPC) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (j.error) { const e = new Error(String(j.error.message || 'node error')); e.node = true; throw e; }
        return j.result;
      } catch (e) { last = e; if (e.node) throw e; }
    }
    throw last;
  }
  const dec = (b64, type) => V.decode(V.fromB64(b64), abi.types, type);
  let abi = null;

  (async () => {
    // 1) who is it: the same plain-words card as the This week page (trust only from our own lists)
    let week = null;
    try { week = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/koinos-week.json?t=' + Math.floor(Date.now() / 600e3))).json(); } catch (e) { /* card without week data */ }
    const M = window.AFPMarketNote;
    // its published function list (read now, straight from the chain)
    try { const meta = (await call('contract_meta_store.get_contract_meta', { contract_id: id })).meta; abi = meta && meta.abi ? V.normalizeAbi(JSON.parse(meta.abi)) : null; } catch (e) { /* no ABI */ }
    const ups = ((week && week.uploads) || []).filter(u => u && u.id === id && u.kind !== 'reverted').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = ups[ups.length - 1];
    const by = (ups.find(u => V.valid(u.by)) || {}).by || null;
    const byCount = by ? new Set(((week && week.uploads) || []).filter(u => u && u.by === by && u.kind !== 'reverted').map(u => u.id)).size : 0;
    const names = abi ? Object.keys(abi.methods) : [];
    const info = abi ? { n: names.length, token: names.includes('balance_of') && names.includes('transfer'), methods: names.map(n => ({ n, ro: abi.methods[n].read_only })) } : null;
    const data = Object.assign({}, week || {}, { info: Object.assign({}, (week && week.info) || {}, { [id]: info }) });
    const a = M.explain({ id, isNew: ups.some(u => u.kind === 'new'), upgrades: ups.filter(u => u.kind === 'upgrade').length, flags: last ? last.flags : null, by, byCount, abi: !!abi }, data, window.POOLS_CONFIG || null);
    const label = M.labelOf(week || {}, id);
    const LEVEL = { ours: ['lvOurs', 'Ours'], listed: ['lvList', 'Official list'], known: ['lvKnown', '✓ Known'], unknown: ['lvNone', 'Not reviewed'] };
    const MARK = { true: ['ckOk', '✓'], false: ['ckBad', '✗'], null: ['ckMid', '•'] };
    const [cls, word] = LEVEL[a.level] || LEVEL.unknown;
    const ck = a.checks.map(c => { const [k2, m] = MARK[String(c.ok)] || MARK.null; return `<li class="${k2}"><span aria-hidden="true">${m}</span> ${esc(c.t)}</li>`; }).join('');
    $('cvHead').innerHTML = `<h2 style="margin:0 0 6px">${label ? esc(label) : 'Contract'} <span class="mute m">${esc(short(id))}</span> <span class="lv ${cls}">${word}</span></h2>`
      + `<p><b>What it is:</b> ${esc(a.what)}</p>${ck ? `<p><b>Checks we ran:</b></p><ul class="kwCk">${ck}</ul>` : ''}<p><b>Is it safe?</b> ${esc(a.safe)}</p>`
      + (a.warnings.length ? `<ul>${a.warnings.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '')
      + `<p><b>How to use it:</b> ${esc(a.how)}</p><p class="mute">Balances and token moves: <a href="explorer.html?a=${encodeURIComponent(id)}">open in the Explorer</a>.</p>`;

    // 2) what it can do
    if (!abi || !Object.keys(abi.methods).length) { $('cvFns').innerHTML = '<tr><td colspan="3" class="mute">This contract published no list of functions, so we can\'t show what it does.</td></tr>'; $('cvAct').innerHTML = '<tr><td colspan="3" class="mute">Nothing to show.</td></tr>'; return; }
    const fns = V.functionsOf(abi);
    $('cvFns').innerHTML = fns.map((f, i) => `<tr><td><b>${esc(f.title)}</b><div class="mute m">${esc(f.n)}</div></td><td>${esc(f.what)}</td>`
      + `<td>${f.ro ? `<button class="cvTry" data-i="${i}" type="button">Try it</button><div class="cvOut" id="cvOut${i}"></div>` : '<span class="mute">Action (not on this page)</span>'}</td></tr>`).join('');
    $('cvFns').addEventListener('click', async e => {
      const b = e.target.closest('button.cvTry'); if (!b) return;
      const f = fns[+b.dataset.i]; if (!f || !f.ro) return; // look-ups only
      const out = $('cvOut' + b.dataset.i); b.disabled = true; out.textContent = 'Asking the chain…';
      try {
        const m = abi.methods[f.n];
        if (!m || !m.read_only) { out.textContent = ''; return; }
        const r = await call('chain.read_contract', { contract_id: id, entry_point: m.entry_point, args: '' });
        const res = r && r.result ? dec(r.result, m.return) : null;
        out.innerHTML = res == null || (typeof res === 'object' && !Object.keys(res).length) ? '<span class="mute">Empty answer.</span>'
          : Object.keys(res).length === 1 && typeof Object.values(res)[0] !== 'object' ? `<b>${esc(Object.values(res)[0])}</b>` // one plain answer, e.g. "KOIN"
            : `<pre>${esc(JSON.stringify(res, null, 1).slice(0, 2000))}</pre>`;
      } catch (err) {
        out.innerHTML = `<span class="mute">This look-up needs inputs we can't fill in yet, or the contract refused: ${esc(String((err && err.message) || err).slice(0, 140))}</span>`;
      } finally { b.disabled = false; }
    });

    // 3) what has been going on: its last 25 transactions in plain sentences
    try {
      const h = await call('account_history.get_account_history', { address: id, ascending: false, limit: 25 });
      const rows = ((h && h.values) || []).filter(v => v && v.trx && v.trx.transaction);
      const ids = rows.map(v => v.trx.transaction.id);
      const times = {};
      try {
        const tx = await call('transaction_store.get_transactions_by_id', { transaction_ids: ids });
        const blk = {}; for (const t of (tx && tx.transactions) || []) if (t.containing_blocks && t.containing_blocks[0]) blk[t.transaction.id] = t.containing_blocks[0];
        const bs = await call('block_store.get_blocks_by_id', { block_ids: [...new Set(Object.values(blk))], return_block: true, return_receipt: false });
        const ts = {}; for (const b of (bs && bs.block_items) || []) ts[b.block_id] = b.block && b.block.header && b.block.header.timestamp;
        for (const [t, b] of Object.entries(blk)) times[t] = ts[b];
      } catch (e) { /* times are optional */ }
      const byEp = Object.create(null); for (const f of fns) byEp[f.ep] = f;
      const lines = [];
      for (const v of rows) {
        const t = v.trx.transaction, rc = v.trx.receipt || {};
        const who = t.header && V.valid(t.header.payer) ? t.header.payer : '';
        const did = [], seen = Object.create(null);
        for (const o of t.operations || []) {
          if (o.upload_contract && o.upload_contract.contract_id === id) did.push('<b>uploaded new code</b> for this contract');
          else if (o.call_contract && o.call_contract.contract_id === id) {
            const f = byEp[o.call_contract.entry_point];
            let args = '';
            if (f && o.call_contract.args) try { args = V.summarize(dec(o.call_contract.args, abi.methods[f.n].argument)); } catch (e) { /* undecodable */ }
            const name = f ? f.n : 'an unknown function';
            const k = 'fn:' + name;
            if (seen[k]) { seen[k].n++; continue; } // the same function many times in one transaction: one line, counted
            seen[k] = { n: 1, at: did.length };
            did.push(`called <b>${esc(V.humanize(name))}</b>${args ? ` <span class="mute">(${esc(args)})</span>` : ''}`);
          } else if (o.call_contract && V.valid(o.call_contract.contract_id)) did.push(`also used <a href="contract.html?a=${encodeURIComponent(o.call_contract.contract_id)}">${esc(short(o.call_contract.contract_id))}</a>`);
        }
        for (const x of Object.values(seen)) if (x.n > 1) did[x.at] += ` <b>×${x.n}</b>`;
        const evs = [];
        for (const ev of rc.events || []) {
          if (ev.source !== id) continue;
          let d = null;
          if (ev.data) try { d = dec(ev.data, abi.events[ev.name] || (typeof ev.name === 'string' ? ev.name : '')); } catch (e) { /* undecodable */ }
          const nm = String(ev.name || 'event').split('.').pop();
          evs.push(`${esc(V.humanize(nm))}${d ? ` <span class="mute">(${esc(V.summarize(d, 100))})</span>` : ''}`);
          if (evs.length >= 4) { evs.push('…'); break; }
        }
        lines.push(`<tr><td>${times[t.id] ? esc(when(times[t.id])) : '<span class="mute">?</span>'}</td>`
          + `<td>${who ? `<a href="explorer.html?a=${encodeURIComponent(who)}">${esc(short(who))}</a> ` : ''}${did.join('; ') || 'was involved'}${rc.reverted ? ' <span class="down">(failed, undone)</span>' : ''}</td>`
          + `<td>${evs.join('<br>') || '<span class="mute">none</span>'}</td></tr>`);
      }
      $('cvAct').innerHTML = lines.join('') || '<tr><td colspan="3" class="mute">No transactions found.</td></tr>';
    } catch (e) {
      console.warn('activity', e);
      $('cvAct').innerHTML = '<tr><td colspan="3" class="mute">Could not read its history right now. Try again in a minute.</td></tr>';
    }
  })().catch(e => { console.warn('contract view', e); $('cvHead').textContent = 'Could not load this contract right now. Try again in a minute.'; });
})();
