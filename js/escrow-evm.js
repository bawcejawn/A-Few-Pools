// Escrow page, EVM chains (Base, Ethereum): the same deal as the Koinos escrow, on A Few Pools' EVM escrow contract
// (kt/tools/escrow/evm: version 3, afp-escrow-fee/3, takes deals; version 1 on Base is retired, cancel and return only). The maker puts a token in; the taker pays and gets it in one transaction.
// The taker's transaction carries the A Few Pools fee (js/p2p-fee.js escrowEvmFees): 0.15% of each side, at most $30,
// paid by the contract to that chain's fee wallet only if the take goes through. Everyone pays their own gas.
// MetaMask (or any EIP-1193 wallet) signs every step; this file never sees a key.
// Mainnet switch: a chain is live only when js/pools-config.js lists its escrow (escrowEvm[chain]) AND its fee wallet
// (crossChain.feeTo[chain]), and the escrow's code and fee wallet both check out on the chain.
import { CHAINS, isMainnet } from '../kt/tools/cross-chain-swap/src/chains.js';
import { NATIVE, checkEvmAddress, hexToBytes, sha256Hex, evmNow, readEvmAllowance, readEvmBalance, readEvmToken, sameAddress, sendWalletTx, buildEvmApprove } from '../kt/tools/cross-chain-swap/src/evm.js';
import {
  ESCROW_RUNTIME, RETIRED_TEMPLATE, RETIRED_WORDS, TAKES_DEALS, buildEvmCancel, buildEvmMake, buildEvmReturn, buildEvmTake, checkEvmEscrow, checkEvmEscrowBuild, checkEvmEscrowCreation, dealIdFromReceipt,
  escrowDeployData, readEvmDeal, readEvmDealCount,
} from '../kt/tools/escrow/src/evm-escrow.js';
import { escrowEvmFees, evmFeeWallet } from './p2p-fee.js';
import { readFeePrices } from './p2p-board.js';
import { rateFromText, rateLine } from './rate.js';
import { TimeoutProvider } from '../kt/tools/koilib-fixes/src/index.js';

const $ = (id) => document.getElementById(id);
const CFG = () => globalThis.POOLS_CONFIG || {};

// The tokens this page offers on each chain (the contract takes any token, but a page must not offer rebasing or
// fee-on-transfer tokens, and must show where each one comes from). Addresses: Circle (USDC), Tether (USDT), and
// the chains' own wrapped ETH. The symbol and decimals are checked on the chain before a deal uses them.
export const EVM_ESCROW_TOKENS = Object.freeze({
  'evm-8453': [
    { sym: 'ETH', address: NATIVE, decimals: 18 },
    { sym: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { sym: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
  ],
  'evm-1': [
    { sym: 'ETH', address: NATIVE, decimals: 18 },
    { sym: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { sym: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    { sym: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
  ],
  'evm-84532': [{ sym: 'ETH', address: NATIVE, decimals: 18 }, { sym: 'USDC', address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', decimals: 6 }],
  'evm-11155111': [{ sym: 'ETH', address: NATIVE, decimals: 18 }, { sym: 'USDC', address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', decimals: 6 }],
  'evm-31337': [{ sym: 'ETH', address: NATIVE, decimals: 18 }],
});
export const EVM_ESCROW_CHAINS = ['evm-8453', 'evm-1'];
// public test chains only: the page's CSP has no localhost (audit AB-081), so the local chain (evm-31337) can't be reached
const TEST_CHAINS = ['evm-84532', 'evm-11155111'];

const state = { key: '', chain: null, contract: '', ok: false, template: '', account: '', busy: false, tokens: [], pending: null };

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
function say(id, text, kind = '') {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = `result${kind ? ` ${kind}` : ''}`;
}
async function termsAgreed(kind) {
  const g = window.TermsGate;
  if (!(g && await g[kind]())) throw new Error('You need to agree to the Terms of Use first. Nothing was sent.');
}

// ---------- amounts ----------

export function parseUnits(text, decimals) {
  const s = String(text ?? '').trim().replace(/[,_\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Type a plain number, like 100 or 0.5.');
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error(`At most ${decimals} decimals for this token.`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}
export function formatUnits(value, decimals) {
  const v = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(Number(decimals), '0').replace(/0+$/, '');
  return `${(v / base).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

// ---------- which chain, which contract ----------

/** The escrow address for a chain: mainnets from the site config only; test networks also from the Advanced box. */
export function escrowFor(key, config = CFG(), typed = '') {
  const chain = CHAINS[key];
  if (!chain) return '';
  const listed = config.escrowEvm?.[key];
  if (/^0x[0-9a-fA-F]{40}$/.test(String(listed || ''))) return listed;
  if (!isMainnet(chain) && /^0x[0-9a-fA-F]{40}$/.test(String(typed || ''))) return typed;
  return '';
}

/** A chain is open for new deals only with a listed escrow AND a fee wallet (mainnet), or on a test network. */
export function chainProblem(key, config = CFG()) {
  const chain = CHAINS[key];
  if (!chain || chain.kind !== 'evm') return 'Unknown chain.';
  if (!isMainnet(chain)) return '';
  if (!escrowFor(key, config)) return `The escrow is not on ${chain.label} yet.`;
  try { evmFeeWallet(key, config); } catch { return `The escrow is not on ${chain.label} yet (its fee wallet is not set).`; }
  return '';
}

function tokensFor(key) {
  const list = (EVM_ESCROW_TOKENS[key] || []).slice();
  // the local test chain (smoke tests on this computer): test tokens from the link, e.g. ?evmtokens=0xabc…:TST:18
  if (key === 'evm-31337') {
    const q = new URLSearchParams(location.search).get('evmtokens') || '';
    for (const part of q.split(',').filter(Boolean)) {
      const [address, sym, dec] = part.split(':');
      if (/^0x[0-9a-fA-F]{40}$/.test(address) && /^[A-Za-z0-9]{1,10}$/.test(sym || '') && /^\d{1,2}$/.test(dec || '')) list.push({ sym, address, decimals: Number(dec) });
    }
  }
  return mergeTokens(list, customTokens(key));
}

/** The listed tokens, then the custom ones whose address is not listed (a custom entry never changes a listed one). */
export function mergeTokens(listed, custom) {
  const out = listed.slice();
  for (const t of custom) if (!out.some((x) => sameAddress(x.address, t.address))) out.push({ ...t, custom: true });
  return out;
}

// ---------- custom tokens (Carl, 2026-12-08: main tokens per chain, plus tokens people add themselves) ----------
// Kept in this browser only (public token addresses, nothing private), at most 20 per chain. Each one is read from the
// chain when added (symbol, decimals) and again before every deal that uses it (checkToken).
const CUSTOM_KEY = 'afp-evm-custom-tokens';
const MAX_CUSTOM = 20;
export function customTokens(key, store = globalThis.localStorage) {
  try {
    const all = JSON.parse(store?.getItem(CUSTOM_KEY) || '{}');
    const list = Array.isArray(all?.[key]) ? all[key] : [];
    return list.filter((t) => /^0x[0-9a-fA-F]{40}$/.test(String(t?.address)) && !sameAddress(t.address, NATIVE) && Number.isInteger(t?.decimals) && t.decimals >= 0 && t.decimals <= 36 && /^[\x21-\x7e]([\x20-\x7e]{0,10}[\x21-\x7e])?$/.test(String(t?.sym)))
      .slice(0, MAX_CUSTOM).map((t) => ({ sym: t.sym, address: t.address, decimals: t.decimals }));
  } catch {
    return [];
  }
}
export function saveCustomToken(key, token, store = globalThis.localStorage) {
  let all = {};
  try { all = JSON.parse(store?.getItem(CUSTOM_KEY) || '{}') || {}; } catch { all = {}; }
  if (typeof all !== 'object' || Array.isArray(all)) all = {};
  const list = customTokens(key, store).filter((t) => !sameAddress(t.address, token.address));
  if (list.length >= MAX_CUSTOM) throw new Error(`At most ${MAX_CUSTOM} custom tokens per chain.`);
  list.push({ sym: token.sym, address: token.address, decimals: token.decimals });
  all[key] = list;
  store?.setItem(CUSTOM_KEY, JSON.stringify(all));
}
async function addCustomToken(text) {
  if (!state.chain) throw new Error('Pick a chain first.');
  const address = checkEvmAddress(String(text || '').trim(), 'token address');
  if (sameAddress(address, NATIVE)) throw new Error('That is the chain\'s own coin: it is already in the list.');
  const listed = tokenOf(address);
  if (listed) return listed;
  const m = await readEvmToken(state.chain.rpc, state.chain, address);
  if (!String(m.symbol).trim() || m.symbol !== String(m.symbol).trim()) throw new Error('This token has a blank or odd name: it can\'t be added.');
  saveCustomToken(state.key, { sym: m.symbol, address: m.address, decimals: m.decimals });
  state.tokens = tokensFor(state.key);
  fillTokenSelects();
  return tokenOf(address);
}
const tokenOf = (address) => state.tokens.find((t) => sameAddress(t.address, address));
// a custom token is always shown with its address, so a fake "USDC" never looks like the real one
const label = (t) => (t.custom ? `${t.sym} (custom ${short(t.address)})` : t.sym);
const symOf = (address) => { const t = tokenOf(address); return t ? label(t) : `unlisted token ${short(address)}`; };
const fmt = (amount, address) => { const t = tokenOf(address); return t ? `${formatUnits(amount, t.decimals)} ${label(t)}` : `${amount} (smallest units) of ${short(address)}`; };

async function pickChain(key) {
  state.key = key;
  state.chain = CHAINS[key];
  state.tokens = tokensFor(key);
  state.contract = escrowFor(key, CFG(), $('evm-escrow-addr')?.value.trim());
  state.ok = false;
  state.template = '';
  state.pending = null; // a deal reviewed on another chain or escrow is never sent here
  $('evm-make-review').replaceChildren();
  $('evm-deals').replaceChildren();
  say('evm-deal-status', '');
  fillTokenSelects();
  const problem = chainProblem(key);
  if (problem || !state.contract) {
    $('evm-where').textContent = problem || `No escrow address for ${state.chain.label} (test networks: paste one under Advanced).`;
    setEnabled();
    return;
  }
  $('evm-where').textContent = `Checking the escrow on ${state.chain.label}…`;
  try {
    const want = isMainnet(state.chain) ? evmFeeWallet(key) : undefined;
    const checking = state.contract;
    const c = await checkEvmEscrow(state.chain.rpc, checking, want === undefined ? { anyFeeWallet: true, expectChainId: state.chain.chainId } : { feeTo: want, expectChainId: state.chain.chainId }); // test networks: practice coins, any fee wallet
    if (key !== state.key || checking !== state.contract) return; // another chain or escrow was picked meanwhile
    if (!c.ok) throw new Error(c.reason);
    state.ok = true;
    state.template = c.template;
    // audit AB-124: version 1 (the first Base escrow) takes no new deals; its makers can still cancel, anyone can return an expired deal
    const retired = c.template === RETIRED_TEMPLATE ? ` ${RETIRED_WORDS.replace(/ Nothing was sent\.$/, '')}` : '';
    $('evm-where').textContent = `${state.chain.label}${isMainnet(state.chain) ? '' : ' (test network: practice coins)'}. Escrow ${c.address}, fees to ${c.feeTo}. Checked: the published code.${retired}`;
  } catch (e) {
    $('evm-where').textContent = `Can't use the escrow on ${state.chain.label}: ${e.message}`;
  }
  setEnabled();
}

function fillTokenSelects() {
  for (const id of ['evm-give-token', 'evm-get-token']) {
    const sel = $(id);
    const keep = sel.value;
    sel.replaceChildren(...state.tokens.map((t) => Object.assign(document.createElement('option'), { value: t.address, textContent: label(t) })));
    if (keep && state.tokens.some((t) => sameAddress(t.address, keep))) sel.value = keep;
  }
  if (state.tokens.length > 1 && sameAddress($('evm-get-token').value, $('evm-give-token').value)) $('evm-get-token').selectedIndex = 1;
}

// a deal with a custom token needs this tick, every time
function customTick(box, id, tokens) {
  const wrap = document.createElement('label');
  wrap.className = 'check-inline warn';
  const tick = Object.assign(document.createElement('input'), { type: 'checkbox', id });
  const names = tokens.map((t) => `${t.sym} at ${t.address}`).join(' and ');
  wrap.append(tick, ` I checked the custom token ${names} myself. A Few Pools does not check custom tokens.`);
  box.append(wrap);
  return tick;
}

function setEnabled() {
  const ready = state.ok && !state.busy;
  for (const id of ['evm-newest', 'evm-mine', 'evm-open']) if ($(id)) $(id).disabled = !ready;
  // new deals only on an escrow whose take names the terms (version 3, AB-124)
  if ($('evm-review')) $('evm-review').disabled = !ready || state.template !== TAKES_DEALS;
  $('evm-who').textContent = state.account ? `MetaMask: ${state.account}` : 'MetaMask: not connected (top right: Connect wallet, then MetaMask)';
}

// ---------- wallet ----------

async function connect() {
  if (!window.ethereum?.request) throw new Error('No Ethereum wallet found. Install MetaMask (or a similar wallet), reload this page and try again.');
  await termsAgreed('connect');
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  const a = Array.isArray(accounts) ? String(accounts[0] ?? '') : '';
  state.account = checkEvmAddress(a, 'wallet address');
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:eth', { detail: { address: state.account } }));
  setEnabled();
}
function disconnect() {
  state.account = '';
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:eth', { detail: { address: null } }));
  setEnabled();
}
function wallet() {
  if (!state.account) throw new Error('Connect MetaMask first (top right: Connect wallet, then MetaMask). Nothing was sent.');
  return state.account;
}

async function send(tx, statusId, what) {
  const onStep = (s) => say(statusId, { switch: `Switch your wallet to ${state.chain.label}…`, sign: `${what}: confirm it in your wallet…`, wait: `${what}: waiting for the chain…` }[s] || '');
  return sendWalletTx({ wallet: window.ethereum, url: state.chain.rpc, chain: state.chain, from: wallet(), tx, onStep });
}

// a step reviewed earlier is sent only to the same checked escrow on the same chain
export function sameEscrow(key, tx, st = state) {
  if (!st.ok || key !== st.key || !sameAddress(tx?.to ?? '', st.contract)) throw new Error('The chain or escrow changed since you reviewed this. Review it again. Nothing was sent.');
}

// approve exactly `amount` (never unlimited) when the allowance is short; coins need none
async function approveExact(token, amount, statusId) {
  if (sameAddress(token, NATIVE)) return;
  const have = await readEvmAllowance(state.chain.rpc, token, wallet(), state.contract);
  if (have >= amount) return;
  // USDT on Ethereum refuses to change one non-zero allowance to another: set it to 0 first
  if (have > 0n && tokenOf(token)?.sym === 'USDT') await send(buildEvmApprove(token, state.contract, 0n), statusId, 'Reset the old allowance');
  await send(buildEvmApprove(token, state.contract, amount), statusId, `Allow the escrow to take ${fmt(amount, token)}`);
}

async function checkToken(address) {
  if (sameAddress(address, NATIVE)) return;
  const t = tokenOf(address);
  const m = await readEvmToken(state.chain.rpc, state.chain, address);
  if (!t || m.decimals !== t.decimals || m.symbol !== t.sym) throw new Error(`The token at ${address} does not read back as ${t?.sym ?? 'a listed token'} on this chain. Nothing was sent.`);
}

async function guard(statusId, fn) {
  if (state.busy) return;
  state.busy = true;
  setEnabled();
  try {
    await fn();
  } catch (e) {
    say(statusId, String(e?.message ?? e).slice(0, 400), 'bad');
  } finally {
    state.busy = false;
    setEnabled();
  }
}

// ---------- make ----------

function makeForm() {
  const give = tokenOf($('evm-give-token').value);
  const get = tokenOf($('evm-get-token').value);
  if (!give || !get) throw new Error('Pick both tokens.');
  if (give === get) throw new Error('Pick two different tokens.');
  const sellAmount = parseUnits($('evm-give-amount').value, give.decimals);
  const wantAmount = parseUnits($('evm-get-amount').value, get.decimals);
  const takerText = $('evm-taker').value.trim();
  const taker = takerText ? checkEvmAddress(takerText, 'taker address') : null;
  const days = Number($('evm-days').value);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error('Days: a whole number from 1 to 366.');
  return { give, get, sellAmount, wantAmount, taker, days };
}

async function review() {
  const f = makeForm();
  const now = await evmNow(state.chain.rpc);
  const tx = buildEvmMake(state.contract, { sellToken: f.give.address, sellAmount: f.sellAmount, wantToken: f.get.address, wantAmount: f.wantAmount, taker: f.taker, deadlineMs: now + f.days * 86_400_000, template: state.template, nowMs: now });
  state.pending = { f, tx, key: state.key, contract: state.contract };
  const box = $('evm-make-review');
  box.replaceChildren();
  const lines = [
    `You put in ${fmt(f.sellAmount, f.give.address)} now (it stays in the escrow until someone takes the deal, or you cancel).`,
    `You get exactly ${fmt(f.wantAmount, f.get.address)} when it is taken. The taker pays the A Few Pools fee.`,
    `Who can take it: ${f.taker ?? 'anyone'}. Ends in ${f.days} day${f.days === 1 ? '' : 's'}; after that anyone can send your tokens back to you.`,
    `You pay your own gas on ${state.chain.label}${sameAddress(f.give.address, NATIVE) ? '' : ' (two steps: allow, then put in)'}.`,
  ];
  const custom = [f.give, f.get].filter((t) => t.custom);
  for (const t of custom) lines.push(`Custom token: ${t.sym} at ${t.address} (not on A Few Pools' list; no fee is charged on it).`);
  for (const l of lines) box.append(Object.assign(document.createElement('p'), { textContent: l }));
  if (custom.length) customTick(box, 'evm-make-custom-ok', custom);
  const go = Object.assign(document.createElement('button'), { type: 'button', id: 'evm-make-go', textContent: 'Put it in the escrow' });
  go.onclick = () => guard('evm-make-status', make);
  box.append(go);
}

async function make() {
  await termsAgreed('beforeSend');
  const p = state.pending;
  if (!p?.tx) throw new Error('Review the deal first.');
  sameEscrow(p.key, p.tx);
  const { f, tx } = p;
  if ((f.give.custom || f.get.custom) && !$('evm-make-custom-ok')?.checked) throw new Error('Tick the box about the custom token first. Nothing was sent.');
  await checkToken(f.give.address);
  await checkToken(f.get.address);
  const have = await readEvmBalance(state.chain.rpc, f.give.address, wallet());
  if (have < f.sellAmount) throw new Error(`Your wallet has ${fmt(have, f.give.address)}. Nothing was sent.`);
  await approveExact(f.give.address, f.sellAmount, 'evm-make-status');
  const r = await send(tx, 'evm-make-status', 'Put it in the escrow');
  const id = dealIdFromReceipt(r.receipt, state.contract);
  state.pending = null;
  $('evm-make-review').replaceChildren();
  const link = `${location.origin}${location.pathname}?chain=${state.key}&evmdeal=${id}`;
  say('evm-make-status', `Deal #${id} is open. Share this link with the taker: ${link}`, 'ok');
}

// ---------- deals ----------

function dealCard(d, now) {
  const card = document.createElement('div');
  card.className = 'deal';
  const open = d.state === 'open' && now < d.deadlineMs;
  const expired = d.state === 'open' && now >= d.deadlineMs;
  const head = `#${d.id}: ${fmt(d.sellAmount, d.sellToken)} for ${fmt(d.wantAmount, d.wantToken)}`;
  const status = d.state === 'open' ? (expired ? 'ended, not taken: anyone can send it back to the maker' : `open until ${new Date(d.deadlineMs).toLocaleString()}`) : d.state;
  card.append(Object.assign(document.createElement('p'), { textContent: head }));
  const st = tokenOf(d.sellToken);
  const wt = tokenOf(d.wantToken);
  const rate = st && wt ? rateLine(d.sellAmount, st.decimals, st.sym, d.wantAmount, wt.decimals, wt.sym) : '';
  if (rate) card.append(Object.assign(document.createElement('p'), { className: 'hint rate', textContent: `Rate: ${rate}` }));
  const who = d.state === 'taken' ? `, taken by ${d.taker}` : d.taker ? `, only for ${d.taker}` : '';
  card.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: `Maker ${d.maker}${who}. ${status}.` }));
  const me = state.account;
  const listed = tokenOf(d.sellToken) && tokenOf(d.wantToken);
  const btn = (text, fn) => { const b = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: text }); b.onclick = () => guard('evm-deal-status', fn); card.append(b); };
  if (open && !listed) {
    card.append(Object.assign(document.createElement('p'), { className: 'hint warn', textContent: 'This deal uses a token that is not on A Few Pools\' list. Check its address yourself before you add it as a custom token.' }));
    // first show what the chain says each unlisted token is (full address), then add only on a second, clear press
    btn('Check its token', async () => {
      const unknown = [['the maker gives', d.sellToken], ['the maker wants', d.wantToken]].filter(([, a]) => !tokenOf(a));
      const read = [];
      for (const [side, a] of unknown) read.push({ side, m: await readEvmToken(state.chain.rpc, state.chain, a) });
      card.querySelector('.custom-check')?.remove();
      const box = Object.assign(document.createElement('div'), { className: 'review custom-check' });
      for (const { side, m } of read) box.append(Object.assign(document.createElement('p'), { textContent: `Not on A Few Pools' list: ${side} ${m.symbol}, token address ${m.address}, ${m.decimals} decimals. Compare this full address with the token's own site or a block explorer.` }));
      const yes = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'I checked it: add it as a custom token' });
      yes.onclick = () => guard('evm-deal-status', async () => {
        for (const { m } of read) await addCustomToken(m.address);
        say('evm-deal-status', `Added ${read.map(({ m }) => `${m.symbol} (${m.address})`).join(' and ')} as custom, in this browser only.`, 'ok');
        card.replaceWith(dealCard(d, await evmNow(state.chain.rpc)));
      });
      box.append(yes);
      card.append(box);
    });
  }
  if (open && listed && state.template === TAKES_DEALS && (!me || (!sameAddress(me, d.maker) && (!d.taker || sameAddress(me, d.taker))))) btn('Take this deal', () => reviewTake(d, card));
  if (d.state === 'open' && me && sameAddress(me, d.maker)) btn('Cancel and get my tokens back', () => closeDeal(d, 'cancel'));
  if (expired) btn('Send it back to the maker', () => closeDeal(d, 'return'));
  return card;
}

async function showDeals(ids) {
  const now = await evmNow(state.chain.rpc);
  const box = $('evm-deals');
  box.replaceChildren();
  let shown = 0;
  for (const id of ids) {
    const d = await readEvmDeal(state.chain.rpc, state.contract, id);
    if (state.mineOnly && !(sameAddress(d.maker, state.account) || sameAddress(d.taker ?? '', state.account))) continue;
    box.append(dealCard(d, now));
    shown += 1;
  }
  if (!shown) say('evm-deal-status', 'No deals to show yet.');
}

async function newest(mine) {
  if (mine) wallet();
  state.mineOnly = mine;
  say('evm-deal-status', 'Reading deals…');
  const count = await readEvmDealCount(state.chain.rpc, state.contract);
  const ids = [];
  for (let i = count; i > 0n && ids.length < (mine ? 100 : 20); i -= 1n) ids.push(i);
  say('evm-deal-status', '');
  await showDeals(ids);
}

async function openDeal() {
  const n = $('evm-deal-id').value.trim();
  if (!/^\d{1,12}$/.test(n) || n === '0') throw new Error('Type a deal number, like 12.');
  state.mineOnly = false;
  say('evm-deal-status', '');
  await showDeals([BigInt(n)]);
}

async function reviewTake(deal, card) {
  wallet();
  const now = await evmNow(state.chain.rpc);
  const d = await readEvmDeal(state.chain.rpc, state.contract, deal.id); // fresh terms from the chain, never the page
  const prices = isMainnet(state.chain) ? await readFeePrices(new TimeoutProvider([CHAINS['koinos-mainnet'].rpc])) : {};
  const want = tokenOf(d.wantToken);
  const sell = tokenOf(d.sellToken);
  if (!want || !sell) throw new Error('Add the deal\'s tokens first.');
  // a custom token is never priced (its name could copy USDC): its side pays no fee
  const priced = (t) => (t.custom ? '' : t.sym);
  const fees = escrowEvmFees({ network: state.chain.network, want: { amount: d.wantAmount, sym: priced(want), decimals: want.decimals }, sell: { amount: d.sellAmount, sym: priced(sell), decimals: sell.decimals } }, prices);
  const tx = buildEvmTake(state.contract, d, { payFee: fees.payFee, getFee: fees.getFee, template: state.template, nowMs: now });
  const feeTo = isMainnet(state.chain) ? evmFeeWallet(state.key) : '(this test escrow\'s fee wallet)';
  const box = document.createElement('div');
  box.className = 'review';
  const anyFee = fees.payFee > 0n || fees.getFee > 0n;
  for (const l of [
    `You pay ${fmt(d.wantAmount + fees.payFee, d.wantToken)}${fees.payFee > 0n ? ` (the price ${fmt(d.wantAmount, d.wantToken)} goes to the maker, ${fmt(fees.payFee, d.wantToken)} is the A Few Pools fee)` : ', all of it to the maker'}.`,
    `You get ${fmt(d.sellAmount - fees.getFee, d.sellToken)}${fees.getFee > 0n ? ` (${fmt(fees.getFee, d.sellToken)} of the ${fmt(d.sellAmount, d.sellToken)} is the fee)` : ''}.`,
    anyFee ? `Fee: 0.15% from each side, at most $30, to ${feeTo}, only if the take goes through. You pay your own gas.` : `No A Few Pools fee on this deal${isMainnet(state.chain) ? '' : ' (test network)'}. You pay your own gas.`,
    `Tokens: ${symOf(d.sellToken)} ${sameAddress(d.sellToken, NATIVE) ? '(the chain\'s coin)' : d.sellToken}, ${symOf(d.wantToken)} ${sameAddress(d.wantToken, NATIVE) ? '(the chain\'s coin)' : d.wantToken}.`,
  ]) box.append(Object.assign(document.createElement('p'), { textContent: l }));
  const customs = [sell, want].filter((t) => t.custom);
  const tick = customs.length ? customTick(box, `evm-take-custom-ok-${d.id}`, customs) : null;
  const go = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Take it' });
  const key = state.key;
  go.onclick = () => guard('evm-deal-status', () => {
    if (tick && !tick.checked) throw new Error('Tick the box about the custom token first. Nothing was sent.');
    return take(d, fees, tx, key);
  });
  box.append(go);
  card.querySelector('.review')?.remove();
  card.append(box);
}

async function take(d, fees, tx, key) {
  sameEscrow(key, tx);
  await termsAgreed('beforeSend');
  await checkToken(d.sellToken);
  await checkToken(d.wantToken);
  const need = d.wantAmount + fees.payFee;
  const have = await readEvmBalance(state.chain.rpc, d.wantToken, wallet());
  if (have < need) throw new Error(`You need ${fmt(need, d.wantToken)}; your wallet has ${fmt(have, d.wantToken)}. Nothing was sent.`);
  await approveExact(d.wantToken, need, 'evm-deal-status');
  await send(tx, 'evm-deal-status', 'Take the deal');
  say('evm-deal-status', `Done: you got ${fmt(d.sellAmount - fees.getFee, d.sellToken)}, the maker got ${fmt(d.wantAmount, d.wantToken)}.`, 'ok');
  await showDeals([d.id]);
}

async function closeDeal(d, how) {
  await termsAgreed('beforeSend');
  await send(how === 'cancel' ? buildEvmCancel(state.contract, d.id) : buildEvmReturn(state.contract, d.id), 'evm-deal-status', how === 'cancel' ? 'Cancel the deal' : 'Send it back');
  say('evm-deal-status', `Deal #${d.id}: ${fmt(d.sellAmount, d.sellToken)} went back to the maker.`, 'ok');
  await showDeals([d.id]);
}

// ---------- put the escrow on a chain (site owner) ----------

// AB-109: sha256 of the full creation code (kt/tools/escrow/evm/EscrowFee.json "bytecode", our build of
// tools/escrow/evm/EscrowFee.sol at kt/SOURCE) that may be put on a chain. A new build needs a reviewed change here
// (tests/site/ab109-escrow-creation-pin.test.js checks the JSON against it).
export const ESCROW_CREATION = Object.freeze({
  '10b0bda7b98f6eadedfe302c0f565988b01ad62935b947f3a3c318f831573aeb': 'afp-escrow-fee/3',
});

async function deploy() {
  await termsAgreed('beforeSend');
  const chain = state.chain;
  const feeTo = isMainnet(chain) ? evmFeeWallet(state.key) : wallet();
  const build = await (await fetch('kt/tools/escrow/evm/EscrowFee.json', { cache: 'no-store' })).json();
  const runtimeSha = await sha256Hex(hexToBytes(String(build.runtime || '')));
  // AB-109: the whole creation code is pinned too, not only the runtime it returns (changed set-up code could plant a
  // deal in storage before returning the pinned runtime, the AB-101 pattern)
  const creationSha = await sha256Hex(hexToBytes(String(build.bytecode || '')));
  if (build.template !== TAKES_DEALS || ESCROW_RUNTIME[runtimeSha] !== TAKES_DEALS || ESCROW_CREATION[creationSha] !== TAKES_DEALS || !String(build.bytecode || '').includes(String(build.runtime).slice(2))) throw new Error('The contract build did not load. Nothing was sent.');
  const r = await sendWalletTx({ wallet: window.ethereum, url: chain.rpc, chain, from: wallet(), tx: { data: escrowDeployData(build.bytecode, feeTo), value: '0x0' }, onStep: (s) => say('evm-deploy-status', s === 'sign' ? 'Confirm in your wallet…' : 'Waiting for the chain…') });
  // a brand-new escrow is not pinned yet, so only its code and fee wallet are checked here; deals and sends use
  // checkEvmEscrow, which on a mainnet accepts only the pinned address (added in a reviewed PR)
  const c = await checkEvmEscrowBuild(chain.rpc, r.receipt.contractAddress, { feeTo });
  if (!c.ok) throw new Error(`Sent, but the new escrow does not check out: ${c.reason}`);
  // and the transaction that made it carried exactly the published creation code (nothing planted in its storage, AB-101)
  const made = await checkEvmEscrowCreation(chain.rpc, c.address, r.hash, { bytecode: build.bytecode, feeTo });
  if (!made.ok) throw new Error(`Sent, but the new escrow does not check out: ${made.reason}`);
  say('evm-deploy-status', `The escrow is on ${chain.label} at ${c.address} (fees to ${c.feeTo}). Send this address and the transaction ${r.hash} to Claude: it is used only after it is pinned in the site's code in a reviewed pull request.`, 'ok');
  if (!isMainnet(chain)) { $('evm-escrow-addr').value = c.address; await pickChain(state.key); }
}

// ---------- start ----------

// Koinos / Base and Ethereum: one card shows at a time
function showNet(evm) {
  $('koinos-card').hidden = evm;
  $('evm-card').hidden = !evm;
  $('net-koinos').setAttribute('aria-selected', String(!evm));
  $('net-evm').setAttribute('aria-selected', String(evm));
}

export function initEvmEscrow() {
  if (!$('evm-card')) return;
  $('net-koinos').onclick = () => showNet(false);
  $('net-evm').onclick = () => showNet(true);
  const sel = $('evm-chain');
  const keys = EVM_ESCROW_CHAINS.concat(TEST_CHAINS);
  sel.replaceChildren(...keys.map((k) => Object.assign(document.createElement('option'), { value: k, textContent: CHAINS[k].label })));
  sel.onchange = () => pickChain(sel.value);
  $('evm-escrow-addr').onchange = () => pickChain(sel.value);
  $('evm-newest').onclick = () => guard('evm-deal-status', () => newest(false));
  $('evm-mine').onclick = () => guard('evm-deal-status', () => newest(true));
  $('evm-open').onclick = () => guard('evm-deal-status', openDeal);
  $('evm-review').onclick = () => guard('evm-make-status', review);
  $('evm-deploy').onclick = () => guard('evm-deploy-status', deploy);
  $('evm-custom-add').onclick = () => guard('evm-custom-status', async () => {
    const t = await addCustomToken($('evm-custom-addr').value);
    say('evm-custom-status', `Added ${t.sym} (${t.address}, ${t.decimals} decimals) to the lists for ${state.chain.label}, in this browser only.`, 'ok');
  });
  for (const id of ['evm-give-amount', 'evm-get-amount', 'evm-give-token', 'evm-get-token', 'evm-taker', 'evm-days']) $(id).addEventListener('input', () => { state.pending = null; $('evm-make-review').replaceChildren(); });
  // the rate from the typed amounts, both ways (no live prices)
  const showRate = () => {
    const sym = (id) => $(id).selectedOptions?.[0]?.textContent || '';
    const rate = rateFromText($('evm-give-amount').value, sym('evm-give-token'), $('evm-get-amount').value, sym('evm-get-token'));
    $('evm-price-line').textContent = rate ? `Your rate: ${rate}` : '';
  };
  for (const id of ['evm-give-amount', 'evm-get-amount', 'evm-give-token', 'evm-get-token']) { $(id).addEventListener('input', showRate); $(id).addEventListener('change', showRate); }
  window.ethereum?.on?.('accountsChanged', () => disconnect());
  // the top button's MetaMask items connect here (the Koinos items stay with the Koinos escrow, js/escrow-page.js)
  const base = window.AFP_CONNECT;
  const wrapped = (kind) => {
    if (kind === 'mm') return guard('evm-deal-status', connect);
    if (kind === 'mm-off') return disconnect();
    return typeof base === 'function' ? base(kind) : undefined;
  };
  wrapped.kinds = [...(Array.isArray(base?.kinds) ? base.kinds : []), 'mm', 'mm-off'];
  window.AFP_CONNECT = wrapped;
  const q = new URLSearchParams(location.search);
  const start = keys.includes(q.get('chain')) ? q.get('chain') : keys[0];
  if (keys.includes(q.get('chain'))) showNet(true);
  sel.value = start;
  pickChain(start).then(() => {
    if (/^\d{1,12}$/.test(q.get('evmdeal') ?? '') && state.ok) { $('evm-deal-id').value = q.get('evmdeal'); guard('evm-deal-status', openDeal); }
  });
  setEnabled();
}

export const _test = { ESCROW_RUNTIME };

if (typeof document !== 'undefined') initEvmEscrow();
