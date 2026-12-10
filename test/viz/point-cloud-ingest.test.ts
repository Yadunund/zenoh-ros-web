// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The two writers of the point cloud decay ring: the 4-byte-view path for float32 layouts (a block copy
// when the points are exactly x, y, z and the value) and the DataView path for any layout write the
// same floats (bit for bit) and the same ranges; layouts the view path cannot read are refused by
// `float32Layout` and take the DataView path. Both keep the points in the message's frame.

import { describe, expect, test } from "vitest";
import { RING_FLOATS, type RingSlot } from "../../src/viz/builtin/decay.js";
import { copyFloat32, copyGeneric, float32Layout, type Resolved } from "../../src/viz/builtin/point-cloud.js";
import type { StandardMessages } from "../../src/ros/index.js";

type PointCloud2 = StandardMessages["sensor_msgs/msg/PointCloud2"];
type Field = PointCloud2["fields"][number];

const FLOAT32 = 7;
const FLOAT64 = 8;
const UINT16 = 4;
const UINT32 = 6;
const UINT8 = 2;

interface Spec {
  fields: Field[];
  step: number;
  /** Writes point i's fields. */
  write: (view: DataView, base: number, i: number) => void;
  bigEndian?: boolean;
  /** Bytes before the data in its buffer. */
  shift?: number;
  /** Bytes of padding after each row of `width` points. */
  rowPad?: number;
  width?: number;
  height?: number;
}

const field = (name: string, offset: number, datatype: number): Field => ({ name, offset, datatype, count: 1 });

/** Deterministic point values, with a NaN point and an infinite intensity among them. */
function value(i: number, k: number): number {
  if (i === 5 && k === 0) return Number.NaN;
  if (i === 7 && k === 3) return Number.POSITIVE_INFINITY;
  return Math.fround(Math.sin(i * 12.9898 + k * 78.233) * 20 - 3);
}

function message(spec: Spec, n: number): PointCloud2 {
  const width = spec.width ?? n;
  const height = spec.height ?? 1;
  const rowStep = width * spec.step + (spec.rowPad ?? 0);
  const shift = spec.shift ?? 0;
  const buffer = new ArrayBuffer(shift + rowStep * height);
  const view = new DataView(buffer, shift);
  for (let i = 0; i < width * height; i++) {
    const row = Math.floor(i / width);
    spec.write(view, row * rowStep + (i - row * width) * spec.step, i);
  }
  return {
    header: { stamp: { sec: 1, nanosec: 0 }, frame_id: "lidar" },
    height,
    width,
    fields: spec.fields,
    is_bigendian: spec.bigEndian === true,
    point_step: spec.step,
    row_step: rowStep,
    data: new Uint8Array(buffer, shift, rowStep * height),
    is_dense: false,
  };
}

const le = true;
const xyz = (view: DataView, base: number, i: number, big = false): void => {
  for (let k = 0; k < 3; k++) view.setFloat32(base + k * 4, value(i, k), !big);
};

/** x, y, z, padding (the PCL PointXYZ layout). */
const XYZ: Spec = { fields: [field("x", 0, FLOAT32), field("y", 4, FLOAT32), field("z", 8, FLOAT32)], step: 16, write: (v, b, i) => xyz(v, b, i) };
/** x, y, z, padding, intensity, ring (uint16), time: a spinning lidar's layout. */
const LIDAR: Spec = {
  fields: [field("x", 0, FLOAT32), field("y", 4, FLOAT32), field("z", 8, FLOAT32), field("intensity", 16, FLOAT32), field("ring", 20, UINT16), field("time", 24, FLOAT32)],
  step: 32,
  write: (v, b, i) => {
    xyz(v, b, i);
    v.setFloat32(b + 16, value(i, 3), le);
    v.setUint16(b + 20, i % 32, le);
    v.setFloat32(b + 24, i * 1e-5, le);
  },
};
/** x, y, z, rgb packed in a float32 (the PCL PointXYZRGB layout). */
const RGB: Spec = {
  fields: [field("x", 0, FLOAT32), field("y", 4, FLOAT32), field("z", 8, FLOAT32), field("rgb", 16, FLOAT32)],
  step: 32,
  write: (v, b, i) => {
    xyz(v, b, i);
    v.setUint32(b + 16, ((i * 37) & 255) << 16 | ((i * 91) & 255) << 8 | ((i * 13) & 255), le);
  },
};
/** x, y, z, rgba as a uint32. */
const RGBA: Spec = {
  fields: [field("x", 0, FLOAT32), field("y", 4, FLOAT32), field("z", 8, FLOAT32), field("rgba", 12, UINT32)],
  step: 16,
  write: (v, b, i) => {
    xyz(v, b, i);
    v.setUint32(b + 12, (0x80000000 | (i * 2654435761)) >>> 0, le);
  },
};

function slot(n: number, offset = 3): RingSlot {
  return { array: new Float32Array((n + offset + 2) * RING_FLOATS).fill(-7), offset: offset * RING_FLOATS, count: n };
}

const bits = (a: Float32Array): number[] => Array.from(new Uint32Array(a.buffer, a.byteOffset, a.length));

/**
 * Both writers on the same message: the ring floats must match bit for bit (NaN payloads of coordinates aside) and the ranges
 * exactly. In flat and axis modes the colour value is not read, so its column is not compared.
 */
function compare(msg: PointCloud2, mode: Resolved, f: Field | null, n: number): void {
  const a = slot(n);
  const b = slot(n);
  const ra = copyFloat32(msg, mode, f, a);
  const rb = copyGeneric(msg, mode, f, b);
  expect(ra).toEqual(rb);
  const packed = mode === "rgb" || mode === "rgba";
  const reads = packed || mode === "scalar";
  const canon = (arr: Float32Array): number[] =>
    bits(arr).map((v, i) => {
      const value = i >= a.offset && i < a.offset + n * RING_FLOATS && (i - a.offset) % RING_FLOATS === 3;
      if (value && !reads) return 0;
      return Number.isNaN(arr[i]) && !(value && packed) ? -1 : v;
    });
  expect(canon(a.array)).toEqual(canon(b.array));
}

describe("decay copy", () => {
  test.each([
    ["xyz, flat", XYZ, "flat", null],
    ["xyz, axis", XYZ, "axis", null],
    ["lidar, intensity", LIDAR, "scalar", "intensity"],
    ["lidar, flat", LIDAR, "flat", null],
    ["xyzrgb", RGB, "rgb", "rgb"],
    ["xyz rgba uint32", RGBA, "rgba", "rgba"],
  ] as const)("%s: the float32 path writes what the generic path writes", (_name, spec, mode, name) => {
    const msg = message(spec, 257);
    const f = name ? (msg.fields.find((x) => x.name === name) as Field) : null;
    expect(float32Layout(msg, mode, f)).toBe(true);
    compare(msg, mode, f, 257);
  });

  test("an organised cloud (height above 1, no row padding) takes the float32 path and matches", () => {
    const msg = message({ ...LIDAR, width: 16, height: 8 }, 128);
    const f = msg.fields.find((x) => x.name === "intensity") as Field;
    expect(float32Layout(msg, "scalar", f)).toBe(true);
    compare(msg, "scalar", f, 128);
  });

  test("a slot shorter than the message (a ring cut to maxPoints) writes the same first points", () => {
    const msg = message(LIDAR, 100);
    const f = msg.fields.find((x) => x.name === "intensity") as Field;
    compare(msg, "scalar", f, 40);
  });

  test.each([
    ["big-endian", { ...XYZ, bigEndian: true, write: (v: DataView, b: number, i: number) => xyz(v, b, i, true) }, "flat", null],
    ["data at an offset that is not a multiple of 4", { ...XYZ, shift: 2 }, "flat", null],
    ["point step not a multiple of 4", { fields: XYZ.fields, step: 14, write: XYZ.write }, "flat", null],
    ["row padding", { ...XYZ, width: 10, height: 4, rowPad: 8 }, "flat", null],
    ["float64 coordinates", { fields: [field("x", 0, FLOAT64), field("y", 8, FLOAT64), field("z", 16, FLOAT64)], step: 24, write: (v: DataView, b: number, i: number) => [0, 1, 2].forEach((k) => v.setFloat64(b + k * 8, value(i, k), le)) }, "flat", null],
    ["uint16 intensity", { fields: [...XYZ.fields, field("intensity", 12, UINT16)], step: 16, write: (v: DataView, b: number, i: number) => (xyz(v, b, i), v.setUint16(b + 12, i * 7, le)) }, "scalar", "intensity"],
    ["intensity at an offset that is not a multiple of 4", { fields: [...XYZ.fields, field("intensity", 13, FLOAT32)], step: 20, write: (v: DataView, b: number, i: number) => (xyz(v, b, i), v.setFloat32(b + 13, value(i, 3), le)) }, "scalar", "intensity"],
    ["separate r, g, b bytes", { fields: [...XYZ.fields, field("r", 12, UINT8), field("g", 13, UINT8), field("b", 14, UINT8)], step: 16, write: (v: DataView, b: number, i: number) => (xyz(v, b, i), v.setUint8(b + 12, i), v.setUint8(b + 13, 2 * i), v.setUint8(b + 14, 3 * i)) }, "rgb", "r"],
  ] as const)("%s: refused by the float32 path", (_name, spec, mode, name) => {
    const n = 40;
    const msg = message(spec as Spec, n);
    const f = name ? (msg.fields.find((x) => x.name === name) as Field) : null;
    expect(float32Layout(msg, mode, f)).toBe(false);
    // The generic path still reads it: x of point 1 is value(1, 0), in the message's frame.
    const s = slot(n);
    copyGeneric(msg, mode, f, s);
    expect(s.array[s.offset + RING_FLOATS]).toBeCloseTo(value(1, 0), 5);
  });

  test("x, y, z and the value as four consecutive floats are one block copy that keeps every bit, packed colours included", () => {
    const msg = message(RGBA, 64);
    const f = msg.fields.find((x) => x.name === "rgba") as Field;
    const s = slot(64);
    copyFloat32(msg, "rgba", f, s);
    const source = new Uint32Array(msg.data.buffer, msg.data.byteOffset, 64 * RING_FLOATS);
    expect(bits(s.array).slice(s.offset, s.offset + 64 * RING_FLOATS)).toEqual(Array.from(source));
  });
});
