// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Byte-level primitives of the Zenoh 1.x wire format (zenoh-codec): LEB128-style variable-length
// integers (7 data bits per byte, little-endian groups, the ninth byte carries 8 bits), length
// prefixed byte strings, and a growable writer.

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export class DecodeError extends Error {}

export class Reader {
  pos: number;
  readonly end: number;
  /** Set on a reader over the first part of a message that is not complete yet. */
  probing = false;
  /** Offset and declared length of a payload that extends past the bytes available to a probing reader. */
  payloadAt: number | undefined;
  payloadLength = 0;
  private static readonly utf8 = new TextDecoder("utf-8", { fatal: true });

  constructor(
    readonly bytes: Uint8Array,
    pos = 0,
    end = bytes.byteLength,
  ) {
    this.pos = pos;
    this.end = end;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  canRead(): boolean {
    return this.pos < this.end;
  }

  peek(): number {
    if (this.pos >= this.end) throw new DecodeError("read past end");
    return this.bytes[this.pos] as number;
  }

  u8(): number {
    if (this.pos >= this.end) throw new DecodeError("read past end");
    return this.bytes[this.pos++] as number;
  }

  /** A variable-length unsigned integer that must fit in 2^53. */
  vle(): number {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 9; i++) {
      const b = this.u8();
      if (i === 8) {
        result += b * scale;
        if (result > MAX_SAFE) throw new DecodeError("variable-length integer exceeds 2^53");
        return result;
      }
      result += (b & 0x7f) * scale;
      if ((b & 0x80) === 0) return result;
      scale *= 128;
    }
    throw new DecodeError("unreachable");
  }

  /** A variable-length unsigned integer of up to 64 bits. */
  vleBig(): bigint {
    let result = 0n;
    for (let i = 0; i < 9; i++) {
      const b = this.u8();
      if (i === 8) return result | (BigInt(b) << 56n);
      result |= BigInt(b & 0x7f) << BigInt(7 * i);
      if ((b & 0x80) === 0) return result;
    }
    throw new DecodeError("unreachable");
  }

  /** A view of the next n bytes; no copy. */
  take(n: number): Uint8Array {
    if (n < 0 || this.pos + n > this.end) throw new DecodeError("read past end");
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  skip(n: number): void {
    if (n < 0 || this.pos + n > this.end) throw new DecodeError("read past end");
    this.pos += n;
  }

  /** A length-prefixed byte string; no copy. */
  lengthPrefixed(): Uint8Array {
    return this.take(this.vle());
  }

  /** A length-prefixed UTF-8 string. */
  string(): string {
    return Reader.decodeUtf8(this.lengthPrefixed());
  }

  static decodeUtf8(b: Uint8Array): string {
    try {
      return Reader.utf8.decode(b);
    } catch {
      throw new DecodeError("invalid UTF-8");
    }
  }

  /**
   * A length-prefixed payload; no copy. A probing reader over a truncated message records where the
   * payload starts in `payloadAt` instead of failing when the bytes are not all present.
   */
  payload(): Uint8Array {
    const n = this.vle();
    if (this.probing && this.pos + n > this.end) {
      this.payloadAt = this.pos;
      this.payloadLength = n;
      return new Uint8Array(0);
    }
    return this.take(n);
  }

  /** A sub-reader over the next n bytes. */
  sub(n: number): Reader {
    const r = new Reader(this.bytes, this.pos, this.pos + n);
    this.skip(n);
    return r;
  }
}

export class Writer {
  private buf: Uint8Array;
  private len = 0;
  private static readonly utf8 = new TextEncoder();

  constructor(capacity = 64) {
    this.buf = new Uint8Array(capacity);
  }

  get length(): number {
    return this.len;
  }

  private reserve(n: number): void {
    if (this.len + n <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.len + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v: number): this {
    this.reserve(1);
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  /** A variable-length unsigned integer; v must be a non-negative integer below 2^53. */
  vle(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > MAX_SAFE) throw new RangeError(`not a variable-length integer: ${v}`);
    this.reserve(9);
    while (v >= 0x80) {
      this.buf[this.len++] = (v % 128) | 0x80;
      v = Math.floor(v / 128);
    }
    this.buf[this.len++] = v;
    return this;
  }

  vleBig(v: bigint): this {
    if (v < 0n || v > 0xffff_ffff_ffff_ffffn) throw new RangeError(`not a 64-bit unsigned integer: ${v}`);
    this.reserve(9);
    for (let i = 0; i < 8 && v >= 0x80n; i++) {
      this.buf[this.len++] = Number(v & 0x7fn) | 0x80;
      v >>= 7n;
    }
    // After eight groups of seven bits the ninth byte carries the remaining eight bits.
    this.buf[this.len++] = Number(v);
    return this;
  }

  bytes(b: Uint8Array): this {
    this.reserve(b.byteLength);
    this.buf.set(b, this.len);
    this.len += b.byteLength;
    return this;
  }

  lengthPrefixed(b: Uint8Array): this {
    return this.vle(b.byteLength).bytes(b);
  }

  string(s: string): this {
    return this.lengthPrefixed(Writer.utf8.encode(s));
  }

  /** A copy of what has been written. */
  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}
