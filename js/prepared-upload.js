// Owner panel "Send prepared upgrade": checks a transaction file made by contracts/pool/deploy.js (upgrade or reupload)
// BEFORE the owner wallet signs it. The file holds one upload of new pool code, paid by the owner wallet (AB-023: the
// pool's own address never pays mana) and already signed by the contract key. The page refuses anything else: another
// contract, another payer, a second operation, a permission flag off, or code whose fingerprint differs from the one
// the file names (the owner compares that fingerprint with the one Claude gives in chat).
(function (root) {
  // AB-221: builds in this repository that are not cleared for upload. The Owner page neither announces nor sends them,
  // contracts/*/deploy.js refuses them on the main network, and js/code-pin.js does not know them. The next build has
  // another fingerprint, so nothing has to be switched back on for it.
  const NOT_CLEARED = Object.freeze([
    '461d208720091db25f825c86ec65f61104247b9289f29de4edc96c29faf659b6', // Baskets
    '8af19e6844b91bb96f3c9a4b92b371c085fdf3d9e950238c4e44e05201237a4e', // Roadmap votes
    '83959847db9e119451b97a11e729ce05cccd80f65ed7a075f94a17217fae1e9a', // offer board
  ]);
  const mayUpload = sha => /^[0-9a-f]{64}$/.test(String(sha)) && !NOT_CLEARED.includes(String(sha));
  const fromB64url = s => {
    const b = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  };
  const hex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
  async function sha256Hex(bytes) { return hex(await (root.crypto || globalThis.crypto).subtle.digest('SHA-256', bytes)); }

  // text: the file's content. want: { owner, contract, nonce, chainId, wasmSha256 (the build accepted), rebuildId (async tx -> id rebuilt from the header
  // fields AND the operations themselves: the header's operation fingerprint must not be able to name other operations) }.
  // Returns { ok, errors, tx, sha, rows } (rows: what to show the owner before Kondor opens).
  async function checkPrepared(text, want) {
    const errors = [], no = m => errors.push(m);
    let f = null; try { f = JSON.parse(text); } catch (e) {}
    const tx = f && f.transaction;
    if (!tx || !tx.header || !Array.isArray(tx.operations) || !tx.id) return { ok: false, errors: ['This is not a prepared upgrade file from deploy.js.'] };
    const kinds = want.kinds || ['upgrade', 'reupload'];
    if (!kinds.includes(f.what)) no('This file is not ' + (want.kinds ? 'the right kind of file' : 'an upgrade') + ' (it says "' + String(f.what).slice(0, 20) + '").');
    const what = want.name || 'pool';
    if (f.contract !== want.contract) no('This file is for another contract, not the ' + what + ' contract.');
    if (tx.header.payer !== want.owner) no('This file is paid by another wallet, not the connected owner wallet.');
    if (tx.header.payee && tx.header.payee !== want.owner) no('This file uses another wallet\'s transaction count.');
    if (want.chainId && tx.header.chain_id !== want.chainId) no('This file is for another network.');
    if (want.nonce && tx.header.nonce !== want.nonce) no('This file is out of date (the owner wallet sent something since it was made). Run the deploy.js command again for a fresh file.');
    if (!tx.header.chain_id || !tx.header.rc_limit || !tx.header.nonce) no('The file\'s header is incomplete.');
    else if (typeof want.rebuildId !== 'function') no('This page can not check the file.');
    else { try { if ((await want.rebuildId(tx)) !== tx.id) no('The transaction id does not match the operations in the file.'); } catch (e) { no('The file\'s transaction can not be read.'); } }
    if (!Array.isArray(tx.signatures) || tx.signatures.length !== 1) no('The file must carry exactly one signature (the contract key\'s).');
    let sha = '';
    const op0 = tx.operations.length === 1 && tx.operations[0];
    const u = op0 && op0.upload_contract;
    if (!u || Object.keys(op0).length !== 1) no('The file must hold exactly one code upload and nothing else.');
    else {
      // AB-053: the upload's ABI (what explorers and wallets show for the contract) must be exactly the page's copy of
      // the build's ABI, as deploy.js writes it (JSON.stringify of build/*-abi.json), and the upload has no other fields
      const extra = Object.keys(u).filter(k => !['contract_id', 'bytecode', 'abi', 'authorizes_call_contract', 'authorizes_transaction_application', 'authorizes_upload_contract'].includes(k));
      if (extra.length) no('The upload carries fields this page does not expect (' + extra.slice(0, 3).join(', ').slice(0, 60) + ').');
      if (typeof want.abi !== 'string' || !want.abi) no('This page can not check the upload\'s ABI.');
      else if (u.abi !== want.abi) no('The upload\'s ABI (the method list explorers and wallets show) is not the ' + what + ' build\'s ABI.');
      if (u.contract_id !== want.contract) no('The upload is for another contract.');
      if (!(u.authorizes_call_contract && u.authorizes_upload_contract && u.authorizes_transaction_application)) no('The upload does not switch all three permission flags on.');
      try { sha = await sha256Hex(fromB64url(u.bytecode)); } catch (e) { no('The code in the file can not be read.'); }
      if (sha && sha !== f.wasm_sha256) no('The code does not match the fingerprint the file names.');
      // the page also names the one build it accepts (the pool build in the repo, js/pools.js POOL_WASM_SHA256)
      if (sha && want.wasmSha256 && sha !== want.wasmSha256) no('This is not the ' + what + ' code build this page expects (fingerprint ' + sha.slice(0, 16) + '…, expected ' + want.wasmSha256.slice(0, 16) + '…).');
    }
    const rows = [
      ['Contract', String(f.contract || '')],
      ['Paid by (owner wallet)', String(tx.header.payer || '')],
      ['Code fingerprint', sha || '?'],
      ['Permission flags', u ? [u.authorizes_call_contract && 'call', u.authorizes_upload_contract && 'upload', u.authorizes_transaction_application && 'transaction'].filter(Boolean).join(', ') + ' on' : '?'],
      ['Most mana it may use', (Number(tx.header.rc_limit || 0) / 1e8).toFixed(2) + ' KOIN'],
      ['Transaction id', String(tx.id).slice(0, 18) + '…'],
    ];
    return { ok: errors.length === 0, errors, tx, sha, rows, file: f };
  }
  // After Kondor signed: Kondor may hand back the transaction with its own mana limit (a new header, so a new id) and
  // only its own signature. That is fine as long as NOTHING else changed: same operations, chain, nonce, payer. Then
  // the contract key signs the final id afterwards (deploy.js send). Returns { ok, errors, direct } where direct means
  // Kondor changed nothing and the contract key's signature is still there, so the page can send it as it is.
  // want: { rebuildTx (async tx -> the transaction rebuilt offline from its header fields and operations), maxRc (the owner's mana, raw) }
  // A short description of the operations, so a refusal says what Kondor changed (keys, sizes; no full bytecode).
  const describe = ops => (Array.isArray(ops) ? ops : []).map(o => Object.keys(o || {}).slice(0, 5).map(k => k + '{' + (o[k] && typeof o[k] === 'object' ? Object.entries(o[k]).slice(0, 10) : []).map(([f, v]) => f + (typeof v === 'string' && v.length > 60 ? ':' + v.length + 'ch' : ':' + String(v).slice(0, 12))).join(',') + '}').join('+')).join(' | ');
  async function checkSigned(signed, original, want) {
    const errors = [], no = m => errors.push(m);
    if (!signed || !signed.header || !Array.isArray(signed.operations) || !signed.id) return { ok: false, errors: ['Kondor did not return a transaction.'] };
    const h = signed.header, o = original.header;
    if (h.chain_id !== o.chain_id) no('Kondor changed the network.');
    if (h.payer !== o.payer) no('Kondor changed who pays.');
    if ((h.payee || '') !== (o.payee || '')) no('Kondor changed the transaction count owner.');
    if (h.nonce !== o.nonce) no('Kondor changed the transaction count (nonce).');
    const rc = Number(h.rc_limit || 0);
    if (!(rc > 0)) no('Kondor removed the mana limit.');
    else if (want.maxRc && rc > Number(want.maxRc)) no('Kondor set a mana limit above what the owner wallet has.');
    // Kondor may hand back the operations written differently (key order, base64 padding, default fields left out). What
    // counts is what the signed id commits to: the id rebuilt from Kondor's header fields and the ORIGINAL operations must
    // be the signed id, so the owner's signature covers exactly the checked operations, encoded.
    let idOk = false, rebuilt = null;
    try { rebuilt = await want.rebuildTx({ header: h, operations: original.operations }); idOk = rebuilt.id === signed.id; } catch (e) {}
    if (idOk && h.operation_merkle_root && h.operation_merkle_root !== rebuilt.header.operation_merkle_root) { idOk = false; no('Kondor\'s header names other operations.'); }
    if (!idOk) no(JSON.stringify(signed.operations) !== JSON.stringify(original.operations)
      ? 'Kondor changed the operations. (Kondor: ' + describe(signed.operations).slice(0, 400) + ' ; file: ' + describe(original.operations).slice(0, 400) + ')'
      : 'The signed transaction id does not match its contents.');
    if (!Array.isArray(signed.signatures) || !signed.signatures.length) no('Kondor returned no signature.');
    const direct = errors.length === 0 && signed.id === original.id && signed.signatures.length === 2 && signed.signatures[0] === original.signatures[0];
    // the transaction to send or save: the header and id rebuilt here (never Kondor's own objects), the file's
    // operations, and Kondor's signatures
    const tx = errors.length ? null : { id: rebuilt.id, header: rebuilt.header, operations: JSON.parse(JSON.stringify(original.operations)), signatures: [...signed.signatures] };
    return { ok: errors.length === 0, errors, direct, tx };
  }
  // Owner page "Send prepared Baskets setup": a file made by contracts/baskets/deploy.js (deploy). It must hold exactly
  // two operations, rebuilt here from scratch and compared as text: the upload of the code in the file (its fingerprint
  // shown to the owner) with the call and upload flags on, and initialize with the connected owner, the official vUSDT,
  // the site's fee wallet and Carl's settings. The code must be the build the page names (initialize runs inside the
  // owner-signed transaction). want: { owner, feeTo, payToken, settings, wasmSha256, nonce, chainId, rebuildId,
  // expectedOps (async (contract, bytecodeB64) -> the two operations as the page builds them) }.
  async function checkPreparedBaskets(text, want) {
    const errors = [], no = m => errors.push(m);
    let f = null; try { f = JSON.parse(text); } catch (e) {}
    const tx = f && f.transaction;
    if (!tx || !tx.header || !Array.isArray(tx.operations) || !tx.id || f.what !== 'baskets-deploy') return { ok: false, errors: ['This is not a Baskets setup file from contracts/baskets/deploy.js.'] };
    const s = want.settings || {};
    if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(f.contract || '') || f.contract === want.owner) no('The file does not name a separate contract address.');
    if (f.owner !== want.owner || tx.header.payer !== want.owner) no('This file is for another owner, or paid by another wallet, not the connected owner wallet.');
    if (tx.header.payee && tx.header.payee !== want.owner) no('This file uses another wallet\'s transaction count.');
    if (f.fee_to !== want.feeTo) no('Payments would go to ' + String(f.fee_to).slice(0, 40) + ', not the site\'s fee wallet.');
    if (f.pay_token !== want.payToken) no('The pay token is not the official vUSDT.');
    if (f.price_per_week !== s.price_per_week || f.max_active !== s.max_active || f.request_fee !== s.request_fee) no('The price, the number at once or the request fee is not what you chose.');
    if (want.chainId && tx.header.chain_id !== want.chainId) no('This file is for another network.');
    if (want.nonce && tx.header.nonce !== want.nonce) no('This file is out of date (the owner wallet sent something since it was made). Run the deploy.js command again for a fresh file.');
    if (!tx.header.chain_id || !tx.header.rc_limit || !tx.header.nonce) no('The file\'s header is incomplete.');
    if (!Array.isArray(tx.signatures) || tx.signatures.length !== 1) no('The file must carry exactly one signature (the contract key\'s).');
    let sha = '';
    const u = tx.operations.length === 2 && tx.operations[0].upload_contract;
    if (!u) no('The file must hold exactly the code upload and the initialize call, nothing else.');
    else {
      try { sha = await sha256Hex(fromB64url(u.bytecode)); } catch (e) { no('The code in the file can not be read.'); }
      if (sha && sha !== f.wasm_sha256) no('The code does not match the fingerprint the file names.');
      if (!want.wasmSha256 || sha !== want.wasmSha256) no('The code is not the Baskets contract this page was built for.');
      let same = false;
      try { same = JSON.stringify(await want.expectedOps(f.contract, u.bytecode)) === JSON.stringify(tx.operations); } catch (e) {}
      if (!same) no('The operations are not exactly the upload (call and upload flags on) and initialize with your wallet, vUSDT, the fee wallet and your settings.');
    }
    if (!errors.length) {
      if (typeof want.rebuildId !== 'function') no('This page can not check the file.');
      else { try { if ((await want.rebuildId(tx)) !== tx.id) no('The transaction id does not match the operations in the file.'); } catch (e) { no('The file\'s transaction can not be read.'); } }
    }
    const n = v => (Number(v || 0) / 1e8).toString();
    const rows = [
      ['New Baskets contract', String(f.contract || '')],
      ['Paid by (owner wallet)', String(tx.header.payer || '')],
      ['Code fingerprint', sha || '?'],
      ['Payments go to', String(f.fee_to || '')],
      ['Price', n(f.price_per_week) + ' vUSDT a week, request fee ' + n(f.request_fee) + ' vUSDT, up to ' + Number(f.max_active || 0) + ' at once'],
      ['Most mana it may use', (Number(tx.header.rc_limit || 0) / 1e8).toFixed(2) + ' KOIN'],
      ['Transaction id', String(tx.id).slice(0, 18) + '…'],
    ];
    return { ok: errors.length === 0, errors, tx, sha, rows, file: f };
  }
  // The two operations of the Baskets set-up, written exactly as contracts/baskets/deploy.js makes them with koilib
  // (deploy() needs a signer, so the upload is written out here; the test compares both). init: initialize's arguments.
  async function basketsSetupOps(Contract, abi, contract, bytecodeB64, init) {
    const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
    return JSON.parse(JSON.stringify([
      { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
      (await c.functions.initialize(init, { onlyOperation: true })).operation,
    ]));
  }
  // Owner page "Send prepared Roadmap votes setup" / "Send prepared liquidity lock setup": a file made by
  // contracts/votes/deploy.js or contracts/sharelock/deploy.js (deploy). It must hold exactly two operations, rebuilt
  // here from scratch and compared as text: the upload of a NEW contract (its own address, never the owner's) with all
  // three permission flags on, and initialize (votes: the connected owner wallet; lock: the page's own pool contract).
  // Paid by the connected owner wallet. Only the exact build the page names, with the page's own ABI.
  // want: { owner, wasmSha256, nonce, chainId, rebuildId, expectedOps (async (contract, bytecodeB64) -> the two
  // operations as the page builds them), pool (lock only) }.
  const FROZEN = {
    votes: { what: 'votes-deploy', name: 'Roadmap votes', script: 'contracts/votes/deploy.js', init: 'initialize with your wallet as owner' },
    sharelock: { what: 'sharelock-deploy', name: 'liquidity lock', script: 'contracts/sharelock/deploy.js', init: 'initialize with this site\'s pool contract' },
    // the offer board (Escrow + Cross-chain swap pages): no owner; initialize sets the listing fee, which the page
    // rebuilds itself (offersSetupOps), so the file can not change it
    offers: { what: 'offers-deploy', name: 'offer board', script: 'contracts/offers/deploy.js', init: 'initialize with the 1 vUSDT listing fee to the A Few Pools fee wallet' },
    // the upgradeable escrow (AB-263): the connected owner wallet is its owner; the fee settings are fixed here as in
    // the script (escrowSetupOps rebuilds them), so the file can not change them
    escrow: { what: 'escrow-deploy', name: 'escrow', script: 'contracts/escrow/deploy.js', init: 'initialize with your wallet as owner and the published fee settings' },
    // the swap lock (Cross-chain swap page): only through makeSwaplock below, which adds its own checks
    swaplock: { what: 'swaplock-deploy', name: 'swap lock', script: 'contracts/swaplock/deploy.js', init: 'initialize with the published fee wallet, fee, KOIN cap and token list' },
  };
  async function checkPreparedFrozen(kind, text, want) {
    const K = FROZEN[kind], errors = [], no = m => errors.push(m);
    let f = null; try { f = JSON.parse(text); } catch (e) {}
    const tx = f && f.transaction;
    if (!K || !tx || !tx.header || !Array.isArray(tx.operations) || !tx.id || f.what !== K.what) return { ok: false, errors: [`This is not a ${K ? K.name : ''} setup file from ${K ? K.script : 'deploy.js'}.`] };
    if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(f.contract || '') || f.contract === want.owner) no('The file does not name a separate contract address.');
    if (f.owner !== want.owner || tx.header.payer !== want.owner) no('This file is for another owner, or paid by another wallet, not the connected owner wallet.');
    if (kind === 'sharelock' && (!want.pool || f.pool !== want.pool)) no('This file names another pool contract than this site\'s.');
    if (tx.header.payee && tx.header.payee !== want.owner) no('This file uses another wallet\'s transaction count.');
    if (want.chainId && tx.header.chain_id !== want.chainId) no('This file is for another network.');
    if (want.nonce && tx.header.nonce !== want.nonce) no('This file is out of date (the owner wallet sent something since it was made). Run the deploy.js command again for a fresh file.');
    if (!tx.header.chain_id || !tx.header.rc_limit || !tx.header.nonce) no('The file\'s header is incomplete.');
    if (!Array.isArray(tx.signatures) || tx.signatures.length !== 1) no('The file must carry exactly one signature (the contract key\'s).');
    let sha = '';
    const u = tx.operations.length === 2 && tx.operations[0].upload_contract;
    if (!u) no('The file must hold exactly the code upload and the initialize call, nothing else.');
    else {
      if (!(u.authorizes_call_contract && u.authorizes_upload_contract && u.authorizes_transaction_application)) no('The upload does not switch all three permission flags on.');
      try { sha = await sha256Hex(fromB64url(u.bytecode)); } catch (e) { no('The code in the file can not be read.'); }
      if (sha && sha !== f.wasm_sha256) no('The code does not match the fingerprint the file names.');
      if (!want.wasmSha256 || sha !== want.wasmSha256) no(`The code is not the ${K.name} contract this page was built for.`);
      let same = false;
      try { same = JSON.stringify(await want.expectedOps(f.contract, u.bytecode)) === JSON.stringify(tx.operations); } catch (e) {}
      if (!same) no(`The operations are not exactly the upload (three flags on) and ${K.init}.`);
    }
    if (!errors.length) {
      if (typeof want.rebuildId !== 'function') no('This page can not check the file.');
      else { try { if ((await want.rebuildId(tx)) !== tx.id) no('The transaction id does not match the operations in the file.'); } catch (e) { no('The file\'s transaction can not be read.'); } }
    }
    const rows = [
      [`New ${K.name} contract`, String(f.contract || '')],
      ['Paid by (owner wallet)', String(tx.header.payer || '')],
      ...(kind === 'sharelock' ? [['Pool contract it holds shares of', String(f.pool || '')]]
        : kind === 'offers' ? [['Owner of the contract', 'none (nobody can change or replace it)'], ['Listing fee', '1 vUSDT to 17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ']]
          : kind === 'escrow' ? [['Owner of the contract', String(f.owner || '')], ['Fee', '0.15% of each side, at most 30 vUSDT or 30 vUSDC a side'], ['Fees go to', ESCROW_SETTINGS.fee_to]]
          : kind === 'swaplock' ? [['Owner of the contract', 'none (nobody can change or replace it)'], ...(want.settingRows || [])]
          : [['Owner of the contract', String(f.owner || '')]]),
      ['Code fingerprint', sha || '?'],
      ['Most mana it may use', (Number(tx.header.rc_limit || 0) / 1e8).toFixed(2) + ' KOIN'],
      ['Transaction id', String(tx.id).slice(0, 18) + '…'],
    ];
    return { ok: errors.length === 0, errors, tx, sha, rows, file: f };
  }
  const checkPreparedVotes = (text, want) => checkPreparedFrozen('votes', text, want);
  const checkPreparedSharelock = (text, want) => checkPreparedFrozen('sharelock', text, want);
  const checkPreparedOffers = (text, want) => checkPreparedFrozen('offers', text, want);
  // The two operations of the Roadmap votes set-up, written exactly as contracts/votes/deploy.js makes them with koilib
  // (deploy() needs a signer, so the upload is written out here; the test compares both).
  async function votesSetupOps(Contract, abi, contract, bytecodeB64, owner) {
    const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
    return JSON.parse(JSON.stringify([
      { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
      (await c.functions.initialize({ owner }, { onlyOperation: true })).operation,
    ]));
  }
  // The two operations of the liquidity lock set-up, exactly as contracts/sharelock/deploy.js makes them.
  async function sharelockSetupOps(Contract, abi, contract, bytecodeB64, pool) {
    const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
    return JSON.parse(JSON.stringify([
      { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
      (await c.functions.initialize({ pool }, { onlyOperation: true })).operation,
    ]));
  }
  // The two operations of the offer board set-up, exactly as contracts/offers/deploy.js makes them (the fee settings are
  // fixed here as there: 1 vUSDT, 8 decimals, to the A Few Pools fee wallet; the test compares both).
  const OFFERS_SETTINGS = { fee_token: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', fee_to: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ', fee_amount: '100000000' };
  async function offersSetupOps(Contract, abi, contract, bytecodeB64) {
    const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
    return JSON.parse(JSON.stringify([
      { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
      (await c.functions.initialize({ ...OFFERS_SETTINGS }, { onlyOperation: true })).operation,
    ]));
  }
  // The two operations of the escrow set-up, exactly as contracts/escrow/deploy.js makes them (same fixed settings as
  // there: 0.15% a side to the fee wallet, capped at 30 vUSDT / 30 vUSDC in base units; the test compares both).
  const ESCROW_SETTINGS = {
    fee_to: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ',
    fee_bps: 15,
    caps: [
      { token: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', cap: '3000000000' },
      { token: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', cap: '3000000000' },
    ],
  };
  async function escrowSetupOps(Contract, abi, contract, bytecodeB64, owner) {
    const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
    return JSON.parse(JSON.stringify([
      { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
      (await c.functions.initialize({ owner, settings: JSON.parse(JSON.stringify(ESCROW_SETTINGS)) }, { onlyOperation: true })).operation,
    ]));
  }
  // AB-322, as the swap lock below. SWITCHED OFF: the card stays hidden and every file is refused until ESCROW_CLEARED
  // holds the sha256 of the cleared build; any other build stays refused (contracts/escrow/deploy.js reads it too). Only turn it on in a pull request of its own, after the follow-up audit has cleared exactly this build and the
  // owner says so in chat. The description (ABI) and initialize's bytes are pinned: an ABI without `caps` would drop the
  // caps silently, and the file and the page would still agree with each other.
  const ESCROW_CLEARED = false;
  const ESCROW_ABI_SHA256 = '16ba7ace3fb25891c095a5c97bafe2d3e27c5ba23ae8e661d98dc91ec7ec029b'; // of JSON.stringify(abi)
  // initialize: the owner (25 bytes, compared with the connected wallet by the operations check), then the fee wallet
  // 17sSArs…, 0.15%, and caps of 30 vUSDT and 30 vUSDC
  const ESCROW_INIT = { entry_point: 1192148610, args: /^0a19[0-9a-f]{50}12630a19004b5a904b1e553af014d978e2e8ac259e2c849fb7fd7722b3100f1a210a1900106a6a7ffa707fbce797547c6ed09da4e944122822d45de81080bcc1960b1a210a1900e7d03c99fdbf09de32386d9ad275387d050d58ad3a3a38741080bcc1960b$/ };
  const isSha = x => /^[0-9a-f]{64}$/.test(String(x || ''));
  const makeEscrow = cleared => ({
    cleared,
    shown: cfg => isSha(cleared) && !(((cfg || {}).escrowUpgradeable || {}).mainnet || []).length,
    async check(text, want, abi) {
      const refuse = m => ({ ok: false, errors: [m] });
      if (!isSha(cleared)) return refuse('The escrow set-up is switched off until its audit is finished.');
      if (want.wasmSha256 !== cleared) return refuse('This page does not name the audited escrow build.');
      if (!abi || await sha256Hex(new TextEncoder().encode(JSON.stringify(abi))) !== ESCROW_ABI_SHA256) return refuse('This page\'s description of the escrow is not the audited one.');
      const r = await checkPreparedFrozen('escrow', text, want);
      if (!r.tx) return r;
      const no = m => { r.errors.push(m); r.ok = false; };
      const u = (r.tx.operations[0] || {}).upload_contract || {}, i = (r.tx.operations[1] || {}).call_contract || {};
      let args = ''; try { args = hex(fromB64url(i.args)); } catch (e) {}
      if (await sha256Hex(new TextEncoder().encode(String(u.abi))) !== ESCROW_ABI_SHA256) no('The description (ABI) in the file is not the audited one.');
      if (i.contract_id !== r.file.contract || i.entry_point !== ESCROW_INIT.entry_point || !ESCROW_INIT.args.test(args)) no('The settings are not exactly the approved ones (fee wallet, 0.15% a side, caps of 30 vUSDT and 30 vUSDC).');
      return r;
    },
  });
  const escrow = makeEscrow(ESCROW_CLEARED);
  // Owner page "Send prepared swap lock setup" (contracts/swaplock/deploy.js, Cross-chain swap page).
  // SWITCHED OFF: the card stays hidden and every file is refused until SWAPLOCK_CLEARED is true. Only turn it on in a
  // pull request of its own, after the follow-up audit has cleared exactly this build and the owner says so in chat.
  // The lock is sealed: a wrong fee wallet, fee, cap or token list could never be repaired. So besides the checks every
  // set-up gets, the build, the description (ABI) and initialize's bytes are pinned here. An ABI without `caps` would
  // drop the cap silently, and the file and the page would still agree with each other; the pinned bytes catch that.
  const SWAPLOCK_CLEARED = false;
  const SWAPLOCK_WASM_SHA256 = '5da982e105ecb79e4e36c27ce55a2bcab8e9de171e76bcdb77415095e8b212e3';
  const SWAPLOCK_ABI_SHA256 = 'e9c399f4ff9a3c8c36cc135fa667d7eb66b39955b43d77782d59c910033d0ef7'; // of JSON.stringify(abi)
  const SWAPLOCK_INIT = { entry_point: 1192148610, // fee to 17sSArs…, 0.15%, cap 1,000 KOIN, KOIN only
    args: '0a19004b5a904b1e553af014d978e2e8ac259e2c849fb7fd7722b3100f1a220a19005ab1bb0eeb625084b7818ca3cfcd9a18336737bea5faf2c01080d0dbc3f4022219005ab1bb0eeb625084b7818ca3cfcd9a18336737bea5faf2c0' };
  const MAINNET_CHAIN = 'EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==';
  // js/pools-config.js: feeTo and koinosSwapLock { feeBps, caps, tokens }, as deploy.js writes them into the file
  function swaplockSettings(cfg) {
    const l = cfg && cfg.koinosSwapLock;
    if (!l || !cfg.feeTo || !Array.isArray(l.caps) || !Array.isArray(l.tokens)) return null;
    return { fee_to: String(cfg.feeTo), fee_bps: Number(l.feeBps), caps: l.caps.map(c => ({ token: String(c.token), cap: String(c.cap) })), tokens: l.tokens.map(String) };
  }
  function swaplockRows(s, cfg) {
    const sym = id => ((cfg.tokens || []).find(t => t.id === id) || { sym: id }).sym;
    const amount = c => { const t = (cfg.tokens || []).find(x => x.id === c.token); return (t ? (Number(c.cap) / 10 ** t.dec).toLocaleString('en-US', { maximumFractionDigits: 8 }) : c.cap + ' units of') + ' ' + sym(c.token); };
    return [['Fee wallet', s.fee_to], ['Fee', s.fee_bps / 100 + '%, taken when a swap is claimed'], ['Highest fee on one claim', s.caps.map(amount).join(', ')], ['Coins it accepts', s.tokens.map(sym).join(', ') + ' only']];
  }
  // cleared: the switch above. Tests pass true, and the fingerprint of a stand-in build, to try the checks behind it;
  // the page only gets the one made from the constants
  const makeSwaplock = (cleared, build = SWAPLOCK_WASM_SHA256) => ({
    cleared,
    sha: build,
    // the card shows only while the switch is on and no Koinos lock is listed yet
    shown: cfg => cleared === true && !((((cfg || {}).crossChain || {}).deployments || {})['koinos-mainnet']),
    // the two operations, exactly as contracts/swaplock/deploy.js makes them
    async ops(Contract, abi, contract, bytecodeB64, cfg) {
      const c = new Contract({ id: contract, abi: JSON.parse(JSON.stringify(abi)) });
      return JSON.parse(JSON.stringify([
        { upload_contract: { contract_id: contract, bytecode: String(bytecodeB64), abi: JSON.stringify(abi), authorizes_call_contract: true, authorizes_transaction_application: true, authorizes_upload_contract: true } },
        (await c.functions.initialize(swaplockSettings(cfg), { onlyOperation: true })).operation,
      ]));
    },
    async check(text, want, abi, cfg) {
      const refuse = m => ({ ok: false, errors: [m] });
      if (!this.shown(cfg)) return refuse(cleared === true ? 'A Koinos swap lock is already set up on this site.' : 'The swap lock set-up is switched off until its audit is finished.');
      const s = swaplockSettings(cfg);
      if (!s) return refuse('This page has no published swap lock settings (koinosSwapLock).');
      if (!abi || await sha256Hex(new TextEncoder().encode(JSON.stringify(abi))) !== SWAPLOCK_ABI_SHA256) return refuse('This page\'s description of the swap lock is not the audited one.');
      if (want.wasmSha256 !== build) return refuse('This page does not name the audited swap lock build.');
      const raw = v => { try { return hex(fromB64url(v)); } catch (e) { return ''; } };
      if (!want.chainId || raw(want.chainId) !== raw(MAINNET_CHAIN)) return refuse('This is not the Koinos main network.');
      const r = await checkPreparedFrozen('swaplock', text, { ...want, settingRows: swaplockRows(s, cfg) });
      if (!r.tx) return r;
      const no = m => { r.errors.push(m); r.ok = false; };
      const u = (r.tx.operations[0] || {}).upload_contract || {};
      if (await sha256Hex(new TextEncoder().encode(String(u.abi))) !== SWAPLOCK_ABI_SHA256) no('The description (ABI) in the file is not the audited one.');
      const i = (r.tx.operations[1] || {}).call_contract || {};
      if (i.contract_id !== r.file.contract || i.entry_point !== SWAPLOCK_INIT.entry_point || raw(i.args) !== SWAPLOCK_INIT.args) no('The settings are not exactly the approved ones (fee wallet, 0.15% fee, 1,000 KOIN cap, KOIN only).');
      const named = r.file.settings || {};
      if (JSON.stringify([named.fee_to, named.fee_bps, named.caps, named.tokens]) !== JSON.stringify([s.fee_to, s.fee_bps, s.caps, s.tokens])) no('The settings the file names are not the published ones.');
      return r;
    },
  });
  const swaplock = makeSwaplock(SWAPLOCK_CLEARED);
  const api = { NOT_CLEARED, mayUpload, ESCROW_CLEARED, checkPrepared, checkSigned, checkPreparedBaskets, basketsSetupOps, checkPreparedVotes, votesSetupOps, checkPreparedSharelock, sharelockSetupOps, checkPreparedOffers, offersSetupOps, escrow, escrowSetupOps, ESCROW_SETTINGS, swaplock };
  if (typeof module === 'object' && module.exports) module.exports = { ...api, makeSwaplock, makeEscrow }; else root.AFPPrepared = api;
})(typeof window !== 'undefined' ? window : globalThis);
