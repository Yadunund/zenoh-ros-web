// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Minimal XCDR1 little-endian decoders for the three message types the benchmark publishes. They
// serve every browser-side arm, so the decode cost is the same code everywhere. Byte arrays are
// views of the input; float64 arrays are views when the input alignment allows and copies otherwise.

export interface Header {
  sec: number;
  nanosec: number;
  frameId: string;
}

export class CdrReader {
  readonly view: DataView;
  private pos = 4;
  private readonly textDecoder = new TextDecoder();

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 4 || bytes[1] !== 0x01) throw new Error("not little-endian CDR");
  }

  private align(n: number): void {
    const rem = (this.pos - 4) % n;
    if (rem !== 0) this.pos += n - rem;
  }

  u8(): number {
    return this.view.getUint8(this.pos++);
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u32(): number {
    this.align(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i32(): number {
    this.align(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.align(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  string(): string {
    const len = this.u32();
    const s = this.textDecoder.decode(this.bytes.subarray(this.pos, this.pos + Math.max(0, len - 1)));
    this.pos += len;
    return s;
  }

  u8Sequence(): Uint8Array {
    const len = this.u32();
    const out = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  f64Sequence(): Float64Array {
    const len = this.u32();
    this.align(8);
    const start = this.bytes.byteOffset + this.pos;
    this.pos += len * 8;
    if (start % 8 === 0) return new Float64Array(this.bytes.buffer, start, len);
    return new Float64Array(this.bytes.slice(this.pos - len * 8, this.pos).buffer);
  }
}

export function readHeader(r: CdrReader): Header {
  return { sec: r.i32(), nanosec: r.u32(), frameId: r.string() };
}

/** Reads only header.stamp, in milliseconds since the epoch. */
export function stampMs(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getInt32(4, true) * 1000 + view.getUint32(8, true) / 1e6;
}

export interface JointState {
  header: Header;
  name: string[];
  position: Float64Array;
  velocity: Float64Array;
  effort: Float64Array;
}

export function decodeJointState(bytes: Uint8Array): JointState {
  const r = new CdrReader(bytes);
  const header = readHeader(r);
  const count = r.u32();
  const name: string[] = [];
  for (let i = 0; i < count; i++) name.push(r.string());
  return { header, name, position: r.f64Sequence(), velocity: r.f64Sequence(), effort: r.f64Sequence() };
}

export interface PointField {
  name: string;
  offset: number;
  datatype: number;
  count: number;
}

export interface PointCloud2 {
  header: Header;
  height: number;
  width: number;
  fields: PointField[];
  isBigendian: boolean;
  pointStep: number;
  rowStep: number;
  data: Uint8Array;
  isDense: boolean;
}

export function decodePointCloud2(bytes: Uint8Array): PointCloud2 {
  const r = new CdrReader(bytes);
  const header = readHeader(r);
  const height = r.u32();
  const width = r.u32();
  const nFields = r.u32();
  const fields: PointField[] = [];
  for (let i = 0; i < nFields; i++) {
    fields.push({ name: r.string(), offset: r.u32(), datatype: r.u8(), count: r.u32() });
  }
  const isBigendian = r.bool();
  const pointStep = r.u32();
  const rowStep = r.u32();
  const data = r.u8Sequence();
  const isDense = r.bool();
  return { header, height, width, fields, isBigendian, pointStep, rowStep, data, isDense };
}

export interface Image {
  header: Header;
  height: number;
  width: number;
  encoding: string;
  isBigendian: boolean;
  step: number;
  data: Uint8Array;
}

export function decodeImage(bytes: Uint8Array): Image {
  const r = new CdrReader(bytes);
  const header = readHeader(r);
  const height = r.u32();
  const width = r.u32();
  const encoding = r.string();
  const isBigendian = r.bool();
  const step = r.u32();
  const data = r.u8Sequence();
  return { header, height, width, encoding, isBigendian, step, data };
}

export type StreamType = "joint_state" | "pointcloud" | "image";

/** Decodes a message of the given stream type and returns the decoded object. */
export function decodeByType(type: StreamType, bytes: Uint8Array): JointState | PointCloud2 | Image {
  switch (type) {
    case "joint_state":
      return decodeJointState(bytes);
    case "pointcloud":
      return decodePointCloud2(bytes);
    case "image":
      return decodeImage(bytes);
  }
}

/** Copies an rgb8 image into an RGBA buffer for canvas upload. */
export function rgb8ToRgba(img: Image, out: Uint8ClampedArray): void {
  const { width, height, step, data } = img;
  let o = 0;
  for (let y = 0; y < height; y++) {
    let i = y * step;
    for (let x = 0; x < width; x++) {
      out[o++] = data[i++] as number;
      out[o++] = data[i++] as number;
      out[o++] = data[i++] as number;
      out[o++] = 255;
    }
  }
}
