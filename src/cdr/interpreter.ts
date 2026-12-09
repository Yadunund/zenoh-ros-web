// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Interpreted codec: walks the plan for every message. It needs no string evaluation, so it runs
// under a strict Content-Security-Policy; the compiled codec produces the same bytes and values.

import { NUMERIC, type NumericName, type Plan, type PlanField } from "./plan.js";
import { CdrError, EMPTY, EMPTY_ARRAY, checkHeader, copyArray, exceeds, readString, readWide, short, toBigInt, utf8Length, writeString, writeWide } from "./runtime.js";
import type { CompiledCodec } from "./codegen.js";

const ARRAY_CTORS = {
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
} as const;

type ArrayCtorName = keyof typeof ARRAY_CTORS;

type Getter = (dv: DataView, p: number) => number | bigint;
type Setter = (dv: DataView, p: number, v: never) => void;

const GETTERS: Record<NumericName, Getter> = {
  int8: (dv, p) => dv.getInt8(p),
  uint8: (dv, p) => dv.getUint8(p),
  int16: (dv, p) => dv.getInt16(p, true),
  uint16: (dv, p) => dv.getUint16(p, true),
  int32: (dv, p) => dv.getInt32(p, true),
  uint32: (dv, p) => dv.getUint32(p, true),
  int64: (dv, p) => dv.getBigInt64(p, true),
  uint64: (dv, p) => dv.getBigUint64(p, true),
  float32: (dv, p) => dv.getFloat32(p, true),
  float64: (dv, p) => dv.getFloat64(p, true),
};

const SETTERS: Record<NumericName, Setter> = {
  int8: (dv, p, v: number) => dv.setInt8(p, v),
  uint8: (dv, p, v: number) => dv.setUint8(p, v),
  int16: (dv, p, v: number) => dv.setInt16(p, v, true),
  uint16: (dv, p, v: number) => dv.setUint16(p, v, true),
  int32: (dv, p, v: number) => dv.setInt32(p, v, true),
  uint32: (dv, p, v: number) => dv.setUint32(p, v, true),
  int64: (dv, p, v: bigint) => dv.setBigInt64(p, v, true),
  uint64: (dv, p, v: bigint) => dv.setBigUint64(p, v, true),
  float32: (dv, p, v: number) => dv.setFloat32(p, v, true),
  float64: (dv, p, v: number) => dv.setFloat64(p, v, true),
};

interface ReadState {
  bytes: Uint8Array;
  dv: DataView;
  buf: ArrayBufferLike;
  abs0: number;
  size: number;
  p: number;
}

function alignTo(s: { p: number }, n: number): void {
  s.p = (s.p + n - 1) & ~(n - 1);
}

function readNumber(s: ReadState, num: NumericName): number | bigint {
  const info = NUMERIC[num];
  alignTo(s, info.size);
  const v = GETTERS[num](s.dv, s.p);
  s.p += info.size;
  return v;
}

function readNumericArray(s: ReadState, num: NumericName, n: number): ArrayBufferView {
  const info = NUMERIC[num];
  if (s.p + n * info.size > s.size) short();
  if (num === "uint8") {
    const v = s.bytes.subarray(4 + s.p, 4 + s.p + n);
    s.p += n;
    return v;
  }
  const abs = s.abs0 + s.p;
  const ctor = ARRAY_CTORS[info.array as ArrayCtorName] as unknown as new (b: ArrayBufferLike, o: number, l: number) => ArrayBufferView;
  const v = abs % info.size === 0 ? new ctor(s.buf, abs, n) : copyArray(ARRAY_CTORS[info.array as ArrayCtorName] as never, info.size, s.buf, abs, n);
  s.p += n * info.size;
  return v;
}

function readScalar(s: ReadState, f: PlanField): unknown {
  switch (f.kind) {
    case "num":
      return readNumber(s, f.num as NumericName);
    case "bool":
      return s.dv.getUint8(s.p++) !== 0;
    case "string": {
      alignTo(s, 4);
      const n = s.dv.getUint32(s.p, true);
      s.p += 4;
      if (f.wide) {
        if (f.stringBound !== null && n > f.stringBound) exceeds(f.name, "string", n, f.stringBound);
        if (n > (s.size - s.p) / 4) short();
        const wide = readWide(s.dv, s.p, n);
        s.p += n * 4;
        return wide;
      }
      if (f.stringBound !== null && n > f.stringBound + 1) exceeds(f.name, "string", n === 0 ? 0 : n - 1, f.stringBound);
      if (n > s.size - s.p) short();
      const str = readString(s.bytes, 4 + s.p, n === 0 ? 0 : n - 1);
      s.p += n;
      return str;
    }
    case "msg":
      return readMessage(s, f.msg as Plan);
  }
}

function readField(s: ReadState, f: PlanField): unknown {
  if (f.array === null) return readScalar(s, f);
  let n: number;
  if (f.array.kind === "seq") {
    alignTo(s, 4);
    n = s.dv.getUint32(s.p, true);
    s.p += 4;
    if (f.array.bound !== null && n > f.array.bound) exceeds(f.name, "sequence", n, f.array.bound);
  } else n = f.array.size;
  if (f.kind === "num") {
    const size = NUMERIC[f.num as NumericName].size;
    if (n > 0 && size > 1 && (f.array.kind === "fixed" || size === 8)) alignTo(s, size);
    return readNumericArray(s, f.num as NumericName, n);
  }
  if (n > s.size - s.p) short();
  const out = new Array<unknown>(n);
  for (let i = 0; i < n; i++) out[i] = readScalar(s, f);
  return out;
}

function readMessage(s: ReadState, plan: Plan): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of plan.fields) out[f.name] = readField(s, f);
  return out;
}

interface WriteState {
  out: Uint8Array | null;
  dv: DataView | null;
  p: number;
}

function writeScalar(s: WriteState, f: PlanField, val: unknown, element: boolean): void {
  switch (f.kind) {
    case "num": {
      const info = NUMERIC[f.num as NumericName];
      alignTo(s, info.size);
      if (s.dv) {
        const x = val ?? (element || f.default === null ? 0 : f.default);
        SETTERS[f.num as NumericName](s.dv, s.p, (info.bigint ? toBigInt(x) : x) as never);
      }
      s.p += info.size;
      return;
    }
    case "bool":
      if (s.dv) s.dv.setUint8(s.p, val ? 1 : 0);
      s.p += 1;
      return;
    case "string": {
      const str = (val ?? (element || f.default === null ? "" : f.default)) as string;
      if (f.wide) {
        if (f.stringBound !== null && str.length > f.stringBound) exceeds(f.name, "string", str.length, f.stringBound);
        alignTo(s, 4);
        if (s.dv) {
          s.dv.setUint32(s.p, str.length, true);
          writeWide(s.dv, s.p + 4, str);
        }
        s.p += 4 + str.length * 4;
        return;
      }
      const n = utf8Length(str);
      if (f.stringBound !== null && n > f.stringBound) exceeds(f.name, "string", n, f.stringBound);
      alignTo(s, 4);
      if (s.dv && s.out) {
        s.dv.setUint32(s.p, n + 1, true);
        writeString(s.out, 4 + s.p + 4, str);
      }
      s.p += 4 + n + 1;
      return;
    }
    case "msg":
      writeMessage(s, f.msg as Plan, (val ?? EMPTY) as Record<string, unknown>);
      return;
  }
}

function writeField(s: WriteState, f: PlanField, val: unknown): void {
  if (f.array === null) {
    writeScalar(s, f, val, false);
    return;
  }
  const arr = (val ?? EMPTY_ARRAY) as ArrayLike<unknown> & { buffer?: ArrayBufferLike; byteOffset?: number };
  let n: number;
  if (f.array.kind === "seq") {
    n = arr.length ?? 0;
    if (f.array.bound !== null && n > f.array.bound) exceeds(f.name, "sequence", n, f.array.bound);
    alignTo(s, 4);
    if (s.dv) s.dv.setUint32(s.p, n, true);
    s.p += 4;
  } else {
    n = f.array.size;
    if (arr.length !== undefined && arr.length !== 0 && arr.length !== n) throw new CdrError(`field ${f.name} has ${n} elements, got ${arr.length}`);
  }
  if (f.kind === "num") {
    const info = NUMERIC[f.num as NumericName];
    if (n > 0 && info.size > 1 && (f.array.kind === "fixed" || info.size === 8)) alignTo(s, info.size);
    if (s.dv && s.out && (arr.length ?? 0) !== 0) {
      const ctor = ARRAY_CTORS[info.array as ArrayCtorName] as unknown as new (...a: never[]) => unknown;
      if (arr instanceof ctor) s.out.set(new Uint8Array(arr.buffer as ArrayBuffer, arr.byteOffset, n * info.size), 4 + s.p);
      else {
        const set = SETTERS[f.num as NumericName];
        for (let i = 0; i < n; i++) set(s.dv, s.p + i * info.size, (info.bigint ? toBigInt(arr[i]) : arr[i]) as never);
      }
    }
    s.p += n * info.size;
    return;
  }
  for (let i = 0; i < n; i++) writeScalar(s, f, arr[i], true);
}

function writeMessage(s: WriteState, plan: Plan, val: Record<string, unknown>): void {
  for (const f of plan.fields) writeField(s, f, val[f.name]);
}

export function interpretCodec(plan: Plan): CompiledCodec {
  return {
    decode(bytes) {
      checkHeader(bytes);
      const size = bytes.length - 4;
      const abs0 = bytes.byteOffset + 4;
      const s: ReadState = { bytes, dv: new DataView(bytes.buffer, abs0, size), buf: bytes.buffer, abs0, size, p: 0 };
      return readMessage(s, plan);
    },
    encode(value) {
      const sizing: WriteState = { out: null, dv: null, p: 0 };
      writeMessage(sizing, plan, (value ?? EMPTY) as Record<string, unknown>);
      const out = new Uint8Array(sizing.p + 4);
      out[1] = 1;
      const s: WriteState = { out, dv: new DataView(out.buffer, 4), p: 0 };
      writeMessage(s, plan, (value ?? EMPTY) as Record<string, unknown>);
      return out;
    },
  };
}
