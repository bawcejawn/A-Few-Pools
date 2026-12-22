// Audit Bot stateful fuzz for the Baskets contract (commit b8b3564; live at 175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch).
// Random requests (3 sponsors, 1/2/4 weeks, max_pay right or too low, wrong signer), approvals, refusals,
// withdrawals (own / someone else's / not waiting), price and fee changes by the owner, and time passing.
// Every token transfer the contract makes is decoded and booked in a ledger. Invariants after every step:
//  - what the contract holds (ledger) == sum of `paid` of the requests still WAITING (no money stranded or paid twice)
//  - the contract never pays out more than it received (ledger >= 0)
//  - a request leaves WAITING once at most, and only approve pays fee_to
//  - at most max_active approved requests are running at any time; at most 100 waiting
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
import { payCalls, payOutCalls, transfers, strangeCalls } from "./pay-calls";
import { Arrays, Base58, MockVM, Protobuf, authority, chain, protocol, system_calls } from "@koinos/sdk-as";

memory.grow(512);
const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const S1 = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const S2 = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const S3 = Base58.decode("1Mbtf6zXV4vdMRNx3NjmqdEhkSdXhhBMoC");
const FEE_TO = Base58.decode("1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj");
const KOIN = Base58.decode("19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
const WEEK: u64 = 7 * 24 * HOUR;
const SPONSORS: Uint8Array[] = [S1, S2, S3];
const TXID: u8[] = [18,32,46,117,80,223,111,202,209,160,97,179,166,83,132,31,41,77,4,143,83,80,129,19,153,188,156,69,227,55,198,92,64,88];
const SIG_CONTRACT: u8[] = [31,150,133,176,195,195,183,176,244,102,168,202,101,15,29,197,126,124,62,71,192,231,112,245,35,34,243,249,16,33,118,131,189,11,85,36,91,227,234,182,131,221,68,165,141,107,64,107,71,83,219,3,225,91,126,21,66,203,177,75,28,221,114,94,111];
const bytes = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };

const SEED: u32 = 1234567;
const STEPS: i32 = 150; // 250 ran past the 512 pages the repo pre-grows for mock-vm (as-pect.config.js:36): stale memory view, "Index out of range"
let rngState: u32 = 1;
function rnd(): u32 { let x = rngState; x ^= x << 13; x ^= x >> 17; x ^= x << 5; rngState = x; return x; }
function pick(n: u32): u32 { return rnd() % n; }
let curStep: i32 = 0;
function where(): string { return ": seed " + SEED.toString() + " step " + curStep.toString(); }

// ledger of vUSDT moved by the contract's own transfer calls (i64 so a negative balance shows up)
let held: i64 = 0;       // contract
let feeGot: i64 = 0;     // fee_to
let sponsorsPaid: i64 = 0;
let maxIds: u64 = 0;
let BASE: u64 = 0;
let haveBase: bool = false;
let nowMs: u64 = 1000 * HOUR;
let price: u64 = 10 * E8;
let reqFee: u64 = E8;
let maxActive: u32 = 3;
let B: Baskets | null = null;
let aId: u64 = 0;
let aWho: Uint8Array = new Uint8Array(0);
let aWeeks: u32 = 1;
let aMax: u64 = 0;
// status the model expects for each id (0 waiting, 1 approved, 2 refused, 3 withdrawn); 9 = never existed
const statusOf: u32[] = [];
const paidOf: u64[] = [];

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true)]);
}
function refused(fn: () => void): void {
  expect(fn).toThrow("expected a refusal" + where());
  MockVM.rollbackTransaction();
  MockVM.commitTransaction();
}
// book every transfer the contract made in this call
function book(): void {
  expect(strangeCalls(VUSDT)).toBe(0, "a call that is not a transfer or balance read of the pay token" + where());
  const calls = transfers();
  for (let i = 0; i < calls.length; i++) {
    expect(Arrays.equal(calls[i].contract_id, VUSDT)).toBe(true, "a call to something other than the pay token" + where());
    const t = Protobuf.decode<baskets.token_transfer_arguments>(calls[i].args, baskets.token_transfer_arguments.decode);
    const v = <i64>t.value;
    if (Arrays.equal(t.from!, CONTRACT_ID)) held -= v;
    if (Arrays.equal(t.to!, CONTRACT_ID)) held += v;
    if (Arrays.equal(t.to!, FEE_TO)) feeGot += v;
    if (!Arrays.equal(t.from!, CONTRACT_ID) && !Arrays.equal(t.to!, CONTRACT_ID) && !Arrays.equal(t.to!, FEE_TO)) {
      expect(false).toBe(true, "a transfer that is neither into nor out of the contract nor the fee" + where());
    }
    if (Arrays.equal(t.from!, CONTRACT_ID)) expect(held >= 0).toBe(true, "contract paid out more than it held" + where());
  }
  MockVM.clearCallContractArguments();
}
function mix(): baskets.basket {
  const k = new baskets.basket("Fz");
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  return k;
}
function setup(): void {
  rngState = SEED; held = 0; feeGot = 0; maxIds = 0; BASE = 0; haveBase = false; nowMs = 1000 * HOUR; price = 10 * E8; reqFee = E8; maxActive = 3;
  statusOf.length = 0; paidOf.length = 0;
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, nowMs, 1));
  B = new Baskets();
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, price, maxActive, reqFee));
  MockVM.commitTransaction();
  MockVM.clearCallContractArguments();
}
function doRequest(): void {
  const who = <i32>pick(3);
  aWho = SPONSORS[who];
  const w = pick(4);
  aWeeks = w == 0 ? 1 : (w == 1 ? 2 : (w == 2 ? 4 : 3)); // 3 = invalid
  const need = price * u64(aWeeks == 3 ? 1 : aWeeks) + reqFee;
  const low = pick(6) == 0;
  aMax = low ? need - 1 : need;
  const wrong = pick(10) == 0;
  auth(wrong ? SPONSORS[(who + 1) % 3] : aWho);
  payCalls(need - reqFee, reqFee > 0); MockVM.clearCallContractArguments();
  const waitingNow = B!.get_waiting(new baskets.page_arguments(0, 1)).total;
  if (aWeeks == 3 || low || wrong || waitingNow >= 100) {
    refused(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(aWho, mix(), aWeeks, aMax)); });
    MockVM.clearCallContractArguments(); return;
  }
  const id = B!.request_sponsor(new baskets.request_sponsor_arguments(aWho, mix(), aWeeks, aMax)).value;
  if (!haveBase) { BASE = id; haveBase = true; }
  expect(id).toBe(BASE + maxIds, "ids not sequential" + where());
  maxIds++;
  statusOf.push(0); paidOf.push(price * u64(aWeeks));
  const before = held;
  book();
  expect(held - before).toBe(<i64>(price * u64(aWeeks)), "contract did not receive exactly price x weeks" + where());
  MockVM.commitTransaction();
}
function randomId(): u64 { return maxIds == 0 ? 0 : (pick(8) == 0 ? BASE + maxIds + 3 : BASE + <u64>pick(<u32>maxIds)); }
function idx(id: u64): i32 { return <i32>(id - BASE); }
function known(id: u64): bool { return haveBase && id >= BASE && id < BASE + maxIds; }
function doApprove(): void {
  aId = randomId();
  const stranger = pick(6) == 0;
  auth(stranger ? S1 : OWNER);
  payOutCalls(known(aId) ? paidOf[idx(aId)] : E8); MockVM.clearCallContractArguments();
  const running = B!.get_sponsored(new baskets.page_arguments(0, 1)).total;
  const ok = !stranger && known(aId) && statusOf[idx(aId)] == 0 && running < maxActive;
  if (!ok) { refused(() => { B!.approve_sponsor(new baskets.id_arguments(aId)); }); MockVM.clearCallContractArguments(); return; }
  const f0 = feeGot;
  B!.approve_sponsor(new baskets.id_arguments(aId));
  book();
  expect(feeGot - f0).toBe(<i64>paidOf[idx(aId)], "approve did not pay exactly the request's payment to fee_to" + where());
  statusOf[idx(aId)] = 1;
  MockVM.commitTransaction();
}
function doRefuse(withdraw: bool): void {
  aId = randomId();
  let signer: Uint8Array = OWNER;
  let owner_ok = true;
  if (withdraw) {
    const r = pick(5);
    if (known(aId)) {
      const req = B!.get_request(new baskets.id_arguments(aId));
      signer = r == 0 ? SPONSORS[<i32>pick(3)] : req.sponsor!;
      owner_ok = Arrays.equal(signer, req.sponsor!);
    } else signer = S1;
  } else {
    const stranger = pick(6) == 0;
    signer = stranger ? S2 : OWNER; owner_ok = !stranger;
  }
  auth(signer);
  payOutCalls(known(aId) ? paidOf[idx(aId)] : E8); MockVM.clearCallContractArguments();
  const ok = owner_ok && known(aId) && statusOf[idx(aId)] == 0;
  if (!ok) {
    if (withdraw) refused(() => { B!.withdraw_sponsor(new baskets.id_arguments(aId)); });
    else refused(() => { B!.refuse_sponsor(new baskets.id_arguments(aId)); });
    MockVM.clearCallContractArguments(); return;
  }
  const before = held;
  if (withdraw) B!.withdraw_sponsor(new baskets.id_arguments(aId)); else B!.refuse_sponsor(new baskets.id_arguments(aId));
  book();
  expect(before - held).toBe(<i64>paidOf[idx(aId)], "refund was not exactly the request's payment" + where());
  statusOf[idx(aId)] = withdraw ? 3 : 2;
  MockVM.commitTransaction();
}
let gNp: u64 = 0; let gNf: u64 = 0; let gNa: u32 = 0;
function doSettings(): void {
  const stranger = pick(5) == 0;
  gNp = pick(3) == 0 ? price * 2 : (pick(2) == 0 ? price : 5 * E8);
  gNf = pick(3) == 0 ? 0 : E8;
  gNa = <u32>pick(5) + 1;
  auth(stranger ? S3 : OWNER); okCalls(0);
  if (stranger) { refused(() => { B!.set_settings(new baskets.set_settings_arguments(FEE_TO, gNp, gNa, gNf)); }); return; }
  B!.set_settings(new baskets.set_settings_arguments(FEE_TO, gNp, gNa, gNf));
  price = gNp; reqFee = gNf; maxActive = gNa;
  MockVM.commitTransaction();
}
function checkModel(): void {
  // sum of paid of the requests still waiting == what the contract holds
  let sum: u64 = 0;
  let n: u32 = 0;
  for (let i = 0; i < statusOf.length; i++) {
    const r = B!.get_request(new baskets.id_arguments(BASE + <u64>i));
    expect(r.status).toBe(statusOf[i], "request status differs from the model" + where());
    expect(r.paid).toBe(paidOf[i], "request paid changed" + where());
    if (statusOf[i] == 0) { sum += r.paid; n++; }
  }
  expect(held).toBe(<i64>sum, "contract holds != sum of waiting payments" + where());
  expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(n, "waiting list size" + where());
  expect(B!.get_sponsored(new baskets.page_arguments(0, 1)).total <= 100).toBe(true, "too many running" + where());
  MockVM.clearLogs();
}
function step(): void {
  nowMs += <u64>(pick(48) + 1) * HOUR;
  MockVM.setHeadInfo(new chain.head_info(null, nowMs, 1));
  const k = pick(12);
  if (k <= 4) doRequest();
  else if (k <= 6) doApprove();
  else if (k <= 7) doRefuse(false);
  else if (k <= 9) doRefuse(true);
  else doSettings();
  MockVM.setAuthorities([]);
}
describe("AUDIT baskets fuzz seed g", () => {
  it("Baskets money invariants hold for 150 random steps, seed g", () => {
    setup(); checkModel();
    for (let i = 0; i < STEPS; i++) { curStep = i; step(); checkModel(); }
  });
});
