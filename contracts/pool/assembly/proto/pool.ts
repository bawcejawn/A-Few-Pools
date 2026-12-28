import { Writer, Reader } from "as-proto";

export namespace pool {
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

  export class pool_object {
    static encode(message: pool_object, writer: Writer): void {
      if (message.exists != false) {
        writer.uint32(8);
        writer.bool(message.exists);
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

      if (message.reserve_a != 0) {
        writer.uint32(32);
        writer.uint64(message.reserve_a);
      }

      if (message.reserve_b != 0) {
        writer.uint32(40);
        writer.uint64(message.reserve_b);
      }

      if (message.fee_bps != 0) {
        writer.uint32(48);
        writer.uint32(message.fee_bps);
      }

      if (message.owner_share_bps != 0) {
        writer.uint32(56);
        writer.uint32(message.owner_share_bps);
      }

      if (message.total_shares != 0) {
        writer.uint32(64);
        writer.uint64(message.total_shares);
      }

      if (message.owner_fees_a != 0) {
        writer.uint32(72);
        writer.uint64(message.owner_fees_a);
      }

      if (message.owner_fees_b != 0) {
        writer.uint32(80);
        writer.uint64(message.owner_fees_b);
      }
    }

    static decode(reader: Reader, length: i32): pool_object {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pool_object();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.exists = reader.bool();
            break;

          case 2:
            message.token_a = reader.bytes();
            break;

          case 3:
            message.token_b = reader.bytes();
            break;

          case 4:
            message.reserve_a = reader.uint64();
            break;

          case 5:
            message.reserve_b = reader.uint64();
            break;

          case 6:
            message.fee_bps = reader.uint32();
            break;

          case 7:
            message.owner_share_bps = reader.uint32();
            break;

          case 8:
            message.total_shares = reader.uint64();
            break;

          case 9:
            message.owner_fees_a = reader.uint64();
            break;

          case 10:
            message.owner_fees_b = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    exists: bool;
    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    reserve_a: u64;
    reserve_b: u64;
    fee_bps: u32;
    owner_share_bps: u32;
    total_shares: u64;
    owner_fees_a: u64;
    owner_fees_b: u64;

    constructor(
      exists: bool = false,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      reserve_a: u64 = 0,
      reserve_b: u64 = 0,
      fee_bps: u32 = 0,
      owner_share_bps: u32 = 0,
      total_shares: u64 = 0,
      owner_fees_a: u64 = 0,
      owner_fees_b: u64 = 0
    ) {
      this.exists = exists;
      this.token_a = token_a;
      this.token_b = token_b;
      this.reserve_a = reserve_a;
      this.reserve_b = reserve_b;
      this.fee_bps = fee_bps;
      this.owner_share_bps = owner_share_bps;
      this.total_shares = total_shares;
      this.owner_fees_a = owner_fees_a;
      this.owner_fees_b = owner_fees_b;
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

  export class create_pool_arguments {
    static encode(message: create_pool_arguments, writer: Writer): void {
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

      if (message.fee_bps != 0) {
        writer.uint32(24);
        writer.uint32(message.fee_bps);
      }
    }

    static decode(reader: Reader, length: i32): create_pool_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new create_pool_arguments();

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
            message.fee_bps = reader.uint32();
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
    fee_bps: u32;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      fee_bps: u32 = 0
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.fee_bps = fee_bps;
    }
  }

  export class add_liquidity_arguments {
    static encode(message: add_liquidity_arguments, writer: Writer): void {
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

      if (message.amount_a != 0) {
        writer.uint32(32);
        writer.uint64(message.amount_a);
      }

      if (message.amount_b != 0) {
        writer.uint32(40);
        writer.uint64(message.amount_b);
      }

      if (message.min_shares != 0) {
        writer.uint32(48);
        writer.uint64(message.min_shares);
      }

      const unique_name_shares_to = message.shares_to;
      if (unique_name_shares_to !== null) {
        writer.uint32(58);
        writer.bytes(unique_name_shares_to);
      }
    }

    static decode(reader: Reader, length: i32): add_liquidity_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new add_liquidity_arguments();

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
            message.amount_a = reader.uint64();
            break;

          case 5:
            message.amount_b = reader.uint64();
            break;

          case 6:
            message.min_shares = reader.uint64();
            break;

          case 7:
            message.shares_to = reader.bytes();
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
    amount_a: u64;
    amount_b: u64;
    min_shares: u64;
    shares_to: Uint8Array | null;

    constructor(
      from: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      amount_a: u64 = 0,
      amount_b: u64 = 0,
      min_shares: u64 = 0,
      shares_to: Uint8Array | null = null
    ) {
      this.from = from;
      this.token_a = token_a;
      this.token_b = token_b;
      this.amount_a = amount_a;
      this.amount_b = amount_b;
      this.min_shares = min_shares;
      this.shares_to = shares_to;
    }
  }

  @unmanaged
  export class add_liquidity_result {
    static encode(message: add_liquidity_result, writer: Writer): void {
      if (message.shares != 0) {
        writer.uint32(8);
        writer.uint64(message.shares);
      }

      if (message.amount_a != 0) {
        writer.uint32(16);
        writer.uint64(message.amount_a);
      }

      if (message.amount_b != 0) {
        writer.uint32(24);
        writer.uint64(message.amount_b);
      }
    }

    static decode(reader: Reader, length: i32): add_liquidity_result {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new add_liquidity_result();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.shares = reader.uint64();
            break;

          case 2:
            message.amount_a = reader.uint64();
            break;

          case 3:
            message.amount_b = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    shares: u64;
    amount_a: u64;
    amount_b: u64;

    constructor(shares: u64 = 0, amount_a: u64 = 0, amount_b: u64 = 0) {
      this.shares = shares;
      this.amount_a = amount_a;
      this.amount_b = amount_b;
    }
  }

  export class remove_liquidity_arguments {
    static encode(message: remove_liquidity_arguments, writer: Writer): void {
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

      if (message.min_a != 0) {
        writer.uint32(40);
        writer.uint64(message.min_a);
      }

      if (message.min_b != 0) {
        writer.uint32(48);
        writer.uint64(message.min_b);
      }
    }

    static decode(reader: Reader, length: i32): remove_liquidity_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new remove_liquidity_arguments();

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
            message.min_a = reader.uint64();
            break;

          case 6:
            message.min_b = reader.uint64();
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
    min_a: u64;
    min_b: u64;

    constructor(
      from: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      shares: u64 = 0,
      min_a: u64 = 0,
      min_b: u64 = 0
    ) {
      this.from = from;
      this.token_a = token_a;
      this.token_b = token_b;
      this.shares = shares;
      this.min_a = min_a;
      this.min_b = min_b;
    }
  }

  @unmanaged
  export class remove_liquidity_result {
    static encode(message: remove_liquidity_result, writer: Writer): void {
      if (message.amount_a != 0) {
        writer.uint32(8);
        writer.uint64(message.amount_a);
      }

      if (message.amount_b != 0) {
        writer.uint32(16);
        writer.uint64(message.amount_b);
      }
    }

    static decode(reader: Reader, length: i32): remove_liquidity_result {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new remove_liquidity_result();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.amount_a = reader.uint64();
            break;

          case 2:
            message.amount_b = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    amount_a: u64;
    amount_b: u64;

    constructor(amount_a: u64 = 0, amount_b: u64 = 0) {
      this.amount_a = amount_a;
      this.amount_b = amount_b;
    }
  }

  export class swap_arguments {
    static encode(message: swap_arguments, writer: Writer): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_token_in = message.token_in;
      if (unique_name_token_in !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_in);
      }

      const unique_name_token_out = message.token_out;
      if (unique_name_token_out !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_out);
      }

      if (message.amount_in != 0) {
        writer.uint32(32);
        writer.uint64(message.amount_in);
      }

      if (message.min_out != 0) {
        writer.uint32(40);
        writer.uint64(message.min_out);
      }

      const unique_name_receiver = message.receiver;
      if (unique_name_receiver !== null) {
        writer.uint32(50);
        writer.bytes(unique_name_receiver);
      }
    }

    static decode(reader: Reader, length: i32): swap_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new swap_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.token_in = reader.bytes();
            break;

          case 3:
            message.token_out = reader.bytes();
            break;

          case 4:
            message.amount_in = reader.uint64();
            break;

          case 5:
            message.min_out = reader.uint64();
            break;

          case 6:
            message.receiver = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    token_in: Uint8Array | null;
    token_out: Uint8Array | null;
    amount_in: u64;
    min_out: u64;
    receiver: Uint8Array | null;

    constructor(
      from: Uint8Array | null = null,
      token_in: Uint8Array | null = null,
      token_out: Uint8Array | null = null,
      amount_in: u64 = 0,
      min_out: u64 = 0,
      receiver: Uint8Array | null = null
    ) {
      this.from = from;
      this.token_in = token_in;
      this.token_out = token_out;
      this.amount_in = amount_in;
      this.min_out = min_out;
      this.receiver = receiver;
    }
  }

  export class quote_arguments {
    static encode(message: quote_arguments, writer: Writer): void {
      const unique_name_token_in = message.token_in;
      if (unique_name_token_in !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token_in);
      }

      const unique_name_token_out = message.token_out;
      if (unique_name_token_out !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_out);
      }

      if (message.amount_in != 0) {
        writer.uint32(24);
        writer.uint64(message.amount_in);
      }
    }

    static decode(reader: Reader, length: i32): quote_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new quote_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token_in = reader.bytes();
            break;

          case 2:
            message.token_out = reader.bytes();
            break;

          case 3:
            message.amount_in = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token_in: Uint8Array | null;
    token_out: Uint8Array | null;
    amount_in: u64;

    constructor(
      token_in: Uint8Array | null = null,
      token_out: Uint8Array | null = null,
      amount_in: u64 = 0
    ) {
      this.token_in = token_in;
      this.token_out = token_out;
      this.amount_in = amount_in;
    }
  }

  export class shares_arguments {
    static encode(message: shares_arguments, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): shares_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new shares_arguments();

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

  export class fee_settings {
    static encode(message: fee_settings, writer: Writer): void {
      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_fee_to);
      }

      const unique_name_collector = message.collector;
      if (unique_name_collector !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_collector);
      }
    }

    static decode(reader: Reader, length: i32): fee_settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new fee_settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.fee_to = reader.bytes();
            break;

          case 2:
            message.collector = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_to: Uint8Array | null;
    collector: Uint8Array | null;

    constructor(
      fee_to: Uint8Array | null = null,
      collector: Uint8Array | null = null
    ) {
      this.fee_to = fee_to;
      this.collector = collector;
    }
  }

  export class fee_settings_state {
    static encode(message: fee_settings_state, writer: Writer): void {
      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_fee_to);
      }

      const unique_name_collector = message.collector;
      if (unique_name_collector !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_collector);
      }

      if (message.allowed_from != 0) {
        writer.uint32(24);
        writer.uint64(message.allowed_from);
      }

      if (message.allowed_until != 0) {
        writer.uint32(32);
        writer.uint64(message.allowed_until);
      }
    }

    static decode(reader: Reader, length: i32): fee_settings_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new fee_settings_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.fee_to = reader.bytes();
            break;

          case 2:
            message.collector = reader.bytes();
            break;

          case 3:
            message.allowed_from = reader.uint64();
            break;

          case 4:
            message.allowed_until = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_to: Uint8Array | null;
    collector: Uint8Array | null;
    allowed_from: u64;
    allowed_until: u64;

    constructor(
      fee_to: Uint8Array | null = null,
      collector: Uint8Array | null = null,
      allowed_from: u64 = 0,
      allowed_until: u64 = 0
    ) {
      this.fee_to = fee_to;
      this.collector = collector;
      this.allowed_from = allowed_from;
      this.allowed_until = allowed_until;
    }
  }

  export class claim_arguments {
    static encode(message: claim_arguments, writer: Writer): void {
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

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_to);
      }

      const unique_name_hold_token = message.hold_token;
      if (unique_name_hold_token !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_hold_token);
      }
    }

    static decode(reader: Reader, length: i32): claim_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new claim_arguments();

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
            message.to = reader.bytes();
            break;

          case 4:
            message.hold_token = reader.bytes();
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
    to: Uint8Array | null;
    hold_token: Uint8Array | null;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      to: Uint8Array | null = null,
      hold_token: Uint8Array | null = null
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.to = to;
      this.hold_token = hold_token;
    }
  }

  export class token_transfer_arguments {
    static encode(message: token_transfer_arguments, writer: Writer): void {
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

      if (message.value != 0) {
        writer.uint32(24);
        writer.uint64(message.value);
      }
    }

    static decode(reader: Reader, length: i32): token_transfer_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_transfer_arguments();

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
            message.value = reader.uint64();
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
    value: u64;

    constructor(
      from: Uint8Array | null = null,
      to: Uint8Array | null = null,
      value: u64 = 0
    ) {
      this.from = from;
      this.to = to;
      this.value = value;
    }
  }

  export class swap_event {
    static encode(message: swap_event, writer: Writer): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_token_in = message.token_in;
      if (unique_name_token_in !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_in);
      }

      const unique_name_token_out = message.token_out;
      if (unique_name_token_out !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_out);
      }

      if (message.amount_in != 0) {
        writer.uint32(32);
        writer.uint64(message.amount_in);
      }

      if (message.amount_out != 0) {
        writer.uint32(40);
        writer.uint64(message.amount_out);
      }

      if (message.fee != 0) {
        writer.uint32(48);
        writer.uint64(message.fee);
      }

      if (message.owner_fee != 0) {
        writer.uint32(56);
        writer.uint64(message.owner_fee);
      }
    }

    static decode(reader: Reader, length: i32): swap_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new swap_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.token_in = reader.bytes();
            break;

          case 3:
            message.token_out = reader.bytes();
            break;

          case 4:
            message.amount_in = reader.uint64();
            break;

          case 5:
            message.amount_out = reader.uint64();
            break;

          case 6:
            message.fee = reader.uint64();
            break;

          case 7:
            message.owner_fee = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    token_in: Uint8Array | null;
    token_out: Uint8Array | null;
    amount_in: u64;
    amount_out: u64;
    fee: u64;
    owner_fee: u64;

    constructor(
      from: Uint8Array | null = null,
      token_in: Uint8Array | null = null,
      token_out: Uint8Array | null = null,
      amount_in: u64 = 0,
      amount_out: u64 = 0,
      fee: u64 = 0,
      owner_fee: u64 = 0
    ) {
      this.from = from;
      this.token_in = token_in;
      this.token_out = token_out;
      this.amount_in = amount_in;
      this.amount_out = amount_out;
      this.fee = fee;
      this.owner_fee = owner_fee;
    }
  }

  export class sync_event {
    static encode(message: sync_event, writer: Writer): void {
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

      if (message.reserve_a != 0) {
        writer.uint32(24);
        writer.uint64(message.reserve_a);
      }

      if (message.reserve_b != 0) {
        writer.uint32(32);
        writer.uint64(message.reserve_b);
      }
    }

    static decode(reader: Reader, length: i32): sync_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new sync_event();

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
            message.reserve_a = reader.uint64();
            break;

          case 4:
            message.reserve_b = reader.uint64();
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
    reserve_a: u64;
    reserve_b: u64;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      reserve_a: u64 = 0,
      reserve_b: u64 = 0
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.reserve_a = reserve_a;
      this.reserve_b = reserve_b;
    }
  }

  export class liquidity_event {
    static encode(message: liquidity_event, writer: Writer): void {
      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_account);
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

      if (message.amount_a != 0) {
        writer.uint32(32);
        writer.uint64(message.amount_a);
      }

      if (message.amount_b != 0) {
        writer.uint32(40);
        writer.uint64(message.amount_b);
      }

      if (message.shares != 0) {
        writer.uint32(48);
        writer.uint64(message.shares);
      }

      if (message.added != false) {
        writer.uint32(56);
        writer.bool(message.added);
      }
    }

    static decode(reader: Reader, length: i32): liquidity_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new liquidity_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.account = reader.bytes();
            break;

          case 2:
            message.token_a = reader.bytes();
            break;

          case 3:
            message.token_b = reader.bytes();
            break;

          case 4:
            message.amount_a = reader.uint64();
            break;

          case 5:
            message.amount_b = reader.uint64();
            break;

          case 6:
            message.shares = reader.uint64();
            break;

          case 7:
            message.added = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    account: Uint8Array | null;
    token_a: Uint8Array | null;
    token_b: Uint8Array | null;
    amount_a: u64;
    amount_b: u64;
    shares: u64;
    added: bool;

    constructor(
      account: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      amount_a: u64 = 0,
      amount_b: u64 = 0,
      shares: u64 = 0,
      added: bool = false
    ) {
      this.account = account;
      this.token_a = token_a;
      this.token_b = token_b;
      this.amount_a = amount_a;
      this.amount_b = amount_b;
      this.shares = shares;
      this.added = added;
    }
  }

  export class pool_created_event {
    static encode(message: pool_created_event, writer: Writer): void {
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

      if (message.fee_bps != 0) {
        writer.uint32(24);
        writer.uint32(message.fee_bps);
      }

      if (message.owner_share_bps != 0) {
        writer.uint32(32);
        writer.uint32(message.owner_share_bps);
      }
    }

    static decode(reader: Reader, length: i32): pool_created_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pool_created_event();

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
            message.fee_bps = reader.uint32();
            break;

          case 4:
            message.owner_share_bps = reader.uint32();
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
    fee_bps: u32;
    owner_share_bps: u32;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      fee_bps: u32 = 0,
      owner_share_bps: u32 = 0
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.fee_bps = fee_bps;
      this.owner_share_bps = owner_share_bps;
    }
  }

  @unmanaged
  export class bool_value {
    static encode(message: bool_value, writer: Writer): void {
      if (message.value != false) {
        writer.uint32(8);
        writer.bool(message.value);
      }
    }

    static decode(reader: Reader, length: i32): bool_value {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new bool_value();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: bool;

    constructor(value: bool = false) {
      this.value = value;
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

  export class upgrade_event {
    static encode(message: upgrade_event, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.allowed_from != 0) {
        writer.uint32(16);
        writer.uint64(message.allowed_from);
      }

      if (message.allowed_until != 0) {
        writer.uint32(24);
        writer.uint64(message.allowed_until);
      }

      if (message.cancelled != false) {
        writer.uint32(32);
        writer.bool(message.cancelled);
      }

      const unique_name_code_sha256 = message.code_sha256;
      if (unique_name_code_sha256 !== null) {
        writer.uint32(42);
        writer.bytes(unique_name_code_sha256);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.allowed_from = reader.uint64();
            break;

          case 3:
            message.allowed_until = reader.uint64();
            break;

          case 4:
            message.cancelled = reader.bool();
            break;

          case 5:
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
    allowed_from: u64;
    allowed_until: u64;
    cancelled: bool;
    code_sha256: Uint8Array | null;

    constructor(
      announced_at: u64 = 0,
      allowed_from: u64 = 0,
      allowed_until: u64 = 0,
      cancelled: bool = false,
      code_sha256: Uint8Array | null = null
    ) {
      this.announced_at = announced_at;
      this.allowed_from = allowed_from;
      this.allowed_until = allowed_until;
      this.cancelled = cancelled;
      this.code_sha256 = code_sha256;
    }
  }

  export class share_lock_settings {
    static encode(message: share_lock_settings, writer: Writer): void {
      const unique_name_pool = message.pool;
      if (unique_name_pool !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_pool);
      }
    }

    static decode(reader: Reader, length: i32): share_lock_settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new share_lock_settings();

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

  export class share_lock_state {
    static encode(message: share_lock_state, writer: Writer): void {
      const unique_name_value = message.value;
      if (unique_name_value !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_value);
      }

      if (message.allowed_from != 0) {
        writer.uint32(16);
        writer.uint64(message.allowed_from);
      }

      if (message.allowed_until != 0) {
        writer.uint32(24);
        writer.uint64(message.allowed_until);
      }
    }

    static decode(reader: Reader, length: i32): share_lock_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new share_lock_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.value = reader.bytes();
            break;

          case 2:
            message.allowed_from = reader.uint64();
            break;

          case 3:
            message.allowed_until = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    value: Uint8Array | null;
    allowed_from: u64;
    allowed_until: u64;

    constructor(
      value: Uint8Array | null = null,
      allowed_from: u64 = 0,
      allowed_until: u64 = 0
    ) {
      this.value = value;
      this.allowed_from = allowed_from;
      this.allowed_until = allowed_until;
    }
  }

  export class share_lock_lock_arguments {
    static encode(message: share_lock_lock_arguments, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): share_lock_lock_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new share_lock_lock_arguments();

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

  @unmanaged
  export class paused_event {
    static encode(message: paused_event, writer: Writer): void {
      if (message.paused != false) {
        writer.uint32(8);
        writer.bool(message.paused);
      }
    }

    static decode(reader: Reader, length: i32): paused_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new paused_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.paused = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    paused: bool;

    constructor(paused: bool = false) {
      this.paused = paused;
    }
  }

  export class set_pool_fees_arguments {
    static encode(message: set_pool_fees_arguments, writer: Writer): void {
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

      if (message.fee_bps != 0) {
        writer.uint32(24);
        writer.uint32(message.fee_bps);
      }

      if (message.owner_share_bps != 0) {
        writer.uint32(32);
        writer.uint32(message.owner_share_bps);
      }
    }

    static decode(reader: Reader, length: i32): set_pool_fees_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new set_pool_fees_arguments();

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
            message.fee_bps = reader.uint32();
            break;

          case 4:
            message.owner_share_bps = reader.uint32();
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
    fee_bps: u32;
    owner_share_bps: u32;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      fee_bps: u32 = 0,
      owner_share_bps: u32 = 0
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.fee_bps = fee_bps;
      this.owner_share_bps = owner_share_bps;
    }
  }

  export class pool_fees_event {
    static encode(message: pool_fees_event, writer: Writer): void {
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

      if (message.old_fee_bps != 0) {
        writer.uint32(24);
        writer.uint32(message.old_fee_bps);
      }

      if (message.new_fee_bps != 0) {
        writer.uint32(32);
        writer.uint32(message.new_fee_bps);
      }

      if (message.old_owner_share_bps != 0) {
        writer.uint32(40);
        writer.uint32(message.old_owner_share_bps);
      }

      if (message.new_owner_share_bps != 0) {
        writer.uint32(48);
        writer.uint32(message.new_owner_share_bps);
      }
    }

    static decode(reader: Reader, length: i32): pool_fees_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pool_fees_event();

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
            message.old_fee_bps = reader.uint32();
            break;

          case 4:
            message.new_fee_bps = reader.uint32();
            break;

          case 5:
            message.old_owner_share_bps = reader.uint32();
            break;

          case 6:
            message.new_owner_share_bps = reader.uint32();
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
    old_fee_bps: u32;
    new_fee_bps: u32;
    old_owner_share_bps: u32;
    new_owner_share_bps: u32;

    constructor(
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      old_fee_bps: u32 = 0,
      new_fee_bps: u32 = 0,
      old_owner_share_bps: u32 = 0,
      new_owner_share_bps: u32 = 0
    ) {
      this.token_a = token_a;
      this.token_b = token_b;
      this.old_fee_bps = old_fee_bps;
      this.new_fee_bps = new_fee_bps;
      this.old_owner_share_bps = old_owner_share_bps;
      this.new_owner_share_bps = new_owner_share_bps;
    }
  }

  @unmanaged
  export class upgrade_delay_event {
    static encode(message: upgrade_delay_event, writer: Writer): void {
      if (message.enabled != false) {
        writer.uint32(8);
        writer.bool(message.enabled);
      }
    }

    static decode(reader: Reader, length: i32): upgrade_delay_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new upgrade_delay_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.enabled = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    enabled: bool;

    constructor(enabled: bool = false) {
      this.enabled = enabled;
    }
  }

  export class swap_exact_out_arguments {
    static encode(message: swap_exact_out_arguments, writer: Writer): void {
      const unique_name_from = message.from;
      if (unique_name_from !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_from);
      }

      const unique_name_token_in = message.token_in;
      if (unique_name_token_in !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_in);
      }

      const unique_name_token_out = message.token_out;
      if (unique_name_token_out !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_token_out);
      }

      if (message.amount_out != 0) {
        writer.uint32(32);
        writer.uint64(message.amount_out);
      }

      if (message.max_in != 0) {
        writer.uint32(40);
        writer.uint64(message.max_in);
      }

      const unique_name_receiver = message.receiver;
      if (unique_name_receiver !== null) {
        writer.uint32(50);
        writer.bytes(unique_name_receiver);
      }
    }

    static decode(reader: Reader, length: i32): swap_exact_out_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new swap_exact_out_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.from = reader.bytes();
            break;

          case 2:
            message.token_in = reader.bytes();
            break;

          case 3:
            message.token_out = reader.bytes();
            break;

          case 4:
            message.amount_out = reader.uint64();
            break;

          case 5:
            message.max_in = reader.uint64();
            break;

          case 6:
            message.receiver = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    from: Uint8Array | null;
    token_in: Uint8Array | null;
    token_out: Uint8Array | null;
    amount_out: u64;
    max_in: u64;
    receiver: Uint8Array | null;

    constructor(
      from: Uint8Array | null = null,
      token_in: Uint8Array | null = null,
      token_out: Uint8Array | null = null,
      amount_out: u64 = 0,
      max_in: u64 = 0,
      receiver: Uint8Array | null = null
    ) {
      this.from = from;
      this.token_in = token_in;
      this.token_out = token_out;
      this.amount_out = amount_out;
      this.max_in = max_in;
      this.receiver = receiver;
    }
  }

  export class quote_in_arguments {
    static encode(message: quote_in_arguments, writer: Writer): void {
      const unique_name_token_in = message.token_in;
      if (unique_name_token_in !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token_in);
      }

      const unique_name_token_out = message.token_out;
      if (unique_name_token_out !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token_out);
      }

      if (message.amount_out != 0) {
        writer.uint32(24);
        writer.uint64(message.amount_out);
      }
    }

    static decode(reader: Reader, length: i32): quote_in_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new quote_in_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token_in = reader.bytes();
            break;

          case 2:
            message.token_out = reader.bytes();
            break;

          case 3:
            message.amount_out = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token_in: Uint8Array | null;
    token_out: Uint8Array | null;
    amount_out: u64;

    constructor(
      token_in: Uint8Array | null = null,
      token_out: Uint8Array | null = null,
      amount_out: u64 = 0
    ) {
      this.token_in = token_in;
      this.token_out = token_out;
      this.amount_out = amount_out;
    }
  }

  @unmanaged
  export class oracle_object {
    static encode(message: oracle_object, writer: Writer): void {
      if (message.price_a_hi != 0) {
        writer.uint32(8);
        writer.uint64(message.price_a_hi);
      }

      if (message.price_a_lo != 0) {
        writer.uint32(16);
        writer.uint64(message.price_a_lo);
      }

      if (message.price_b_hi != 0) {
        writer.uint32(24);
        writer.uint64(message.price_b_hi);
      }

      if (message.price_b_lo != 0) {
        writer.uint32(32);
        writer.uint64(message.price_b_lo);
      }

      if (message.time_s != 0) {
        writer.uint32(40);
        writer.uint64(message.time_s);
      }
    }

    static decode(reader: Reader, length: i32): oracle_object {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new oracle_object();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.price_a_hi = reader.uint64();
            break;

          case 2:
            message.price_a_lo = reader.uint64();
            break;

          case 3:
            message.price_b_hi = reader.uint64();
            break;

          case 4:
            message.price_b_lo = reader.uint64();
            break;

          case 5:
            message.time_s = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    price_a_hi: u64;
    price_a_lo: u64;
    price_b_hi: u64;
    price_b_lo: u64;
    time_s: u64;

    constructor(
      price_a_hi: u64 = 0,
      price_a_lo: u64 = 0,
      price_b_hi: u64 = 0,
      price_b_lo: u64 = 0,
      time_s: u64 = 0
    ) {
      this.price_a_hi = price_a_hi;
      this.price_a_lo = price_a_lo;
      this.price_b_hi = price_b_hi;
      this.price_b_lo = price_b_lo;
      this.time_s = time_s;
    }
  }

  export class exit_liquidity_arguments {
    static encode(message: exit_liquidity_arguments, writer: Writer): void {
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

      if (message.min_a != 0) {
        writer.uint32(40);
        writer.uint64(message.min_a);
      }

      if (message.min_b != 0) {
        writer.uint32(48);
        writer.uint64(message.min_b);
      }

      const unique_name_hold_token = message.hold_token;
      if (unique_name_hold_token !== null) {
        writer.uint32(58);
        writer.bytes(unique_name_hold_token);
      }
    }

    static decode(reader: Reader, length: i32): exit_liquidity_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new exit_liquidity_arguments();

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
            message.min_a = reader.uint64();
            break;

          case 6:
            message.min_b = reader.uint64();
            break;

          case 7:
            message.hold_token = reader.bytes();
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
    min_a: u64;
    min_b: u64;
    hold_token: Uint8Array | null;

    constructor(
      from: Uint8Array | null = null,
      token_a: Uint8Array | null = null,
      token_b: Uint8Array | null = null,
      shares: u64 = 0,
      min_a: u64 = 0,
      min_b: u64 = 0,
      hold_token: Uint8Array | null = null
    ) {
      this.from = from;
      this.token_a = token_a;
      this.token_b = token_b;
      this.shares = shares;
      this.min_a = min_a;
      this.min_b = min_b;
      this.hold_token = hold_token;
    }
  }

  export class claimable_arguments {
    static encode(message: claimable_arguments, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_account);
      }
    }

    static decode(reader: Reader, length: i32): claimable_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new claimable_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.account = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    account: Uint8Array | null;

    constructor(
      token: Uint8Array | null = null,
      account: Uint8Array | null = null
    ) {
      this.token = token;
      this.account = account;
    }
  }

  export class claim_balance_arguments {
    static encode(message: claim_balance_arguments, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_account);
      }

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_to);
      }
    }

    static decode(reader: Reader, length: i32): claim_balance_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new claim_balance_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.account = reader.bytes();
            break;

          case 3:
            message.to = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    account: Uint8Array | null;
    to: Uint8Array | null;

    constructor(
      token: Uint8Array | null = null,
      account: Uint8Array | null = null,
      to: Uint8Array | null = null
    ) {
      this.token = token;
      this.account = account;
      this.to = to;
    }
  }

  export class claimable_event {
    static encode(message: claimable_event, writer: Writer): void {
      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_account);
      }

      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_token);
      }

      if (message.amount != 0) {
        writer.uint32(24);
        writer.uint64(message.amount);
      }

      if (message.credited != false) {
        writer.uint32(32);
        writer.bool(message.credited);
      }

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(42);
        writer.bytes(unique_name_to);
      }
    }

    static decode(reader: Reader, length: i32): claimable_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new claimable_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.account = reader.bytes();
            break;

          case 2:
            message.token = reader.bytes();
            break;

          case 3:
            message.amount = reader.uint64();
            break;

          case 4:
            message.credited = reader.bool();
            break;

          case 5:
            message.to = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    account: Uint8Array | null;
    token: Uint8Array | null;
    amount: u64;
    credited: bool;
    to: Uint8Array | null;

    constructor(
      account: Uint8Array | null = null,
      token: Uint8Array | null = null,
      amount: u64 = 0,
      credited: bool = false,
      to: Uint8Array | null = null
    ) {
      this.account = account;
      this.token = token;
      this.amount = amount;
      this.credited = credited;
      this.to = to;
    }
  }

  export class propose_owner_arguments {
    static encode(message: propose_owner_arguments, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }
    }

    static decode(reader: Reader, length: i32): propose_owner_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new propose_owner_arguments();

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

  export class owner_event {
    static encode(message: owner_event, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      const unique_name_pending = message.pending;
      if (unique_name_pending !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_pending);
      }
    }

    static decode(reader: Reader, length: i32): owner_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new owner_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.pending = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    pending: Uint8Array | null;

    constructor(
      owner: Uint8Array | null = null,
      pending: Uint8Array | null = null
    ) {
      this.owner = owner;
      this.pending = pending;
    }
  }

  export class transfer_shares_arguments {
    static encode(message: transfer_shares_arguments, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): transfer_shares_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new transfer_shares_arguments();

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

  export class shares_transfer_event {
    static encode(message: shares_transfer_event, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): shares_transfer_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new shares_transfer_event();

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

  @unmanaged
  export class limits {
    static encode(message: limits, writer: Writer): void {
      if (message.outflow_bps != 0) {
        writer.uint32(8);
        writer.uint32(message.outflow_bps);
      }

      if (message.price_bps != 0) {
        writer.uint32(16);
        writer.uint32(message.price_bps);
      }

      if (message.window_s != 0) {
        writer.uint32(24);
        writer.uint64(message.window_s);
      }

      if (message.set_at_s != 0) {
        writer.uint32(32);
        writer.uint64(message.set_at_s);
      }
    }

    static decode(reader: Reader, length: i32): limits {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new limits();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.outflow_bps = reader.uint32();
            break;

          case 2:
            message.price_bps = reader.uint32();
            break;

          case 3:
            message.window_s = reader.uint64();
            break;

          case 4:
            message.set_at_s = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    outflow_bps: u32;
    price_bps: u32;
    window_s: u64;
    set_at_s: u64;

    constructor(
      outflow_bps: u32 = 0,
      price_bps: u32 = 0,
      window_s: u64 = 0,
      set_at_s: u64 = 0
    ) {
      this.outflow_bps = outflow_bps;
      this.price_bps = price_bps;
      this.window_s = window_s;
      this.set_at_s = set_at_s;
    }
  }

  @unmanaged
  export class limit_state {
    static encode(message: limit_state, writer: Writer): void {
      if (message.start_s != 0) {
        writer.uint32(8);
        writer.uint64(message.start_s);
      }

      if (message.ref_a != 0) {
        writer.uint32(16);
        writer.uint64(message.ref_a);
      }

      if (message.ref_b != 0) {
        writer.uint32(24);
        writer.uint64(message.ref_b);
      }

      if (message.ref_shares != 0) {
        writer.uint32(32);
        writer.uint64(message.ref_shares);
      }
    }

    static decode(reader: Reader, length: i32): limit_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new limit_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.start_s = reader.uint64();
            break;

          case 2:
            message.ref_a = reader.uint64();
            break;

          case 3:
            message.ref_b = reader.uint64();
            break;

          case 4:
            message.ref_shares = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    start_s: u64;
    ref_a: u64;
    ref_b: u64;
    ref_shares: u64;

    constructor(
      start_s: u64 = 0,
      ref_a: u64 = 0,
      ref_b: u64 = 0,
      ref_shares: u64 = 0
    ) {
      this.start_s = start_s;
      this.ref_a = ref_a;
      this.ref_b = ref_b;
      this.ref_shares = ref_shares;
    }
  }

  export class token_pause_arguments {
    static encode(message: token_pause_arguments, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      if (message.value != false) {
        writer.uint32(16);
        writer.bool(message.value);
      }
    }

    static decode(reader: Reader, length: i32): token_pause_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_pause_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.value = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    value: bool;

    constructor(token: Uint8Array | null = null, value: bool = false) {
      this.token = token;
      this.value = value;
    }
  }

  export class token_arguments {
    static encode(message: token_arguments, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }
    }

    static decode(reader: Reader, length: i32): token_arguments {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_arguments();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;

    constructor(token: Uint8Array | null = null) {
      this.token = token;
    }
  }

  export class token_paused_event {
    static encode(message: token_paused_event, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      if (message.value != false) {
        writer.uint32(16);
        writer.bool(message.value);
      }

      const unique_name_by = message.by;
      if (unique_name_by !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_by);
      }
    }

    static decode(reader: Reader, length: i32): token_paused_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_paused_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.value = reader.bool();
            break;

          case 3:
            message.by = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    value: bool;
    by: Uint8Array | null;

    constructor(
      token: Uint8Array | null = null,
      value: bool = false,
      by: Uint8Array | null = null
    ) {
      this.token = token;
      this.value = value;
      this.by = by;
    }
  }
}
