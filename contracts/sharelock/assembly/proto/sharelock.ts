import { Writer, Reader } from "as-proto";

export namespace sharelock {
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
      const unique_name_pool = message.pool;
      if (unique_name_pool !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_pool);
      }
    }

    static decode(reader: Reader, length: i32): initialize_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new initialize_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.pool = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    pool: Uint8Array | null;

    constructor(pool: Uint8Array | null = null) {
      this.pool = pool;
    }
  }

  export class settings {
    static encode(message: settings, writer: Writer): void {
      const unique_name_pool = message.pool;
      if (unique_name_pool !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_pool);
      }

      if (message.next_id != 0) {
        writer.uint32(16);
        writer.uint64(message.next_id);
      }
    }

    static decode(reader: Reader, length: i32): settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.pool = reader.bytes();
            break;

          case 2:
            message.next_id = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    pool: Uint8Array | null;
    next_id: u64;

    constructor(pool: Uint8Array | null = null, next_id: u64 = 0) {
      this.pool = pool;
      this.next_id = next_id;
    }
  }

  export class lock_arguments {
    static encode(message: lock_arguments, writer: Writer): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_token_a = message.token_a;
      if (unique_name_token_a !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_a);
      }

      const unique_name_token_b = message.token_b;
      if (unique_name_token_b !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_b);
      }

      if (message.shares != 0) {
        writer.uint32(32);
        writer.uint64(message.shares);
      }

      if (message.unlock_ms != 0) {
        writer.uint32(40);
        writer.uint64(message.unlock_ms);
      }

      if (message.confirm_lifetime != false) {
        writer.uint32(48);
        writer.bool(message.confirm_lifetime);
      }
    }

    static decode(reader: Reader, length: i32): lock_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new lock_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.token_a = reader.bytes();
            break;

          case 3:
            message.token_b = reader.bytes();
            break;

          case 4:
            message.shares = reader.uint64();
            break;

          case 5:
            message.unlock_ms = reader.uint64();
            break;

          case 6:
            message.confirm_lifetime = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    shares: u64;
    unlock_ms: u64;
    confirm_lifetime: bool;

    constructor(
      from: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      shares: u64 = 0,
      unlock_ms: u64 = 0,
      confirm_lifetime: bool = false
    ) {
      this.from = from;
      this.token_a = token_a;
      this.token_b = token_b;
      this.shares = shares;
      this.unlock_ms = unlock_ms;
      this.confirm_lifetime = confirm_lifetime;
    }
  }

  export class lock_object {
    static encode(message: lock_object, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_owner);
      }

      const unique_name_token_a = message.token_a;
      if (unique_name_token_a !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_a);
      }

      const unique_name_token_b = message.token_b;
      if (unique_name_token_b !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_token_b);
      }

      if (message.shares != 0) {
        writer.uint32(40);
        writer.uint64(message.shares);
      }

      if (message.start_ms != 0) {
        writer.uint32(48);
        writer.uint64(message.start_ms);
      }

      if (message.unlock_ms != 0) {
        writer.uint32(56);
        writer.uint64(message.unlock_ms);
      }

      if (message.lifetime != false) {
        writer.uint32(64);
        writer.bool(message.lifetime);
      }

      if (message.withdrawn != false) {
        writer.uint32(72);
        writer.bool(message.withdrawn);
      }
    }

    static decode(reader: Reader, length: i32): lock_object {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new lock_object();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.owner = reader.bytes();
            break;

          case 3:
            message.token_a = reader.bytes();
            break;

          case 4:
            message.token_b = reader.bytes();
            break;

          case 5:
            message.shares = reader.uint64();
            break;

          case 6:
            message.start_ms = reader.uint64();
            break;

          case 7:
            message.unlock_ms = reader.uint64();
            break;

          case 8:
            message.lifetime = reader.bool();
            break;

          case 9:
            message.withdrawn = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    owner: Uint8Array | null;
    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    shares: u64;
    start_ms: u64;
    unlock_ms: u64;
    lifetime: bool;
    withdrawn: bool;

    constructor(
      id: u64 = 0,
      owner: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      shares: u64 = 0,
      start_ms: u64 = 0,
      unlock_ms: u64 = 0,
      lifetime: bool = false,
      withdrawn: bool = false
    ) {
      this.id = id;
      this.owner = owner;
      this.token_a = token_a;
      this.token_b = token_b;
      this.shares = shares;
      this.start_ms = start_ms;
      this.unlock_ms = unlock_ms;
      this.lifetime = lifetime;
      this.withdrawn = withdrawn;
    }
  }

  @unmanaged
  export class id_arguments {
    static encode(message: id_arguments, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }
    }

    static decode(reader: Reader, length: i32): id_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new id_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;

    constructor(id: u64 = 0) {
      this.id = id;
    }
  }

  @unmanaged
  export class extend_arguments {
    static encode(message: extend_arguments, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      if (message.unlock_ms != 0) {
        writer.uint32(16);
        writer.uint64(message.unlock_ms);
      }

      if (message.confirm_lifetime != false) {
        writer.uint32(24);
        writer.bool(message.confirm_lifetime);
      }
    }

    static decode(reader: Reader, length: i32): extend_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new extend_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.unlock_ms = reader.uint64();
            break;

          case 3:
            message.confirm_lifetime = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    unlock_ms: u64;
    confirm_lifetime: bool;

    constructor(
      id: u64 = 0,
      unlock_ms: u64 = 0,
      confirm_lifetime: bool = false
    ) {
      this.id = id;
      this.unlock_ms = unlock_ms;
      this.confirm_lifetime = confirm_lifetime;
    }
  }

  export class busy_lock {
    static encode(message: busy_lock, writer: Writer): void {
      const unique_name_transaction = message.transaction;
      if (unique_name_transaction !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_transaction);
      }
    }

    static decode(reader: Reader, length: i32): busy_lock {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new busy_lock();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.transaction = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    transaction: Uint8Array | null;

    constructor(transaction: Uint8Array | null = null) {
      this.transaction = transaction;
    }
  }

  export class pair_arguments {
    static encode(message: pair_arguments, writer: Writer): void {
      const unique_name_token_a = message.token_a;
      if (unique_name_token_a !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token_a);
      }

      const unique_name_token_b = message.token_b;
      if (unique_name_token_b !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_b);
      }
    }

    static decode(reader: Reader, length: i32): pair_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pair_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token_a = reader.bytes();
            break;

          case 2:
            message.token_b = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token_a: Uint8Array | null;
    token_b: Uint8Array | null;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
    }
  }

  @unmanaged
  export class pair_total {
    static encode(message: pair_total, writer: Writer): void {
      if (message.shares != 0) {
        writer.uint32(8);
        writer.uint64(message.shares);
      }

      if (message.locks != 0) {
        writer.uint32(16);
        writer.uint64(message.locks);
      }

      if (message.lifetime_shares != 0) {
        writer.uint32(24);
        writer.uint64(message.lifetime_shares);
      }
    }

    static decode(reader: Reader, length: i32): pair_total {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pair_total();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.shares = reader.uint64();
            break;

          case 2:
            message.locks = reader.uint64();
            break;

          case 3:
            message.lifetime_shares = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    shares: u64;
    locks: u64;
    lifetime_shares: u64;

    constructor(shares: u64 = 0, locks: u64 = 0, lifetime_shares: u64 = 0) {
      this.shares = shares;
      this.locks = locks;
      this.lifetime_shares = lifetime_shares;
    }
  }

  @unmanaged
  export class list_arguments {
    static encode(message: list_arguments, writer: Writer): void {
      if (message.start != 0) {
        writer.uint32(8);
        writer.uint64(message.start);
      }

      if (message.limit != 0) {
        writer.uint32(16);
        writer.uint32(message.limit);
      }
    }

    static decode(reader: Reader, length: i32): list_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new list_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.start = reader.uint64();
            break;

          case 2:
            message.limit = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    start: u64;
    limit: u32;

    constructor(start: u64 = 0, limit: u32 = 0) {
      this.start = start;
      this.limit = limit;
    }
  }

  export class lock_list {
    static encode(message: lock_list, writer: Writer): void {
      const unique_name_locks = message.locks;
      for (let i = 0; i < unique_name_locks.length; ++i) {
        writer.uint32(10);
        writer.fork();
        lock_object.encode(unique_name_locks[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): lock_list {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new lock_list();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.locks.push(lock_object.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    locks: Array<lock_object>;

    constructor(locks: Array<lock_object> = []) {
      this.locks = locks;
    }
  }

  export class pool_transfer_shares_arguments {
    static encode(
      message: pool_transfer_shares_arguments,
      writer: Writer
    ): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_to);
      }

      const unique_name_token_a = message.token_a;
      if (unique_name_token_a !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_a);
      }

      const unique_name_token_b = message.token_b;
      if (unique_name_token_b !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_token_b);
      }

      if (message.shares != 0) {
        writer.uint32(40);
        writer.uint64(message.shares);
      }
    }

    static decode(reader: Reader, length: i32): pool_transfer_shares_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pool_transfer_shares_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.to = reader.bytes();
            break;

          case 3:
            message.token_a = reader.bytes();
            break;

          case 4:
            message.token_b = reader.bytes();
            break;

          case 5:
            message.shares = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    to: Uint8Array | null;
    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    shares: u64;

    constructor(
      from: Uint8Array | null = null,
      to: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      shares: u64 = 0
    ) {
      this.from = from;
      this.to = to;
      this.token_a = token_a;
      this.token_b = token_b;
      this.shares = shares;
    }
  }

  export class pool_shares_arguments {
    static encode(message: pool_shares_arguments, writer: Writer): void {
      const unique_name_token_a = message.token_a;
      if (unique_name_token_a !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token_a);
      }

      const unique_name_token_b = message.token_b;
      if (unique_name_token_b !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_b);
      }

      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_account);
      }
    }

    static decode(reader: Reader, length: i32): pool_shares_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pool_shares_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token_a = reader.bytes();
            break;

          case 2:
            message.token_b = reader.bytes();
            break;

          case 3:
            message.account = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    account: Uint8Array | null;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      account: Uint8Array | null = null
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.account = account;
    }
  }
}
