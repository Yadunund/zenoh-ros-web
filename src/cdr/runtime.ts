// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Helpers shared by the compiled and the interpreted codec.

/** The error of the codecs. */
export class CdrError extends Error {
  /** Raised when a message cannot be encoded or decoded, for example truncated input or a value outside a declared bound. */
  constructor(message: string) {
    super(message);
    this.name = "CdrError";
  }
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** The type name in the message of a codec error. */
export function withType(type: string, e: unknown): Error {
  if (e instanceof CdrError) return new CdrError(`${type}: ${e.message}`);
  if (e instanceof RangeError) return new CdrError(`${type}: payload shorter than its definition (${e.message})`);
  return e instanceof Error ? e : new Error(String(e));
}

export function checkHeader(bytes: Uint8Array): void {
  if (bytes.length < 4) throw new CdrError("payload shorter than the 4-byte CDR header");
  if (bytes[0] !== 0 || bytes[1] !== 1) {
    throw new CdrError(`unsupported CDR representation 0x${((bytes[0] as number) << 8 | (bytes[1] as number)).toString(16).padStart(4, "0")}; only XCDR1 little-endian (0x0001) is handled`);
  }
}

/** A sequence or string longer than the bound its definition declares. */
export function exceeds(field: string, what: string, actual: number, max: number): never {
  throw new CdrError(`field ${field}: ${what} of ${actual} exceeds its bound of ${max}`);
}

export function short(): never {
  throw new CdrError("payload shorter than its definition");
}

/** Decodes `n` UTF-8 bytes starting at `start`; short ASCII strings avoid the TextDecoder call. */
export function readString(bytes: Uint8Array, start: number, n: number): string {
  if (n < 16) {
    let s = "";
    for (let i = 0; i < n; i++) {
      const c = bytes[start + i] as number;
      if (c > 127) return decoder.decode(bytes.subarray(start, start + n));
      s += String.fromCharCode(c);
    }
    return s;
  }
  return decoder.decode(bytes.subarray(start, start + n));
}

/** Number of UTF-8 bytes of a string. */
export function utf8Length(s: string): number {
  const n = s.length;
  let bytes = n;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) bytes += 1;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      bytes += 2;
      i++;
    } else bytes += 2;
  }
  return bytes;
}

/** Writes the UTF-8 bytes of a string at `at`; returns how many were written. */
export function writeString(out: Uint8Array, at: number, s: string): number {
  const n = s.length;
  let ascii = true;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c > 127) {
      ascii = false;
      break;
    }
    out[at + i] = c;
  }
  if (ascii) return n;
  return encoder.encodeInto(s, out.subarray(at)).written;
}

type TypedArrayCtor<T> = new (length: number) => T & { buffer: ArrayBufferLike };

/** One copy of `n` elements out of a buffer region that is not aligned for the element type. */
export function copyArray<T extends ArrayBufferView>(ctor: TypedArrayCtor<T>, size: number, buf: ArrayBufferLike, offset: number, n: number): T {
  const out = new ctor(n);
  new Uint8Array(out.buffer as ArrayBuffer).set(new Uint8Array(buf, offset, n * size));
  return out;
}

export function toBigInt(v: unknown): bigint {
  return typeof v === "bigint" ? v : BigInt(v as number);
}

export const EMPTY: Readonly<Record<string, never>> = Object.freeze({});
export const EMPTY_ARRAY: readonly never[] = Object.freeze([]);

/** Reads `n` wide characters (32-bit units holding UTF-16 code units). */
export function readWide(dv: DataView, at: number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint32(at + i * 4, true));
  return s;
}

export function writeWide(dv: DataView, at: number, s: string): void {
  for (let i = 0; i < s.length; i++) dv.setUint32(at + i * 4, s.charCodeAt(i), true);
}
