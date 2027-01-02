import { Writer, Reader } from "as-proto";

export namespace escrow {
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

  export class balance_of_args {
    static encode(message: balance_of_args, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }
    }

    static decode(reader: Reader, length: i32): balance_of_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new balance_of_args();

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

  export class transfer_args {
    static encode(message: transfer_args, writer: Writer): void {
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

      const unique_name_memo = message.memo;
      if (unique_name_memo !== null) {
        writer.uint32(34);
        writer.string(unique_name_memo);
      }
    }

    static decode(reader: Reader, length: i32): transfer_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new transfer_args();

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

          case 4:
            message.memo = reader.string();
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
    memo: string | null;

    constructor(
      from: Uint8Array | null = null,
      to: Uint8Array | null = null,
      value: u64 = 0,
      memo: string | null = null
    ) {
      this.from = from;
      this.to = to;
      this.value = value;
      this.memo = memo;
    }
  }

  export class fee_cap {
    static encode(message: fee_cap, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      if (message.cap != 0) {
        writer.uint32(16);
        writer.uint64(message.cap);
      }
    }

    static decode(reader: Reader, length: i32): fee_cap {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new fee_cap();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.cap = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    token: Uint8Array | null;
    cap: u64;

    constructor(token: Uint8Array | null = null, cap: u64 = 0) {
      this.token = token;
      this.cap = cap;
    }
  }

  export class fee_settings {
    static encode(message: fee_settings, writer: Writer): void {
      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_fee_to);
      }

      if (message.fee_bps != 0) {
        writer.uint32(16);
        writer.uint32(message.fee_bps);
      }

      const unique_name_caps = message.caps;
      for (let i = 0; i < unique_name_caps.length; ++i) {
        writer.uint32(26);
        writer.fork();
        fee_cap.encode(unique_name_caps[i], writer);
        writer.ldelim();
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
            message.fee_bps = reader.uint32();
            break;

          case 3:
            message.caps.push(fee_cap.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_to: Uint8Array | null;
    fee_bps: u32;
    caps: Array<fee_cap>;

    constructor(
      fee_to: Uint8Array | null = null,
      fee_bps: u32 = 0,
      caps: Array<fee_cap> = []
    ) {
      this.fee_to = fee_to;
      this.fee_bps = fee_bps;
      this.caps = caps;
    }
  }

  export class pending_settings {
    static encode(message: pending_settings, writer: Writer): void {
      const unique_name_settings = message.settings;
      if (unique_name_settings !== null) {
        writer.uint32(10);
        writer.fork();
        fee_settings.encode(unique_name_settings, writer);
        writer.ldelim();
      }

      if (message.effective_at != 0) {
        writer.uint32(16);
        writer.uint64(message.effective_at);
      }
    }

    static decode(reader: Reader, length: i32): pending_settings {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pending_settings();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.settings = fee_settings.decode(reader, reader.uint32());
            break;

          case 2:
            message.effective_at = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    settings: fee_settings | null;
    effective_at: u64;

    constructor(settings: fee_settings | null = null, effective_at: u64 = 0) {
      this.settings = settings;
      this.effective_at = effective_at;
    }
  }

  export class settings_info {
    static encode(message: settings_info, writer: Writer): void {
      const unique_name_current = message.current;
      if (unique_name_current !== null) {
        writer.uint32(10);
        writer.fork();
        fee_settings.encode(unique_name_current, writer);
        writer.ldelim();
      }

      const unique_name_pending = message.pending;
      if (unique_name_pending !== null) {
        writer.uint32(18);
        writer.fork();
        fee_settings.encode(unique_name_pending, writer);
        writer.ldelim();
      }

      if (message.effective_at != 0) {
        writer.uint32(24);
        writer.uint64(message.effective_at);
      }
    }

    static decode(reader: Reader, length: i32): settings_info {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings_info();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.current = fee_settings.decode(reader, reader.uint32());
            break;

          case 2:
            message.pending = fee_settings.decode(reader, reader.uint32());
            break;

          case 3:
            message.effective_at = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    current: fee_settings | null;
    pending: fee_settings | null;
    effective_at: u64;

    constructor(
      current: fee_settings | null = null,
      pending: fee_settings | null = null,
      effective_at: u64 = 0
    ) {
      this.current = current;
      this.pending = pending;
      this.effective_at = effective_at;
    }
  }

  export class settings_event {
    static encode(message: settings_event, writer: Writer): void {
      const unique_name_settings = message.settings;
      if (unique_name_settings !== null) {
        writer.uint32(10);
        writer.fork();
        fee_settings.encode(unique_name_settings, writer);
        writer.ldelim();
      }

      if (message.effective_at != 0) {
        writer.uint32(16);
        writer.uint64(message.effective_at);
      }

      if (message.cancelled != false) {
        writer.uint32(24);
        writer.bool(message.cancelled);
      }
    }

    static decode(reader: Reader, length: i32): settings_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new settings_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.settings = fee_settings.decode(reader, reader.uint32());
            break;

          case 2:
            message.effective_at = reader.uint64();
            break;

          case 3:
            message.cancelled = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    settings: fee_settings | null;
    effective_at: u64;
    cancelled: bool;

    constructor(
      settings: fee_settings | null = null,
      effective_at: u64 = 0,
      cancelled: bool = false
    ) {
      this.settings = settings;
      this.effective_at = effective_at;
      this.cancelled = cancelled;
    }
  }

  export class initialize_args {
    static encode(message: initialize_args, writer: Writer): void {
      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_owner);
      }

      const unique_name_settings = message.settings;
      if (unique_name_settings !== null) {
        writer.uint32(18);
        writer.fork();
        fee_settings.encode(unique_name_settings, writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): initialize_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new initialize_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.owner = reader.bytes();
            break;

          case 2:
            message.settings = fee_settings.decode(reader, reader.uint32());
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    owner: Uint8Array | null;
    settings: fee_settings | null;

    constructor(
      owner: Uint8Array | null = null,
      settings: fee_settings | null = null
    ) {
      this.owner = owner;
      this.settings = settings;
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

  @unmanaged
  export class pause_args {
    static encode(message: pause_args, writer: Writer): void {
      if (message.value != false) {
        writer.uint32(8);
        writer.bool(message.value);
      }
    }

    static decode(reader: Reader, length: i32): pause_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pause_args();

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

  export class token_pause_args {
    static encode(message: token_pause_args, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): token_pause_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new token_pause_args();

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

  export class pause_event {
    static encode(message: pause_event, writer: Writer): void {
      const unique_name_token = message.token;
      if (unique_name_token !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_token);
      }

      if (message.paused != false) {
        writer.uint32(16);
        writer.bool(message.paused);
      }

      const unique_name_by = message.by;
      if (unique_name_by !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_by);
      }
    }

    static decode(reader: Reader, length: i32): pause_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new pause_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.token = reader.bytes();
            break;

          case 2:
            message.paused = reader.bool();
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
    paused: bool;
    by: Uint8Array | null;

    constructor(
      token: Uint8Array | null = null,
      paused: bool = false,
      by: Uint8Array | null = null
    ) {
      this.token = token;
      this.paused = paused;
      this.by = by;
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

      if (message.authorizes_call_contract != false) {
        writer.uint32(24);
        writer.bool(message.authorizes_call_contract);
      }

      if (message.authorizes_transaction_application != false) {
        writer.uint32(32);
        writer.bool(message.authorizes_transaction_application);
      }

      if (message.authorizes_upload_contract != false) {
        writer.uint32(40);
        writer.bool(message.authorizes_upload_contract);
      }

      if (message.next_announce_at != 0) {
        writer.uint32(48);
        writer.uint64(message.next_announce_at);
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

          case 3:
            message.authorizes_call_contract = reader.bool();
            break;

          case 4:
            message.authorizes_transaction_application = reader.bool();
            break;

          case 5:
            message.authorizes_upload_contract = reader.bool();
            break;

          case 6:
            message.next_announce_at = reader.uint64();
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
    authorizes_call_contract: bool;
    authorizes_transaction_application: bool;
    authorizes_upload_contract: bool;
    next_announce_at: u64;

    constructor(
      announced_at: u64 = 0,
      code_sha256: Uint8Array | null = null,
      authorizes_call_contract: bool = false,
      authorizes_transaction_application: bool = false,
      authorizes_upload_contract: bool = false,
      next_announce_at: u64 = 0
    ) {
      this.announced_at = announced_at;
      this.code_sha256 = code_sha256;
      this.authorizes_call_contract = authorizes_call_contract;
      this.authorizes_transaction_application =
        authorizes_transaction_application;
      this.authorizes_upload_contract = authorizes_upload_contract;
      this.next_announce_at = next_announce_at;
    }
  }

  export class announce_upgrade_args {
    static encode(message: announce_upgrade_args, writer: Writer): void {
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

    static decode(reader: Reader, length: i32): announce_upgrade_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new announce_upgrade_args();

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

      if (message.authorizes_call_contract != false) {
        writer.uint32(48);
        writer.bool(message.authorizes_call_contract);
      }

      if (message.authorizes_transaction_application != false) {
        writer.uint32(56);
        writer.bool(message.authorizes_transaction_application);
      }

      if (message.authorizes_upload_contract != false) {
        writer.uint32(64);
        writer.bool(message.authorizes_upload_contract);
      }

      if (message.next_announce_at != 0) {
        writer.uint32(72);
        writer.uint64(message.next_announce_at);
      }

      if (message.applied != false) {
        writer.uint32(80);
        writer.bool(message.applied);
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

          case 6:
            message.authorizes_call_contract = reader.bool();
            break;

          case 7:
            message.authorizes_transaction_application = reader.bool();
            break;

          case 8:
            message.authorizes_upload_contract = reader.bool();
            break;

          case 9:
            message.next_announce_at = reader.uint64();
            break;

          case 10:
            message.applied = reader.bool();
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
    authorizes_call_contract: bool;
    authorizes_transaction_application: bool;
    authorizes_upload_contract: bool;
    next_announce_at: u64;
    applied: bool;

    constructor(
      announced_at: u64 = 0,
      allowed_from: u64 = 0,
      allowed_until: u64 = 0,
      cancelled: bool = false,
      code_sha256: Uint8Array | null = null,
      authorizes_call_contract: bool = false,
      authorizes_transaction_application: bool = false,
      authorizes_upload_contract: bool = false,
      next_announce_at: u64 = 0,
      applied: bool = false
    ) {
      this.announced_at = announced_at;
      this.allowed_from = allowed_from;
      this.allowed_until = allowed_until;
      this.cancelled = cancelled;
      this.code_sha256 = code_sha256;
      this.authorizes_call_contract = authorizes_call_contract;
      this.authorizes_transaction_application =
        authorizes_transaction_application;
      this.authorizes_upload_contract = authorizes_upload_contract;
      this.next_announce_at = next_announce_at;
      this.applied = applied;
    }
  }

  export class park_args {
    static encode(message: park_args, writer: Writer): void {
      const unique_name_deals = message.deals;
      for (let i = 0; i < unique_name_deals.length; ++i) {
        writer.uint32(10);
        writer.fork();
        deal_id_args.encode(unique_name_deals[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): park_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new park_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.deals.push(deal_id_args.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    deals: Array<deal_id_args>;

    constructor(deals: Array<deal_id_args> = []) {
      this.deals = deals;
    }
  }

  @unmanaged
  export class parked_state {
    static encode(message: parked_state, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.count != 0) {
        writer.uint32(16);
        writer.uint64(message.count);
      }

      if (message.last_at != 0) {
        writer.uint32(24);
        writer.uint64(message.last_at);
      }
    }

    static decode(reader: Reader, length: i32): parked_state {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new parked_state();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.count = reader.uint64();
            break;

          case 3:
            message.last_at = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    count: u64;
    last_at: u64;

    constructor(announced_at: u64 = 0, count: u64 = 0, last_at: u64 = 0) {
      this.announced_at = announced_at;
      this.count = count;
      this.last_at = last_at;
    }
  }

  @unmanaged
  export class parked_deal {
    static encode(message: parked_deal, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.round != 0) {
        writer.uint32(16);
        writer.uint64(message.round);
      }
    }

    static decode(reader: Reader, length: i32): parked_deal {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new parked_deal();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.round = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    round: u64;

    constructor(announced_at: u64 = 0, round: u64 = 0) {
      this.announced_at = announced_at;
      this.round = round;
    }
  }

  @unmanaged
  export class parked_token {
    static encode(message: parked_token, writer: Writer): void {
      if (message.announced_at != 0) {
        writer.uint32(8);
        writer.uint64(message.announced_at);
      }

      if (message.count != 0) {
        writer.uint32(16);
        writer.uint64(message.count);
      }

      if (message.round != 0) {
        writer.uint32(24);
        writer.uint64(message.round);
      }
    }

    static decode(reader: Reader, length: i32): parked_token {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new parked_token();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.announced_at = reader.uint64();
            break;

          case 2:
            message.count = reader.uint64();
            break;

          case 3:
            message.round = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    announced_at: u64;
    count: u64;
    round: u64;

    constructor(announced_at: u64 = 0, count: u64 = 0, round: u64 = 0) {
      this.announced_at = announced_at;
      this.count = count;
      this.round = round;
    }
  }

  export class parked_event {
    static encode(message: parked_event, writer: Writer): void {
      const unique_name_deals = message.deals;
      for (let i = 0; i < unique_name_deals.length; ++i) {
        writer.uint32(10);
        writer.fork();
        deal_id_args.encode(unique_name_deals[i], writer);
        writer.ldelim();
      }

      const unique_name_by = message.by;
      if (unique_name_by !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_by);
      }

      if (message.announced_at != 0) {
        writer.uint32(24);
        writer.uint64(message.announced_at);
      }

      if (message.upload_from != 0) {
        writer.uint32(32);
        writer.uint64(message.upload_from);
      }
    }

    static decode(reader: Reader, length: i32): parked_event {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new parked_event();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.deals.push(deal_id_args.decode(reader, reader.uint32()));
            break;

          case 2:
            message.by = reader.bytes();
            break;

          case 3:
            message.announced_at = reader.uint64();
            break;

          case 4:
            message.upload_from = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    deals: Array<deal_id_args>;
    by: Uint8Array | null;
    announced_at: u64;
    upload_from: u64;

    constructor(
      deals: Array<deal_id_args> = [],
      by: Uint8Array | null = null,
      announced_at: u64 = 0,
      upload_from: u64 = 0
    ) {
      this.deals = deals;
      this.by = by;
      this.announced_at = announced_at;
      this.upload_from = upload_from;
    }
  }

  export class create_args {
    static encode(message: create_args, writer: Writer): void {
      const unique_name_maker = message.maker;
      if (unique_name_maker !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_maker);
      }

      const unique_name_taker = message.taker;
      if (unique_name_taker !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_taker);
      }

      const unique_name_give_token = message.give_token;
      if (unique_name_give_token !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_give_token);
      }

      if (message.give_amount != 0) {
        writer.uint32(32);
        writer.uint64(message.give_amount);
      }

      const unique_name_get_token = message.get_token;
      if (unique_name_get_token !== null) {
        writer.uint32(42);
        writer.bytes(unique_name_get_token);
      }

      if (message.get_amount != 0) {
        writer.uint32(48);
        writer.uint64(message.get_amount);
      }

      if (message.deadline != 0) {
        writer.uint32(56);
        writer.uint64(message.deadline);
      }

      const unique_name_note = message.note;
      if (unique_name_note !== null) {
        writer.uint32(66);
        writer.string(unique_name_note);
      }
    }

    static decode(reader: Reader, length: i32): create_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new create_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.maker = reader.bytes();
            break;

          case 2:
            message.taker = reader.bytes();
            break;

          case 3:
            message.give_token = reader.bytes();
            break;

          case 4:
            message.give_amount = reader.uint64();
            break;

          case 5:
            message.get_token = reader.bytes();
            break;

          case 6:
            message.get_amount = reader.uint64();
            break;

          case 7:
            message.deadline = reader.uint64();
            break;

          case 8:
            message.note = reader.string();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    maker: Uint8Array | null;
    taker: Uint8Array | null;
    give_token: Uint8Array | null;
    give_amount: u64;
    get_token: Uint8Array | null;
    get_amount: u64;
    deadline: u64;
    note: string | null;

    constructor(
      maker: Uint8Array | null = null,
      taker: Uint8Array | null = null,
      give_token: Uint8Array | null = null,
      give_amount: u64 = 0,
      get_token: Uint8Array | null = null,
      get_amount: u64 = 0,
      deadline: u64 = 0,
      note: string | null = null
    ) {
      this.maker = maker;
      this.taker = taker;
      this.give_token = give_token;
      this.give_amount = give_amount;
      this.get_token = get_token;
      this.get_amount = get_amount;
      this.deadline = deadline;
      this.note = note;
    }
  }

  export class deal {
    static encode(message: deal, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_maker = message.maker;
      if (unique_name_maker !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_maker);
      }

      const unique_name_taker = message.taker;
      if (unique_name_taker !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_taker);
      }

      const unique_name_give_token = message.give_token;
      if (unique_name_give_token !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_give_token);
      }

      if (message.give_amount != 0) {
        writer.uint32(40);
        writer.uint64(message.give_amount);
      }

      const unique_name_get_token = message.get_token;
      if (unique_name_get_token !== null) {
        writer.uint32(50);
        writer.bytes(unique_name_get_token);
      }

      if (message.get_amount != 0) {
        writer.uint32(56);
        writer.uint64(message.get_amount);
      }

      if (message.deadline != 0) {
        writer.uint32(64);
        writer.uint64(message.deadline);
      }

      const unique_name_note = message.note;
      if (unique_name_note !== null) {
        writer.uint32(74);
        writer.string(unique_name_note);
      }

      if (message.state != 0) {
        writer.uint32(80);
        writer.uint32(message.state);
      }

      if (message.created_at != 0) {
        writer.uint32(88);
        writer.uint64(message.created_at);
      }

      if (message.closed_at != 0) {
        writer.uint32(96);
        writer.uint64(message.closed_at);
      }

      const unique_name_taken_by = message.taken_by;
      if (unique_name_taken_by !== null) {
        writer.uint32(106);
        writer.bytes(unique_name_taken_by);
      }

      const unique_name_cancelled_to = message.cancelled_to;
      if (unique_name_cancelled_to !== null) {
        writer.uint32(114);
        writer.bytes(unique_name_cancelled_to);
      }

      if (message.fee_give != 0) {
        writer.uint32(120);
        writer.uint64(message.fee_give);
      }

      if (message.fee_get != 0) {
        writer.uint32(128);
        writer.uint64(message.fee_get);
      }

      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(138);
        writer.bytes(unique_name_fee_to);
      }
    }

    static decode(reader: Reader, length: i32): deal {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new deal();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.maker = reader.bytes();
            break;

          case 3:
            message.taker = reader.bytes();
            break;

          case 4:
            message.give_token = reader.bytes();
            break;

          case 5:
            message.give_amount = reader.uint64();
            break;

          case 6:
            message.get_token = reader.bytes();
            break;

          case 7:
            message.get_amount = reader.uint64();
            break;

          case 8:
            message.deadline = reader.uint64();
            break;

          case 9:
            message.note = reader.string();
            break;

          case 10:
            message.state = reader.uint32();
            break;

          case 11:
            message.created_at = reader.uint64();
            break;

          case 12:
            message.closed_at = reader.uint64();
            break;

          case 13:
            message.taken_by = reader.bytes();
            break;

          case 14:
            message.cancelled_to = reader.bytes();
            break;

          case 15:
            message.fee_give = reader.uint64();
            break;

          case 16:
            message.fee_get = reader.uint64();
            break;

          case 17:
            message.fee_to = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    maker: Uint8Array | null;
    taker: Uint8Array | null;
    give_token: Uint8Array | null;
    give_amount: u64;
    get_token: Uint8Array | null;
    get_amount: u64;
    deadline: u64;
    note: string | null;
    state: u32;
    created_at: u64;
    closed_at: u64;
    taken_by: Uint8Array | null;
    cancelled_to: Uint8Array | null;
    fee_give: u64;
    fee_get: u64;
    fee_to: Uint8Array | null;

    constructor(
      id: u64 = 0,
      maker: Uint8Array | null = null,
      taker: Uint8Array | null = null,
      give_token: Uint8Array | null = null,
      give_amount: u64 = 0,
      get_token: Uint8Array | null = null,
      get_amount: u64 = 0,
      deadline: u64 = 0,
      note: string | null = null,
      state: u32 = 0,
      created_at: u64 = 0,
      closed_at: u64 = 0,
      taken_by: Uint8Array | null = null,
      cancelled_to: Uint8Array | null = null,
      fee_give: u64 = 0,
      fee_get: u64 = 0,
      fee_to: Uint8Array | null = null
    ) {
      this.id = id;
      this.maker = maker;
      this.taker = taker;
      this.give_token = give_token;
      this.give_amount = give_amount;
      this.get_token = get_token;
      this.get_amount = get_amount;
      this.deadline = deadline;
      this.note = note;
      this.state = state;
      this.created_at = created_at;
      this.closed_at = closed_at;
      this.taken_by = taken_by;
      this.cancelled_to = cancelled_to;
      this.fee_give = fee_give;
      this.fee_get = fee_get;
      this.fee_to = fee_to;
    }
  }

  export class take_args {
    static encode(message: take_args, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_taker = message.taker;
      if (unique_name_taker !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_taker);
      }

      const unique_name_give_token = message.give_token;
      if (unique_name_give_token !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_give_token);
      }

      if (message.give_amount != 0) {
        writer.uint32(32);
        writer.uint64(message.give_amount);
      }

      const unique_name_get_token = message.get_token;
      if (unique_name_get_token !== null) {
        writer.uint32(42);
        writer.bytes(unique_name_get_token);
      }

      if (message.get_amount != 0) {
        writer.uint32(48);
        writer.uint64(message.get_amount);
      }

      const unique_name_maker = message.maker;
      if (unique_name_maker !== null) {
        writer.uint32(58);
        writer.bytes(unique_name_maker);
      }

      if (message.fee_give != 0) {
        writer.uint32(64);
        writer.uint64(message.fee_give);
      }

      if (message.fee_get != 0) {
        writer.uint32(72);
        writer.uint64(message.fee_get);
      }
    }

    static decode(reader: Reader, length: i32): take_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new take_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.taker = reader.bytes();
            break;

          case 3:
            message.give_token = reader.bytes();
            break;

          case 4:
            message.give_amount = reader.uint64();
            break;

          case 5:
            message.get_token = reader.bytes();
            break;

          case 6:
            message.get_amount = reader.uint64();
            break;

          case 7:
            message.maker = reader.bytes();
            break;

          case 8:
            message.fee_give = reader.uint64();
            break;

          case 9:
            message.fee_get = reader.uint64();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    taker: Uint8Array | null;
    give_token: Uint8Array | null;
    give_amount: u64;
    get_token: Uint8Array | null;
    get_amount: u64;
    maker: Uint8Array | null;
    fee_give: u64;
    fee_get: u64;

    constructor(
      id: u64 = 0,
      taker: Uint8Array | null = null,
      give_token: Uint8Array | null = null,
      give_amount: u64 = 0,
      get_token: Uint8Array | null = null,
      get_amount: u64 = 0,
      maker: Uint8Array | null = null,
      fee_give: u64 = 0,
      fee_get: u64 = 0
    ) {
      this.id = id;
      this.taker = taker;
      this.give_token = give_token;
      this.give_amount = give_amount;
      this.get_token = get_token;
      this.get_amount = get_amount;
      this.maker = maker;
      this.fee_give = fee_give;
      this.fee_get = fee_get;
    }
  }

  export class take_fees_args {
    static encode(message: take_fees_args, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_taker = message.taker;
      if (unique_name_taker !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_taker);
      }
    }

    static decode(reader: Reader, length: i32): take_fees_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new take_fees_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.taker = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    taker: Uint8Array | null;

    constructor(id: u64 = 0, taker: Uint8Array | null = null) {
      this.id = id;
      this.taker = taker;
    }
  }

  export class take_fees {
    static encode(message: take_fees, writer: Writer): void {
      if (message.fee_give != 0) {
        writer.uint32(8);
        writer.uint64(message.fee_give);
      }

      if (message.fee_get != 0) {
        writer.uint32(16);
        writer.uint64(message.fee_get);
      }

      const unique_name_fee_to = message.fee_to;
      if (unique_name_fee_to !== null) {
        writer.uint32(26);
        writer.bytes(unique_name_fee_to);
      }
    }

    static decode(reader: Reader, length: i32): take_fees {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new take_fees();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.fee_give = reader.uint64();
            break;

          case 2:
            message.fee_get = reader.uint64();
            break;

          case 3:
            message.fee_to = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    fee_give: u64;
    fee_get: u64;
    fee_to: Uint8Array | null;

    constructor(
      fee_give: u64 = 0,
      fee_get: u64 = 0,
      fee_to: Uint8Array | null = null
    ) {
      this.fee_give = fee_give;
      this.fee_get = fee_get;
      this.fee_to = fee_to;
    }
  }

  @unmanaged
  export class deal_id_args {
    static encode(message: deal_id_args, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }
    }

    static decode(reader: Reader, length: i32): deal_id_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new deal_id_args();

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

  export class cancel_to_args {
    static encode(message: cancel_to_args, writer: Writer): void {
      if (message.id != 0) {
        writer.uint32(8);
        writer.uint64(message.id);
      }

      const unique_name_to = message.to;
      if (unique_name_to !== null) {
        writer.uint32(18);
        writer.bytes(unique_name_to);
      }
    }

    static decode(reader: Reader, length: i32): cancel_to_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new cancel_to_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.id = reader.uint64();
            break;

          case 2:
            message.to = reader.bytes();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    id: u64;
    to: Uint8Array | null;

    constructor(id: u64 = 0, to: Uint8Array | null = null) {
      this.id = id;
      this.to = to;
    }
  }

  @unmanaged
  export class list_args {
    static encode(message: list_args, writer: Writer): void {
      if (message.start != 0) {
        writer.uint32(8);
        writer.uint64(message.start);
      }

      if (message.limit != 0) {
        writer.uint32(16);
        writer.uint32(message.limit);
      }

      if (message.descending != false) {
        writer.uint32(24);
        writer.bool(message.descending);
      }
    }

    static decode(reader: Reader, length: i32): list_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new list_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.start = reader.uint64();
            break;

          case 2:
            message.limit = reader.uint32();
            break;

          case 3:
            message.descending = reader.bool();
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
    descending: bool;

    constructor(start: u64 = 0, limit: u32 = 0, descending: bool = false) {
      this.start = start;
      this.limit = limit;
      this.descending = descending;
    }
  }

  export class account_list_args {
    static encode(message: account_list_args, writer: Writer): void {
      const unique_name_account = message.account;
      if (unique_name_account !== null) {
        writer.uint32(10);
        writer.bytes(unique_name_account);
      }

      if (message.start != 0) {
        writer.uint32(16);
        writer.uint64(message.start);
      }

      if (message.limit != 0) {
        writer.uint32(24);
        writer.uint32(message.limit);
      }

      if (message.descending != false) {
        writer.uint32(32);
        writer.bool(message.descending);
      }
    }

    static decode(reader: Reader, length: i32): account_list_args {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new account_list_args();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.account = reader.bytes();
            break;

          case 2:
            message.start = reader.uint64();
            break;

          case 3:
            message.limit = reader.uint32();
            break;

          case 4:
            message.descending = reader.bool();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    account: Uint8Array | null;
    start: u64;
    limit: u32;
    descending: bool;

    constructor(
      account: Uint8Array | null = null,
      start: u64 = 0,
      limit: u32 = 0,
      descending: bool = false
    ) {
      this.account = account;
      this.start = start;
      this.limit = limit;
      this.descending = descending;
    }
  }

  export class deals {
    static encode(message: deals, writer: Writer): void {
      const unique_name_deals = message.deals;
      for (let i = 0; i < unique_name_deals.length; ++i) {
        writer.uint32(10);
        writer.fork();
        deal.encode(unique_name_deals[i], writer);
        writer.ldelim();
      }
    }

    static decode(reader: Reader, length: i32): deals {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new deals();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.deals.push(deal.decode(reader, reader.uint32()));
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    deals: Array<deal>;

    constructor(deals: Array<deal> = []) {
      this.deals = deals;
    }
  }

  export class info {
    static encode(message: info, writer: Writer): void {
      const unique_name_template = message.template;
      if (unique_name_template !== null) {
        writer.uint32(10);
        writer.string(unique_name_template);
      }

      if (message.deal_count != 0) {
        writer.uint32(16);
        writer.uint64(message.deal_count);
      }

      if (message.max_days != 0) {
        writer.uint32(24);
        writer.uint32(message.max_days);
      }

      const unique_name_owner = message.owner;
      if (unique_name_owner !== null) {
        writer.uint32(34);
        writer.bytes(unique_name_owner);
      }

      if (message.paused != false) {
        writer.uint32(40);
        writer.bool(message.paused);
      }

      if (message.max_open_per_maker != 0) {
        writer.uint32(48);
        writer.uint32(message.max_open_per_maker);
      }
    }

    static decode(reader: Reader, length: i32): info {
      const end: usize = length < 0 ? reader.end : reader.ptr + length;
      const message = new info();

      while (reader.ptr < end) {
        const tag = reader.uint32();
        switch (tag >>> 3) {
          case 1:
            message.template = reader.string();
            break;

          case 2:
            message.deal_count = reader.uint64();
            break;

          case 3:
            message.max_days = reader.uint32();
            break;

          case 4:
            message.owner = reader.bytes();
            break;

          case 5:
            message.paused = reader.bool();
            break;

          case 6:
            message.max_open_per_maker = reader.uint32();
            break;

          default:
            reader.skipType(tag & 7);
            break;
        }
      }

      return message;
    }

    template: string | null;
    deal_count: u64;
    max_days: u32;
    owner: Uint8Array | null;
    paused: bool;
    max_open_per_maker: u32;

    constructor(
      template: string | null = null,
      deal_count: u64 = 0,
      max_days: u32 = 0,
      owner: Uint8Array | null = null,
      paused: bool = false,
      max_open_per_maker: u32 = 0
    ) {
      this.template = template;
      this.deal_count = deal_count;
      this.max_days = max_days;
      this.owner = owner;
      this.paused = paused;
      this.max_open_per_maker = max_open_per_maker;
    }
  }
}
