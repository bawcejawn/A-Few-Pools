// v3 regression (found by the fuzz specs in CI, 2026-12-10): a trailing comment once swallowed the "price is
// higher" fail(), so the if guarded the sponsor's authority check instead. Each check must refuse on its own.
import { Baskets } from "../Baskets";
import { baskets } from "../proto/baskets";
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

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  MockVM.setAuthorities([new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true)]);
}
function mix(): baskets.basket {
  const k = new baskets.basket("Fz");
  k.entries.push(new baskets.entry(KOIN, 6000));
  k.entries.push(new baskets.entry(VETH, 4000));
  return k;
}
let B: Baskets | null = null;
function setup(): void {
  MockVM.reset();
  MockVM.setContractId(CONTRACT_ID);
  MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  B = new Baskets();
  const tx = new protocol.transaction(bytes(TXID));
  tx.signatures.push(bytes(SIG_CONTRACT));
  MockVM.setTransaction(tx);
  B!.initialize(new baskets.initialize_arguments(OWNER, VUSDT, FEE_TO, 10 * E8, 3, E8));
  MockVM.commitTransaction();
  MockVM.clearCallContractArguments();
}
const NEED: u64 = 10 * E8 + E8; // one week + the request fee

describe("Baskets v3 request_sponsor checks", () => {
  it("a request signed by someone else is refused even when max_pay covers the price", () => {
    setup();
    auth(S2); okCalls(2);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(S1, mix(), 1, NEED)); }).toThrow();
    MockVM.rollbackTransaction();
    expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(0);
    expect(MockVM.getCallContractArguments().length).toBe(0, "no coins moved");
  });
  it("a max_pay one under the price is refused, even when signed by the sponsor", () => {
    setup();
    auth(S1); okCalls(2);
    expect(() => { B!.request_sponsor(new baskets.request_sponsor_arguments(S1, mix(), 1, NEED - 1)); }).toThrow();
    MockVM.rollbackTransaction();
    expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(0);
  });
  it("signed by the sponsor with enough max_pay: accepted", () => {
    setup();
    auth(S1); okCalls(2);
    B!.request_sponsor(new baskets.request_sponsor_arguments(S1, mix(), 1, NEED));
    expect(B!.get_waiting(new baskets.page_arguments(0, 1)).total).toBe(1);
  });
});
