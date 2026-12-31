// Shared test helpers for the escrow specs. Tokens are mocked: every token call the escrow makes (balance_of, transfer)
// takes the next answer from a queue, in order. The helpers below queue the exact answers each action needs, from a
// small ledger the tests keep (so the escrow's own balance checks see real-looking numbers).
// The contract key and signatures are throwaway test material, the same as the pool's and offer board's tests.
import { Base58, MockVM, System, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";
import { Escrow } from "../Escrow";
import { escrow } from "../proto/escrow";

export const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
export const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
export const OWNER2 = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
export const GUARD = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
export const MAKER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
export const TAKER = Base58.decode("1Fck65EpAr8za7FAHipC3wKdZswabGHHNM");
export const OTHER = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL");
export const FEE_TO = Base58.decode("17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ");
export const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
export const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
export const VUSDC = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
export const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");

export const E8: u64 = 100000000;
export const HOUR: u64 = 3600 * 1000;
export const DAY: u64 = 24 * HOUR;
export const T0: u64 = 1000 * HOUR;

export const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
export const TXID2: u8[] = [18,32,1,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
export const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
export const SIG_OTHER: u8[] = [32,216,198,198,43,63,96,220,86,95,140,180,249,137,144,99,130,78,35,26,177,157,228,123,4,139,119,223,239,177,57,135,57,73,97,83,202,68,0,189,129,34,214,204,185,212,115,115,7,38,138,25,54,93,40,16,31,38,165,249,66,104,230,248,73];

export const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
export const b58 = (a: Uint8Array | null): string => (a && a.length > 0 ? Base58.encode(a) : "");

export function at(ms: u64): void { MockVM.setHeadInfo(new chain.head_info(null, ms, 1)); }

/** The transaction: its id, an optional payer and an optional signature (the contract key's or another). */
let curPayer: Uint8Array | null = null;
let curSig: u8[] | null = null;
export function tx(payer: Uint8Array | null = null, sig: u8[] | null = null, id: u8[] = TXID): void {
  curPayer = payer; curSig = sig;
  const t = new protocol.transaction(bytes(id));
  if (payer) { const h = new protocol.transaction_header(); h.payer = payer; t.header = h; }
  if (sig) t.signatures.push(bytes(sig));
  MockVM.setTransaction(t);
}

/** AB-169: initialize rides in the upload transaction: a transaction that also uploads `uploads` (default: this escrow). */
export function uploadTx(payer: Uint8Array | null, sig: u8[] | null, uploads: Uint8Array = CONTRACT_ID, call: bool = true, app: bool = true, upl: bool = true): void {
  const t = new protocol.transaction(bytes(TXID));
  if (payer) { const h = new protocol.transaction_header(); h.payer = payer; t.header = h; }
  if (sig) t.signatures.push(bytes(sig));
  const op = new protocol.operation();
  const up = new protocol.upload_contract_operation();
  up.contract_id = uploads;
  up.bytecode = bytes([0, 97, 115, 109, 1, 0, 0, 0]);
  up.authorizes_call_contract = call; up.authorizes_transaction_application = app; up.authorizes_upload_contract = upl;
  op.upload_contract = up;
  t.operations.push(op);
  MockVM.setTransaction(t);
}

/** The new code an upgrade test announces and uploads (its sha256 is CODE_SHA). */
export const NEW_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 1, 2, 3];
export function codeSha(code: u8[]): Uint8Array {
  const h = System.hash(0x12, bytes(code))!; // a multihash (0x12 0x20 + digest) on some VMs: keep the 32-byte digest
  return h.length == 34 && h[0] == 0x12 && h[1] == 0x20 ? h.slice(2) : h;
}
export function upgradeArgs(code: u8[] = NEW_CODE): escrow.announce_upgrade_args {
  return new escrow.announce_upgrade_args(codeSha(code), true, true, true);
}
/** The operation being applied: an upload of `code` for this escrow with these flags (what authorize reads). */
export function uploadOp(code: u8[] = NEW_CODE, call: bool = true, app: bool = true, upl: bool = true, id: Uint8Array = CONTRACT_ID): void {
  const op = new protocol.operation();
  const up = new protocol.upload_contract_operation();
  up.contract_id = id; up.bytecode = bytes(code);
  up.authorizes_call_contract = call; up.authorizes_transaction_application = app; up.authorizes_upload_contract = upl;
  op.upload_contract = up;
  MockVM.setOperation(op);
  // authorize reads the whole transaction (get_operation has no compute bandwidth entry on chain v1.0.2): the last
  // tx() payer and signature, carrying this upload
  const t = new protocol.transaction(bytes(TXID));
  if (curPayer) { const h = new protocol.transaction_header(); h.payer = curPayer!; t.header = h; }
  if (curSig) t.signatures.push(bytes(curSig!));
  t.operations.push(op);
  MockVM.setTransaction(t);
}

/** A transaction (last tx() payer and signature) with TWO uploads of this escrow: the announced code, then `other`. */
export function twoUploads(other: u8[]): void {
  uploadOp(NEW_CODE);
  const t = new protocol.transaction(bytes(TXID));
  if (curPayer) { const h = new protocol.transaction_header(); h.payer = curPayer!; t.header = h; }
  if (curSig) t.signatures.push(bytes(curSig!));
  for (let i = 0; i < 2; i++) {
    const op = new protocol.operation();
    const up = new protocol.upload_contract_operation();
    up.contract_id = CONTRACT_ID; up.bytecode = bytes(i == 0 ? NEW_CODE : other);
    up.authorizes_call_contract = true; up.authorizes_transaction_application = true; up.authorizes_upload_contract = true;
    op.upload_contract = up;
    t.operations.push(op);
  }
  MockVM.setTransaction(t);
}

/** Who signed: these accounts pass checkAuthority, everyone else fails it. */
export function signers(accounts: Uint8Array[]): void {
  const a: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
  // a harmless entry so the list is never empty (mock-vm needs it set)
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, Base58.decode("1BvsYEMFwWuRy6YrKSGP1HPGngQY3ig134"), false));
  MockVM.setAuthorities(a);
}
export function signer(account: Uint8Array): void { signers([account]); }
export function nobody(): void { signers([]); }

export function direct(): void { MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode)); }
export function viaContract(c: Uint8Array): void { MockVM.setCaller(new chain.caller_data(c, chain.privilege.user_mode)); }

export function reset(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  direct();
  at(T0);
  tx();
  nobody();
  answers.length = 0;
}

// ---------- token answers ----------
export const answers: system_calls.exit_arguments[] = [];
export function okAnswer(): void { answers.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)))); }
export function refuseAnswer(msg: string = "refused"): void { answers.push(new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data(msg)))); }
export function balAnswer(v: u64): void {
  const u = new escrow.uint64(v);
  answers.push(new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(u, escrow.uint64.encode))));
}
export function flush(): void {
  MockVM.setCallContractResults(answers);
  answers.length = 0;
  MockVM.clearCallContractArguments();
}

/** The token calls the escrow made, as "transfer <token> <from> <to> <value>" lines (balance reads left out). */
export function transfersMade(): string[] {
  System.setSystemBufferSize(65536); // the recorded call list outgrows the default 1 KB read buffer
  const calls = MockVM.getCallContractArguments();
  const out: string[] = [];
  for (let i = 0; i < calls.length; i++) {
    if (calls[i].entry_point != 0x27f576ca) continue;
    const t = Protobuf.decode<escrow.transfer_args>(calls[i].args, escrow.transfer_args.decode);
    out.push(b58(calls[i].contract_id) + " " + b58(t.from) + ">" + b58(t.to) + " " + t.value.toString());
  }
  return out;
}
export function xfer(token: Uint8Array, from: Uint8Array, to: Uint8Array, v: u64): string {
  return b58(token) + " " + b58(from) + ">" + b58(to) + " " + v.toString();
}

// ---------- a tiny ledger (what the mocked tokens would report) ----------
class Entry { key: string = ""; v: u64 = 0; }
const ledger: Entry[] = [];
export function clearLedger(): void { ledger.length = 0; }
function find(token: Uint8Array, owner: Uint8Array): Entry {
  const k = b58(token) + "/" + b58(owner);
  for (let i = 0; i < ledger.length; i++) if (ledger[i].key == k) return ledger[i];
  const e = new Entry(); e.key = k; ledger.push(e); return e;
}
export function bal(token: Uint8Array, owner: Uint8Array): u64 { return find(token, owner).v; }
export function setBal(token: Uint8Array, owner: Uint8Array, v: u64): void { find(token, owner).v = v; }
export function move(token: Uint8Array, from: Uint8Array, to: Uint8Array, v: u64): void {
  const f = find(token, from); f.v -= v;
  const t = find(token, to); t.v += v;
}

// ---------- setup ----------
export function settings(feeTo: Uint8Array | null, bps: u32, capTokens: Uint8Array[] = [], caps: u64[] = []): escrow.fee_settings {
  const s = new escrow.fee_settings();
  s.fee_to = feeTo ? feeTo : new Uint8Array(0);
  s.fee_bps = bps;
  for (let i = 0; i < capTokens.length; i++) s.caps.push(new escrow.fee_cap(capTokens[i], caps[i]));
  return s;
}
export function stdSettings(): escrow.fee_settings { return settings(FEE_TO, 15, [VUSDT, VUSDC], [30 * E8, 30 * E8]); }

/** A fresh escrow, initialized with OWNER and the standard settings (0.15%, 30 caps on vUSDT and vUSDC). */
export function fresh(s: escrow.fee_settings = stdSettings()): Escrow {
  reset();
  clearLedger();
  const e = new Escrow();
  uploadTx(OWNER, SIG_CONTRACT);
  e.initialize(new escrow.initialize_args(OWNER, s));
  MockVM.commitTransaction();
  tx();
  MockVM.clearEvents();
  return e;
}

export function createArgs(give: Uint8Array, giveAmt: u64, get: Uint8Array, getAmt: u64, taker: Uint8Array | null = null, days: u64 = 7): escrow.create_args {
  const a = new escrow.create_args();
  a.maker = MAKER;
  a.taker = taker ? taker : new Uint8Array(0);
  a.give_token = give;
  a.give_amount = giveAmt;
  a.get_token = get;
  a.get_amount = getAmt;
  a.deadline = System.getHeadInfo().head_block_time + days * DAY;
  a.note = "";
  return a;
}

/** Queue the token answers of a create (pull give from the maker), apply it to the ledger. */
export function queueCreate(give: Uint8Array, maker: Uint8Array, amt: u64): void {
  const before = bal(give, CONTRACT_ID);
  balAnswer(before); okAnswer(); balAnswer(before + amt);
  move(give, maker, CONTRACT_ID, amt);
  // AB-168: a part (at most 10,000 units, AB-323) back to the maker (exact out and in), then pulled in again
  const n: u64 = amt < 10000 ? amt : 10000;
  const held = bal(give, CONTRACT_ID), mk = bal(give, maker);
  balAnswer(held); balAnswer(mk); okAnswer(); balAnswer(held - n); balAnswer(mk + n);
  balAnswer(held - n); okAnswer(); balAnswer(held);
}

export function makeDeal(e: Escrow, a: escrow.create_args): escrow.deal {
  signer(a.maker!);
  queueCreate(a.give_token!, a.maker!, a.give_amount);
  flush();
  const d = e.create(a);
  MockVM.commitTransaction();
  return d;
}

/** Queue the token answers of a take, apply it to the ledger. */
export function queueTake(d: escrow.deal, taker: Uint8Array, feeGive: u64, feeGet: u64, feeTo: Uint8Array): void {
  const get = d.get_token!, give = d.give_token!;
  const held = bal(get, CONTRACT_ID);
  balAnswer(held);
  balAnswer(bal(get, d.maker!));
  okAnswer();
  move(get, taker, d.maker!, d.get_amount);
  balAnswer(bal(get, d.maker!));
  if (feeGet > 0) { okAnswer(); move(get, taker, feeTo, feeGet); }
  balAnswer(bal(get, CONTRACT_ID));
  const net = d.give_amount - feeGive;
  balAnswer(bal(give, CONTRACT_ID));
  balAnswer(bal(give, taker));
  okAnswer();
  move(give, CONTRACT_ID, taker, net);
  balAnswer(bal(give, CONTRACT_ID));
  balAnswer(bal(give, taker));
  if (feeGive > 0) {
    balAnswer(bal(give, CONTRACT_ID));
    okAnswer();
    move(give, CONTRACT_ID, feeTo, feeGive);
    balAnswer(bal(give, CONTRACT_ID));
  }
}

export function takeArgs(d: escrow.deal, taker: Uint8Array, feeGive: u64, feeGet: u64): escrow.take_args {
  return new escrow.take_args(d.id, taker, d.give_token, d.give_amount, d.get_token, d.get_amount, d.maker, feeGive, feeGet);
}

/** Queue the token answers of a cancel (give back to `to`), apply it to the ledger. */
export function queueCancel(d: escrow.deal, to: Uint8Array): void {
  const give = d.give_token!;
  const before = bal(give, CONTRACT_ID);
  balAnswer(before); okAnswer(); balAnswer(before - d.give_amount);
  move(give, CONTRACT_ID, to, d.give_amount);
}

/** After a refused call: the refusal's message must contain `part` (so a test can't pass for the wrong reason). */
export function because(part: string): void {
  const m = MockVM.getErrorMessage();
  const got = m ? m! : "";
  expect(got.includes(part)).toBe(true, "wanted a refusal with '" + part + "', got '" + got + "'");
}
