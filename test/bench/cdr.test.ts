// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { decodeImage, decodeJointState, decodePointCloud2, rgb8ToRgba, stampMs } from "../../bench/pages/cdr.js";

/** A just-enough XCDR1 little-endian writer to build test payloads. */
class Writer {
  private buf: number[] = [0, 1, 0, 0];
  private align(n: number): void {
    while ((this.buf.length - 4) % n !== 0) this.buf.push(0);
  }
  u8(v: number): this {
    this.buf.push(v);
    return this;
  }
  u32(v: number): this {
    this.align(4);
    this.buf.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
    return this;
  }
  f64(v: number): this {
    this.align(8);
    const b = new Uint8Array(new Float64Array([v]).buffer);
    this.buf.push(...b);
    return this;
  }
  str(s: string): this {
    const bytes = new TextEncoder().encode(s);
    this.u32(bytes.length + 1);
    this.buf.push(...bytes, 0);
    return this;
  }
  bytes(b: Uint8Array): this {
    this.u32(b.length);
    this.buf.push(...b);
    return this;
  }
  done(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function header(w: Writer, sec: number, nanosec: number, frame: string): Writer {
  return w.u32(sec).u32(nanosec).str(frame);
}

test("stampMs reads header.stamp", () => {
  const msg = header(new Writer(), 1795669775, 351266808, "7").done();
  expect(stampMs(msg)).toBeCloseTo(1795669775351.2668, 2);
});

test("JointState decodes names and float64 arrays, copying when misaligned", () => {
  const w = header(new Writer(), 1, 2, "42").u32(2).str("a").str("bb");
  for (let k = 0; k < 3; k++) {
    w.u32(2).f64(k + 0.5).f64(k + 1.5);
  }
  const js = decodeJointState(w.done());
  expect(js.header).toEqual({ sec: 1, nanosec: 2, frameId: "42" });
  expect(js.name).toEqual(["a", "bb"]);
  expect([...js.position]).toEqual([0.5, 1.5]);
  expect([...js.velocity]).toEqual([1.5, 2.5]);
  expect([...js.effort]).toEqual([2.5, 3.5]);
});

test("PointCloud2 decodes fields and keeps data as a view of the input", () => {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const w = header(new Writer(), 3, 4, "9").u32(1).u32(2).u32(1);
  w.str("x").u32(0).u8(7).u32(1);
  w.u8(0).u32(4).u32(8).bytes(data).u8(1);
  const input = w.done();
  const pc = decodePointCloud2(input);
  expect(pc).toMatchObject({ height: 1, width: 2, pointStep: 4, rowStep: 8, isDense: true, isBigendian: false });
  expect(pc.fields).toEqual([{ name: "x", offset: 0, datatype: 7, count: 1 }]);
  expect([...pc.data]).toEqual([...data]);
  expect(pc.data.buffer).toBe(input.buffer);
});

test("Image decodes and converts rgb8 to RGBA honouring step", () => {
  const rows = new Uint8Array([10, 20, 30, 40, 50, 60, 0, 0, 70, 80, 90, 100, 110, 120, 0, 0]);
  const w = header(new Writer(), 5, 6, "1").u32(2).u32(2).str("rgb8").u8(0).u32(8).bytes(rows);
  const img = decodeImage(w.done());
  expect(img).toMatchObject({ height: 2, width: 2, encoding: "rgb8", step: 8 });
  const out = new Uint8ClampedArray(16);
  rgb8ToRgba(img, out);
  expect([...out]).toEqual([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
});

test("big-endian CDR is rejected", () => {
  expect(() => decodeImage(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]))).toThrow();
});
