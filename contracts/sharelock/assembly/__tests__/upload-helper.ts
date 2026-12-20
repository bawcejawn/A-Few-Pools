// RUN 5 AB-126: initialize must be in the same transaction as this contract's one upload, with all three authorize
// flags on. This helper adds that upload to a test transaction.
import { protocol } from "@koinos/sdk-as";

export const NEW_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 5, 5];
const bytesOf = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
/** the transaction, plus one upload for `contractId` with these flags (name the id: System.getContractId() in the
 *  mock can read stale data once the contract has grown the system buffer) */
export function withUpload(t: protocol.transaction, contractId: Uint8Array, call: bool = true, app: bool = true, upl: bool = true): protocol.transaction {
  const op = new protocol.operation();
  const up = new protocol.upload_contract_operation();
  up.contract_id = contractId;
  up.bytecode = bytesOf(NEW_CODE);
  up.authorizes_call_contract = call; up.authorizes_transaction_application = app; up.authorizes_upload_contract = upl;
  op.upload_contract = up;
  t.operations.push(op);
  return t;
}
