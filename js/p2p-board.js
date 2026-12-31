// The offer board (contracts/offers) for the Escrow swap and Cross-chain swap pages: read open listings, post one
// (the lister pays the listing fee inside the board's own post call, after an allowance of exactly the fee), cancel one.
// The fee is stackable (Carl, 2026-12-08): at least 1 vUSDT, more ranks a listing higher (rankListings). Transactions go through the
// same checked send as the swaps (Koinos Tools signAndSend: what the wallet signs must be exactly what was built).
// Everything read from the chain is data: pages show it with textContent only.

import { Contract, utils } from '../kt/koilib-global.js';
import { pricesFrom } from './p2p-fee.js';
import { readContractState } from '../kt/tools/wallet-scanner/src/scanner.js';
import { TOKEN_APPROVE_ABI, checkNetwork, isRetiredEscrow, signAndSend } from '../kt/tools/escrow/src/escrow.js';

// The exact board build this site accepts (contracts/offers/build/release/offers.wasm; a test checks the match).
export const OFFERS_WASM_SHA256 = '83959847db9e119451b97a11e729ce05cccd80f65ed7a075f94a17217fae1e9a';
export const KIND = Object.freeze({ escrow: 1, crossChain: 2, message: 3 });
export const MAX_DAYS = 30;
export const MAX_OPEN = 10;
export const MAX_NOTE_BYTES = 1000;
export const LISTING_FEE_TOKEN = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'; // vUSDT (8 decimals)
export const LISTING_FEE_AMOUNT = 100000000n; // 1 vUSDT, the least a listing pays
export const MAX_FEE_TIMES = 1000n; // the board refuses more than 1000 times the minimum (a typo guard)
const ADDRESS = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;

export function boardAddress(config = globalThis.POOLS_CONFIG) {
  const a = String(config?.offers ?? '');
  return ADDRESS.test(a) ? a : '';
}

const board = (address, provider) => new Contract({ id: address, abi: globalThis.OFFERS_ABI, provider });

export function normalizeListing(l = {}) {
  return {
    id: BigInt(l.id ?? 0),
    lister: String(l.lister ?? ''),
    kind: Number(l.kind ?? 0),
    refContract: String(l.ref_contract ?? ''),
    refId: BigInt(l.ref_id ?? 0),
    note: String(l.note ?? ''),
    created: Number(l.created ?? 0),
    expires: Number(l.expires ?? 0),
    cancelled: Boolean(l.cancelled),
    paid: BigInt(l.paid ?? 0),
  };
}

export const isOpen = (l, now) => l.id > 0n && !l.cancelled && now < l.expires;

/** Board order: the highest listing fee paid first; equal ones oldest first (a new 1 vUSDT listing goes to the bottom of
 *  the 1 vUSDT group). Returns a new array. */
export function rankListings(list) {
  return [...list].sort((a, b) => (a.paid === b.paid ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.paid > b.paid ? -1 : 1));
}

/** What the board shows: items { l (a listing), text (the words on its card), ... } filtered by every typed word
 *  (a coin, a chain, an amount) and ordered: 'paid' = rankListings order, 'new' = newest first. */
export function boardView(items, { filter = '', sort = 'paid' } = {}) {
  const words = String(filter).toLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(items.map((x) => [x.l, x]));
  const list = sort === 'new' ? [...items].sort((a, b) => (a.l.id < b.l.id ? 1 : a.l.id > b.l.id ? -1 : 0)) : rankListings(items.map((x) => x.l)).map((l) => byId.get(l));
  return list.filter((x) => words.every((w) => String(x.text).toLowerCase().includes(w)));
}

/** The listing fee a person typed (whole or decimal vUSDT, e.g. "2" or "1.5") in smallest units; throws plain words. */
export function parseListingFee(text, min = LISTING_FEE_AMOUNT) {
  const t = String(text ?? '').trim();
  if (t === '') return min;
  if (!/^\d{1,7}(\.\d{1,8})?$/.test(t)) throw new Error('Type the listing fee as a number, like 1 or 2.5. Nothing was sent.');
  const [w, f = ''] = t.split('.');
  const v = BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
  if (v < min) throw new Error(`The listing fee is at least ${Number(min) / 1e8} vUSDT. Nothing was sent.`);
  if (v > min * MAX_FEE_TIMES) throw new Error(`The listing fee is at most ${Number(min * MAX_FEE_TIMES) / 1e8} vUSDT. Nothing was sent.`);
  return v;
}

/** Checks the board is our exact build, uploaded the safe way. { ok, reason?, settings? } */
export async function readBoard({ nodeUrl, provider, address, feeTo = globalThis.POOLS_CONFIG?.feeTo }) {
  if (!ADDRESS.test(String(address))) return { ok: false, reason: 'The offer board is not set up yet.' };
  const s = await readContractState(nodeUrl, address);
  if (!s.exists) return { ok: false, reason: 'No offer board at this address on this network.' };
  if (s.codeSha256 !== OFFERS_WASM_SHA256) return { ok: false, reason: 'This is not the A Few Pools offer board build.' };
  if (!s.flags?.upload || !s.flags?.call || !s.flags?.transaction) return { ok: false, reason: 'The offer board was not set up the safe way.' };
  const { result } = await board(address, provider).functions.get_settings({});
  if (!result?.fee_token) return { ok: false, reason: 'The offer board is not initialized yet.' };
  // the listing fee must go to the A Few Pools fee wallet, in vUSDT (set once at upload, contracts/offers/deploy.js)
  if (String(result.fee_to) !== String(feeTo) || String(result.fee_token) !== LISTING_FEE_TOKEN) return { ok: false, reason: 'This offer board does not pay A Few Pools. It is not ours.' };
  return { ok: true, settings: { feeToken: String(result.fee_token), feeTo: String(result.fee_to), feeAmount: BigInt(result.fee_amount ?? 0) } };
}

// read(method, args) -> { result }: the board's read call (tests pass a stand-in)
const reader = (address, provider) => (method, args) => board(address, provider).functions[method](args);

export const PAGE = 20;
export const NOT_ALL_SHOWN = 'Some offers may not be shown: the board changed while it was read, or it is very long. Read it again to refresh.'; // the board answers at most 20 entries a call (notes are up to 1000 bytes each)

// Reads a whole open list. The board keeps only open entries there (plus expired ones not swept out yet), so cancelled
// or expired spam can't push open ones out of view (audit RUN 2 lead, as the EVM board's AB-103/AB-104).
// AB-217: the pages are read from the END of the list to its start. A cancel moves the last entry DOWN into the gap
// (Offers.ts _drop) and nothing ever moves up, so an entry that was there when the read began is either already read or
// still ahead of the read: a cancel (even with a new post in the same transaction, which leaves the total as it was)
// can't hide it. The first page is read first (it says how long the list is) and again at the end.
// `complete` is about the entries that were there when the read began (a later post shows on the next read). It is true
// only when every page down to the start was read in full and the total did not change meanwhile (pages show a
// "refresh" line otherwise). At most `pages` pages: newest = the last ones of the list (replies: free
// messages can flood a list and new ones are added at the end, AB-076), otherwise the first ones.
// partial: a failed read after the first page keeps what was read, marked incomplete (AB-129).
// Returns { list, complete, stale } (stale: closed ids seen; the board's own sweeps take them out as new posts come,
// and anyone may pass them to its prune).
async function readOpenList(read, method, args, now, pages, { newest = false, partial = false } = {}) {
  const list = [];
  const stale = [];
  const seen = new Set();
  let total = null; // as the first page said
  let complete = true;
  const readPage = async (p) => {
    const { result } = await read(method, { ...args, skip: String(p * PAGE), limit: PAGE });
    const said = Number(result?.total ?? 0);
    const page = (result?.listings ?? []).map(normalizeListing);
    if (total === null) total = said;
    else if (said !== total) complete = false;
    if (page.length < Math.min(PAGE, Math.max(0, said - p * PAGE))) complete = false; // a short answer
    for (const l of page) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      if (isOpen(l, now)) list.push(l);
      else stale.push(l.id);
    }
  };
  await readPage(0);
  const count = Math.ceil(total / PAGE);
  if (count > pages) complete = false;
  const top = newest ? count : Math.min(count, pages);
  const bottom = newest ? Math.max(0, count - pages) : 0;
  if (top > 1) {
    try {
      for (let p = top - 1; p >= bottom; p--) await readPage(p);
    } catch (e) {
      if (!partial) throw e;
      complete = false;
    }
  }
  return { list, complete, stale };
}

/** Open paid listings of one kind (escrow or cross-chain; 0 = both), up to `pages` pages of 20. Messages are not here
 *  (replies). Show them with rankListings. Returns the listings; with details: true, { list, complete, stale }. */
export async function openListings({ provider, address, kind, now, pages = 100, details = false, read = reader(address, provider) }) {
  const r = await readOpenList(read, 'get_listings', {}, now, pages);
  r.list = r.list.filter((l) => l.kind !== KIND.message && (!kind || l.kind === kind));
  return details ? r : r.list;
}

/** The open messages that answer listing (or message) `id`, newest first (up to `pages` pages of 20). Messages are
 *  free, so many wallets can flood one listing (3 each): past `pages` pages the first page and the END of the list (the
 *  newest) are read (AB-076). With details: true the page learns whether it saw them all; partial: true keeps what was
 *  read when a later page fails (marked incomplete). */
export async function replies({ provider, address, id, now, pages = 10, details = false, partial = false, read = reader(address, provider) }) {
  const want = BigInt(id);
  const r = await readOpenList(read, 'get_replies', { id: String(want) }, now, pages, { newest: true, partial });
  r.list = r.list.filter((l) => l.kind === KIND.message && l.refId === want).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return details ? r : r.list;
}

/** My inbox: the open messages that answer any of my open listings or messages (`mine`, at most 10), keeping only
 *  those `keep` accepts. Returns { list, complete }: complete is false when free messages flooded a listing past what
 *  was read (AB-076), and the page must then say that not everything is shown. */
export const ALL_REPLY_PAGES = 150; // 3,000 messages on one listing (more: the page says not all are shown)
export async function inbox({ provider, address, mine, now, keep = () => true, read = reader(address, provider) }) {
  const list = [];
  let complete = true;
  for (const l of mine) {
    // AB-129 / AB-217: one read of the whole list, newest first (readOpenList), so there is no quick result a longer
    // read could lose. Reads cost nothing; at most ALL_REPLY_PAGES pages of 20 (and the first page once more). A read
    // that fails part way keeps the newest replies it has, marked incomplete: a flood can't turn the inbox into nothing.
    const r = await replies({ id: l.id, now, read, details: true, partial: true, pages: ALL_REPLY_PAGES });
    if (!r.complete) complete = false;
    for (const m of r.list) if (keep(m)) list.push(m);
  }
  return { list, complete };
}

/** Reads the deals behind listings one by one (`read(id)`) so that one unreadable deal can't take the others down:
 *  get(listing) gives the deal, or null. A deal the escrow says it does not have (its own words) is just left out: there
 *  is nothing to show. Any other failed read is counted in `unread`, and the page says so (SOME_UNREAD). check() throws
 *  the last error when nothing at all could be read (the node is likely down: an empty list would mislead). */
export function dealReader(read) {
  const r = { unread: 0, read: 0, last: null };
  r.get = async (listing) => {
    try { const d = await read(listing.refId); r.read++; return d; } catch (e) {
      if (/no deal with that number/i.test(String(e?.message ?? e))) r.read++;
      else { r.unread++; r.last = e; }
      return null;
    }
  };
  r.check = () => { if (r.unread && !r.read) throw r.last; };
  return r;
}
export const SOME_UNREAD = 'Some listings could not be read and are not shown.';

export async function myListings({ provider, address, lister }) {
  const { result } = await board(address, provider).functions.get_open_by_lister({ lister });
  return (result?.listings ?? []).map(normalizeListing);
}

/** The post arguments, checked. kind 1: { refContract, refId }; kind 2: { note }; fee (kinds 1 and 2, smallest units,
 *  default the minimum). Throws plain words. */
export function postArgs({ lister, kind, refContract = '', refId = 0n, note = '', days, fee = LISTING_FEE_AMOUNT }) {
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > MAX_DAYS) throw new Error('List it for 1 to 30 days. Nothing was sent.');
  const bytes = new TextEncoder().encode(String(note)).length;
  if (bytes > MAX_NOTE_BYTES) throw new Error('The note is too long (at most 1000 bytes). Nothing was sent.');
  let f;
  try { f = BigInt(fee); } catch { f = -1n; }
  if (kind !== KIND.message && (f < LISTING_FEE_AMOUNT || f > LISTING_FEE_AMOUNT * MAX_FEE_TIMES)) throw new Error('The listing fee is 1 to 1000 vUSDT. Nothing was sent.');
  if (kind === KIND.escrow) {
    if (!ADDRESS.test(refContract) || BigInt(refId) <= 0n) throw new Error('That is not an escrow deal. Nothing was sent.');
    // the retired escrow (version 1, AB-113): its makers should cancel back, never advertise
    if (isRetiredEscrow(refContract)) throw new Error('Deals in the old escrow can not be listed: cancel it to get your tokens back. Nothing was sent.');
    return { lister, kind, ref_contract: refContract, ref_id: String(BigInt(refId)), note: String(note), days: d, fee: String(f) };
  }
  if (kind === KIND.crossChain) {
    if (!bytes) throw new Error('A cross-chain listing needs its offer. Nothing was sent.');
    return { lister, kind, ref_contract: '', ref_id: '0', note: String(note), days: d, fee: String(f) };
  }
  if (kind === KIND.message) {
    if (!bytes || BigInt(refId) <= 0n) throw new Error('A message needs its text and the listing it answers. Nothing was sent.');
    return { lister, kind, ref_contract: '', ref_id: String(BigInt(refId)), note: String(note), days: d, fee: '0' };
  }
  throw new Error('Unknown listing kind. Nothing was sent.');
}

/** What a post makes the lister pay, exactly as the board's post works it out: a message pays 0 (and must send fee 0);
 *  a listing pays its fee (0 = the board's minimum), from the board's own minimum up to 1000 times it. The approve before
 *  the post is for exactly this amount. Throws plain words. */
export function feeToPay(args, feeAmount) {
  let fee;
  try { fee = BigInt(args?.fee ?? 0); } catch { throw new Error('The listing fee is not a number. Nothing was sent.'); }
  if (Number(args?.kind) === KIND.message) {
    if (fee !== 0n) throw new Error('A message is free. Nothing was sent.');
    return 0n;
  }
  const min = BigInt(feeAmount);
  if (min <= 0n) throw new Error('The offer board is not set up yet. Nothing was sent.');
  const pay = fee === 0n ? min : fee;
  if (pay < min || pay > min * MAX_FEE_TIMES) throw new Error('The listing fee is outside what the board takes. Nothing was sent.');
  return pay;
}

/** Sends a board action ('post' { args } | 'cancel' { id }) from the person's wallet (it signs and pays its Mana). */
export async function sendBoardAction({ provider, signer, address, network, action, args, id, waitMs = 90_000, onStep = () => {} }) {
  onStep('check');
  const chainId = await checkNetwork(provider, network);
  const me = signer.getAddress();
  const ops = [];
  if (action === 'post') {
    if (args.lister !== me) throw new Error('The listing must come from the connected wallet. Nothing was sent.');
    // a paid listing: the board pulls the fee from the lister, so a token with KCS-4 allowances (vUSDT has them) first
    // gets an allowance of exactly the fee for the board, in the same transaction (the board uses it up at once)
    if (Number(args.kind) !== KIND.message) {
      const { result } = await board(address, provider).functions.get_settings({});
      const feeToken = String(result?.fee_token ?? ''), feeAmount = BigInt(result?.fee_amount ?? 0);
      if (!feeToken || feeAmount <= 0n) throw new Error('The offer board is not set up yet. Nothing was sent.');
      const pay = feeToPay(args, feeAmount);
      if (await hasAllowances(provider, feeToken)) ops.push(await approveOperation(feeToken, me, address, pay));
    } else feeToPay(args, 0n);
    ops.push((await board(address, provider).functions.post(args, { onlyOperation: true })).operation);
  } else if (action === 'cancel') {
    ops.push((await board(address, provider).functions.cancel({ id: String(BigInt(id)) }, { onlyOperation: true })).operation);
  } else throw new Error('Unknown action.');
  return signAndSend({ provider, signer, chainId, network, payer: me, operations: JSON.parse(JSON.stringify(ops)), waitMs, onStep });
}

/** Does this token have KCS-4 allowances? (reads allowance(token, token); a token without it fails the read) */
export async function hasAllowances(provider, token) {
  const t = utils.decodeBase58(token);
  try {
    await provider.readContract({ contract_id: token, entry_point: 0x32f09fa1, args: utils.encodeBase64url(new Uint8Array([0x0a, 25, ...t, 0x12, 25, ...t])) });
    return true;
  } catch {
    return false;
  }
}

/** KCS-4 approve(owner, spender, value) as one operation (the same entry point the Escrow swap uses). */
export async function approveOperation(token, owner, spender, value) {
  const { operation } = await new Contract({ id: token, abi: TOKEN_APPROVE_ABI }).functions.approve({ owner, spender, value: String(value) }, { onlyOperation: true });
  return JSON.parse(JSON.stringify(operation));
}

/** The fee as one standard token transfer operation (from the signer to the fee wallet), for the take or claim tx. */
export async function feeOperation(fees) {
  const list = (Array.isArray(fees) ? fees : [fees]).filter(Boolean);
  const ops = [];
  for (const fee of list) {
    const token = new Contract({ id: fee.token, abi: utils.tokenAbi });
    const { operation } = await token.functions.transfer({ from: fee.from, to: fee.to, value: String(fee.amount) }, { onlyOperation: true });
    ops.push(JSON.parse(JSON.stringify(operation)));
  }
  return ops;
}

/**
 * Dollar prices for the fee cap (js/p2p-fee.js pricesFrom), read from the chain with window.KoinPrice
 * (js/koinprice.js). Kept for a minute. {} when they can't be read (then a part with no known value is not charged).
 */
let PRICES = null;
export async function readFeePrices(provider) {
  if (PRICES && Date.now() - PRICES.at < 60_000) return PRICES.value;
  const KP = globalThis.KoinPrice;
  let value = {};
  try {
    if (KP) {
      const call = (m, q) => provider.call(m, q);
      const [kp, rates] = await Promise.all([KP.read(call, utils.encodeBase58), KP.koinRates ? KP.koinRates(call, utils.encodeBase58).catch(() => ({})) : {}]);
      value = pricesFrom(kp, rates);
    }
  } catch (e) { value = {}; }
  PRICES = { at: Date.now(), value };
  return value;
}
