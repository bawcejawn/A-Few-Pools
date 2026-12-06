import { ShareLock } from "./ShareLock";
import { sharelock } from "./proto/sharelock";
import { authority, System, Protobuf } from "@koinos/sdk-as";

const contract = new ShareLock();
contract.callArgs = System.getArguments();
let returnBuffer = new Uint8Array(1024);

switch (contract.callArgs!.entry_point) {
  /* class ShareLock */
    
  // initialize
  case 0x470ebe82: {
    const args = Protobuf.decode<sharelock.initialize_arguments>(contract.callArgs!.args, sharelock.initialize_arguments.decode);
    const result = contract.initialize(args);
    returnBuffer = Protobuf.encode(result, sharelock.empty_object.encode);
    break;
  }

  // get_settings
  case 0xf2dddcff: {
    const result = contract.get_settings();
    returnBuffer = Protobuf.encode(result, sharelock.settings.encode);
    break;
  }

  // lock
  case 0x0c030586: {
    const args = Protobuf.decode<sharelock.lock_arguments>(contract.callArgs!.args, sharelock.lock_arguments.decode);
    const result = contract.lock(args);
    returnBuffer = Protobuf.encode(result, sharelock.uint64.encode);
    break;
  }

  // unlock
  case 0x787600eb: {
    const args = Protobuf.decode<sharelock.id_arguments>(contract.callArgs!.args, sharelock.id_arguments.decode);
    const result = contract.unlock(args);
    returnBuffer = Protobuf.encode(result, sharelock.empty_object.encode);
    break;
  }

  // extend
  case 0xbf0bb4ee: {
    const args = Protobuf.decode<sharelock.extend_arguments>(contract.callArgs!.args, sharelock.extend_arguments.decode);
    const result = contract.extend(args);
    returnBuffer = Protobuf.encode(result, sharelock.empty_object.encode);
    break;
  }

  // get_lock
  case 0xa85f2c13: {
    const args = Protobuf.decode<sharelock.id_arguments>(contract.callArgs!.args, sharelock.id_arguments.decode);
    const result = contract.get_lock(args);
    returnBuffer = Protobuf.encode(result, sharelock.lock_object.encode);
    break;
  }

  // get_pair_total
  case 0x28fc87db: {
    const args = Protobuf.decode<sharelock.pair_arguments>(contract.callArgs!.args, sharelock.pair_arguments.decode);
    const result = contract.get_pair_total(args);
    returnBuffer = Protobuf.encode(result, sharelock.pair_total.encode);
    break;
  }

  // get_locks
  case 0x8d82565b: {
    const args = Protobuf.decode<sharelock.list_arguments>(contract.callArgs!.args, sharelock.list_arguments.decode);
    const result = contract.get_locks(args);
    returnBuffer = Protobuf.encode(result, sharelock.lock_list.encode);
    break;
  }

  // authorize
  case 0x4a2dbd90: {
    const args = Protobuf.decode<authority.authorize_arguments>(contract.callArgs!.args, authority.authorize_arguments.decode);
    const result = contract.authorize(args);
    returnBuffer = Protobuf.encode(result, authority.authorize_result.encode);
    break;
  }

  default: {
    System.exit(1);
    break;
  }
}

System.exit(0, returnBuffer);
