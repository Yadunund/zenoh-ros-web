// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { createCodecs, standardRegistry, Registry, CdrError, type CodecMode } from "../../src/cdr/index.js";

const registry = standardRegistry();

function bytesOf(...parts: number[][]): Uint8Array {
  return new Uint8Array(parts.flat());
}

describe.each<CodecMode>(["compiled", "interpreted"])("codec (%s)", (mode) => {
  const codecs = createCodecs(registry, mode);

  test("std_msgs/String has the standard layout", () => {
    const value = { data: "hé" };
    const encoded = codecs.encode("std_msgs/msg/String", value);
    expect(Array.from(encoded)).toEqual([0, 1, 0, 0, 4, 0, 0, 0, 0x68, 0xc3, 0xa9, 0]);
    expect(codecs.decode("std_msgs/msg/String", encoded)).toEqual(value);
  });

  test("scalar alignment follows CDR rules relative to the body", () => {
    // uint8 then float64: 7 bytes of padding.
    const r = new Registry();
    r.addMessage("t/msg/A", "uint8 a\nfloat64 b\nint16 c\nuint32 d");
    const c = createCodecs(r, mode);
    const out = c.encode("t/msg/A", { a: 1, b: 2.5, c: -2, d: 7 });
    expect(out.length).toBe(4 + 1 + 7 + 8 + 2 + 2 + 4);
    expect(c.decode("t/msg/A", out)).toEqual({ a: 1, b: 2.5, c: -2, d: 7 });
  });

  test("empty strings, empty arrays and the empty-message placeholder", () => {
    const r = new Registry();
    r.addMessage("t/msg/Empty", "");
    r.addMessage("t/msg/B", "string s\nfloat64[] xs\nstring[] names\nt/Empty e");
    const c = createCodecs(r, mode);
    const out = c.encode("t/msg/B", {});
    expect(c.decode("t/msg/B", out)).toEqual({ s: "", xs: new Float64Array(0), names: [], e: { structure_needs_at_least_one_member: 0 } });
    expect(c.encode("t/msg/Empty", {}).length).toBe(5);
  });

  test("fixed, bounded and nested sequences round trip", () => {
    const r = new Registry();
    r.addMessage("t/msg/P", "float32 x\nint64 big");
    r.addMessage("t/msg/C", "float64[3] fixed\nint32[<=4] bounded\nt/P[] ps\nt/P[2] pair\nstring<=5 short\nbool[] flags\nuint64[] ids\nbyte[] raw");
    const c = createCodecs(r, mode);
    const value = {
      fixed: new Float64Array([1, 2, 3]),
      bounded: new Int32Array([4, 5]),
      ps: [{ x: 1.5, big: 2n ** 60n }, { x: -1, big: -5n }],
      pair: [{ x: 0, big: 0n }, { x: 9, big: 9n }],
      short: "abc",
      flags: [true, false, true],
      ids: new BigUint64Array([1n, 2n ** 64n - 1n]),
      raw: new Uint8Array([9, 8, 7]),
    };
    const out = c.encode("t/msg/C", value);
    expect(c.decode("t/msg/C", out)).toEqual(value);
    expect(Array.from(c.encode("t/msg/C", c.decode("t/msg/C", out)))).toEqual(Array.from(out));
  });

  test("plain arrays are accepted by the encoder and defaults fill missing fields", () => {
    const out = codecs.encode("geometry_msgs/msg/Quaternion", {});
    expect(codecs.decode("geometry_msgs/msg/Quaternion", out)).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    const a = codecs.encode("sensor_msgs/msg/JointState", { name: ["a"], position: [1, 2] });
    expect(codecs.decode<{ position: Float64Array }>("sensor_msgs/msg/JointState", a).position).toEqual(new Float64Array([1, 2]));
  });

  test("wrong fixed array length and a truncated payload are reported", () => {
    const r = new Registry();
    r.addMessage("t/msg/F", "float64[3] xs");
    const c = createCodecs(r, mode);
    expect(() => c.encode("t/msg/F", { xs: [1, 2] })).toThrow(CdrError);
    const out = c.encode("t/msg/F", { xs: [1, 2, 3] });
    expect(() => c.decode("t/msg/F", out.subarray(0, out.length - 1))).toThrow(/shorter/);
    expect(() => c.decode("t/msg/F", new Uint8Array([0, 0, 0, 0]))).toThrow(/unsupported CDR representation/);
  });

  test("a sequence length larger than the payload is rejected without allocating it", () => {
    const bytes = bytesOf([0, 1, 0, 0], [0xff, 0xff, 0xff, 0x7f]);
    expect(() => codecs.decode("sensor_msgs/msg/JointState", bytes)).toThrow(CdrError);
    expect(() => codecs.decode("std_msgs/msg/Float64MultiArray", bytes)).toThrow(CdrError);
  });

  test("decoding stays inside a view that is a slice of a larger buffer", () => {
    const encoded = codecs.encode("std_msgs/msg/Float64MultiArray", { data: [1, 2, 3] });
    const big = new Uint8Array(encoded.length + 64).fill(0xaa);
    big.set(encoded, 12);
    const view = big.subarray(12, 12 + encoded.length);
    expect(codecs.decode<{ data: Float64Array }>("std_msgs/msg/Float64MultiArray", view).data).toEqual(new Float64Array([1, 2, 3]));
    expect(() => codecs.decode("std_msgs/msg/Float64MultiArray", big.subarray(12, 12 + encoded.length - 8))).toThrow(CdrError);
  });
});

describe("zero-copy views", () => {
  for (const mode of ["compiled", "interpreted"] as const) {
    test(`aligned numeric arrays share the input buffer (${mode})`, () => {
      const codecs = createCodecs(registry, mode);
      const wire = codecs.encode("sensor_msgs/msg/PointCloud2", {
        height: 1,
        width: 4,
        point_step: 16,
        row_step: 64,
        data: new Uint8Array(64).map((_, i) => i),
      });
      const js = codecs.encode("sensor_msgs/msg/JointState", { name: ["a", "b"], position: new Float64Array([1, 2, 3]), velocity: [4], effort: [] });
      // Place the payload at an offset where the 8-byte-aligned CDR positions are aligned in memory.
      for (const [type, bytes, field] of [
        ["sensor_msgs/msg/PointCloud2", wire, "data"],
        ["sensor_msgs/msg/JointState", js, "position"],
      ] as const) {
        const backing = new ArrayBuffer(bytes.length + 16);
        const at = 4;
        const input = new Uint8Array(backing, at, bytes.length);
        input.set(bytes);
        const decoded = codecs.decode<Record<string, ArrayBufferView>>(type, input);
        expect(decoded[field]?.buffer).toBe(backing);
        // And a payload at an offset that misaligns float64 copies exactly that field once.
        if (type === "sensor_msgs/msg/JointState") {
          const mis = new Uint8Array(new ArrayBuffer(bytes.length + 16), 0, bytes.length);
          mis.set(bytes);
          const copy = codecs.decode<{ position: Float64Array }>(type, mis);
          expect(copy.position.buffer).not.toBe(mis.buffer);
          expect(copy.position).toEqual(new Float64Array([1, 2, 3]));
        }
      }
    });
  }
});

describe("compiled and interpreted codecs agree", () => {
  test("same bytes and values for every bundled message", () => {
    const a = createCodecs(registry, "compiled");
    const b = createCodecs(registry, "interpreted");
    for (const name of registry.names()) {
      if (registry.kind(name) !== "msg") continue;
      const x = a.encode(name, {});
      const y = b.encode(name, {});
      expect(Array.from(x), name).toEqual(Array.from(y));
      expect(b.decode(name, x), name).toEqual(a.decode(name, y));
    }
  });
});
