// Adopted 2026-12-21 with the fix (AB-211 / AB-213): every case passes now, also where the text below says "fails today".
// Audit Bot red-team rt6-insider (A-Few-Pools RUN 6, main cde27ff). Project: contracts/pool (copy into
// contracts/pool/assembly/__tests__/). Harness copied from Pool.rt-ins-feesettings.spec.ts (same addresses, fresh()).
// Lead RT6-INS-03: v5's promise "the owner's own claim goes only to the owner or fee_to, never a third address, so a
// stolen owner session can't send the fees elsewhere" (Pool.ts:70, :858-860) is hollow: the same stolen owner key
// calls set_fee_settings(fee_to = ATTACKER) (Pool.ts:834-843, instant, no notice) and claim_owner_fees(to = ATTACKER)
// in ONE transaction. Nothing waits; only the bot's fee_settings alert (bot.js:2061) would tell, and the bot is stopped.
// The escrow already solved this (announce_settings, 24 h notice: Escrow.ts:650-658).
// Asserts the SAFE behaviour: a claim to a fee wallet named in the same block is refused (a new fee_to waits, like the
// escrow's 24 h settings notice). Expected today: FAILS (the claim to the attacker goes through).
import { Pool } from "../Pool";
import { pool } from "../proto/pool";
import { Base58, MockVM, authority, chain, system_calls } from "@koinos/sdk-as";

const CONTRACT_ID = Base58.decode("1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD");
const OWNER = Base58.decode("1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd");
const USER = Base58.decode("1FkSxrCK6D3ELi2taw8QLgxPMBUnnoxfgy");
const ATTACKER = Base58.decode("1NsQbH5AhQXgtSNg1ejpFqTi2hmCWz1eQS");
const VETH = Base58.decode("1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG");
const VUSDT = Base58.decode("12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh");
const E8: u64 = 100000000;
const HOUR: u64 = 3600 * 1000;
let P: Pool | null = null; // closures in AssemblyScript can't capture locals

function okCalls(n: i32): void {
  const list: system_calls.exit_arguments[] = [];
  for (let i = 0; i < n; i++) list.push(new system_calls.exit_arguments(0, new chain.result(new Uint8Array(0))));
  MockVM.setCallContractResults(list);
}
function auth(account: Uint8Array): void {
  const a: MockVM.MockAuthority[] = [];
  a.push(new MockVM.MockAuthority(authority.authorization_type.contract_call, account, true));
  MockVM.setAuthorities(a);
}
function fresh(): Pool {
  const p = new Pool();
  auth(CONTRACT_ID);
  p.initialize(new pool.initialize_arguments(OWNER));
  auth(OWNER);
  p.create_pool(new pool.create_pool_arguments(VETH, VUSDT, 100));
  auth(USER);
  okCalls(2);
  p.add_liquidity(new pool.add_liquidity_arguments(USER, VETH, VUSDT, 10 * E8, 30000 * E8, 0));
  // a trade leaves owner fees in the pool (1% fee, 10% of it to the owner)
  auth(USER);
  okCalls(2);
  p.swap(new pool.swap_arguments(USER, VETH, VUSDT, E8, 0, null));
  MockVM.commitTransaction();
  return p;
}

describe("rt6-ins fee_to redirect and claim in one block", () => {
  beforeEach(() => {
    MockVM.reset();
    MockVM.setContractId(CONTRACT_ID);
    MockVM.setCaller(new chain.caller_data(new Uint8Array(0), chain.privilege.user_mode));
    MockVM.setHeadInfo(new chain.head_info(null, 1000 * HOUR, 1));
  });

  it("rt6-ins-feeto-a: owner fees exist to be claimed (setup check)", () => {
    const p = fresh();
    const pl = p.get_pool(new pool.pair_arguments(VETH, VUSDT));
    expect(pl.owner_fees_a + pl.owner_fees_b > 0).toBe(true, "setup: the swap left owner fees");
  });

  it("rt6-ins-feeto-b: a stolen owner key can't name a new fee wallet and claim to it in the same block", () => {
    const p = fresh();
    auth(OWNER);
    p.set_fee_settings(new pool.fee_settings(ATTACKER, ATTACKER));
    MockVM.commitTransaction();
    P = p;
    auth(OWNER);
    okCalls(2);
    expect(() => {
      P!.claim_owner_fees(new pool.claim_arguments(VETH, VUSDT, ATTACKER, null));
    }).toThrow("RT6-INS-03: the owner fees went to a fee wallet named seconds earlier (no notice): the v5 'never a third address' rule protects nothing");
  });
});
