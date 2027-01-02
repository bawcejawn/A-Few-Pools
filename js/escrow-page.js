// Escrow swap page (escrow.html). Adapted from Koinos Tools' escrow page (github.com/bawcejawn/Koinos-Tools,
// site/escrow/app.js at commit 8c86a5d, MIT licence: see kt/LICENSE). A Few Pools changes: the 0.15%-each-side fee (vUSDT/vUSDC at most 30) in the
// taker's take transaction (js/p2p-fee.js), the offer board (js/p2p-board.js, from 1 vUSDT a listing), the official
// token list. (AB-114: the sealed escrow version 2 upload was removed; the upgradeable escrow replaces it.)
// Builds each action here, has the person's own Kondor wallet sign it, checks what was signed, and sends it. This
// file never sees a private key. Everything from the chain, a file or the person is shown with textContent.

import { TimeoutProvider } from '../kt/tools/koilib-fixes/src/index.js';
import {
  ADDRESS, DEPLOYMENTS, ESCROW_ABI, NETWORKS, TEMPLATE_CODE, TEMPLATE_V1, createSummary, describeDeal, describeError, formatAmount,
  UNVERIFIED_RISK, isRetiredEscrow, listOpenDeals, readFeeSettings, readTakeFees, takeFeeLines, takeFeeProblem, secondNodeFor, listDeals, listMyDeals, readCreateForm, readDeal, readEscrow, readTokenMeta, sendEscrowAction,
  unverifiedTokens,
} from '../kt/tools/escrow/src/escrow.js';
import { rateFromText, rateLine } from './rate.js';
import { KIND, NOT_ALL_SHOWN, SOME_UNREAD, boardAddress, dealReader, myListings, openListings, parseListingFee, postArgs, rankListings, readBoard, sendBoardAction } from './p2p-board.js';

// Terms of Use (js/terms-gate.js, same as the Pools page): agree on every wallet connect, and before a send if this
// browser has not agreed to the current version yet. A missing gate counts as "not agreed".
async function termsAgreed(kind) {
  const g = window.TermsGate;
  if (!(g && await g[kind]())) throw new Error('You need to agree to the Terms of Use first. Nothing was sent.');
}

const $ = (id) => document.getElementById(id);
// The one reviewed build of our upgradeable escrow (contracts/escrow, afp-escrow/1; audit AB-262). Its owner can upload
// new code after a public notice, so other code gets nothing from this page: no list, no deal, no take, no cancel.
// js/code-pin.js holds the same fingerprint (a test keeps them the same).
const ESCROW_WASM_SHA256 = '911fe25bca4ee81688f05eb1d098f33afd8c59b79d889b65aee1a113441d2773';
// During an upgrade js/code-pin.js lists the old and the new build, and both are fine.
// Also for an address A Few Pools lists as its upgradeable escrow, whatever the library answered about it.
const canChange = (e, network, address) => e?.upgradeable === true || (window.POOLS_CONFIG?.escrowUpgradeable?.[network] ?? []).some((u) => u.address && u.address === address);
const codeProblem = (e, network, address) => (canChange(e, network, address) && ![ESCROW_WASM_SHA256, ...(window.AFPCodePin?.PINS.escrowUpgradeable ?? [])].includes(e.codeSha256)
  ? `This escrow runs code this page has not checked (fingerprint ${String(e.codeSha256 || 'not readable').slice(0, 16)}…). Reload the page; if this stays, wait for A Few Pools to confirm the new code.` : '');
const state = { wallet: '', busy: false, listings: {}, listingsComplete: true, metas: {}, verified: {}, escrows: {}, createReviewed: null, reviewedArgs: null, armed: null };
const plain = (text, max = 40) => String(text ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, max);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}

function say(id, text, kind = '') {
  const box = $(id);
  box.className = `result${kind ? ` ${kind}` : ''}`;
  box.textContent = text;
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}

function fromWallet(error) {
  const e = error instanceof Error ? error : new Error(String(error));
  e.fromWallet = true;
  return e;
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['create', 'read-deal', 'my-deals', 'recent-deals', 'listed-deals', 'my-listings', 'check-escrow', 'network', 'escrow', 'custom-url']) $(id).disabled = busy;
  for (const b of document.querySelectorAll('#deals button')) b.disabled = busy;
  if ($('use-local')) $('use-local').disabled = busy;
  if ($('open-deals')) $('open-deals').disabled = busy;
  if (retiredNow()) $('create').disabled = true; // no new deals on the old escrow, ever (AB-113)
}

// The escrow picked now takes no new deals (the live version 1 on mainnet, audit AB-113).
function retiredNow() {
  return $('network').value === 'mainnet' && isRetiredEscrow(DEPLOYMENTS.mainnet);
}

// Shows or hides the "no new deals" notice on the Make a deal tab, and locks its Send button.
function showRetired() {
  const retired = retiredNow();
  $('retired-note').hidden = !retired;
  $('create').disabled = retired || state.busy;
}

// ---------- network and escrow ----------

/** Whether the network picker has this choice (the live page offers mainnet only, audit AB-081). */
function offersNetwork(v) {
  return [...$('network').options].some((o) => o.value === v);
}

function pickNetwork() {
  const choice = $('network').value;
  if (choice === 'mainnet') return { ...NETWORKS.mainnet, key: 'mainnet' };
  if (choice === 'local') return { ...NETWORKS.local, key: 'local' };
  let url;
  try {
    url = new URL($('custom-url').value.trim());
  } catch {
    throw new Error('Type the node address, like https://node.example.com.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('The node address must start with http:// or https://, with no name or password in it.');
  return { label: url.origin, rpc: `${url.origin}${url.pathname}`.replace(/\/+$/, ''), network: 'test', key: 'custom' };
}

const provider = (net) => new TimeoutProvider([net.rpc]);

function escrowAddress() {
  // mainnet: only the escrow named in js/pools-config.js (none yet = mainnet is off), never a pasted or linked one
  if ($('network').value === 'mainnet') {
    if (!DEPLOYMENTS.mainnet) throw new Error('The escrow is not live on Koinos mainnet yet. Try it on a test chain for now.');
    return DEPLOYMENTS.mainnet;
  }
  const a = $('escrow').value.trim();
  if (!ADDRESS.test(a)) throw new Error('Paste the escrow address first (under Advanced, at the top).');
  return a;
}

function fillDefaultEscrow() {
  if ($('network').value === 'mainnet') {
    $('escrow').value = DEPLOYMENTS.mainnet ?? '';
    $('escrow').readOnly = true;
    $('escrow-note').textContent = DEPLOYMENTS.mainnet
      ? 'The escrow A Few Pools uses on mainnet (Koinos Tools code: no owner, can never change).'
      : 'The escrow is not live on mainnet yet. Practise on the Koinos Tools escrow page for now.';
  } else {
    $('escrow').readOnly = false;
    $('escrow-note').textContent = 'Paste the escrow address on this test chain, or put one there (see "Put the escrow on a network" below).';
  }
  showWhere();
}

// One plain line at the top of the app: where the deals live, and what to do when the escrow is not there yet.
function showWhere() {
  const box = $('where');
  const choice = $('network').value;
  if (choice === 'mainnet' && !DEPLOYMENTS.mainnet && !$('escrow').value.trim() && offersNetwork('local')) {
    const use = el('button', { type: 'button', id: 'use-local', class: 'secondary', text: 'Try it on my local test chain' });
    use.disabled = state.busy;
    use.addEventListener('click', () => {
      $('network').value = 'local';
      $('network').closest('details').open = true;
      $('network').dispatchEvent(new Event('change'));
    });
    box.replaceChildren(el('strong', { text: 'Koinos mainnet: ' }), 'the escrow is not live on mainnet yet. Until it is, try every step for free on a test chain on your own computer (',
      el('a', { href: 'https://koinos-tools.pages.dev/local-chain/', rel: 'noopener', text: 'set one up' }), ', then paste the escrow address under Advanced). ', use);
    box.className = 'where unsure';
    return;
  }
  showRetired();
  if (retiredNow()) {
    const list = el('button', { type: 'button', id: 'open-deals', class: 'secondary', text: 'List every open deal' });
    list.disabled = state.busy;
    list.addEventListener('click', listEveryOpenDeal);
    box.replaceChildren(el('strong', { text: 'Koinos mainnet: no new deals. ' }),
      'A flaw found on 9 Dec 2026 could let anyone freeze every deposit in this escrow, and its code can never be fixed. '
      + 'Made a deal here? Cancel it now to get your tokens back (My deals, then Cancel). Open deals can still be taken. ', list);
    box.className = 'where unsure';
    return;
  }
  const label = choice === 'mainnet' ? 'Koinos mainnet' : choice === 'local' ? 'Local test chain (fake coins)' : 'Another test node (fake coins)';
  box.replaceChildren(el('strong', { text: `${label}: ` }), $('escrow').value.trim() ? `escrow ${$('escrow').value.trim()}` : 'paste the escrow address under Advanced.');
  box.className = `where ${choice === 'mainnet' ? 'good' : ''}`;
  if (choice !== 'mainnet') $('network').closest('details').open = true;
}

// Reads the escrow at the address once per node, and refuses to show deals from anything else.
async function verifiedEscrow(net, address) {
  const key = `${net.rpc}|${address}`;
  if (!state.escrows[key]) {
    const e = await readEscrow({ nodeUrl: net.rpc, provider: provider(net), address, network: net.network });
    if (!e.ok) throw new Error(`${e.reason} Its deals are not shown.`);
    const odd = codeProblem(e, net.network, address);
    if (odd) throw new Error(`${odd} Its deals are not shown.`);
    state.escrows[key] = e;
  }
  return state.escrows[key];
}

// Everything shown or armed belongs to one network, escrow and wallet: when one changes, forget it.
function resetDeals() {
  state.armed = null;
  $('deals').replaceChildren();
  say('deal-status', '');
}

const verifiedList = () => Object.keys(state.verified);

async function checkEscrow() {
  try {
    const net = pickNetwork();
    const e = await readEscrow({ nodeUrl: net.rpc, provider: provider(net), address: escrowAddress(), network: net.network });
    if (!e.ok) throw new Error(e.reason);
    const odd = codeProblem(e, net.network, escrowAddress());
    if (odd) throw new Error(odd);
    say('setup-status', e.upgradeable
      ? `This is the A Few Pools escrow (${e.template}). Its owner can upgrade it only after a 24-hour notice, and no deal is made or taken while one is announced. Code fingerprint (sha256): ${e.codeSha256}, the build this page was checked with.${e.info?.dealCount !== undefined ? ` Deals so far: ${e.info.dealCount}.` : ''}`
      : `This is a Koinos Tools escrow (${e.template}) nobody can change. Deals so far: ${e.info.dealCount}.`, 'ok');
    return true;
  } catch (e) {
    say('setup-status', describeError(e, 'check'), 'bad');
    return false;
  }
}

// ---------- tokens ----------

function loadTokenList() {
  // the official Koinos token list A Few Pools uses everywhere (js/official-tokens.js)
  const options = [];
  for (const t of globalThis.OFFICIAL_TOKENS?.koinos ?? []) {
    if (!ADDRESS.test(String(t?.id))) continue;
    state.verified[t.id] = String(t.sym ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, 12);
    options.push(el('option', { value: t.id, label: `${state.verified[t.id]} (official)` }));
  }
  $('known-tokens').replaceChildren(...options);
}

// a second, independent node for this network (AB-114: a take or a new deal on mainnet needs one)
function secondNode(net) {
  const url = secondNodeFor(net.rpc, net.network);
  return url ? { secondProvider: new TimeoutProvider([url]), secondNodeUrl: url } : {};
}
// what a card or a review showed for each token: its decimals and symbol (the take is refused if a node now says else)
const shownTokens = (metas = {}) => Object.fromEntries(Object.entries(metas).filter(([, m]) => m).map(([t, m]) => [t, { decimals: m.decimals, symbol: m.symbol }]));

async function tokenMeta(address, net = pickNetwork()) {
  const key = `${net.rpc}|${address}`;
  if (!state.metas[key]) {
    const m = await readTokenMeta(net.rpc, provider(net), address);
    state.metas[key] = { ...m, symbol: plain(m.symbol, 12), name: plain(m.name) };
  }
  return state.metas[key];
}

async function showToken(inputId, noteId) {
  const box = $(noteId);
  const address = $(inputId).value.trim();
  box.textContent = '';
  if (!address) return;
  if (!ADDRESS.test(address)) {
    box.textContent = 'That is not a Koinos address. Paste the token\'s contract address (it starts with 1).';
    return;
  }
  try {
    const m = await tokenMeta(address);
    const net = pickNetwork();
    let trust = '';
    if (net.key === 'mainnet') {
      trust = state.verified[address] ? ' On the verified token list.' : ` NOT on the verified token list. ${UNVERIFIED_RISK}`;
    }
    box.textContent = `${plain(m.name)} (${plain(m.symbol, 12)}), ${m.decimals} decimals.${trust}`;
  } catch {
    box.textContent = 'This address could not be read as a token on this network.';
  }
}

// ---------- Kondor ----------

// net: with it, the code of an upgradeable escrow is read again after the wallet signed and before anything is sent
// (AB-262: new code could go in while Kondor is open). A failed read stops the send too.
async function sameCodeNow(transaction, net, escrow) {
  const e = await verifiedEscrow(net, escrow);
  if (!canChange(e, net.network, escrow)) return; // a sealed escrow's code can never change
  if (!window.AFPCodePin) throw new Error('This page could not load its code check (js/code-pin.js). Nothing was sent. Reload the page.');
  // on mainnet two independent nodes are asked (AB-322): one that lies or lags can't hide an upload
  // while the other one answers
  const second = secondNodeFor(net.rpc, net.network);
  await window.AFPCodePin.check(new TimeoutProvider([net.rpc, ...(second ? [second] : [])]), transaction.operations, { escrowUpgradeable: escrow });
}

function kondorSigner(address, escrow, net) {
  const inner = window.kondor.getSigner(address);
  const abis = escrow ? { [escrow]: JSON.parse(JSON.stringify(ESCROW_ABI)) } : {};
  return {
    getAddress: () => address,
    async signTransaction(transaction) {
      let signed;
      try {
        signed = JSON.parse(JSON.stringify(await inner.signTransaction(JSON.parse(JSON.stringify(transaction)), abis)));
      } catch (error) {
        const e = fromWallet(error);
        // kc-wallet can be a KOIN Vault or WalletConnect account picked on another page: say so plainly
        if (/not (found|shared)|unknown account|no account/i.test(e.message)) e.message = `Kondor could not sign as ${address}. This page signs with Kondor only: pick a Kondor account with the wallet button at the top right. (${e.message})`;
        throw e;
      }
      if (net) await sameCodeNow(transaction, net, escrow);
      return signed;
    },
    async sendTransaction() {
      throw new Error('not used: the page sends the signed transaction itself');
    },
  };
}

// ---------- wallet: the one "Connect wallet" button at the top right of every page (js/site-nav.js) ----------
// The account in use is the one the top button shows (kept in kc-wallet, shared by every page). Picking Kondor or
// "Add another account" there connects right here (window.AFP_CONNECT), without leaving the page. This page signs
// with Kondor only; Kondor still asks you to approve every transaction, so a stale address here can never sign anything.

const isAddress = (a) => ADDRESS.test(String(a ?? ''));
function savedWallet() {
  try { return localStorage.getItem('kc-wallet') || ''; } catch { return ''; }
}
function loadAccounts() {
  try { return JSON.parse(localStorage.getItem('kc-accounts') || '[]').filter((a) => a && isAddress(a.address)); } catch { return []; }
}
function useWallet(address) {
  try { localStorage.setItem('kc-wallet', address); } catch { /* private mode: this page still works until reload */ }
  // the top button and this page both follow the event (this page's listener is below)
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:wallet', { detail: { address } }));
  if (state.wallet !== address) { state.wallet = address; showWallet(); }
}

function showWallet() {
  const box = $('who');
  const w = state.wallet;
  if (!isAddress(w)) {
    box.replaceChildren('Connect your Kondor wallet with the ', el('strong', { text: 'Connect wallet' }), ' button at the top right.');
    box.className = 'who';
    return;
  }
  const name = loadAccounts().find((a) => a.address === w)?.name;
  const isEscrow = w === DEPLOYMENTS.mainnet;
  box.replaceChildren('Using ', el('strong', { text: `${name ? `${plain(name)}: ` : ''}${w.slice(0, 6)}…${w.slice(-4)}` }),
    isEscrow ? '. That is the escrow\'s own account: switch to your own wallet with the button at the top right.' : '. This page signs with Kondor; switch accounts with the wallet button at the top right.');
  box.className = `who${isEscrow ? ' bad' : ''}`;
}

async function connectHere(add = false) {
  if (!window.kondor) {
    say('setup-status', 'Kondor was not found. Install the Kondor extension, reload this page, and try again.', 'bad');
    return;
  }
  // a separate flag: connecting must work while deals are still loading (that load keeps its own busy state)
  if (state.connecting) return;
  state.connecting = true;
  say('setup-status', 'Waiting for Kondor… approve the request in the Kondor pop-up.');
  try {
    await termsAgreed('connect');
    const shared = await withTimeout(window.kondor.getAccounts().catch((e) => { throw fromWallet(e); }), 120_000, 'Kondor did not answer. Install or unlock Kondor, reload this page and try again.');
    const got = (Array.isArray(shared) ? shared : []).filter((a) => isAddress(a?.address))
      .map((a) => ({ address: String(a.address), name: String(a.name ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 40) }));
    if (!got.length) throw new Error('Kondor did not share an account.');
    const list = loadAccounts();
    const before = list.length;
    for (const a of got) if (!list.some((x) => x.address === a.address)) list.push(a);
    let pick = got[got.length - 1].address;
    // Kondor keeps sharing the same account once a site is allowed: to add another, paste its address from Kondor
    if (add && list.length === before) {
      const typed = String(window.prompt('Kondor shared the same account again.\n\nTo use another account from your Kondor wallet, paste its address here:') ?? '').trim();
      if (!typed) { say('setup-status', ''); return; }
      if (!isAddress(typed)) throw new Error('That is not a Koinos address.');
      if (!list.some((x) => x.address === typed)) list.push({ address: typed, name: '' });
      pick = typed;
    }
    try { localStorage.setItem('kc-accounts', JSON.stringify(list)); } catch { /* ignore */ }
    useWallet(pick);
    say('setup-status', 'Connected.', 'ok');
  } catch (e) {
    say('setup-status', describeError(e, 'connect'), 'bad');
  } finally {
    state.connecting = false;
  }
}
window.AFP_CONNECT = (kind) => connectHere(kind === 'add');
window.AFP_CONNECT.kinds = ['kondor', 'add']; // MetaMask is not used here: the top button handles it as on other pages
window.addEventListener('afp:wallet', (e) => {
  const a = e.detail?.address;
  if (a === state.wallet) return;
  state.wallet = isAddress(a) ? a : '';
  showWallet();
  unreviewCreate();
  resetDeals();
  showStartDeals(); // the list was for the old account ("You made this deal" etc.): show it again
});

function wallet() {
  const w = state.wallet;
  if (!isAddress(w) || !window.kondor) throw new Error('Connect your Kondor wallet first: the Connect wallet button at the top right.');
  if (w === DEPLOYMENTS.mainnet) throw new Error('That is the escrow\'s own account. Switch to your own wallet with the button at the top right.');
  return w;
}

const STEPS = {
  check: 'Checking the network, the escrow and the tokens…',
  estimate: 'Kondor opens for a free test run: the node only tries it, nothing is sent. Accept it to measure the Mana…',
  sign: 'Kondor opens again: this is the real one. Accept it…',
  send: 'Sending…',
  wait: 'Sent. Waiting for the next block…',
  confirm: 'Reading the deal back from the chain…',
};

// ---------- make a deal ----------

function createForm() {
  return {
    giveToken: $('give-token').value.trim(),
    giveAmount: $('give-amount').value,
    getToken: $('get-token').value.trim(),
    getAmount: $('get-amount').value,
    taker: $('taker').value.trim(),
    days: $('days').value,
    note: $('note').value,
  };
}

function unreviewCreate() {
  state.createReviewed = null;
  state.reviewedArgs = null;
  $('create-review').replaceChildren();
  $('create-review').className = '';
  $('create').textContent = 'Review';
}

function shareLink(net, escrow, id) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  if (net.key === 'local') u.searchParams.set('network', 'local');
  if (net.key === 'custom') u.searchParams.set('rpc', net.rpc);
  u.searchParams.set('escrow', escrow);
  u.searchParams.set('deal', String(id));
  return u.toString();
}

$('create').addEventListener('click', async () => {
  if (state.busy) return;
  let step = 'start';
  setBusy(true);
  try {
    const net = pickNetwork();
    const escrow = escrowAddress();
    const maker = wallet();
    const form = createForm();
    const metas = {};
    for (const t of [form.giveToken, form.getToken]) if (ADDRESS.test(t)) metas[t] = await tokenMeta(t, net).catch(() => undefined);
    const head = await provider(net).getHeadInfo();
    const { args, problems } = readCreateForm({ ...form, maker }, metas, Number(head?.head_block_time ?? Date.now()));
    const risky = unverifiedTokens([form.giveToken, form.getToken], net.network, verifiedList());
    if (risky.length && !$('unverified-ok').checked) problems.push(`${UNVERIFIED_RISK} Tick the box under the note if you are sure.`);
    if (problems.length) throw new Error(problems.join(' '));
    const key = JSON.stringify({ net: net.rpc, escrow, maker, form });
    if (state.createReviewed !== key) {
      state.createReviewed = key;
      state.reviewedArgs = args;
      const box = $('create-review');
      box.className = 'answer good';
      box.replaceChildren(el('p', {}, el('strong', { text: 'You are about to make this deal:' })),
        el('ul', {}, ...createSummary(args, metas).map((line) => el('li', { text: line }))));
      $('create').textContent = 'Send';
      say('create-status', 'Read the summary, then press Send. Kondor opens twice.', 'ok');
      return;
    }
    await termsAgreed('beforeSend');
    const r = await sendEscrowAction({
      provider: provider(net), nodeUrl: net.rpc, signer: kondorSigner(maker, escrow, net), escrow, network: net.network,
      action: 'create', form, expect: state.reviewedArgs, verified: verifiedList(), allowUnverified: $('unverified-ok').checked,
      ...secondNode(net), shown: shownTokens(metas),
      onStep: (s) => { step = s; say('create-status', STEPS[s] ?? s); },
    });
    unreviewCreate();
    if (r.deal) {
      say('create-status', `Done: deal ${r.deal.id} is open (block ${r.blockNumber}). Send this link to the other person:`, 'ok');
      $('share-link').textContent = shareLink(net, escrow, r.deal.id);
      $('share-box').hidden = false;
      $('deal-id').value = String(r.deal.id);
      await showDeals([r.deal], net, escrow);
    } else {
      say('create-status', `Sent (block ${r.blockNumber}). Press My deals to see it.`, 'ok');
    }
  } catch (e) {
    say('create-status', describeError(e, step), 'bad');
    unreviewCreate();
  } finally {
    setBusy(false);
  }
});

// ---------- find, take, cancel ----------

// The deal at a glance, like an order: "Gives 12.5 TKN → Wants 3 KOIN", and the price per token.
function dealHead(deal, metas) {
  const side = (amount, token) => {
    const m = metas[token];
    return m ? `${formatAmount(amount, m.decimals)} ${m.symbol}` : `${amount} base units`;
  };
  const head = el('p', { class: 'trade' },
    el('span', { class: 'deal-no', text: `#${deal.id}` }), ' ',
    el('span', { class: 'give', text: `Gives ${side(deal.giveAmount, deal.giveToken)}` }), ' → ',
    el('span', { class: 'get', text: `Wants ${side(deal.getAmount, deal.getToken)}` }));
  const g = metas[deal.giveToken];
  const w = metas[deal.getToken];
  const rate = g && w ? rateLine(deal.giveAmount, g.decimals, g.symbol, deal.getAmount, w.decimals, w.symbol) : '';
  return rate ? el('div', {}, head, el('p', { class: 'hint rate', text: `Rate: ${rate}` })) : head;
}

// Filter shown deals by a word (symbol, address, #number) and by "only open".
function applyFilter() {
  // a filter change never leaves a Take or Cancel half-pressed
  state.armed = null;
  for (const b of $('deals').querySelectorAll('button[data-label]')) b.textContent = b.dataset.label;
  const words = $('deal-filter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const onlyOpen = $('only-open').checked;
  let shown = 0;
  const cards = [...$('deals').querySelectorAll('.deal')];
  for (const card of cards) {
    card.hidden = (onlyOpen && card.dataset.open !== 'true') || !words.every((w) => card.dataset.search.includes(w));
    if (!card.hidden) shown += 1;
  }
  const none = $('deals').querySelector('.none-shown');
  if (none) none.hidden = !(cards.length && shown === 0);
}

// The fee an escrow with fees asks this taker, checked with its own settings (rate and caps, AB-261): { fees, bad }.
// A quote above the limit or to another wallet than the published one is never offered (the send refuses it too).
async function quoteTakeFee(deal, ctx, viewer) {
  try {
    const [fees, settings] = await Promise.all([
      readTakeFees({ provider: provider(ctx.net), address: ctx.escrow, id: deal.id, taker: viewer }),
      readFeeSettings({ provider: provider(ctx.net), address: ctx.escrow }),
    ]);
    return { fees, bad: takeFeeProblem(deal, fees, ctx.feeTo, settings) };
  } catch {
    return { fees: null, bad: 'Could not read this take\'s fee from the escrow, so it can\'t be taken from here now. Read the deals again in a minute.' };
  }
}

async function dealCard(deal, now, viewer, ctx) {
  const metas = {};
  for (const t of [deal.giveToken, deal.getToken]) metas[t] = await tokenMeta(t, ctx.net).catch(() => undefined);
  const w = describeDeal(deal, metas, now, viewer);
  const risky = unverifiedTokens([deal.giveToken, deal.getToken], ctx.net.network, verifiedList());
  const isMaker = viewer && viewer === deal.maker;
  const open = deal.state === 'open' && now < deal.deadline;
  const card = el('div', { class: `answer deal ${deal.state === 'open' ? (open ? 'good' : 'unsure') : ''}` },
    dealHead(deal, metas),
    el('p', {}, el('strong', { text: w.status })),
    el('ul', {}, ...w.lines.map((l) => el('li', { text: l }))));
  if (viewer) card.append(el('p', { class: 'hint', text: isMaker ? 'You made this deal.' : deal.taker === viewer ? 'This deal names your wallet as the taker.' : deal.takenBy === viewer ? 'You took this deal.' : 'Someone else\'s deal.' }));
  for (const t of risky) card.append(el('p', { class: 'hint', text: `Warning: ${t} is not on the verified token list. ${UNVERIFIED_RISK}` }));
  if (w.why) card.append(el('p', { class: 'hint', text: w.why }));
  const row = el('div', { class: 'row' });
  if (w.canTake) {
    const pay = metas[deal.getToken] ? `${formatAmount(deal.getAmount, metas[deal.getToken].decimals)} ${metas[deal.getToken].symbol}` : `${deal.getAmount} base units`;
    const getBack = metas[deal.giveToken] ? `${formatAmount(deal.giveAmount, metas[deal.giveToken].decimals)} ${metas[deal.giveToken].symbol}` : `${deal.giveAmount} base units`;
    // AB-163/AB-164 (Koinos Tools 6c0315f): an escrow that takes a fee (afp-escrow/1) takes it INSIDE the take, as it
    // quotes for this taker (get_take_fees). The page shows that quote and the take must match it; the page never adds
    // a fee of its own (the taker would pay twice). An escrow without a fee (version 1) takes none.
    let fees = null;
    let feeLine = '';
    let feeBad = '';
    if (ctx.fees && viewer) {
      ({ fees, bad: feeBad } = await quoteTakeFee(deal, ctx, viewer));
      if (!feeBad) feeLine = ` ${takeFeeLines(deal, fees, metas).join(' ')}`;
    }
    if (feeBad) card.append(el('p', { class: 'hint', text: feeBad }));
    else row.append(actionButton('Take', 'take', deal, `You pay ${pay} to the maker and get ${getBack}, in one step.${feeLine}`, { ...ctx, metas, takeFees: fees }, risky.length ? card : null));
  }
  // a third party gains nothing from cancelling, so with an unverified token only the maker sees Cancel
  if (w.canCancel && (isMaker || !risky.length)) {
    row.append(actionButton('Cancel', 'cancel', deal, `The maker's tokens go back to the maker${now >= deal.deadline ? ' (the deadline has passed, so anyone can do this)' : ''}.`, ctx, risky.length ? card : null));
  }
  const listed = state.listings[`${ctx.escrow}|${deal.id}|${deal.maker}`];
  if (listed) card.prepend(el('p', { class: 'badge', text: `On the offer board until ${new Date(listed.expires).toLocaleString()} (listing fee ${vusdt(listed.paid)} vUSDT)` }));
  // never advertise a deal in the retired escrow: its maker should cancel it back (AB-113)
  if (isMaker && open && !listed && boardAddress() && ctx.net.network === 'mainnet' && !isRetiredEscrow(ctx.escrow)) row.append(listButton(deal, ctx));
  if (isMaker && listed) row.append(unlistButton(listed, ctx));
  card.dataset.open = String(open);
  card.dataset.search = [deal.giveToken, deal.getToken, metas[deal.giveToken]?.symbol, metas[deal.getToken]?.symbol, deal.maker, `#${deal.id}`].filter(Boolean).join(' ').toLowerCase();
  if (row.childNodes.length) {
    if (risky.length) card.append(el('label', {}, el('input', { type: 'checkbox', class: 'risk-ok' }), ' I understand the risk of a token that is not verified'));
    card.append(row);
  }
  return card;
}

function actionButton(label, action, deal, words, ctx, riskCard) {
  const b = el('button', { type: 'button', class: action === 'cancel' ? 'secondary' : '', text: label, 'data-label': label });
  b.addEventListener('click', async () => {
    if (state.busy) return;
    const key = `${ctx.net.rpc}|${ctx.escrow}|${ctx.viewer}|${action}:${deal.id}`;
    const riskOk = Boolean(riskCard?.querySelector('.risk-ok')?.checked);
    if (riskCard && !riskOk) {
      say('deal-status', `Tick "I understand the risk" first. ${UNVERIFIED_RISK}`, 'bad');
      return;
    }
    if (state.armed !== key) {
      state.armed = key;
      b.textContent = `${label}: press again to send`;
      say('deal-status', `${words} Press "${label}" again to open Kondor.`, 'ok');
      return;
    }
    state.armed = null;
    let step = 'start';
    setBusy(true);
    try {
      // the network, escrow and wallet the card was shown for, not whatever the fields say now
      const { net, escrow } = ctx;
      const me = wallet();
      if (me !== ctx.viewer) throw new Error('The wallet changed since this deal was shown. Read it again.');
      await termsAgreed('beforeSend');
      // a take on mainnet is checked on a second, independent node too: the deal, and the decimals and symbols this
      // card showed (AB-114)
      const r = await sendEscrowAction({
        provider: provider(net), nodeUrl: net.rpc, signer: kondorSigner(me, escrow, net), escrow, network: net.network,
        // a take on an escrow with a fee names the fees this card showed; the escrow's quote must still be the same
        action, id: deal.id, expect: action === 'take' && ctx.takeFees ? { ...deal, feeGive: ctx.takeFees.feeGive, feeGet: ctx.takeFees.feeGet } : deal,
        verified: verifiedList(), allowUnverified: riskOk,
        ...secondNode(net), shown: shownTokens(ctx.metas),
        onStep: (s) => { step = s; say('deal-status', STEPS[s] ?? s); },
      });
      say('deal-status', action === 'take' ? `Done: you took deal ${deal.id} (block ${r.blockNumber}). Both sides have their tokens.` : `Done: deal ${deal.id} is cancelled and the tokens went back to the maker (block ${r.blockNumber}).`, 'ok');
      $('only-open').checked = false; // keep the deal just taken or cancelled in sight
      $('deal-filter').value = '';
      if (r.deal) await showDeals([r.deal], net, escrow);
    } catch (e) {
      say('deal-status', describeError(e, step), 'bad');
      b.textContent = label;
    } finally {
      setBusy(false);
    }
  });
  return b;
}

async function showDeals(deals, net = pickNetwork(), escrow = escrowAddress()) {
  state.armed = null;
  const stillPicked = () => { try { return pickNetwork().rpc === net.rpc && escrowAddress() === escrow; } catch { return false; } };
  if (!stillPicked()) return; // the network or escrow changed while reading: never show deals under the wrong label
  // fees: the escrow takes a fee inside each take (afp-escrow/1), read when it was checked
  let fees = false;
  let feeTo = '';
  try { const e = await verifiedEscrow(net, escrow); fees = e.fees === true; feeTo = String(e.feeTo ?? ''); } catch { fees = false; }
  const ctx = { net, escrow, viewer: state.wallet, fees, feeTo };
  const sameWallet = () => state.wallet === ctx.viewer; // a switch while reading: the cards would name the old account
  const head = await provider(net).getHeadInfo().catch(() => null);
  const now = Number(head?.head_block_time ?? Date.now());
  const cards = [];
  for (const d of deals) cards.push(await dealCard(d, now, ctx.viewer, ctx));
  if (!stillPicked() || !sameWallet()) return;
  $('deals').replaceChildren(...(cards.length ? cards : [el('p', { text: 'No deals yet. Make the first one under "Make a deal".' })]),
    ...(cards.length ? [el('p', { class: 'none-shown hint', text: 'No deals match the filter. Untick "Only open deals" or clear the filter.' })] : []));
  applyFilter();
}

async function run(fn) {
  if (state.busy) return;
  setBusy(true);
  say('deal-status', 'Reading the chain…');
  try {
    const done = await fn(); // a reader may return a line to show: { text, kind }
    say('deal-status', done?.text ?? '', done?.kind ?? '');
  } catch (e) {
    say('deal-status', describeError(e, 'check'), 'bad');
  } finally {
    setBusy(false);
    if (state.reloadDeals) { state.reloadDeals = false; showStartDeals(); } // the wallet changed while reading
  }
}

$('read-deal').addEventListener('click', () => run(async () => {
  const text = $('deal-id').value.trim();
  if (!/^\d{1,19}$/.test(text) || text === '0') throw new Error('Type a deal number, like 12.');
  const net = pickNetwork();
  const escrow = escrowAddress();
  await verifiedEscrow(net, escrow);
  const deal = await readDeal({ provider: provider(net), address: escrow, id: BigInt(text) });
  $('only-open').checked = false; // a deal asked for by number is shown whatever its state
  $('deal-filter').value = '';
  await showDeals([deal], net, escrow);
}));

$('my-deals').addEventListener('click', () => run(async () => {
  const net = pickNetwork();
  const escrow = escrowAddress();
  const me = wallet();
  await verifiedEscrow(net, escrow);
  // your own deals (made or taken) first, read further back; open deals that only name your wallet come after:
  // anyone can name your wallet in a deal (audit AB-111)
  const { own, named } = await listMyDeals({ provider: provider(net), address: escrow, account: me });
  await showDeals([...own, ...named].slice(0, 30), net, escrow);
}));

// Every open deal in the old escrow (read only, no wallet): who still has tokens in it (AB-113).
function listEveryOpenDeal() {
  return run(async () => {
    const net = pickNetwork();
    const escrow = escrowAddress();
    await verifiedEscrow(net, escrow);
    const { deals, complete } = await listOpenDeals({ provider: provider(net), address: escrow });
    $('only-open').checked = true;
    $('deal-filter').value = '';
    await showDeals(deals, net, escrow);
    const more = complete ? '' : ' The list stopped early: there may be more.';
    const text = deals.length ? `${deals.length} open deal${deals.length === 1 ? '' : 's'} still hold tokens in this escrow.${more}` : `No open deals: nothing is waiting in this escrow.${more}`;
    return { text, kind: deals.length || !complete ? 'bad' : 'ok' };
  });
}

$('recent-deals').addEventListener('click', () => run(async () => {
  const net = pickNetwork();
  const escrow = escrowAddress();
  await verifiedEscrow(net, escrow);
  await showDeals(await listDeals({ provider: provider(net), address: escrow, limit: 20 }), net, escrow);
}));

// ---------- offer board (A Few Pools) ----------

const BOARD_STEPS = { ...STEPS, check: 'Checking the network and the offer board…', confirm: 'Reading the board back…' };

async function verifiedBoard(net) {
  const address = boardAddress();
  if (!address) throw new Error('The offer board is not live yet.');
  if (net.network !== 'mainnet') throw new Error('The offer board is on Koinos mainnet only.');
  const key = `${net.rpc}|${address}`;
  if (!state.escrows[`board|${key}`]) {
    const b = await readBoard({ nodeUrl: net.rpc, provider: provider(net), address });
    if (!b.ok) throw new Error(b.reason);
    state.escrows[`board|${key}`] = b;
  }
  return address;
}

// Reads the board's open escrow listings for this escrow into state.listings, and returns them.
async function loadListings(net, escrow) {
  const address = await verifiedBoard(net);
  const head = await provider(net).getHeadInfo().catch(() => null);
  const now = Number(head?.head_block_time ?? Date.now());
  // board order: the highest listing fee first, equal ones oldest first (Carl 2026-12-08)
  const read = await openListings({ provider: provider(net), address, kind: KIND.escrow, now, details: true });
  state.listingsComplete = read.complete;
  const list = rankListings(read.list.filter((l) => l.refContract === escrow));
  state.listings = {};
  // keyed by lister too: only the deal's maker's own listing counts for a deal (anyone else listing it is ignored)
  for (const l of list) if (!state.listings[`${escrow}|${l.refId}|${l.lister}`]) state.listings[`${escrow}|${l.refId}|${l.lister}`] = l;
  return list;
}

const vusdt = (units) => (Number(units) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 8 });

function listButton(deal, ctx) {
  const b = el('button', { type: 'button', class: 'secondary', text: 'List on the offer board', 'data-label': 'List on the offer board' });
  b.addEventListener('click', () => boardAction(b, 'post', { deal }, ctx));
  return b;
}

function unlistButton(listing, ctx) {
  const b = el('button', { type: 'button', class: 'secondary', text: 'Take it off the board', 'data-label': 'Take it off the board' });
  b.addEventListener('click', () => boardAction(b, 'cancel', { listing }, ctx));
  return b;
}

async function boardAction(b, action, { deal, listing }, ctx) {
  if (state.busy) return;
  const key = `board|${action}|${deal?.id ?? listing?.id}`;
  if (state.armed !== key) {
    state.armed = key;
    let fee;
    if (action === 'post') {
      try { fee = parseListingFee($('list-fee').value); } catch (e) { state.armed = null; say('deal-status', e.message, 'bad'); return; }
    }
    b.textContent = `${b.dataset.label}: press again to send`;
    say('deal-status', action === 'post'
      ? `Your deal shows on the offer board for ${$('list-days').value || 7} days for a listing fee of ${vusdt(fee)} vUSDT (change "List for" and "Listing fee" above the list; a higher fee shows higher). The fee goes to A Few Pools in the same step and is not returned if you cancel. Press again to open Kondor.`
      : 'The listing comes off the board (the listing fee is not returned; your deal itself stays open). Press again to open Kondor.', 'ok');
    return;
  }
  state.armed = null;
  let step = 'start';
  setBusy(true);
  try {
    const { net, escrow } = ctx;
    const me = wallet();
    if (me !== ctx.viewer) throw new Error('The wallet changed since this deal was shown. Read it again.');
    const address = await verifiedBoard(net);
    const args = action === 'post' ? postArgs({ lister: me, kind: KIND.escrow, refContract: escrow, refId: deal.id, note: '', days: $('list-days').value || 7, fee: parseListingFee($('list-fee').value) }) : null;
    await termsAgreed('beforeSend');
    const r = await sendBoardAction({
      provider: provider(net), signer: kondorSigner(me), address, network: net.network, action, args, id: listing?.id,
      onStep: (s) => { step = s; say('deal-status', BOARD_STEPS[s] ?? s); },
    });
    say('deal-status', action === 'post' ? `Done: your deal is on the offer board (block ${r.blockNumber}).` : `Done: the listing is off the board (block ${r.blockNumber}).`, 'ok');
    await loadListings(net, escrow).catch(() => {});
    const d = deal ?? await readDeal({ provider: provider(net), address: escrow, id: listing.refId });
    await showDeals([d], net, escrow);
  } catch (e) {
    say('deal-status', describeError(e, step), 'bad');
    b.textContent = b.dataset.label;
  } finally {
    setBusy(false);
  }
}

const SHOW_LISTED = 30; // listed deals shown at once
const CHECK_LISTED = 200; // listings checked against their deal at most (one read each)

$('listed-deals').addEventListener('click', () => run(async () => {
  const net = pickNetwork();
  const escrow = escrowAddress();
  await verifiedEscrow(net, escrow);
  const ranked = await loadListings(net, escrow); // highest listing fee first, equal ones oldest first
  const list = $('board-sort').value === 'new' ? [...ranked].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)) : ranked;
  // filter first, then cut (AB-076): listings of taken or cancelled deals, or by someone who is not the deal's maker,
  // stay on the board and keep their rank, so they must not use up the 30 places shown
  const deals = [];
  let checked = 0;
  const reader = dealReader((id) => readDeal({ provider: provider(net), address: escrow, id }));
  for (const l of list) {
    if (deals.length >= SHOW_LISTED || checked >= CHECK_LISTED) break;
    checked++;
    const d = await reader.get(l);
    if (!d) continue; // one unreadable deal must not stop the list
    if (d.maker === l.lister && d.state === 'open') deals.push(d); // only the deal's own maker can list it
  }
  reader.check();
  const cut = checked < list.length; // NOT_ALL_SHOWN when list.length > what was checked
  $('only-open').checked = true;
  await showDeals(deals, net, escrow);
  if (!deals.length && !cut && !reader.unread) say('deal-status', 'No offers are listed right now. Press Newest deals to see every open deal, or make one and list it.');
  if (reader.unread) say('deal-status', SOME_UNREAD);
  if (!state.listingsComplete || cut) say('deal-status', NOT_ALL_SHOWN);
}));

$('my-listings').addEventListener('click', () => run(async () => {
  const net = pickNetwork();
  const escrow = escrowAddress();
  const me = wallet();
  const address = await verifiedBoard(net);
  await loadListings(net, escrow);
  const mine = (await myListings({ provider: provider(net), address, lister: me })).filter((l) => l.kind === KIND.escrow && l.refContract === escrow);
  const deals = [];
  const reader = dealReader((id) => readDeal({ provider: provider(net), address: escrow, id }));
  for (const l of mine) { const d = await reader.get(l); if (d) deals.push(d); }
  reader.check();
  $('only-open').checked = false;
  await showDeals(deals, net, escrow);
  if (!mine.length) say('deal-status', 'You have no listings on the offer board.');
  else if (mine.length > deals.length) say('deal-status', SOME_UNREAD);
}));

// ---------- start ----------

$('network').addEventListener('change', () => {
  $('custom-row').hidden = $('network').value !== 'custom';
  fillDefaultEscrow();
  unreviewCreate();
  resetDeals();
});
for (const id of ['escrow', 'custom-url']) $(id).addEventListener('input', resetDeals);
$('check-escrow').addEventListener('click', checkEscrow);
for (const id of ['give-token', 'give-amount', 'get-token', 'get-amount', 'taker', 'days', 'note', 'escrow', 'custom-url', 'unverified-ok']) $(id).addEventListener('input', unreviewCreate);
$('give-token').addEventListener('change', () => showToken('give-token', 'give-token-note'));
$('get-token').addEventListener('change', () => showToken('get-token', 'get-token-note'));
// the live mainnet escrow runs version 1 (a version 2 escrow is used only once its address is pinned here)
$('fingerprint').textContent = Object.keys(TEMPLATE_CODE).find((k) => TEMPLATE_CODE[k] === TEMPLATE_V1);
$('board-fee').textContent = boardAddress() ? 'At least 1 vUSDT, paid to A Few Pools in the same step. Pay more to show higher; equal fees show oldest first.' : '';
$('list-fee').addEventListener('input', () => { state.armed = null; });
for (const id of ['list-row', 'listed-deals', 'my-listings', 'board-sort']) $(id).hidden = !boardAddress();
$('board-sort').addEventListener('change', () => { if (!state.busy && boardAddress()) $('listed-deals').click(); }); // the offer board parts show once it is live

// Tabs: Browse deals | Make a deal.
function showTab(name) {
  for (const t of ['browse', 'make']) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`panel-${t}`).hidden = t !== name;
  }
}
for (const t of ['browse', 'make']) $(`tab-${t}`).addEventListener('click', () => showTab(t));
$('deal-filter').addEventListener('input', applyFilter);
$('only-open').addEventListener('change', applyFilter);
$('escrow').addEventListener('input', showWhere);

// "1 TKN = 0.24 KOIN · 1 KOIN = 4.16667 TKN" under the swap box, from what is typed (for reading only; the review shows
// exact amounts; no live prices).
function showPrice() {
  let net = null;
  try { net = pickNetwork(); } catch { /* no node yet */ }
  const sym = (id) => (net && state.metas[`${net.rpc}|${$(id).value.trim()}`]?.symbol) || (id === 'give-token' ? 'token you give' : 'token you get');
  const rate = rateFromText($('give-amount').value, sym('give-token'), $('get-amount').value, sym('get-token'));
  $('price-line').textContent = rate ? `Your rate: ${rate}` : '';
}
for (const id of ['give-amount', 'get-amount', 'give-token', 'get-token']) {
  $(id).addEventListener('input', showPrice);
  $(id).addEventListener('change', () => setTimeout(showPrice, 800));
}

// ?escrow=1...; ?deal=12 opens a deal. The page reaches only the public Koinos nodes (its CSP has no
// localhost, audit AB-081), so the test-chain choices are not offered here: ?network= and ?rpc= are
// used only when the page has that choice (a copy with its own CSP).
const params = new URLSearchParams(location.search);
if (params.get('network') === 'local' && offersNetwork('local')) $('network').value = 'local';
if (params.get('rpc') && offersNetwork('custom')) {
  $('network').value = 'custom';
  $('custom-url').value = params.get('rpc').slice(0, 200);
}
$('custom-row').hidden = $('network').value !== 'custom';
state.wallet = isAddress(savedWallet()) ? savedWallet() : '';
showWallet();
fillDefaultEscrow();
if (ADDRESS.test(params.get('escrow') ?? '') && $('network').value !== 'mainnet') $('escrow').value = params.get('escrow'); // mainnet: only ours
showWhere();
loadTokenList();
if (/^\d{1,19}$/.test(params.get('deal') ?? '') && $('escrow').value) {
  $('deal-id').value = params.get('deal');
  // A link to someone else's node is not opened by itself (it would tell that node you visited): press Read.
  let local = $('network').value !== 'custom';
  try {
    local ||= ['127.0.0.1', 'localhost'].includes(new URL($('custom-url').value).hostname);
  } catch {
    local = false;
  }
  if (local) $('read-deal').click();
  else say('deal-status', 'This link uses another node. Check its address under Advanced, then press Open deal.');
} else showStartDeals();

// open deals show as soon as the page opens (and again after a wallet switch): the offer board first when it is live
function showStartDeals() {
  if (state.busy) { state.reloadDeals = true; return; }
  if (!$('escrow').value || $('network').value === 'custom') return;
  if ($('network').value === 'mainnet' && boardAddress()) $('listed-deals').click();
  else $('recent-deals').click();
}
