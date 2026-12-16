// Shared test helpers for the swap lock specs. Tokens are mocked: every token call the lock makes (balance_of,
// transfer) takes the next answer from a queue, in order. The helpers below queue the exact answers each action needs,
// from a small ledger the tests keep (so the lock's own balance checks see real-looking numbers).
// The contract key and signatures are throwaway test material, the same as the pool's and escrow's tests.
import { Base58, MockVM, System, Protobuf, Crypto, authority, chain, protocol, system_calls } from "@koinos/sdk-as";
import { SwapLock } from "../SwapLock";
import { swaplock } from "../proto/swaplock";

export const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
export const SENDER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
export const RECEIVER = Base58.decode("1Fck65EpAr8za7FAHipC3wKdZswabGHHNM");
export const OTHER = Base58.decode("1KoxeNMCRjwYTmigXYrmmpXr7Gt3z7L4dL");
export const OTHER2 = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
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
export function now(): u64 { return System.getHeadInfo().head_block_time; }

/** The transaction: its id, an optional payer and an optional signature (the contract key's or another). */
export function tx(payer: Uint8Array | null = null, sig: u8[] | null = null, id: u8[] = TXID): void {
  const t = new protocol.transaction(bytes(id));
  if (payer) { const h = new protocol.transaction_header(); h.payer = payer; t.header = h; }
  if (sig) t.signatures.push(bytes(sig));
  MockVM.setTransaction(t);
}

/** AB-185: a transaction that also uploads code: `count` uploads of `uploads` (default: this lock), flags on or off. */
export function upTx(payer: Uint8Array | null, sig: u8[] | null, flags: bool = true, uploads: Uint8Array = CONTRACT_ID, count: i32 = 1): void {
  const t = new protocol.transaction(bytes(TXID));
  if (payer) { const h = new protocol.transaction_header(); h.payer = payer!; t.header = h; }
  if (sig) t.signatures.push(bytes(sig!));
  for (let i = 0; i < count; i++) {
    const op = new protocol.operation();
    const up = new protocol.upload_contract_operation();
    up.contract_id = uploads;
    up.bytecode = bytes([0, 97, 115, 109, 1, 0, 0, 0]);
    up.authorizes_call_contract = flags; up.authorizes_transaction_application = flags; up.authorizes_upload_contract = flags;
    op.upload_contract = up;
    t.operations.push(op);
  }
  MockVM.setTransaction(t);
}

/** Who signed: these accounts pass checkAuthority, everyone else fails it. */
export function signers(accounts: Uint8Array[]): void {
  const a: MockVM.MockAuthority[] = [];
  for (let i = 0; i < accounts.length; i++) a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, accounts[i], true));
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

// ---------- secrets ----------
/** A 32-byte secret made from a number. */
export function secretOf(n: u32): Uint8Array {
  const s = new Uint8Array(32);
  for (let i = 0; i < 32; i++) s[i] = u8((n * 31 + u32(i) * 7 + 3) & 0xff);
  s[0] = u8(n & 0xff); s[1] = u8((n >> 8) & 0xff); s[2] = u8((n >> 16) & 0xff);
  return s;
}
/** The SHA-256 of a secret (32 bytes, no multihash prefix). */
export function hashOf(secret: Uint8Array): Uint8Array {
  return System.hash(Crypto.multicodec.sha2_256, secret)!.slice(2);
}

// ---------- token answers ----------
export const answers: system_calls.exit_arguments[] = [];
export function okAnswer(): void { answers.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)))); }
// mock-vm hands the refusal's message bytes back as they are, while the contract decodes them as error_data: so the
// message is the encoded error_data (field 1, the text), which also keeps the text readable for because().
export function refuseAnswer(msg: string = "refused"): void {
  const enc = Protobuf.encode(new chain.error_data(msg), chain.error_data.encode);
  answers.push(new system_calls.exit_arguments(1, new chain.result(new Uint8Array(0), new chain.error_data(String.UTF8.decode(enc.buffer)))));
}
export function balAnswer(v: u64): void {
  const u = new swaplock.uint64(v);
  answers.push(new system_calls.exit_arguments(0, new chain.result(Protobuf.encode(u, swaplock.uint64.encode))));
}
export function flush(): void {
  MockVM.setCallContractResults(answers);
  answers.length = 0;
  MockVM.clearCallContractArguments();
}

/** The token transfers the lock made, as "<token> <from>><to> <value>" lines (balance reads left out). */
export function transfersMade(): string[] {
  System.setSystemBufferSize(65536);
  const calls = MockVM.getCallContractArguments();
  const out: string[] = [];
  for (let i = 0; i < calls.length; i++) {
    if (calls[i].entry_point != 0x27f576ca) continue;
    const t = Protobuf.decode<swaplock.transfer_args>(calls[i].args, swaplock.transfer_args.decode);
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
export function settings(feeTo: Uint8Array | null, bps: u32, capTokens: Uint8Array[] = [], caps: u64[] = [], tokens: Uint8Array[] = [KOIN, VUSDT, VUSDC]): swaplock.fee_settings {
  const s = new swaplock.fee_settings();
  for (let i = 0; i < tokens.length; i++) s.tokens.push(tokens[i]);
  s.fee_to = feeTo ? feeTo : new Uint8Array(0);
  s.fee_bps = bps;
  for (let i = 0; i < capTokens.length; i++) s.caps.push(new swaplock.fee_cap(capTokens[i], caps[i]));
  return s;
}
/** 0.15%, capped at 30 on vUSDT and vUSDC (8 decimals on Koinos). */
export function stdSettings(): swaplock.fee_settings { return settings(FEE_TO, 15, [VUSDT, VUSDC], [30 * E8, 30 * E8]); }

/** A fresh lock contract, initialized with the given settings in a contract-key-signed transaction. */
export function fresh(s: swaplock.fee_settings = stdSettings()): SwapLock {
  reset();
  clearLedger();
  const c = new SwapLock();
  upTx(SENDER, SIG_CONTRACT);
  c.initialize(s);
  MockVM.commitTransaction();
  tx();
  MockVM.clearEvents();
  return c;
}

export function lockArgs(token: Uint8Array, amount: u64, secret: Uint8Array, hours: u64 = 48, sender: Uint8Array = SENDER, receiver: Uint8Array = RECEIVER): swaplock.lock_args {
  const a = new swaplock.lock_args();
  a.sender = sender;
  a.receiver = receiver;
  a.token = token;
  a.amount = amount;
  a.hashlock = hashOf(secret);
  a.deadline = now() + hours * HOUR;
  return a;
}

/** Queue the token answers of a lock (pull from the sender), apply it to the ledger. */
export function queueLock(token: Uint8Array, sender: Uint8Array, amt: u64): void {
  const before = bal(token, CONTRACT_ID);
  balAnswer(before); okAnswer(); balAnswer(before + amt);
  move(token, sender, CONTRACT_ID, amt);
  balAnswer(bal(token, CONTRACT_ID)); // AB-180: still holds what it owes
}

export function makeLock(c: SwapLock, a: swaplock.lock_args): swaplock.lock {
  signer(a.sender!);
  queueLock(a.token!, a.sender!, a.amount);
  flush();
  const l = c.lock(a);
  MockVM.commitTransaction();
  return l;
}

/** Queue the token answers of a payout of exactly `amount` to `to`, apply it to the ledger. */
export function queueSend(token: Uint8Array, to: Uint8Array, amount: u64): void {
  balAnswer(bal(token, CONTRACT_ID));
  balAnswer(bal(token, to));
  okAnswer();
  move(token, CONTRACT_ID, to, amount);
  balAnswer(bal(token, CONTRACT_ID));
  balAnswer(bal(token, to));
}

/** Queue a claim's payout: `amount` minus `fee` to `to` (the fee stays in the contract for the fee wallet). */
export function queuePayOut(token: Uint8Array, to: Uint8Array, amount: u64, fee: u64): void {
  queueSend(token, to, b58(to) == b58(FEE_TO) ? amount : amount - fee);
}

/** After a refused call: the refusal's message must contain `part` (so a test can't pass for the wrong reason). */
export function because(part: string): void {
  const m = MockVM.getErrorMessage();
  const got = m ? m! : "";
  expect(got.includes(part)).toBe(true, "wanted a refusal with '" + part + "', got '" + got + "'");
}
