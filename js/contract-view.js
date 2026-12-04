// Contract viewer (contract.html?a=<address>): a plain-words, READ-ONLY look at any Koinos contract.
// Its functions from the contract's own ABI (look-ups vs actions), one-tap look-ups that need no input, and its
// recent transactions decoded into sentences. No wallet, no signing: nothing on this page can move funds.
(function (root) {
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{25,35}$/;
  const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
  // Koinos ABIs come in two spellings (entry_point / "entry-point" hex, read_only / "read-only"); koilib wants the first.
  function normalizeAbi(abi) {
    const methods = {};
    for (const [n, m] of Object.entries((abi && abi.methods) || {})) {
      if (!NAME.test(n) || !m || typeof m !== 'object') continue;
      const ep = m.entry_point != null ? Number(m.entry_point) : parseInt(String(m['entry-point'] || ''), 16);
      if (!Number.isFinite(ep)) continue;
      methods[n] = { ...m, entry_point: ep, read_only: !!(m.read_only || m['read-only']) };
    }
    return { ...(abi || {}), methods };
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
  const api = { normalizeAbi, humanize, describe, summarize, functionsOf, valid: s => typeof s === 'string' && B58.test(s) };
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
  const RPC = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  const provider = new window.Provider(RPC);
  const call = (m, p) => provider.call(m, p);

  (async () => {
    // 1) who is it: the same plain-words card as the This week page (trust only from our own lists)
    let week = null;
    try { week = await (await fetch('https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/koinos-week.json?t=' + Math.floor(Date.now() / 600e3))).json(); } catch (e) { /* card without week data */ }
    const M = window.AFPMarketNote;
    const ups = ((week && week.uploads) || []).filter(u => u && u.id === id && u.kind !== 'reverted').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = ups[ups.length - 1];
    const a = M.explain({ id, isNew: ups.some(u => u.kind === 'new'), upgrades: ups.filter(u => u.kind === 'upgrade').length, flags: last ? last.flags : null }, week || {});
    const label = M.labelOf(week || {}, id);
    const LEVEL = { ours: ['up', 'Ours'], listed: ['up', 'Official list'], known: ['', 'Known'], unknown: ['down', 'Unknown'] };
    const [cls, word] = LEVEL[a.level] || LEVEL.unknown;
    $('cvHead').innerHTML = `<h2 style="margin:0 0 6px">${label ? esc(label) : 'Contract'} <span class="mute m">${esc(short(id))}</span> <span class="${cls}">${word}</span></h2>`
      + `<p><b>What it is:</b> ${esc(a.what)}</p><p><b>Is it safe?</b> ${esc(a.safe)}</p>`
      + (a.warnings.length ? `<ul>${a.warnings.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '')
      + `<p><b>How to use it:</b> ${esc(a.how)}</p><p class="mute">Balances and token moves: <a href="explorer.html?a=${encodeURIComponent(id)}">open in the Explorer</a>.</p>`;

    // 2) what it can do
    let abi = null;
    try { const meta = (await call('contract_meta_store.get_contract_meta', { contract_id: id })).meta; abi = meta && meta.abi ? V.normalizeAbi(JSON.parse(meta.abi)) : null; } catch (e) { /* no ABI */ }
    if (!abi || !Object.keys(abi.methods).length) { $('cvFns').innerHTML = '<tr><td colspan="3" class="mute">This contract published no list of functions, so we can\'t show what it does.</td></tr>'; $('cvAct').innerHTML = '<tr><td colspan="3" class="mute">Nothing to show.</td></tr>'; return; }
    const C = new window.Contract({ id, abi, provider });
    const fns = V.functionsOf(abi);
    $('cvFns').innerHTML = fns.map((f, i) => `<tr><td><b>${esc(f.title)}</b><div class="mute m">${esc(f.n)}</div></td><td>${esc(f.what)}</td>`
      + `<td>${f.ro ? `<button class="cvTry" data-i="${i}" type="button">Try it</button><div class="cvOut" id="cvOut${i}"></div>` : '<span class="mute">Action (not on this page)</span>'}</td></tr>`).join('');
    $('cvFns').addEventListener('click', async e => {
      const b = e.target.closest('button.cvTry'); if (!b) return;
      const f = fns[+b.dataset.i]; if (!f || !f.ro) return; // look-ups only
      const out = $('cvOut' + b.dataset.i); b.disabled = true; out.textContent = 'Asking the chain…';
      try {
        const r = await C.functions[f.n]({});
        const res = r && r.result;
        out.innerHTML = res == null || (typeof res === 'object' && !Object.keys(res).length) ? '<span class="mute">Empty answer.</span>'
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
      const byEp = {}; for (const f of fns) byEp[f.ep] = f;
      const lines = [];
      for (const v of rows) {
        const t = v.trx.transaction, rc = v.trx.receipt || {};
        const who = t.header && V.valid(t.header.payer) ? t.header.payer : '';
        const did = [], seen = {};
        for (const o of t.operations || []) {
          if (o.upload_contract && o.upload_contract.contract_id === id) did.push('<b>uploaded new code</b> for this contract');
          else if (o.call_contract && o.call_contract.contract_id === id) {
            let d = null; try { d = await C.decodeOperation(o); } catch (e) { /* undecodable */ }
            const f = byEp[o.call_contract.entry_point];
            const name = d ? d.name : f ? f.n : 'an unknown function';
            const args = d ? V.summarize(d.args) : '';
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
          let d = null; try { d = await C.decodeEvent(ev); } catch (e) { /* undecodable */ }
          const nm = String((d && d.name) || ev.name || 'event').split('.').pop();
          evs.push(`${esc(V.humanize(nm))}${d && d.args ? ` <span class="mute">(${esc(V.summarize(d.args, 100))})</span>` : ''}`);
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
