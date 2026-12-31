// Cross-chain swap page (cross-chain.html). Adapted from Koinos Tools' cross-chain swap page
// (github.com/bawcejawn/Koinos-Tools, site/cross-chain-swap/app.js at commit 8c86a5d, MIT licence: see kt/LICENSE).
// A Few Pools changes: the fee words and checks (js/p2p-fee.js; the swap contracts themselves take the fee), the offer board
// (js/p2p-board.js: list an offer from 1 vUSDT, more ranks higher; free board messages carry the offer and reply links), no deploy
// section (contracts are put on chains from the Koinos Tools page), and the mainnet switch and contracts from
// js/pools-config.js. Builds each step here; the person's own wallets sign (Kondor for Koinos, MetaMask or
// another EIP-1193 wallet for EVM chains). This file never sees a private key. Everything from a link, the chain or
// the person is shown with textContent, never as HTML. Test networks, and mainnets only when the MAINNET switch in
// tools/cross-chain-swap/src/chains.js is on AND the person picks "Real money" (off by default, each visit).
// The swap secret is NEVER put in the browser's storage: it lives in this page's memory and in the swap backup the
// maker saves (a file or a copied line) before locking, and loads again to claim.

import { TimeoutProvider } from '../kt/tools/koilib-fixes/src/index.js';
import { describeError, formatAmount } from '../kt/tools/escrow/src/escrow.js';
import { CHAINS, DEPLOYMENTS, MAINNET, assertCanLock, assertListedContract, chainsFor, isMainnet } from '../kt/tools/cross-chain-swap/src/chains.js';
import {
  NATIVE, buildEvmApprove, canReceive, buildEvmLock, buildEvmRefund, checkEvmChain, evmFinalNow, evmNow, evmReceipt, findEvmLock, lockIdFromReceipt, readEvmAllowance, readEvmHtlc,
  readEvmLock, readEvmToken, readHashlockUsed, sameAddress, sendEvmTx,
} from '../kt/tools/cross-chain-swap/src/evm.js';
import { SECOND_RPC, confirmLockOnSecondNode } from '../kt/tools/cross-chain-swap/src/second-node.js';
import * as koinos from '../kt/tools/cross-chain-swap/src/koinos.js';
import { claimSwap, payOutSwap } from '../kt/tools/cross-chain-swap/src/claim.js';
import {
  backupFileName, checkAddressFor, checkMakerLock, checkOffer, checkTokenFor, decodeBackup, decodeOffer, encodeBackup, encodeOffer, hashOf, knownToken,
  makerDeadlineFrom, newSecret, planActions, sameTerms, secretFromTakerLock, secretMayBePublic, takerDeadline, timeLeft,
} from '../kt/tools/cross-chain-swap/src/swap.js';
import { evmFeeWallet, evmLockFee, koinCapText, koinosClaimFee, koinosLockSettings } from './p2p-fee.js';
import { rateFromText, rateLine } from './rate.js';
import { KIND, NOT_ALL_SHOWN, boardAddress, boardView, inbox as readInbox, myListings, openListings, parseListingFee, postArgs, rankListings, readBoard, readFeePrices, sendBoardAction } from './p2p-board.js';

// Terms of Use (js/terms-gate.js, same as the Pools page): agree on every wallet connect, and before a send if this
// browser has not agreed to the current version yet. A missing gate counts as "not agreed".
async function termsAgreed(kind) {
  const g = window.TermsGate;
  if (!(g && await g[kind]())) throw new Error('You need to agree to the Terms of Use first. Nothing was sent.');
}

const { bothFinal, chainNow, finalityProblem, findKoinosLock, koinosFinalNow, readKoinosHtlc, readKoinosLock, readTokenMeta, sendKoinosAction, TEMPLATE: KT_HTLC_TEMPLATE } = koinos;
const $ = (id) => document.getElementById(id);
// backups: hashlock -> { secret, offer }, in this page's memory only (gone when the tab closes, by design).
// claimsSent: hashlocks whose claim this page's wallet sent (or the person ticked that one was sent), in memory only.
// AB-229: this browser also remembers THAT a claim was sent (never the secret), so a reload can remind the person. The
// reminder never acts as the mark: other pages on this site share this storage, and a mark allows late claims.
const CLAIM_PREFIX = 'afp:cross-chain-swap:claim-sent:';
class SentClaims extends Set {
  add(h) { try { localStorage.setItem(CLAIM_PREFIX + h, '1'); } catch { /* storage full or off: this page still knows */ } return super.add(h); }
  delete(h) { try { localStorage.removeItem(CLAIM_PREFIX + h); } catch { /* as above */ } return super.delete(h); }
  remembered(h) { try { return !this.has(h) && localStorage.getItem(CLAIM_PREFIX + h) === '1'; } catch { return false; } }
}
const state = { kWallet: '', shared: new Set(), connecting: false, evm: '', busy: false, armed: null, swap: null, backups: new Map(), claimsSent: new SentClaims(), network: 'test', replyTo: null, boardOk: null, expectAsk: null };
const plain = (t, max = 40) => String(t ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, max);

// What the maker made, WITHOUT the secret, so "Your offers in this browser" can list them. Never trusted for a
// claim: the terms come from the swap backup (the taker writes reply links, and other pages on this site share
// this storage). Whether a claim was tried is kept in memory only, for the same reason.
const NOTE_PREFIX = 'afp:cross-chain-swap:offer:';
const OLD_SECRET_PREFIX = 'koinos-tools:cross-chain-swap:secret:';
function saveNote(hashlock, note) {
  localStorage.setItem(`${NOTE_PREFIX}${hashlock}`, JSON.stringify({ offer: note.offer }));
}
function loadNote(hashlock) {
  try {
    const n = JSON.parse(localStorage.getItem(`${NOTE_PREFIX}${hashlock}`) ?? 'null');
    return n && n.offer && typeof n.offer === 'object' ? n : null;
  } catch {
    return null;
  }
}
// Version 1 of this page kept secrets in localStorage (test networks only). They are removed on sight.
function forgetOldSecrets() {
  const old = [];
  for (let i = 0; i < localStorage.length; i += 1) if (localStorage.key(i)?.startsWith(OLD_SECRET_PREFIX)) old.push(localStorage.key(i));
  for (const k of old) localStorage.removeItem(k);
  return old.length;
}

function say(id, text, kind = '') {
  const box = $(id);
  box.className = `result${kind ? ` ${kind}` : ''}`;
  box.textContent = text;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
}

const BUSY_IDS = ['make', 'open', 'board-load', 'board-mine', 'list-post'];
function setBusy(b) {
  state.busy = b;
  for (const id of BUSY_IDS) $(id).disabled = b;
  for (const btn of document.querySelectorAll('#actions button, #board-list button, #board-send button')) btn.disabled = b;
}

function walletError(e) {
  const msg = String(e?.message ?? e);
  if (e?.code === 4001 || /user (rejected|denied)|rejected the request/i.test(msg)) return 'You said no in your wallet. Nothing was sent.';
  return msg;
}

// ---------- chains, nodes, contracts ----------

// The page's CSP has no localhost (audit AB-081): chains whose node is on this computer can't be reached
// from here, so they are not offered. Practise on a local chain with the Koinos Tools page.
const onThisComputer = (c) => /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(c?.rpc ?? '');
const pickable = (network) => chainsFor(network).filter((c) => !onThisComputer(c));

function chainView(key) {
  const c = CHAINS[key];
  if (!c) throw new Error('Pick a chain.');
  if (onThisComputer(c)) throw new Error(`${c.label} runs on your own computer, which this page can't reach. Use the Koinos Tools cross-chain page for it.`);
  const custom = (id) => {
    const text = $(id).value.trim();
    if (!text) return '';
    let u;
    try {
      u = new URL(text);
    } catch {
      throw new Error('A node address must look like https://node.example.com.');
    }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('A node address must start with http:// or https://, with no name or password.');
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  };
  if (isMainnet(c)) return { ...c };
  if (c.kind === 'koinos') {
    const rpc = custom('koinos-rpc') || c.rpc;
    if (!rpc) throw new Error('Type the Koinos test node address under "Nodes and contracts".');
    return { ...c, rpc };
  }
  return { ...c };
}

const kProvider = (rpc) => new TimeoutProvider([rpc]);

function contractFor(key) {
  if (DEPLOYMENTS[key]) return DEPLOYMENTS[key];
  const c = CHAINS[key];
  if (isMainnet(c)) throw new Error(`No swap contract is listed for ${c.label} yet.`);
  const typed = $(c.kind === 'koinos' ? 'koinos-contract' : 'evm-contract').value.trim();
  if (!typed) throw new Error(`No swap contract is listed for ${c.label} yet. Type its address under "Nodes and contracts".`);
  return typed;
}

// Coins are about to be locked, so a Koinos lock's fee settings must be exactly the published ones (AB-186, AB-281).
// opening: only reading a swap, maybe to claim or refund, so other settings never stand in the way of coins already locked.
async function checkContract(chain, address, { opening = false } = {}) {
  // on a mainnet only the listed contract, never an address from a link, even with the same code (audit AFP-O01)
  try {
    assertListedContract(chain, address);
  } catch (e) {
    throw new Error(`${chain.label}: ${e.message}`);
  }
  if (chain.kind === 'koinos') {
    const r = await readKoinosHtlc({ nodeUrl: chain.rpc, provider: kProvider(chain.rpc), address, ...(opening ? { purpose: 'claim' } : { fees: koinosLockFees(chain) }) });
    if (!r.ok) throw new Error(`${chain.label}: ${r.reason}`);
    // AB-114: Koinos mainnet never uses the Koinos Tools lock template (koinos-tools-htlc/3); only A Few Pools' own
    // swap lock (afp-htlc/1, contracts/swaplock) will, once it is audited, uploaded and listed
    // (this also covers claims and refunds; no Koinos mainnet lock contract was ever listed, so nothing is locked there)
    if (isMainnet(chain) && r.template === KT_HTLC_TEMPLATE) throw new Error(`${chain.label}: this is the Koinos Tools lock contract, which A Few Pools does not use on mainnet. Nothing was sent.`);
    // AB-281: a kt/ copy from before the caps check would pass any cap: no answer about caps and tokens = no new lock
    if (!opening && isMainnet(chain) && !(Array.isArray(r.caps) && Array.isArray(r.tokens))) throw new Error(`${chain.label}: the lock contract's fee limit and tokens were not checked. Nothing was sent.`);
    return address;
  }
  await checkEvmChain(chain.rpc, chain);
  const r = await readEvmHtlc(chain.rpc, address);
  if (!r.ok) throw new Error(`${chain.label}: ${r.reason}`);
  // mainnet: only A Few Pools' fee contract, paying that chain's fee wallet from the site config (the code is the same
  // on every deployment, so a copy with someone else's fee wallet would pass the code check alone)
  if (isMainnet(chain) && (!r.fee || !sameAddress(r.feeTo, evmFeeWallet(chain.key)))) throw new Error(`${chain.label}: this is not the A Few Pools swap contract for this chain.`);
  return r.address;
}

async function tokenMeta(chain, token) {
  if (chain.kind === 'koinos') {
    const m = await readTokenMeta(chain.rpc, kProvider(chain.rpc), token);
    return { symbol: plain(m.symbol, 12) || '?', decimals: m.decimals };
  }
  const m = await readEvmToken(chain.rpc, chain, token);
  return { symbol: plain(m.symbol, 12), decimals: m.decimals, native: m.native };
}

const nowOn = (chain) => (chain.kind === 'koinos' ? chainNow(kProvider(chain.rpc)) : evmNow(chain.rpc));
// AB-110 (Koinos Tools 6c0315f): the time of the chain's newest final block (EVM: 'finalized'; Koinos: last
// irreversible block); with a second node the earlier of the two, so a lock counts as final only when both say so.
const finalOn = (chain) => (chain.kind === 'koinos' ? koinosFinalNow(kProvider(chain.rpc)) : evmFinalNow(chain.rpc));
async function finalOnBoth(chain) {
  const second = secondRpc(chain);
  return bothFinal(await finalOn(chain), second ? await finalOn({ ...chain, rpc: second }) : undefined);
}

async function readLock(chain, contract, id) {
  return chain.kind === 'koinos' ? readKoinosLock({ provider: kProvider(chain.rpc), address: contract, id }) : readEvmLock(chain.rpc, contract, id);
}

// From Koinos Tools site/cross-chain-swap/app.js (c716484):
// AB-148: the second node of a chain (another operator; required on a mainnet, none on test networks).
const secondRpc = (chain) => SECOND_RPC[chain.key] ?? '';

// AB-148: reads `lock` again on the chain's second node and stops on any difference, before a step that gives value
// away. Returns the later of the two nodes' times.
async function confirmOnSecondNode(chain, contract, id, lock, now) {
  const second = secondRpc(chain);
  if (second) {
    if (chain.kind === 'evm') await checkEvmChain(second, chain);
    else if (String(await kProvider(second).getChainId()) !== String(await kProvider(chain.rpc).getChainId())) throw new Error('The second node is on another chain. Nothing was sent.');
  }
  const other = { ...chain, rpc: second };
  return confirmLockOnSecondNode({ chain, firstUrl: chain.rpc, secondUrl: second, lock, now, readSecond: () => readLock(other, contract, id), nowSecond: () => nowOn(other) });
}

// AB-149: a note that this browser sent a taker lock for a hashlock (no secret in it), kept BEFORE waiting for the
// chain, so a failed wait or a reopened link never offers a second lock.
const SENT_PREFIX = 'afp:cross-chain-swap:taker-sent:';
const SENT_DAYS = 3;
const forgetLockSent = (hashlock) => { try { localStorage.removeItem(`${SENT_PREFIX}${hashlock}`); } catch {} };
function noteLockSent(hashlock, hash = '') {
  const sent = { at: Date.now(), hash: /^0x[0-9a-f]{64}$/i.test(hash) ? hash : '' };
  try { localStorage.setItem(`${SENT_PREFIX}${hashlock}`, JSON.stringify(sent)); } catch {}
}
// The note, or null. A note whose EVM lock failed on chain, or that is older than NOTE_STALE_MS while no lock showed up
// (the caller looked first), is dropped, so a refused or never-mined lock never blocks the taker for days.
const NOTE_STALE_MS = 15 * 60_000;
async function lockSentNote(hashlock, chain) {
  const key = `${SENT_PREFIX}${hashlock}`;
  let n;
  try { n = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { n = null; }
  if (!n || !(Date.now() - Number(n.at) < SENT_DAYS * 86_400_000)) return null;
  const hash = /^0x[0-9a-f]{64}$/i.test(String(n.hash)) ? n.hash : '';
  let failed = false;
  if (hash && chain?.kind === 'evm') {
    const r = await evmReceipt(chain.rpc, hash).catch(() => undefined);
    failed = r?.status === '0x0' || (r === null && Date.now() - Number(n.at) > NOTE_STALE_MS);
  } else failed = Date.now() - Number(n.at) > NOTE_STALE_MS;
  if (failed) {
    try { localStorage.removeItem(key); } catch {}
    return null;
  }
  return `sent ${new Date(Number(n.at)).toLocaleString()}${hash ? `, transaction ${hash}` : ''}`;
}

// AB-149: this taker's own lock for the offer, if one is on the chain already: { lock } or { used: true } (the EVM
// contract says the hashlock was used, but the lock is not among the newest) or {} (none). Sender: the connected
// wallet on the want side; none connected: {}.
async function findMyLock(chain, contract, hashlock) {
  let sender;
  try { sender = walletOn(chain); } catch { return {}; }
  if (chain.kind === 'koinos') {
    const lock = await findKoinosLock({ provider: kProvider(chain.rpc), address: contract, sender, hashlock, depth: 60 });
    return lock ? { lock } : {};
  }
  const lock = await findEvmLock({ url: chain.rpc, contract, sender, hashlock, depth: 60 });
  if (lock) return { lock };
  return (await readHashlockUsed(chain.rpc, contract, sender, hashlock)) ? { used: true } : {};
}

// "2.5" with `decimals` -> base units (Koinos tokens: at most 2^64 - 1).
function parseUnits(text, decimals, kind) {
  const s = String(text ?? '').trim().replace(/[,_\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Type amounts as plain numbers, like 10 or 2.5.');
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error(`This token has ${decimals} decimals at most.`);
  const v = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  if (v === 0n) throw new Error('Amounts must be more than 0.');
  if (kind === 'koinos' && v > 2n ** 64n - 1n) throw new Error('That is more than a Koinos token can hold.');
  return v;
}

const amountText = (v, meta) => `${formatAmount(v, meta.decimals)} ${meta.symbol}`;

// ---------- wallets ----------

// One wallet button for the whole site: the "Connect wallet" button at the top right (js/site-nav.js). Picking Kondor,
// "Add another account" or MetaMask there connects right here (window.AFP_CONNECT). The Koinos account in use is the
// one that button shows (kc-wallet, shared by every page); wallets still ask you to approve every transaction.
const isKoinosAddress = (a) => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(a ?? ''));
function knownAccounts() {
  try { return JSON.parse(localStorage.getItem('kc-accounts') || '[]').filter((a) => a && isKoinosAddress(a.address)); } catch { return []; }
}
function savedKoinos() {
  try { const a = localStorage.getItem('kc-wallet') || ''; return isKoinosAddress(a) ? a : ''; } catch { return ''; }
}
function showWallets() {
  const k = state.kWallet;
  const name = knownAccounts().find((a) => a.address === k)?.name;
  $('kondor-status').textContent = k ? `Koinos: ${name ? `${plain(name)} ` : ''}${k} (signs with Kondor)` : 'Koinos: not connected';
  $('evm-status').textContent = state.evm ? `Other chain: ${state.evm}` : 'Other chain (MetaMask): not connected';
}
function setKoinos(address) {
  try { localStorage.setItem('kc-wallet', address); } catch { /* private mode: works until reload */ }
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:wallet', { detail: { address } }));
  if (state.kWallet !== address) { state.kWallet = address; showWallets(); formChanged(); }
}

async function connectKondor(add) {
  if (!window.kondor) throw new Error('Kondor is not installed. Install it, reload this page and try again.');
  await termsAgreed('connect');
  const shared = await window.kondor.getAccounts();
  const got = (Array.isArray(shared) ? shared : []).filter((a) => isKoinosAddress(a?.address)).map((a) => ({ address: String(a.address), name: plain(a.name) }));
  if (!got.length) throw new Error('Kondor did not share an account.');
  for (const a of got) state.shared.add(a.address); // only these count as "your wallet" in the taker's safety check
  const list = knownAccounts();
  const before = list.length;
  for (const a of got) if (!list.some((x) => x.address === a.address)) list.push(a);
  let pick = got[got.length - 1].address;
  // Kondor keeps sharing the same account once a site is allowed: to add another, paste its address from Kondor
  if (add && list.length === before) {
    const typed = String(window.prompt('Kondor shared the same account again.\n\nTo use another account from your Kondor wallet, paste its address here:') ?? '').trim();
    if (!typed) return;
    if (!isKoinosAddress(typed)) throw new Error('That is not a Koinos address.');
    if (!list.some((x) => x.address === typed)) list.push({ address: typed, name: '' });
    pick = typed;
  }
  try { localStorage.setItem('kc-accounts', JSON.stringify(list)); } catch { /* ignore */ }
  setKoinos(pick);
}

async function connectEvm() {
  if (!window.ethereum?.request) throw new Error('No Ethereum wallet found. Install MetaMask (or a similar wallet), reload this page and try again.');
  await termsAgreed('connect');
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  const a = Array.isArray(accounts) ? String(accounts[0] ?? '') : '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error('The wallet did not share an account.');
  state.evm = checkAddressFor('evm-31337', a);
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:eth', { detail: { address: state.evm } }));
  showWallets();
  disarm();
}

// tells the top button the MetaMask account is gone, so its MetaMask item shows again
function ethGone() {
  if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('afp:eth', { detail: { address: null } }));
}

window.AFP_CONNECT = async (kind) => {
  if (state.connecting) return;
  state.connecting = true; // its own flag: connecting must work while something is loading
  say('wallet-status', 'Waiting for your wallet… approve the request in its pop-up.');
  try {
    if (kind === 'mm') await connectEvm();
    else if (kind === 'mm-off') { state.evm = ''; ethGone(); showWallets(); formChanged(); }
    else await connectKondor(kind === 'add');
    say('wallet-status', '');
  } catch (e) {
    say('wallet-status', walletError(e), 'bad');
  } finally {
    state.connecting = false;
  }
};
window.AFP_CONNECT.kinds = ['kondor', 'add', 'mm', 'mm-off']; // what the top button may hand to this page
window.addEventListener('afp:wallet', (e) => {
  const a = isKoinosAddress(e.detail?.address) ? e.detail.address : '';
  if (a !== state.kWallet) { state.kWallet = a; showWallets(); formChanged(); }
});
if (window.ethereum?.on) {
  window.ethereum.on('accountsChanged', () => { state.evm = ''; ethGone(); showWallets(); say('wallet-status', 'Your MetaMask account changed: connect it again with the wallet button at the top right.'); disarm(); });
  window.ethereum.on('chainChanged', () => disarm());
}

function koinosWallet() {
  const w = state.kWallet;
  if (!w || !window.kondor) throw new Error('Connect Kondor with the Connect wallet button at the top right first.');
  return w;
}
function evmWallet() {
  if (!state.evm || !window.ethereum) throw new Error('Connect MetaMask with the Connect wallet button at the top right first (pick MetaMask).');
  return state.evm;
}
const walletOn = (chain) => (chain.kind === 'koinos' ? koinosWallet() : evmWallet());

// The A Few Pools fee in plain words for a swap between these chains (mainnet only; test networks: none).
function feeLine(chains) {
  if (!chains.some((c) => isMainnet(c))) return 'Test networks: no A Few Pools fee. You still pay each network\'s own fee.';
  const other = chains.find((c) => c.kind === 'evm');
  let wallet = '';
  try { wallet = other ? ` (${evmFeeWallet(other.key)})` : ''; } catch { /* not set: mainnet stays off for that chain */ }
  return `A Few Pools fee, only if the swap goes through: whoever claims KOIN pays 0.15% of it, at most ${koinCapText()} (kept by the swap contract at the claim), and on ${other ? other.label : 'the other chain'} `
    + `0.15% (at most $15) of the USDC or ETH claimed there goes to the A Few Pools fee wallet on that chain${wallet}. Other coins there (BNB, POL, AVAX, any other token) pay no A Few Pools fee. Each person also pays their own network fees (Mana and gas).`;
}

// The settings A Few Pools publishes for its own Koinos swap lock (afp-htlc/1, contracts/swaplock): 0.15% to the site's
// Koinos fee wallet, at most the published cap, KOIN only, kept by the contract itself when the lock is claimed. A lock
// contract with any other setting is refused before anything is locked (Koinos Tools readKoinosHtlc, AB-186, AB-281).
const koinosLockFees = (chain) => koinosLockSettings({ mainnet: isMainnet(chain) });

// The fee a Koinos lock contract keeps at the claim, { feeBps, caps }: feeBps 0 for a contract without a fee, null when
// it can't be read (then nothing is said about it).
async function koinosLockFee(chain, contract) {
  if (chain.kind !== 'koinos') return { feeBps: 0, caps: [] };
  try {
    const h = await readKoinosHtlc({ nodeUrl: chain.rpc, provider: kProvider(chain.rpc), address: contract, requireListed: false, purpose: 'claim' });
    return h.ok ? { feeBps: h.fee ? h.feeBps : 0, caps: h.caps ?? [] } : null;
  } catch { return null; }
}

// Plain words for a Koinos lock's fee: after the claim what was kept, before it the most it can be (a fee cap can
// make it smaller, so the receiver gets "at least").
function koinosFeeText(chain, lock, meta, fee) {
  if (chain.kind !== 'koinos' || !lock) return '';
  if (lock.fee > 0n) return ` ${amountText(lock.fee, meta)} was kept by the swap contract for the A Few Pools fee wallet and the receiver got ${amountText(lock.amount - lock.fee, meta)}.`;
  if (!(fee?.feeBps > 0) || lock.state !== 1) return '';
  const most = koinosClaimFee(lock.amount, lock.token, fee);
  return ` When claimed, at most ${amountText(most, meta)} is kept by the swap contract for the A Few Pools fee wallet and the receiver gets at least ${amountText(lock.amount - most, meta)}.`;
}

// Locks `amount` of `token` on `chain`. Returns the lock as read back.
async function lockOn(chain, contract, { sender, receiver, token, amount, hashlock, deadline }, onStep, onLockSent = () => {}) {
  await termsAgreed('beforeSend');
  if (chain.kind === 'koinos') {
    const r = await sendKoinosAction({
      provider: kProvider(chain.rpc), nodeUrl: chain.rpc, signer: window.kondor.getSigner(sender), htlc: contract, action: 'lock',
      args: { sender, receiver, token, amount, hashlock, deadline }, chain, fees: koinosLockFees(chain), onStep: (x) => { if (x === 'wait') onLockSent(); onStep(x); },
    }).catch((e) => { if (e?.unconfirmed) onLockSent(); throw e; }); // the node may have taken it before the answer got lost
    if (!r.lock) throw new Error('Locked, but the lock could not be read back yet. Reload in a minute.');
    return r.lock;
  }
  assertCanLock(chain, { contract });
  if (!sameAddress(token, NATIVE)) {
    const allowed = await readEvmAllowance(chain.rpc, token, sender, contract);
    if (allowed < amount) await sendEvmTx({ wallet: window.ethereum, url: chain.rpc, chain, from: sender, tx: buildEvmApprove(token, contract, amount), onStep });
  }
  // the fee contract (afp-htlc-fee/3) takes the lock's fee as one more argument: 0.15% (at most $15) of USDC or ETH on
  // mainnet, 0 for other coins and on test chains; it comes out of what the receiver gets, only if the swap is claimed
  const h = await readEvmHtlc(chain.rpc, contract);
  if (!h.ok) throw new Error(`${chain.label}: ${h.reason} Nothing was sent.`);
  if (isMainnet(chain) && (!h.fee || !sameAddress(h.feeTo, evmFeeWallet(chain.key)))) throw new Error(`${chain.label}: this is not the A Few Pools swap contract for this chain. Nothing was sent.`);
  let fee;
  if (h.fee) {
    const meta = await readEvmToken(chain.rpc, chain, token);
    fee = evmLockFee({ chain, token, amount, decimals: meta.decimals }, isMainnet(chain) ? await readFeePrices(kProvider(CHAINS['koinos-mainnet'].rpc)) : {});
    // AB-282: an unknown price is never a fee of 0 (the other person's page would refuse that lock)
    if (fee === null) throw new Error('The ETH price can\'t be read right now, so the $15 limit on the fee can\'t be worked out for this amount. Swap 1 ETH or less at a time, or try again later. Nothing was sent.');
  }
  const r = await sendEvmTx({ wallet: window.ethereum, url: chain.rpc, chain, from: sender, tx: buildEvmLock(contract, { receiver, token, amount, hashlock, deadlineMs: deadline, fee }), onStep: (x, info) => { if (x === 'wait') onLockSent(info?.hash); onStep(x); } }); // the lock only, never the approval (AB-149)
  return readEvmLock(chain.rpc, contract, lockIdFromReceipt(r.receipt, contract));
}

// The claim step is one function in tools/cross-chain-swap/src/claim.js (easy for another app to wrap).
// secretPublic: the secret is already on a chain (the taker's claim, or the maker's retry). offer: the terms from
// the maker's swap backup (a first claim must pay exactly these).
// AB-148: a first claim reads the lock again on the chain's second node (required on a mainnet).
async function claim(chain, contract, id, secret, secretPublic, onStep, offer) {
  await termsAgreed('beforeSend');
  const second = secondRpc(chain);
  if (chain.kind === 'koinos') {
    const payer = koinosWallet();
    // The A Few Pools fee on a Koinos claim is kept by the lock contract itself (afp-htlc/1), never added here: a second
    // fee in the claim would make the receiver pay twice (AB-163/AB-189).
    return claimSwap({ chain, contract, id, secret, secretPublic, offer, onStep, provider: kProvider(chain.rpc), nodeUrl: chain.rpc, signer: window.kondor.getSigner(payer), koinos,
      ...(second ? { secondNodeUrl: second, secondProvider: kProvider(second) } : {}),
    });
  }
  return claimSwap({ chain, contract, id, secret, secretPublic, offer, onStep, url: chain.rpc, wallet: window.ethereum, from: evmWallet(), ...(second ? { secondUrl: second } : {}) });
}
// The maker's offer for a first claim: the backup's own terms, never the link's.
const backupOffer = (offer) => {
  const b = state.backups.get(offer.hashlock);
  return b ? checkOffer({ makerLock: '1', makerDeadline: 1, ...b.offer }) : null;
};

async function refund(chain, contract, id, onStep) {
  await termsAgreed('beforeSend');
  if (chain.kind === 'koinos') {
    const payer = koinosWallet();
    await sendKoinosAction({
      provider: kProvider(chain.rpc), nodeUrl: chain.rpc, signer: window.kondor.getSigner(payer), htlc: contract, action: 'refund', id, chain,
      check: (l, now) => {
        if (l.state !== 1) throw new Error('This lock is already closed. Nothing was sent.');
        if (now < l.deadline) throw new Error('Refunds open at the deadline. Nothing was sent.');
      },
      onStep,
    });
    return;
  }
  const l = await readEvmLock(chain.rpc, contract, id);
  if (l.state !== 1) throw new Error('This lock is already closed. Nothing was sent.');
  if (await evmNow(chain.rpc) < l.deadline) throw new Error('Refunds open at the deadline. Nothing was sent.');
  await sendEvmTx({ wallet: window.ethereum, url: chain.rpc, chain, from: evmWallet(), tx: buildEvmRefund(contract, id), onStep });
}

// Fix 3, before anything is locked: would each token pay its receiver now (a frozen USDC address can't be paid)?
// EVM only (Koinos mainnet allows KOIN only, which can't freeze). amount 0 still meets USDC's freeze check.
async function payableProblems(list) {
  const p = [];
  for (const { chain, contract, token, to, amount } of list) {
    if (chain.kind !== 'evm') continue;
    const r = await canReceive(chain.rpc, { contract, token, to, amount });
    if (!r.ok) p.push(r.reason);
  }
  return p;
}

const STEPS = {
  check: 'Checking the network and the contract…', estimate: 'Kondor opens for a free test run: accept it to measure the Mana…',
  sign: 'Your wallet opens: check and accept…', switch: 'Your wallet asks to switch network…', send: 'Sending…', wait: 'Sent. Waiting for the next block…', confirm: 'Reading it back…',
};
const stepper = (id) => (s) => say(id, STEPS[s] ?? s);

function disarm() {
  state.armed = null;
}

// ---------- make an offer ----------

function fillChains() {
  const list = pickable(state.network);
  for (const id of ['give-chain', 'want-chain']) {
    $(id).replaceChildren(...list.map((c) => el('option', { value: c.key, text: c.label })));
  }
  const koinosFirst = list.find((c) => c.kind === 'koinos');
  const evmFirst = list.find((c) => c.kind === 'evm' && c.chainId !== 31337) ?? list.find((c) => c.kind === 'evm');
  if (koinosFirst) $('give-chain').value = koinosFirst.key;
  if (evmFirst) $('want-chain').value = evmFirst.key;
  fillTokens();
}


// The mainnet switch on the page: off by default on every visit. It can only be turned on when the switch in
// chains.js is on and a mainnet contract is listed.
function mainnetReady() {
  return MAINNET.swaps === true && chainsFor('mainnet').length >= 2;
}
function setNetwork(network) {
  if (network === 'mainnet' && (!mainnetReady() || !$('mainnet-ok').checked)) {
    $('net-test').checked = true;
    say('network-status', mainnetReady() ? 'Tick the box first: real money can be lost to mistakes.' : 'Mainnet swaps are switched off for now.', 'bad');
    return;
  }
  state.network = network;
  disarm();
  fillChains();
  say('network-status', network === 'mainnet' ? 'REAL MONEY: mainnet swaps are on for this visit.' : '', network === 'mainnet' ? 'bad' : '');
}

function fillTokens() {
  for (const side of ['give', 'want']) {
    const c = CHAINS[$(`${side}-chain`).value];
    const list = $(`${side}-tokens`);
    list.replaceChildren();
    for (const [sym, addr] of Object.entries(c?.tokens ?? {})) list.append(el('option', { value: addr, text: sym }));
  }
}

async function readMakeForm() {
  const give = chainView($('give-chain').value);
  const want = chainView($('want-chain').value);
  if (give.network !== state.network || want.network !== state.network) throw new Error('Pick the chains again.');
  if (give.key === want.key) throw new Error('Pick two different chains (for a swap on one chain, use the escrow).');
  if (give.kind === want.kind && give.kind === 'koinos') throw new Error('One side must be on another chain.');
  const giveToken = checkTokenFor(give.key, $('give-token').value);
  const wantToken = checkTokenFor(want.key, $('want-token').value);
  const [giveContract, wantContract] = [await checkContract(give, contractFor(give.key)), await checkContract(want, contractFor(want.key))];
  const giveMeta = await tokenMeta(give, giveToken);
  const wantMeta = await tokenMeta(want, wantToken);
  const giveAmount = parseUnits($('give-amount').value, giveMeta.decimals, give.kind);
  const wantAmount = parseUnits($('want-amount').value, wantMeta.decimals, want.kind);
  const makerReceive = checkAddressFor(want.key, $('maker-receive').value, 'your receiving address');
  const takerReceive = checkAddressFor(give.key, $('taker-receive').value, 'their receiving address');
  const sender = walletOn(give);
  if (give.kind === 'koinos' ? sender === takerReceive : sameAddress(sender, takerReceive)) throw new Error('Their receiving address is your own wallet.');
  assertCanLock(give);
  assertCanLock(want);
  if (isMainnet(give) && (!knownToken(give.key, giveToken) || !knownToken(want.key, wantToken))) throw new Error('On mainnet only each chain\'s own coin, USDC and KOIN can be swapped.');
  const p = await payableProblems([
    { chain: give, contract: giveContract, token: giveToken, to: takerReceive, amount: 0n },
    { chain: want, contract: wantContract, token: wantToken, to: makerReceive, amount: 0n },
  ]);
  if (p.length) throw new Error(`${p.join(' ')} Nothing was sent.`);
  return { give, want, giveToken, wantToken, giveContract, wantContract, giveMeta, wantMeta, giveAmount, wantAmount, makerReceive, takerReceive, sender };
}

const makeKey = (f) => JSON.stringify([f.give.key, f.give.rpc, f.giveContract, f.giveToken, String(f.giveAmount), f.want.key, f.want.rpc, f.wantContract, f.wantToken, String(f.wantAmount), f.makerReceive, f.takerReceive, f.sender]);

$('make').addEventListener('click', async () => {
  if (state.busy) return;
  setBusy(true);
  let f;
  try {
    say('make-status', 'Checking…');
    f = await readMakeForm();
  } catch (e) {
    say('make-status', e.message, 'bad');
    setBusy(false);
    return;
  }
  const key = makeKey(f);
  if (state.armed?.what !== 'make' || state.armed.key !== key) {
    // a Koinos lock contract with a fee (afp-htlc/1) keeps it from what the receiver gets: say what is left
    const afterFee = async (chain, contract, token, amount, meta, who) => {
      const fee = await koinosLockFee(chain, contract);
      if (!(fee?.feeBps > 0)) return '';
      const most = koinosClaimFee(amount, token, fee);
      return ` ${who} at least ${amountText(amount - most, meta)}: the swap contract keeps at most ${amountText(most, meta)} for the A Few Pools fee wallet when it is claimed.`;
    };
    const giveFee = await afterFee(f.give, f.giveContract, f.giveToken, f.giveAmount, f.giveMeta, 'They get');
    const wantFee = await afterFee(f.want, f.wantContract, f.wantToken, f.wantAmount, f.wantMeta, 'You get');
    $('make-review').replaceChildren(el('ul', {},
      el('li', { text: `You lock ${amountText(f.giveAmount, f.giveMeta)} on ${f.give.label} now, for ${f.takerReceive}, for 48 hours.${giveFee}` }),
      el('li', { text: `You get ${amountText(f.wantAmount, f.wantMeta)} on ${f.want.label}, at ${f.makerReceive}, once they lock it and you claim it.${wantFee}` }),
      el('li', { text: 'If they never lock, you get your coins back after 48 hours (press Refund).' }),
      el('li', { text: feeLine([f.give, f.want]) })));
    // the secret and its backup, made now, so the person saves the backup BEFORE anything is locked
    const secret = newSecret();
    const hashlock = await hashOf(secret);
    const terms = {
      v: 1, give: { chain: f.give.key, contract: f.giveContract, token: f.giveToken, amount: String(f.giveAmount) },
      want: { chain: f.want.key, contract: f.wantContract, token: f.wantToken, amount: String(f.wantAmount) },
      makerReceive: f.makerReceive, takerReceive: f.takerReceive, hashlock,
    };
    const backup = await encodeBackup({ secret, offer: terms });
    showBackup(backup, hashlock);
    state.armed = { what: 'make', key, secret, hashlock, terms };
    say('make-status', 'Read the summary and save your swap backup (Download or Copy), tick the box, then press "Lock and make the offer" again.');
    setBusy(false);
    return;
  }
  if (!$('backup-saved').checked) {
    say('make-status', 'Save your swap backup first (Download or Copy) and tick "I saved my swap backup". Nothing was sent.', 'bad');
    setBusy(false);
    return;
  }
  const { secret, hashlock, terms } = state.armed;
  disarm();
  let at = 'sign'; // the last step reached: past 'wait' the coins ARE locked, whatever fails next
  const show = stepper('make-status');
  try {
    state.backups.set(hashlock, { secret, offer: terms });
    saveNote(hashlock, { offer: terms });
    const deadline = makerDeadlineFrom(await nowOn(f.give));
    const lock = await lockOn(f.give, f.giveContract, { sender: f.sender, receiver: f.takerReceive, token: f.giveToken, amount: f.giveAmount, hashlock, deadline }, (x) => { at = x; show(x); });
    const offer = checkOffer({ ...terms, makerLock: String(lock.id), makerDeadline: lock.deadline });
    saveNote(hashlock, { offer });
    // the lock number and deadline join the backup in memory, so a reply link can't point at another lock
    state.backups.set(hashlock, { secret, offer });
    hideBackup();
    showMyOffers();
    const link = linkFor(offer);
    $('link').value = link;
    share('Send this offer link to the other person:', link);
    offerBoardSend(link);
    await openSwap(link).catch(() => {});
    say('make-status', `Done: your coins are locked (lock ${lock.id}). Send the offer link below to the other person.`, 'ok');
  } catch (e) {
    say('make-status', f.give.kind === 'koinos' ? describeError(e, at) : walletError(e), 'bad');
  } finally {
    setBusy(false);
  }
});

// The swap backup: shown as text with Copy, and as a file to download. Never written to the browser's storage.
function showBackup(text, hashlock) {
  $('backup').textContent = text;
  const blob = new Blob([`${text}\n`], { type: 'text/plain' });
  const a = $('backup-download');
  if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
  a.href = URL.createObjectURL(blob);
  a.download = backupFileName(hashlock);
  $('backup-saved').checked = false;
  $('backup-box').hidden = false;
}
function hideBackup() {
  $('backup').textContent = '';
  $('backup-box').hidden = true;
  $('backup-saved').checked = false;
}

// A changed form makes a new secret on the next press: the old backup is taken off the screen.
const formChanged = () => { if (state.armed?.what === 'make') hideBackup(); disarm(); };
for (const id of ['give-chain', 'want-chain']) $(id).addEventListener('change', () => { fillTokens(); formChanged(); state.replyTo = null; });
for (const id of ['give-token', 'give-amount', 'want-token', 'want-amount', 'maker-receive', 'taker-receive', 'koinos-rpc', 'koinos-contract', 'evm-contract']) {
  $(id).addEventListener('input', formChanged);
}

// ---------- open an offer ----------

function linkFor(offer, takerLock = null) {
  const u = new URL(window.location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('offer', encodeOffer(offer));
  if (takerLock) u.searchParams.set('taker', String(takerLock));
  return u.toString();
}

function share(what, link) {
  $('share-what').textContent = what;
  $('share-link').textContent = link;
  $('share-box').hidden = false;
}

function parseLink(text) {
  let u;
  try {
    u = new URL(String(text).trim(), window.location.href);
  } catch {
    throw new Error('Paste the whole link.');
  }
  const offer = decodeOffer(u.searchParams.get('offer') ?? '');
  const t = u.searchParams.get('taker');
  if (t !== null && !/^\d{1,20}$/.test(t)) throw new Error('This reply link is broken.');
  return { offer, takerLock: t ? BigInt(t) : null };
}

async function openSwap(text) {
  const { offer, takerLock } = parseLink(text);
  // Mainnet offers open only while the switch is on and "Real money" is picked; claims and refunds of locks made
  // before a switch-off still work from "Get coins back" (lock numbers), which never needs the switch.
  // A mainnet offer opens whatever the switch says, so its locks can always be claimed or refunded; only a NEW
  // lock needs the switch (canLock below, and assertCanLock in the library). It opens only with the listed
  // contracts, though: parseLink (checkOffer) and checkContract refuse any other address (AFP-O01).
  const mainnet = isMainnet(CHAINS[offer.give.chain]);
  if (mainnet && state.network !== 'mainnet') say('network-status', 'This is a MAINNET (real money) swap.', 'bad');
  const give = chainView(offer.give.chain);
  const want = chainView(offer.want.chain);
  // the contracts named in a link must run the code published here, on the chains the page reaches
  await checkContract(give, offer.give.contract, { opening: true });
  await checkContract(want, offer.want.contract, { opening: true });
  const makerLock = await readLock(give, offer.give.contract, offer.makerLock);
  const takerLockRead = takerLock ? await readLock(want, offer.want.contract, takerLock) : null;
  // the maker is whoever loaded this offer's swap backup (decodeBackup checked its secret opens the hashlock)
  const made = state.backups.get(offer.hashlock);
  const isMaker = Boolean(made);
  if (isMaker && !sameTerms(made.offer, offer)) {
    throw new Error('This link changes the offer you made (amount, token, contract or an address). Don\'t claim with it: the other '
      + 'person may be trying to get your secret without paying. Open your own offer from "Your offers in this browser" instead.');
  }
  const role = isMaker ? 'maker' : isMine(give, offer.takerReceive) ? 'taker' : 'viewer';
  // AB-149: the plain offer link reopened by a taker who locked already: show that lock, never "Lock my side" again
  let takerLockFound = takerLockRead;
  let takerLockSent = null;
  if (role === 'taker' && !takerLockRead) {
    // a busy node must not stop the offer from opening: "Lock my side" checks again (and the contract refuses anyway)
    const mine = await findMyLock(want, offer.want.contract, offer.hashlock).catch(() => ({ unknown: true }));
    if (mine.lock) {
      takerLockFound = mine.lock;
      $('link').value = linkFor(offer, mine.lock.id);
    } else if (mine.used) takerLockSent = 'the swap contract says so';
    else takerLockSent = await lockSentNote(offer.hashlock, mine.unknown ? null : want);
  }
  state.swap = {
    offer, give, want, makerLock, takerLock: takerLockFound, takerLockSent, role, secret: isMaker ? made.secret : '', claimTried: isMaker && state.claimsSent.has(offer.hashlock), canLock: !mainnet || mainnetReady(),
    giveMeta: await tokenMeta(give, offer.give.token), wantMeta: await tokenMeta(want, offer.want.token),
    giveNow: await nowOn(give), wantNow: await nowOn(want),
    giveFee: await koinosLockFee(give, offer.give.contract), wantFee: await koinosLockFee(want, offer.want.contract),
    // prices to check the A Few Pools fee the other person put in an EVM lock (its $15 cap)
    prices: mainnet ? await readFeePrices(kProvider(CHAINS['koinos-mainnet'].rpc)) : {},
  };
  showSwap();
  return state.swap;
}

const STATE_WORDS = { 1: 'locked', 2: 'claimed', 3: 'refunded' };

function tokenText(chain, token) {
  if (chain.kind === 'evm' && sameAddress(token, NATIVE)) return `${chain.symbol} (the chain's own coin)`;
  return `${token}${knownToken(chain.key, token) ? '' : ' (not a token this page knows)'}`;
}

function unknownTokens(s) {
  const out = [];
  if (!knownToken(s.give.key, s.offer.give.token)) out.push(`The maker's token ${s.offer.give.token}`);
  if (!knownToken(s.want.key, s.offer.want.token)) out.push(`the taker's token ${s.offer.want.token}`);
  return out;
}

// One of the person's connected wallets on that chain?
function isMine(chain, address) {
  // Koinos: only accounts Kondor itself shared with this page in this visit (never a typed or remembered address)
  if (chain.kind === 'koinos') return state.shared.has(address);
  return Boolean(state.evm) && sameAddress(state.evm, address);
}

// The taker, before locking: the maker's lock matches the offer, AND it pays one of the taker's own wallets (a
// link can be forwarded, or made to pay someone else, so the person who locks must be the one who gets paid).
// The maker's claim of the taker's EVM lock: refused when that lock's fee is too high (the taker's side is in takerProblems).
// Only before a FIRST claim (AB-280): once the secret may be public, waiting lets the taker take both sides, so the
// retry is never held back by a fee. When the ETH price is unknown the person is told, and decides (AB-282).
function withFeeChecks(plan, s) {
  if (secretMayBePublic(s)) return plan;
  const first = s.role === 'maker' ? 'claim-want' : 'take';
  if (!plan.actions.some((a) => a.id === first)) return plan;
  const side = s.role === 'maker' ? [s.want, s.takerLock, s.wantMeta, s.prices] : [s.give, s.makerLock, s.giveMeta, s.prices];
  const p = s.role === 'maker' ? evmFeeProblems(...side) : [];
  if (p.length) {
    return { ...plan, actions: plan.actions.filter((a) => a.id !== first), warnings: plan.warnings.concat(`Don't claim: ${p.join(' ')} Wait, and refund after your own deadline (a big move in the ETH price can also cause this; opening the link again reads a new price). `
      + 'If, and only if, your wallet already sent a claim for this swap, tick the box that says so and claim again right away: that box turns off safety checks that protect a first claim.') };
  }
  const note = evmFeeUnchecked(...side);
  return note ? { ...plan, warnings: plan.warnings.concat(note) } : plan;
}

// Plain words when an EVM lock's fee can't be judged because the ETH price is unknown ('' when it can be).
function evmFeeUnchecked(chain, lock, meta, prices = {}) {
  if (chain.kind !== 'evm' || !lock || !isMainnet(chain)) return '';
  if (evmLockFee({ chain, token: lock.token, amount: lock.amount, decimals: meta.decimals }, prices) !== null) return '';
  return `The ETH price can't be read right now, so this page cannot check that the A Few Pools fee in this lock (${amountText(lock.fee ?? 0n, meta)}) is at most $15. It is never more than 0.15%. Go on if that is fine for you, or open the link again later.`;
}

// The fee in an EVM lock (afp-htlc-fee/3) is set by whoever locked it but comes out of what the receiver gets: it
// must not be more than this page would have set (0.15%, at most $15), with 10% room for prices moving in between.
// AB-142: on mainnet it must not be less either (at least 90% of what this page would set): a lock made outside the
// page with a 0 fee would let the two traders skip the A Few Pools fee. (The contract itself can't set a minimum.)
function evmFeeProblems(chain, lock, meta, prices = {}) {
  const fee = lock?.fee ?? 0n;
  if (chain.kind !== 'evm') return [];
  const most = (lock.amount * 15n) / 10000n; // what the contract allows
  if (!isMainnet(chain)) return fee > most ? ['This lock\'s fee is over 0.15%.'] : [];
  const ours = evmLockFee({ chain, token: lock.token, amount: lock.amount, decimals: meta.decimals }, prices);
  if (ours === null) {
    // the ETH price is unknown: the $15 cap can't be checked (evmFeeUnchecked says so), but any ETH lock over 1 ETH pays
    // at least what 1 ETH pays, so a lock with no fee, or next to none, was still made outside the page
    const least = evmLockFee({ chain, token: lock.token, amount: 10n ** BigInt(meta.decimals), decimals: meta.decimals }, {});
    if (fee > most) return ['This lock\'s fee is over 0.15%.'];
    return fee < (least * 9n) / 10n ? [`This lock pays ${amountText(fee, meta)} as the A Few Pools fee, less than this page sets (at least ${amountText(least, meta)}). It was made outside this page.`] : [];
  }
  if (fee > (ours * 11n) / 10n + 1n) {
    return [`This lock takes ${amountText(fee, meta)} as the A Few Pools fee, more than 0.15% at most $15 (${amountText(ours, meta)}). It may have been made outside this page.`];
  }
  if (fee < (ours * 9n) / 10n) {
    return [`This lock pays ${amountText(fee, meta)} as the A Few Pools fee, less than this page sets (${amountText(ours, meta)}). It was made outside this page.`];
  }
  return [];
}

// Plain words for an EVM lock's fee: what goes to the fee wallet and what the receiver gets.
function evmFeeText(chain, lock, meta) {
  if (chain.kind !== 'evm' || !lock?.fee) return '';
  return ` When claimed, ${amountText(lock.fee, meta)} goes to the A Few Pools fee wallet on ${chain.label} and the receiver gets ${amountText(lock.amount - lock.fee, meta)}.`;
}

function takerProblems(s, lock = s.makerLock, now = s.giveNow) {
  const p = checkMakerLock(s.offer, lock, now).concat(evmFeeProblems(s.give, lock, s.giveMeta, s.prices));
  if (!isMine(s.give, s.offer.takerReceive)) {
    p.push(`The maker's coins go to ${s.offer.takerReceive}, which is not one of your connected wallets. Connect the wallet that `
      + `receives on ${s.give.label}, then open the link again. If it is not your address, this offer is not for you.`);
  }
  return p;
}

function riskAccepted() {
  if (!$('risk-box').hidden && !$('risk-ok').checked) throw new Error('Read the warning about the token and tick the box first. Nothing was sent.');
}

function showSwap() {
  const s = state.swap;
  const { offer } = s;
  const box = $('swap-box');
  const lines = [
    s.role === 'maker' ? 'You are the maker (you made this offer; your swap backup is loaded).'
      : s.role === 'taker' ? 'You are the taker (someone sent you this offer).'
        : 'You are looking at this swap (none of your connected wallets is the taker, and no swap backup is loaded).',
    `Maker gives ${amountText(BigInt(offer.give.amount), s.giveMeta)} on ${s.give.label}, to ${offer.takerReceive}.`,
    `Token: ${tokenText(s.give, offer.give.token)}`,
    `Taker gives ${amountText(BigInt(offer.want.amount), s.wantMeta)} on ${s.want.label}, to ${offer.makerReceive}.`,
    `Token: ${tokenText(s.want, offer.want.token)}`,
    `1. Maker's lock ${offer.makerLock}: ${STATE_WORDS[s.makerLock.state] ?? 'not found'}; deadline in ${timeLeft(s.makerLock.deadline - s.giveNow)}.${waitingText(s.makerLock)}${evmFeeText(s.give, s.makerLock, s.giveMeta)}${koinosFeeText(s.give, s.makerLock, s.giveMeta, s.giveFee)}`,
    s.takerLock
      ? `2. Taker's lock ${s.takerLock.id}: ${STATE_WORDS[s.takerLock.state] ?? 'not found'}; deadline in ${timeLeft(s.takerLock.deadline - s.wantNow)}.${waitingText(s.takerLock)}${evmFeeText(s.want, s.takerLock, s.wantMeta)}${koinosFeeText(s.want, s.takerLock, s.wantMeta, s.wantFee)}`
      : '2. Taker\'s lock: not made yet (or this is not the reply link).',
  ];
  box.replaceChildren(el('ul', {}, ...lines.map((t) => el('li', { text: t }))));
  if (s.role === 'viewer' && !s.takerLock && s.makerLock.state === 1) {
    box.append(el('p', { class: 'warn', text: `The maker's coins go to ${s.offer.takerReceive}, which is not one of your connected wallets. Connect the wallet `
      + `that receives on ${s.give.label}, then open the link again. If it is not your address, this offer is not for you. If you made this offer, load your swap backup.` }));
  }
  const unknown = unknownTokens(s);
  $('risk-box').hidden = !unknown.length;
  $('risk-ok').checked = false;
  if (unknown.length) {
    box.append(el('p', { class: 'warn', text: `${unknown.join(' and ')} ${unknown.length > 1 ? 'are' : 'is'} not a token this page knows. Anyone can make a token `
      + 'with any name, like USDC or KOIN, that is worth nothing, and a fake token runs its own code in your transaction. Check the token '
      + 'address with someone you trust before you go on.' }));
  }
  showActions();
}

function waitingText(lock) {
  return lock?.payout === 2 ? ' Its payment is WAITING: the token refused it (a frozen address or paused transfers). Retry it later.' : '';
}

function actionButton(label, what, run, secondary = false) {
  const b = el('button', { type: 'button', class: secondary ? 'secondary' : '', text: label });
  b.addEventListener('click', async () => {
    if (state.busy) return;
    const key = JSON.stringify([what, $('link').value, state.kWallet, state.evm]);
    if (state.armed?.what !== what || state.armed.key !== key) {
      state.armed = { what, key };
      const hurry = what === 'claim-want' && state.swap && secretMayBePublic(state.swap) ? ' Do it right away: your secret may be public.' : '';
      say('action-status', `Press "${label}" again to open your wallet.${hurry}`);
      return;
    }
    disarm();
    setBusy(true);
    try {
      const done = await run();
      showMyOffers();
      await openSwap($('link').value).catch(() => {});
      say('action-status', done, 'ok');
    } catch (e) {
      say('action-status', walletError(e), 'bad');
    } finally {
      setBusy(false);
    }
  });
  return b;
}

// What each button does. Which buttons show is decided by planActions (tools/cross-chain-swap/src/swap.js).
function runAction(id) {
  const s = state.swap;
  const { offer } = s;
  const step = stepper('action-status');
  const RUN = {
    take: async () => {
      riskAccepted();
      const fresh = await readLock(s.give, offer.give.contract, offer.makerLock);
      // AB-148: the maker's lock must read the same on a second node before real coins are locked for it
      const giveNow = await confirmOnSecondNode(s.give, offer.give.contract, offer.makerLock, fresh, await nowOn(s.give));
      const p = takerProblems(s, fresh, giveNow);
      if (p.length) throw new Error(`${p.join(' ')} Nothing was sent.`);
      // both lock contracts must have the published fee settings before new coins go in (opening the link checks less)
      await checkContract(s.give, offer.give.contract);
      await checkContract(s.want, offer.want.contract);
      // AB-110: lock only for a maker's lock in a final block (both nodes), so it can't be undone after you lock
      const notFinal = finalityProblem(fresh, await finalOnBoth(s.give));
      if (notFinal) throw new Error(`${notFinal} Nothing was sent.`);
      // AB-149: never a second lock for one offer (one secret would open both)
      const mine = await findMyLock(s.want, offer.want.contract, offer.hashlock);
      if (mine.lock || mine.used || await lockSentNote(offer.hashlock, s.want)) throw new Error('You already sent your lock for this offer. Don\'t lock again: open the link again in a minute to see it. Nothing was sent.');
      const pay = await payableProblems([
        { chain: s.give, contract: offer.give.contract, token: offer.give.token, to: offer.takerReceive, amount: BigInt(offer.give.amount) },
        { chain: s.want, contract: offer.want.contract, token: offer.want.token, to: offer.makerReceive, amount: 0n },
      ]);
      if (pay.length) throw new Error(`${pay.join(' ')} Don't lock this swap now. Nothing was sent.`);
      const deadline = takerDeadline(fresh.deadline, await nowOn(s.want));
      const sender = walletOn(s.want);
      let lock;
      try {
        lock = await lockOn(s.want, offer.want.contract, { sender, receiver: offer.makerReceive, token: offer.want.token, amount: BigInt(offer.want.amount), hashlock: offer.hashlock, deadline }, step, (hash) => noteLockSent(offer.hashlock, hash));
      } catch (e) {
        // refused by its block: no lock was made, so the note must not keep the taker from trying again
        if (e?.revertedInBlock) forgetLockSent(offer.hashlock);
        throw e;
      }
      const reply = linkFor(offer, lock.id);
      $('link').value = reply;
      share('Send this reply link back to the maker. Then come back here: once the maker claims, press Claim.', reply);
      offerBoardSend(reply);
      return `Done: your coins are locked (lock ${lock.id}). Send the reply link below to the maker.`;
    },
    'claim-want': async () => {
      // EVM wallets sign and send in one call: once the wallet was asked, only a clear "no" means nothing was sent.
      let sent = false;
      let asked = false;
      const before = secretMayBePublic(s); // an earlier claim was sent, or the maker's own lock was already claimed
      let lock = s.takerLock;
      const mark = () => { sent = true; state.claimsSent.add(offer.hashlock); s.claimTried = true; $('claim-sent').checked = true; }; // claimTried: the very next press is a retry
      const marking = (x) => { if (x === 'send' || x === 'wait') mark(); if (x === 'sign' && s.want.kind === 'evm') asked = true; step(x); };
      const paid = (waiting) => (waiting
        ? 'Claimed: the swap counts, and the taker can now claim theirs. But the token refused to pay you right now (frozen or paused): press "Retry" later.'
        : `Done: you got the coins at ${offer.makerReceive}. The taker can now claim theirs.`);
      try {
        riskAccepted();
        // the maker trusts the backup's terms: the lock must pay what the backup asks, with time to spare
        const fresh = await readLock(s.want, offer.want.contract, s.takerLock.id);
        lock = fresh;
        // an earlier claim whose result could not be read went through after all
        if (fresh.state === 2) return paid(fresh.payout === 2);
        const q = withFeeChecks(planActions({ ...s, takerLock: fresh, wantNow: await nowOn(s.want), takerProblems: [] }), { ...s, takerLock: fresh });
        if (!q.actions.some((a) => a.id === 'claim-want')) throw new Error(`${q.warnings.join(' ')} Nothing was sent.`.trim());
        // Once the claim has left the wallet, the secret may be public even if the claim fails: a retry is then
        // allowed until the deadline. Marked only from the 'send' / 'wait' step on (a "no" in the wallet is no claim).
        const retry = secretMayBePublic(s);
        const r = await claim(s.want, offer.want.contract, s.takerLock.id, s.secret, retry, marking, backupOffer(offer));
        return paid(r.payout === 'waiting');
      } catch (e) {
        if (!sent && asked && !/You said no in your wallet/.test(walletError(e)) && !/Nothing was sent/.test(String(e?.message))) mark();
        if (!sent && !before) throw e;
        // The secret may be public, from this press or an earlier one. This warning must show whatever failed, also when
        // the node is down. "No longer open" is said only when the chain itself says so: this device's clock may be wrong,
        // and a node that lags can answer "no such lock" (state 0).
        const now = await nowOn(s.want).catch(() => null);
        const why = `${walletError(e)} ${sent ? 'Your claim was sent' : s.claimTried ? 'You sent a claim for this swap before' : 'Your own lock was already claimed'}, so your secret may be public now`;
        const { deadline } = lock.state === 0 ? s.takerLock : lock;
        if (lock.state > 1 || (now !== null && now >= deadline)) throw new Error(`${why}, but the taker's lock is no longer open to claim. Open the link again to see where both locks stand.`);
        throw new Error(`${why}: press Claim again right away while the taker's lock is still open${now === null ? '' : ` (${timeLeft(deadline - now)} left)`}.`);
      }
    },
    'claim-give': async () => {
      const fresh = await readLock(s.want, offer.want.contract, s.takerLock.id);
      const secret = await secretFromTakerLock(offer, fresh);
      if (!secret) throw new Error('The secret is not public yet. Nothing was sent.');
      const r = await claim(s.give, offer.give.contract, offer.makerLock, secret, true, step, null);
      return r.payout === 'waiting'
        ? 'Claimed: the swap is complete, but the token refused to pay right now (frozen or paused). Press "Retry" later.'
        : `Done: the maker's coins went to ${offer.takerReceive}.`;
    },
    'refund-want': async () => { await refund(s.want, offer.want.contract, s.takerLock.id, step); return 'Done: the taker\'s coins went back to the taker.'; },
    'refund-give': async () => { await refund(s.give, offer.give.contract, offer.makerLock, step); return 'Done: the maker\'s coins went back to the maker.'; },
    'payout-want': async () => { await payOutSwap({ chain: s.want, contract: offer.want.contract, id: s.takerLock.id, url: s.want.rpc, wallet: window.ethereum, from: evmWallet(), onStep: step }); return 'Done: the waiting payment went through.'; },
    'payout-give': async () => { await payOutSwap({ chain: s.give, contract: offer.give.contract, id: offer.makerLock, url: s.give.rpc, wallet: window.ethereum, from: evmWallet(), onStep: step }); return 'Done: the waiting payment went through.'; },
  };
  return RUN[id];
}

function showActions() {
  const s = state.swap;
  // the maker can say a claim was already sent (another browser, or before a reload): the secret may be public
  $('claim-sent-box').hidden = !(s.role === 'maker' && s.takerLock?.state === 1);
  $('claim-sent').checked = state.claimsSent.has(s.offer.hashlock);
  if (!$('claim-sent-box').hidden && state.claimsSent.remembered(s.offer.hashlock)) $('swap-box').append(el('p', { class: 'warn', text: 'This browser sent a claim for this swap before, so your secret may be public already. If you did send it, tick the box that says a claim was sent, then press Claim right away.' }));
  const plan = withFeeChecks(planActions({ ...s, takerProblems: s.role === 'taker' && !s.takerLock ? takerProblems(s) : [] }), s);
  for (const w of plan.warnings) $('swap-box').append(el('p', { class: 'warn', text: w }));
  const out = plan.actions.map((a) => actionButton(a.label, a.id, runAction(a.id), a.secondary));
  $('actions').replaceChildren(...out);
  if (!out.length) say('action-status', plan.next);
}

$('open').addEventListener('click', async () => {
  if (state.busy) return;
  setBusy(true);
  say('swap-status', 'Reading both chains…');
  try {
    disarm();
    // opened from "Someone took your listing": the offer must give at least what the listing asked for, want at most
    // what it offered, and pay the listing's own receiving address (anyone can post a free reply with other terms)
    if (state.expectAsk && state.expectAsk.link === $('link').value) checkAgainstAsk(state.expectAsk.ask, $('link').value);
    await openSwap($('link').value);
    say('swap-status', '');
  } catch (e) {
    $('swap-box').replaceChildren();
    $('actions').replaceChildren();
    say('swap-status', e.message, 'bad');
  } finally {
    setBusy(false);
  }
});
$('link').addEventListener('input', () => { disarm(); state.expectAsk = null; });

// The taker's offer answering my listing (ask: what I give / want / where I receive) must match it.
function checkAgainstAsk(ask, link) {
  const offer = decodeOffer(new URL(link).searchParams.get('offer') ?? '');
  const sameSide = (o, a) => o.chain === a.chain && (CHAINS[o.chain].kind === 'koinos' ? o.token === a.token : sameAddress(o.token, a.token));
  const recv = CHAINS[offer.give.chain].kind === 'koinos' ? offer.takerReceive === ask.receive : sameAddress(offer.takerReceive, ask.receive);
  if (!sameSide(offer.give, ask.want) || !sameSide(offer.want, ask.give) || BigInt(offer.give.amount) < BigInt(ask.want.amount)
    || BigInt(offer.want.amount) > BigInt(ask.give.amount) || !recv) {
    throw new Error('This offer does NOT match your listing (other coins, amounts or receiving address). Do not lock anything for it.');
  }
}

// ---------- the maker's own offers ----------

function showMyOffers() {
  const items = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key?.startsWith(NOTE_PREFIX)) continue;
    const note = loadNote(key.slice(NOTE_PREFIX.length));
    let offer;
    try {
      offer = checkOffer(note?.offer);
    } catch {
      continue; // saved before its lock was read back: there is no lock number to open
    }
    const b = el('button', { type: 'button', class: 'secondary', text: 'Open' });
    b.addEventListener('click', () => {
      $('link').value = linkFor(offer);
      $('open').click();
    });
    items.push(el('li', {}, `${CHAINS[offer.give.chain].label} lock ${offer.makerLock} for ${CHAINS[offer.want.chain].label}, ends ${new Date(offer.makerDeadline).toLocaleString()} `, b));
  }
  $('my-offers').replaceChildren(...(items.length ? [el('p', { text: 'Your offers in this browser (to claim, load the swap backup too; refunds need no backup):' }), el('ul', {}, ...items)] : []));
}

// ---------- load a swap backup (maker) ----------

async function loadBackup(text) {
  const b = await decodeBackup(text);
  state.backups.set(b.offer.hashlock.toLowerCase(), b);
  $('backup-text').value = '';
  $('backup-file').value = '';
  say('backup-status', `Swap backup loaded for this visit (offer ${b.offer.hashlock.slice(0, 8)}…). It is kept in this page only, not in the browser.`, 'ok');
  if (state.swap && state.swap.offer.hashlock === b.offer.hashlock.toLowerCase()) await openSwap($('link').value).catch(() => {});
}

$('load-backup').addEventListener('click', async () => {
  if (state.busy) return;
  try {
    const file = $('backup-file').files?.[0];
    if (file && file.size > 10_000) throw new Error('That file is too big to be a swap backup.');
    await loadBackup(file ? await file.text() : $('backup-text').value);
  } catch (e) {
    say('backup-status', e.message, 'bad');
  }
});

$('claim-sent').addEventListener('change', () => {
  const s = state.swap;
  if (!s) return;
  if ($('claim-sent').checked) state.claimsSent.add(s.offer.hashlock);
  else state.claimsSent.delete(s.offer.hashlock);
  s.claimTried = state.claimsSent.has(s.offer.hashlock);
  disarm();
  showSwap();
});

for (const id of ['net-test', 'net-main']) $(id).addEventListener('change', () => setNetwork($('net-main').checked ? 'mainnet' : 'test'));

// ---------- offer board (A Few Pools) ----------
// A listing (from 1 vUSDT; a higher fee ranks higher) says what the lister gives and wants, and where the lister receives. A lock names its receiver,
// so nothing is locked when listing: whoever presses Take makes the swap backup and locks first (the "maker" above),
// then sends the offer link to the lister as a free board message. The lister opens it from "My board", locks their
// side, and sends the reply link back the same way. Every link is checked on both chains before anything is locked.

const LINK_NOTE = /^\?offer=[A-Za-z0-9_-]{1,4000}(&taker=\d{1,20})?$/;

// A listing's terms, checked (null if they are not a mainnet offer this page can take).
function parseAsk(note) {
  try {
    const a = JSON.parse(note);
    if (!a || a.v !== 1) return null;
    const side = (x) => {
      const c = CHAINS[x?.chain];
      if (!c || !isMainnet(c) || !DEPLOYMENTS[c.key]) return null;
      const token = checkTokenFor(c.key, x.token);
      if (!knownToken(c.key, token) || !/^\d{1,40}$/.test(String(x.amount)) || BigInt(x.amount) === 0n) return null;
      return { chain: c.key, token, amount: String(BigInt(x.amount)) };
    };
    const give = side(a.give);
    const want = side(a.want);
    if (!give || !want || give.chain === want.chain || (CHAINS[give.chain].kind === 'koinos') === (CHAINS[want.chain].kind === 'koinos')) return null;
    return { give, want, receive: checkAddressFor(want.chain, a.receive, 'receiving address') };
  } catch {
    return null;
  }
}

async function askText(ask) {
  const g = CHAINS[ask.give.chain];
  const w = CHAINS[ask.want.chain];
  const gm = await tokenMeta(chainView(g.key), ask.give.token);
  const wm = await tokenMeta(chainView(w.key), ask.want.token);
  return { gives: `${amountText(BigInt(ask.give.amount), gm)} on ${g.label}`, wants: `${amountText(BigInt(ask.want.amount), wm)} on ${w.label}`, gm, wm };
}

async function boardReady() {
  const address = boardAddress();
  if (!address) throw new Error('The offer board is not live yet.');
  if (!state.boardOk) {
    const k = CHAINS['koinos-mainnet'];
    const b = await readBoard({ nodeUrl: k.rpc, provider: kProvider(k.rpc), address });
    if (!b.ok) throw new Error(b.reason);
    state.boardOk = address;
  }
  return address;
}

const boardProvider = () => kProvider(CHAINS['koinos-mainnet'].rpc);
const BOARD_STEPS = { ...STEPS, check: 'Checking the offer board…', estimate: 'Kondor opens for a free test run: accept it to measure the Mana…', sign: 'Kondor opens: check and accept…' };

async function boardSend(action, args, id, statusId) {
  await termsAgreed('beforeSend');
  const address = await boardReady();
  const me = koinosWallet();
  if (args) args.lister = me;
  return sendBoardAction({ provider: boardProvider(), signer: window.kondor.getSigner(me), address, network: 'mainnet', action, args, id, onStep: (s) => say(statusId, BOARD_STEPS[s] ?? s) });
}

// The "List an offer" form: mainnet chains that have a listed contract, and their known tokens.
function fillListForm() {
  const list = chainsFor('mainnet');
  const live = Boolean(boardAddress()) && mainnetReady();
  $('list-box').hidden = !live;
  $('board-off').hidden = live;
  if (!live) return;
  for (const id of ['list-give-chain', 'list-want-chain']) $(id).replaceChildren(...list.map((c) => el('option', { value: c.key, text: c.label })));
  const k = list.find((c) => c.kind === 'koinos');
  const e = list.find((c) => c.kind === 'evm');
  if (k) $('list-give-chain').value = k.key;
  if (e) $('list-want-chain').value = e.key;
  fillListTokens();
}
function fillListTokens() {
  for (const side of ['give', 'want']) {
    const c = CHAINS[$(`list-${side}-chain`).value];
    $(`list-${side}-token`).replaceChildren(...Object.entries(c?.tokens ?? {}).map(([sym, addr]) => el('option', { value: addr, text: sym })));
    if (c?.kind === 'evm') $(`list-${side}-token`).prepend(el('option', { value: NATIVE, text: c.symbol }));
    $(`list-${side}-token`).selectedIndex = 0;
  }
}
for (const id of ['list-give-chain', 'list-want-chain']) $(id).addEventListener('change', () => { fillListTokens(); disarm(); });

$('list-post').addEventListener('click', async () => {
  if (state.busy) return;
  setBusy(true);
  try {
    const give = chainView($('list-give-chain').value);
    const want = chainView($('list-want-chain').value);
    if (give.key === want.key || (give.kind === 'koinos') === (want.kind === 'koinos')) throw new Error('One side must be Koinos and the other another chain.');
    const giveToken = checkTokenFor(give.key, $('list-give-token').value);
    const wantToken = checkTokenFor(want.key, $('list-want-token').value);
    const gm = await tokenMeta(give, giveToken);
    const wm = await tokenMeta(want, wantToken);
    const ask = {
      v: 1,
      give: { chain: give.key, token: giveToken, amount: String(parseUnits($('list-give-amount').value, gm.decimals, give.kind)) },
      want: { chain: want.key, token: wantToken, amount: String(parseUnits($('list-want-amount').value, wm.decimals, want.kind)) },
      receive: checkAddressFor(want.key, $('list-receive').value, 'your receiving address'),
    };
    if (!parseAsk(JSON.stringify(ask))) throw new Error('This offer can\'t be listed (check the chains, tokens and address).');
    const days = Number($('list-days').value);
    const fee = parseListingFee($('list-fee').value);
    const args = postArgs({ lister: koinosWallet(), kind: KIND.crossChain, note: JSON.stringify(ask), days, fee });
    const key = JSON.stringify(['list', args]);
    if (state.armed?.what !== 'list' || state.armed.key !== key) {
      const t = await askText(ask);
      state.armed = { what: 'list', key };
      say('list-status', `You list: you give ${t.gives}, you want ${t.wants}, paid to ${ask.receive}, for ${days} days. The listing fee is ${vusdt(fee)} vUSDT (to A Few Pools, not returned). Nothing is locked now. Press "List it" again to open Kondor.`);
      return;
    }
    disarm();
    const r = await boardSend('post', args, null, 'list-status');
    say('list-status', `Done: your offer is on the board (block ${r.blockNumber}). Check "My board" for people who take it: you then lock your side.`, 'ok');
    $('board-load').click();
  } catch (e) {
    say('list-status', describeError(e, 'sign'), 'bad');
  } finally {
    setBusy(false);
  }
});

// Take a listed offer: fill "Make an offer" with the listing's terms, the other way round.
async function takeListing(l, ask) {
  if (state.network !== 'mainnet') throw new Error('Pick "Real money (mainnet)" at the top first: listed offers use real money.');
  $('give-chain').value = ask.want.chain;
  $('want-chain').value = ask.give.chain;
  fillTokens();
  const t = await askText(ask);
  $('give-token').value = CHAINS[ask.want.chain].kind === 'evm' && sameAddress(ask.want.token, NATIVE) ? '' : ask.want.token;
  $('want-token').value = CHAINS[ask.give.chain].kind === 'evm' && sameAddress(ask.give.token, NATIVE) ? '' : ask.give.token;
  $('give-amount').value = formatAmount(BigInt(ask.want.amount), t.wm.decimals);
  $('want-amount').value = formatAmount(BigInt(ask.give.amount), t.gm.decimals);
  $('taker-receive').value = ask.receive;
  $('maker-receive').value = CHAINS[ask.give.chain].kind === 'evm' ? state.evm : state.kWallet;
  disarm();
  state.replyTo = l.id; // set AFTER the form changes (which clear it)
  $('make').scrollIntoView({ behavior: 'smooth', block: 'center' });
  say('make-status', `Filled in from listing ${l.id}: you give ${t.wants} and get ${t.gives}. Check your receiving address, then press "Lock and make the offer". After locking, send the offer to the lister on the board (free).`, 'ok');
}

const vusdt = (units) => (Number(units) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 8 });

async function listingCard(l, now, mine) {
  const ask = parseAsk(l.note);
  if (!ask) return null;
  const t = await askText(ask);
  const rate = rateLine(BigInt(ask.give.amount), t.gm.decimals, t.gm.symbol, BigInt(ask.want.amount), t.wm.decimals, t.wm.symbol);
  const card = el('div', { class: 'answer deal good' },
    el('p', { class: 'trade' }, el('span', { class: 'deal-no', text: `#${l.id} ` }), el('span', { class: 'give', text: `Gives ${t.gives}` }), ' → ', el('span', { class: 'get', text: `Wants ${t.wants}` })),
    el('p', { class: 'hint rate', text: rate ? `Rate: ${rate}` : '' }),
    el('p', { class: 'hint', text: `Listed by ${l.lister}. On the board for ${timeLeft(l.expires - now)} more. Listing fee ${vusdt(l.paid)} vUSDT.` }));
  const row = el('div', { class: 'row' });
  if (mine) {
    const b = el('button', { type: 'button', class: 'secondary', text: 'Take it off the board' });
    b.addEventListener('click', () => boardAct(b, 'cancel', l.id, 'The listing comes off the board (the listing fee is not returned).'));
    row.append(b);
  } else {
    const b = el('button', { type: 'button', text: 'Take' });
    b.addEventListener('click', async () => { try { await takeListing(l, ask); } catch (e) { say('board-status', e.message, 'bad'); } });
    row.append(b);
  }
  card.append(row);
  return card;
}

async function boardAct(b, action, id, words) {
  if (state.busy) return;
  const key = JSON.stringify([action, String(id)]);
  if (state.armed?.what !== 'board' || state.armed.key !== key) {
    state.armed = { what: 'board', key };
    say('board-status', `${words} Press again to open Kondor.`);
    return;
  }
  disarm();
  setBusy(true);
  try {
    const r = await boardSend(action, null, id, 'board-status');
    say('board-status', `Done (block ${r.blockNumber}).`, 'ok');
  } catch (e) {
    say('board-status', describeError(e, 'sign'), 'bad');
  } finally {
    setBusy(false);
  }
}

$('board-load').addEventListener('click', async () => {
  if (state.busy) return;
  setBusy(true);
  say('board-status', 'Reading the offer board…');
  try {
    const address = await boardReady();
    const now = await chainNow(boardProvider());
    const me = state.kWallet;
    const shown = [];
    // board order: the highest listing fee first, equal ones oldest first (Carl 2026-12-08); "Newest first" re-sorts
    const read = await openListings({ provider: boardProvider(), address, kind: KIND.crossChain, now, details: true });
    for (const l of rankListings(read.list).slice(0, 100)) {
      const c = await listingCard(l, now, l.lister === me).catch(() => null);
      if (c) shown.push({ l, card: c });
    }
    state.board = shown;
    $('board-tools').hidden = !shown.length;
    showBoard();
    say('board-status', read.complete ? '' : NOT_ALL_SHOWN);
  } catch (e) {
    say('board-status', e.message, 'bad');
  } finally {
    setBusy(false);
  }
});

// My board: my listings, and the messages that answer my listings or my messages (offer and reply links).
$('board-mine').addEventListener('click', async () => {
  if (state.busy) return;
  setBusy(true);
  say('board-status', 'Reading the offer board…');
  try {
    const address = await boardReady();
    const me = koinosWallet();
    const now = await chainNow(boardProvider());
    const mine = await myListings({ provider: boardProvider(), address, lister: me });
    // the messages that answer each of my open listings and messages (read per listing: at most 10)
    const { list: inbox, complete } = await readInbox({ provider: boardProvider(), address, mine, now, keep: (m) => LINK_NOTE.test(m.note) });
    const out = [];
    for (const l of mine.filter((x) => x.kind === KIND.crossChain)) {
      const c = await listingCard(l, now, true).catch(() => null);
      if (c) out.push(c);
    }
    for (const m of inbox) {
      const answersListing = mine.some((l) => String(l.id) === String(m.refId) && l.kind === KIND.crossChain);
      const b = el('button', { type: 'button', text: answersListing ? 'Open their offer' : 'Open their reply' });
      b.addEventListener('click', () => {
        const u = new URL(window.location.href);
        u.search = m.note;
        u.hash = '';
        $('link').value = u.toString();
        disarm();
        state.replyTo = answersListing ? m.id : null; // the lister answers an offer with the reply link
        const listing = answersListing ? mine.find((l) => String(l.id) === String(m.refId)) : null;
        const ask = listing ? parseAsk(listing.note) : null;
        state.expectAsk = ask ? { ask, link: $('link').value } : null;
        if (listing && !ask) { say('board-status', 'Your listing could not be read, so this offer can not be checked against it. Nothing was opened.', 'bad'); return; }
        $('open').click();
        $('link').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      out.push(el('div', { class: 'answer deal unsure' },
        el('p', {}, el('strong', { text: answersListing ? `Someone took your listing #${m.refId}` : `A reply to your message #${m.refId}` })),
        el('p', { class: 'hint', text: `From ${m.lister}. ${answersListing ? 'Open it, check the terms, then lock your side.' : 'Open it and claim (load your swap backup first if this page was closed).'}` }),
        el('div', { class: 'row' }, b)));
    }
    state.board = [];
    $('board-tools').hidden = true;
    $('board-list').replaceChildren(...(out.length ? out : [el('p', { text: complete ? 'Nothing for you on the board right now.' : 'Nothing found yet, but not every message was read.' })]));
    say('board-status', complete ? '' : NOT_ALL_SHOWN, complete ? undefined : 'bad'); // a flood of free messages can hide a real one (AB-076)
  } catch (e) {
    say('board-status', e.message, 'bad');
  } finally {
    setBusy(false);
  }
});

// After locking: send the link to the other side as a free board message (when this swap came from the board).
function offerBoardSend(link) {
  const box = $('board-send');
  box.replaceChildren();
  if (!state.replyTo || !boardAddress()) return;
  const replyTo = state.replyTo;
  const note = new URL(link).search;
  if (!LINK_NOTE.test(note)) return;
  const b = el('button', { type: 'button', text: 'Send it to them on the board (free)' });
  b.addEventListener('click', async () => {
    if (state.busy) return;
    setBusy(true);
    try {
      const args = postArgs({ lister: koinosWallet(), kind: KIND.message, refId: replyTo, note, days: 3 });
      const r = await boardSend('post', args, null, 'action-status');
      state.replyTo = null;
      box.replaceChildren(el('p', { class: 'result ok', text: `Sent on the board (block ${r.blockNumber}). They see it under "My board".` }));
    } catch (e) {
      say('action-status', describeError(e, 'sign'), 'bad');
    } finally {
      setBusy(false);
    }
  });
  box.append(b);
}

// ---------- start ----------

if (mainnetReady()) {
  $('net-main').disabled = false;
  $('mainnet-ok').disabled = false;
  $('mainnet-note').textContent = 'Mainnet swaps are on. Real money: start small.';
}
fillChains();
if (forgetOldSecrets()) say('backup-status', 'Swap secrets are no longer kept in this browser: old test-network ones were removed. Those swaps can be refunded after their deadlines.');
showMyOffers();
const params = new URLSearchParams(window.location.search);
// Links never set nodes: a node chosen by someone else could show a lock that does not exist.
fillListForm();
if (boardAddress() && mainnetReady()) $('board-load').click();
if (params.get('offer')) {
  $('link').value = window.location.href;
  say('swap-status', 'Press Open to read this offer from both chains.');
}

// the Koinos account the top wallet button shows (no wallet pop-up on load)
state.kWallet = savedKoinos();
showWallets();

// The rate from the typed amounts, both ways, under the list and make forms (no live prices; reviews show exact amounts).
function symOf(chainId, tokenText, listSelect) {
  if (listSelect) return $(listSelect).selectedOptions?.[0]?.textContent || '';
  const c = CHAINS[$(chainId).value];
  const t = String($(tokenText).value || '').trim();
  if (!t && c?.kind === 'evm') return c.symbol;
  const hit = Object.entries(c?.tokens ?? {}).find(([, addr]) => String(addr).toLowerCase() === t.toLowerCase());
  return hit ? hit[0] : '';
}
function showRates() {
  const lr = rateFromText($('list-give-amount').value, symOf('list-give-chain', null, 'list-give-token'), $('list-want-amount').value, symOf('list-want-chain', null, 'list-want-token'));
  $('list-rate').textContent = lr ? `Your rate: ${lr}` : '';
  const mr = rateFromText($('give-amount').value, symOf('give-chain', 'give-token'), $('want-amount').value, symOf('want-chain', 'want-token'));
  $('make-rate').textContent = mr ? `Your rate: ${mr}` : '';
}
for (const id of ['list-give-amount', 'list-want-amount', 'list-give-token', 'list-want-token', 'list-give-chain', 'list-want-chain', 'give-amount', 'want-amount', 'give-token', 'want-token', 'give-chain', 'want-chain']) {
  $(id).addEventListener('input', showRates);
  $(id).addEventListener('change', showRates);
}
// Listed offers: filter by coin (any word on the card: a coin, a chain, an amount) and order them (js/p2p-board.js).
function showBoard() {
  const items = (state.board ?? []).map((x) => ({ ...x, text: x.card.textContent }));
  const view = boardView(items, { filter: $('board-filter').value, sort: $('board-sort').value });
  const empty = items.length ? 'No listed offer matches the filter.' : 'No offers are listed right now. List yours below.';
  $('board-list').replaceChildren(...(view.length ? view.map((x) => x.card) : [el('p', { text: empty })]));
}
$('board-filter').addEventListener('input', showBoard);
$('board-sort').addEventListener('change', showBoard);
