import { Writer, Reader } from "as-proto";

export namespace votes {
  @unmanaged
  export class empty_object {
    static encode(message: empty_object, writer: Writer): void {}

    static decode(reader: Reader, length: i32): empty_object {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new empty_object();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    constructor() {}
  }

  export class address {
    static encode(message: address, writer: Writer): void {
      const unique_name_value = message.value;
      if (unique_name_value !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_value);
      }
    }

    static decode(reader: Reader, length: i32): address {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new address();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: Uint8Array | null;

    constructor(value: Uint8Array | null = null) {
      this.value = value;
    }
  }

  @unmanaged
  export class uint64 {
    static encode(message: uint64, writer: Writer): void {
      if (message.value != 0) {
        writer.uint32(8);
        writer.uint64(message.value);
      }
    }

    static decode(reader: Reader, length: i32): uint64 {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new uint64();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: u64;

    constructor(value: u64 = 0) {
      this.value = value;
    }
  }

  export class initialize_arguments {
    static encode(message: initialize_arguments, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }
    }

    static decode(reader: Reader, length: i32): initialize_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new initialize_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;

    constructor(owner: Uint8Array | null = null) {
      this.owner = owner;
    }
  }

  export class settings {
    static encode(message: settings, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      const unique_name_pending_owner = message.pending_owner;
      if (unique_name_pending_owner !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_pending_owner);
      }
    }

    static decode(reader: Reader, length: i32): settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.pending_owner = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    pending_owner: Uint8Array | null;

    constructor(
      owner: Uint8Array | null = null,
      pending_owner: Uint8Array | null = null
    ) {
      this.owner = owner;
      this.pending_owner = pending_owner;
    }
  }

  export class rule {
    static encode(message: rule, writer: Writer): void {
      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(10);
        writer.string(unique_name_item);
      }

      if (message.mode != 0) {
        writer.uint32(16);
        writer.uint32(message.mode);
      }

      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token);
      }
    }

    static decode(reader: Reader, length: i32): rule {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new rule();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.item = reader.string();
            break;

          case 2:
            message.mode = reader.uint32();
            break;

          case 3:
            message.token = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    item: string | null;
    mode: u32;
    token: Uint8Array | null;

    constructor(
      item: string | null = null,
      mode: u32 = 0,
      token: Uint8Array | null = null
    ) {
      this.item = item;
      this.mode = mode;
      this.token = token;
    }
  }

  export class item_arguments {
    static encode(message: item_arguments, writer: Writer): void {
      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(10);
        writer.string(unique_name_item);
      }
    }

    static decode(reader: Reader, length: i32): item_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new item_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.item = reader.string();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    item: string | null;

    constructor(item: string | null = null) {
      this.item = item;
    }
  }

  export class vote_arguments {
    static encode(message: vote_arguments, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }

      if (message.choice != 0) {
        writer.uint32(24);
        writer.uint32(message.choice);
      }
    }

    static decode(reader: Reader, length: i32): vote_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new vote_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          case 3:
            message.choice = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;
    choice: u32;

    constructor(
      voter: Uint8Array | null = null,
      item: string | null = null,
      choice: u32 = 0
    ) {
      this.voter = voter;
      this.item = item;
      this.choice = choice;
    }
  }

  export class get_vote_arguments {
    static encode(message: get_vote_arguments, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }
    }

    static decode(reader: Reader, length: i32): get_vote_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new get_vote_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;

    constructor(voter: Uint8Array | null = null, item: string | null = null) {
      this.voter = voter;
      this.item = item;
    }
  }

  @unmanaged
  export class choice {
    static encode(message: choice, writer: Writer): void {
      if (message.value != 0) {
        writer.uint32(8);
        writer.uint32(message.value);
      }

      if (message.weight != 0) {
        writer.uint32(16);
        writer.uint64(message.weight);
      }
    }

    static decode(reader: Reader, length: i32): choice {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new choice();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.uint32();
            break;

          case 2:
            message.weight = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: u32;
    weight: u64;

    constructor(value: u32 = 0, weight: u64 = 0) {
      this.value = value;
      this.weight = weight;
    }
  }

  export class tally {
    static encode(message: tally, writer: Writer): void {
      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(10);
        writer.string(unique_name_item);
      }

      if (message.up != 0) {
        writer.uint32(16);
        writer.uint64(message.up);
      }

      if (message.down != 0) {
        writer.uint32(24);
        writer.uint64(message.down);
      }

      if (message.voters != 0) {
        writer.uint32(32);
        writer.uint32(message.voters);
      }

      if (message.mode != 0) {
        writer.uint32(40);
        writer.uint32(message.mode);
      }

      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(50);
        writer.bytes(unique_name_token);
      }

      if (message.locked != false) {
        writer.uint32(56);
        writer.bool(message.locked);
      }

      if (message.open != false) {
        writer.uint32(64);
        writer.bool(message.open);
      }
    }

    static decode(reader: Reader, length: i32): tally {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new tally();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.item = reader.string();
            break;

          case 2:
            message.up = reader.uint64();
            break;

          case 3:
            message.down = reader.uint64();
            break;

          case 4:
            message.voters = reader.uint32();
            break;

          case 5:
            message.mode = reader.uint32();
            break;

          case 6:
            message.token = reader.bytes();
            break;

          case 7:
            message.locked = reader.bool();
            break;

          case 8:
            message.open = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    item: string | null;
    up: u64;
    down: u64;
    voters: u32;
    mode: u32;
    token: Uint8Array | null;
    locked: bool;
    open: bool;

    constructor(
      item: string | null = null,
      up: u64 = 0,
      down: u64 = 0,
      voters: u32 = 0,
      mode: u32 = 0,
      token: Uint8Array | null = null,
      locked: bool = false,
      open: bool = false
    ) {
      this.item = item;
      this.up = up;
      this.down = down;
      this.voters = voters;
      this.mode = mode;
      this.token = token;
      this.locked = locked;
      this.open = open;
    }
  }

  export class items {
    static encode(message: items, writer: Writer): void {
      const unique_name_ids = message.ids;
      if (unique_name_ids.length !== 0) {
        for (let i = 0; i < unique_name_ids.length; ++i) {
          writer.uint32(10);
          writer.string(unique_name_ids[i]);
        }
      }
    }

    static decode(reader: Reader, length: i32): items {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new items();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.ids.push(reader.string());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    ids: Array<string>;

    constructor(ids: Array<string> = []) {
      this.ids = ids;
    }
  }

  export class tallies {
    static encode(message: tallies, writer: Writer): void {
      const unique_name_tallies = message.tallies;
      for (let i = 0; i < unique_name_tallies.length; ++i) {
        writer.uint32(10);
        writer.fork();
        tally.encode(unique_name_tallies[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): tallies {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new tallies();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.tallies.push(tally.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    tallies: Array<tally>;

    constructor(tallies: Array<tally> = []) {
      this.tallies = tallies;
    }
  }

  export class vote_event {
    static encode(message: vote_event, writer: Writer): void {
      const unique_name_voter = message.voter;
      if (unique_name_voter !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_voter);
      }

      const unique_name_item = message.item;
      if (unique_name_item !== null) {
        writer.uint32(18);
        writer.string(unique_name_item);
      }

      if (message.choice != 0) {
        writer.uint32(24);
        writer.uint32(message.choice);
      }

      if (message.weight != 0) {
        writer.uint32(32);
        writer.uint64(message.weight);
      }
    }

    static decode(reader: Reader, length: i32): vote_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new vote_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.voter = reader.bytes();
            break;

          case 2:
            message.item = reader.string();
            break;

          case 3:
            message.choice = reader.uint32();
            break;

          case 4:
            message.weight = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    voter: Uint8Array | null;
    item: string | null;
    choice: u32;
    weight: u64;

    constructor(
      voter: Uint8Array | null = null,
      item: string | null = null,
      choice: u32 = 0,
      weight: u64 = 0
    ) {
      this.voter = voter;
      this.item = item;
      this.choice = choice;
      this.weight = weight;
    }
  }

  export class upgrade_info {
    static encode(message: upgrade_info, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.allowed_until != 0) {
        writer.uint32(16);
        writer.uint64(message.allowed_until);
      }

      if (message.allowed_from != 0) {
        writer.uint32(24);
        writer.uint64(message.allowed_from);
      }

      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_code_sha256);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_info {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_info();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.allowed_until = reader.uint64();
            break;

          case 3:
            message.allowed_from = reader.uint64();
            break;

          case 4:
            message.code_sha256 = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    allowed_until: u64;
    allowed_from: u64;
    code_sha256: Uint8Array | null;

    constructor(
      announced_at: u64 = 0,
      allowed_until: u64 = 0,
      allowed_from: u64 = 0,
      code_sha256: Uint8Array | null = null
    ) {
      this.announced_at = announced_at;
      this.allowed_until = allowed_until;
      this.allowed_from = allowed_from;
      this.code_sha256 = code_sha256;
    }
  }

  export class upgrade_state {
    static encode(message: upgrade_state, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_code_sha256);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.code_sha256 = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    code_sha256: Uint8Array | null;

    constructor(announced_at: u64 = 0, code_sha256: Uint8Array | null = null) {
      this.announced_at = announced_at;
      this.code_sha256 = code_sha256;
    }
  }

  export class announce_upgrade_arguments {
    static encode(message: announce_upgrade_arguments, writer: Writer): void {
      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_code_sha256);
      }

      if (message.authorizes_call_contract != false) {
        writer.uint32(16);
        writer.bool(message.authorizes_call_contract);
      }

      if (message.authorizes_transaction_application != false) {
        writer.uint32(24);
        writer.bool(message.authorizes_transaction_application);
      }

      if (message.authorizes_upload_contract != false) {
        writer.uint32(32);
        writer.bool(message.authorizes_upload_contract);
      }
    }

    static decode(reader: Reader, length: i32): announce_upgrade_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new announce_upgrade_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.code_sha256 = reader.bytes();
            break;

          case 2:
            message.authorizes_call_contract = reader.bool();
            break;

          case 3:
            message.authorizes_transaction_application = reader.bool();
            break;

          case 4:
            message.authorizes_upload_contract = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    code_sha256: Uint8Array | null;
    authorizes_call_contract: bool;
    authorizes_transaction_application: bool;
    authorizes_upload_contract: bool;

    constructor(
      code_sha256: Uint8Array | null = null,
      authorizes_call_contract: bool = false,
      authorizes_transaction_application: bool = false,
      authorizes_upload_contract: bool = false
    ) {
      this.code_sha256 = code_sha256;
      this.authorizes_call_contract = authorizes_call_contract;
      this.authorizes_transaction_application =
        authorizes_transaction_application;
      this.authorizes_upload_contract = authorizes_upload_contract;
    }
  }
}
