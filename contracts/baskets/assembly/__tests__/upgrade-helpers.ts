// AB-123: from Baskets v3 (RUN 5) an announcement names the new code's sha256 and the three authorize flags, and the upload must
// carry exactly that code with all three flags on. These helpers give the older upgrade specs a matching upload.
import { System, protocol } from "@koinos/sdk-as";
import { baskets } from "../proto/baskets";

export const UP_CONTRACT_ID: string = "1KfQ4ACh1xX2b6nRgW6rKabDakC8S1MohD";
export const NEW_CODE: u8[] = [0, 97, 115, 109, 1, 0, 0, 0, 5, 5];
export const bytesOf = (a: u8[]): Uint8Array => { const u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a[i]; return u; };
export function codeSha(code: u8[]): Uint8Array {
  const h = System.hash(0x12, bytesOf(code))!; // a multihash (0x12 0x20 + digest) on some VMs: keep the 32-byte digest
  return h.length == 34 && h[0] == 0x12 && h[1] == 0x20 ? h.slice(2) : h;
}
/** announce_upgrade arguments for code given as bytes (big code: no u8[] copy) */
export function upArgsBytes(code: Uint8Array): baskets.announce_upgrade_arguments {
  const h = System.hash(0x12, code)!;
  return new baskets.announce_upgrade_arguments(h.length == 34 && h[0] == 0x12 && h[1] == 0x20 ? h.slice(2) : h, true, true, true);
}
/** announce_upgrade arguments for NEW_CODE (or other code), all three flags on */
export function upArgs(code: u8[] = NEW_CODE): baskets.announce_upgrade_arguments {
  return new baskets.announce_upgrade_arguments(codeSha(code), true, true, true);
}
/** the transaction, plus one upload of `code` for `contractId` with these flags (what authorize reads) */
export function withUpload(t: protocol.transaction, contractId: Uint8Array | null = null, code: u8[] = NEW_CODE, call: bool = true, app: bool = true, upl: bool = true): protocol.transaction {
  const op = new protocol.operation();
  const up = new protocol.upload_contract_operation();
  up.contract_id = contractId ? contractId! : System.getContractId();
  up.bytecode = bytesOf(code);
  up.authorizes_call_contract = call; up.authorizes_transaction_application = app; up.authorizes_upload_contract = upl;
  op.upload_contract = up;
  t.operations.push(op);
  return t;
}
