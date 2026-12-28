// AB-211: from pool v5 new fee settings wait 24 hours. For specs that only need them switched on: name them, let the
// 24 hours pass, accept them, and put the clock back. The caller has already signed as the owner.
import { MockVM, System, chain } from "@koinos/sdk-as";
import { Pool } from "../Pool";
import { pool } from "../proto/pool";

export function feesOn(p: Pool, fs: pool.fee_settings): void {
  const h = System.getHeadInfo();
  p.set_fee_settings(fs);
  MockVM.setHeadInfo(new chain.head_info(null, h.head_block_time + 24 * 3600 * 1000, 2));
  p.accept_fee_settings();
  MockVM.setHeadInfo(new chain.head_info(null, h.head_block_time, 1));
}
