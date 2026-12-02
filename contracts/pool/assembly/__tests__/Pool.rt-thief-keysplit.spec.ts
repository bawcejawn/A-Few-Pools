// RED-TEAM (THIEF): mis-split token addresses that still hit an existing pool (defense in depth).
//
// Attack in plain words:
//   The pool key is the plain concatenation of the two sorted token addresses (Pool.ts:137-140), and token
//   arguments are never checked to be 25-byte addresses. So swap(token_in = <the 50-byte pool key>,
//   token_out = <empty bytes>) maps to the SAME pool: _key(50 bytes, empty) -> lt() is false -> concat(empty, key).
//   inIsA is then false (Pool.ts:397), the reserves are moved as if token B came in and token A went out
//   (Pool.ts:413-415), but the two token calls go to the bogus ids args.token_in / args.token_out
//   (Pool.ts:405, 419), not to the pool's real tokens. If those calls ever return success without moving
//   real tokens, the attacker re-prices the pool for free and arbitrages it.
//   On a real Koinos node a call to a non-existent 50-byte / 0-byte contract id is expected to fail and
//   revert the transaction (main auditor: confirm on the local chain). The contract itself does not refuse it.
//
// SAFE behaviour asserted: the contract refuses token ids that are not the pool's own tokens (fails today in
// the mock VM, where every call result is mocked as success).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1DQzuCcTKacbs9GGScRTU1Hc8BsyARTPqe");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const ATTACKER = Base58.decode("19dG7aZ6oTVCmTPrLWAd3tbKeyG4jk1bAC");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");

const E8: u64 = 100000000;

let P: Pool | null = null;
let KEY: Uint8Array = new Uint8Array(0);

function okCalls(n: i32): void {
  const r = new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0)));
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(r);
  MockVM.setCallContractResults(list);
}
function authorizeOne(account: Uint8Array): void {
  const auths: MockVM.MockAuthority[] = [];
  auths.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(auths);
}

describe("rt-thief pool key split", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setHeadInfo(new chain.head_info(null, 1700000000000, 1)); // v2: the price oracle reads the block time
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
  });

  it("swap with token_in = 50-byte pool key and empty token_out is refused", () => {
    P = new Pool();
    authorizeOne(CONTRACT_ID);
    P!.initialize(new pool.initialize_arguments(OWNER));
    authorizeOne(OWNER);
    P!.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
    okCalls(2);
    P!.add_liquidity(new pool.add_liquidity_arguments(OWNER, VETH, VUSDT, 100 * E8, 300000 * E8, 0));
    const info = P!.get_pool(new pool.pair_arguments(VETH, VUSDT));
    const ta = info.token_a!;
    const tb = info.token_b!;
    KEY = new Uint8Array(ta.length + tb.length);
    KEY.set(ta, 0);
    KEY.set(tb, ta.length);

    authorizeOne(ATTACKER);
    okCalls(2);
    expect(() => {
      P!.swap(new pool.swap_arguments(ATTACKER, KEY, new Uint8Array(0), 1000 * E8, 0, new Uint8Array(0)));
    }).toThrow("ATTACK WORKS (contract level): mis-split token ids reach the real pool and move its reserves via bogus token calls");
  });
});
