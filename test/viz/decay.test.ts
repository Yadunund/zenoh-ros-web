// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The `decay` option of the point displays: the messages kept, each in its own frame with the transform
// at its own stamp (applied by the vertex shader through the transform table), the expiry by stamp and
// by wall clock, the cap, changes at runtime, and the colormap range over the kept messages.

import { Matrix4, Quaternion, Ray, Vector3, type BufferAttribute, type Object3D, type Points, type ShaderMaterial } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DisplayHost, TopicDisplay, type Display } from "../../src/viz/index.js";
import { identityPose, MAX_SEGMENTS, PointRing, RING_FLOATS, ringOf, type PointRing as Ring, type RingSegmentInit } from "../../src/viz/builtin/decay.js";
import { createPointsMaterial } from "../../src/viz/builtin/points-material.js";
import { pointCloudStats } from "../../src/viz/builtin/point-cloud.js";

const uniform = (m: ShaderMaterial, name: string): unknown => (m.uniforms[name] as { value: unknown }).value;
const objectOf = (d: Display): Object3D => (d as unknown as { object: Object3D }).object;
const Q = { x: 0, y: 0, z: 0, w: 1 };

function host(): DisplayHost {
  return new DisplayHost({ fixedFrame: "map", onError: (e) => errors.push(e) });
}
const errors: unknown[] = [];

function topicDisplay(h: DisplayHost, type: string, options: Record<string, unknown> = {}): TopicDisplay {
  const d = h.registry.create(type, options) as TopicDisplay;
  h.add(d);
  return d;
}

/** A PointCloud2 of x, y, z, intensity points in `frame` stamped `stampS`. */
function cloud(stampS: number, frame: string, pts: number[][]): unknown {
  const f = new Float32Array(pts.flat());
  const sec = Math.floor(stampS);
  return {
    header: { stamp: { sec, nanosec: Math.round((stampS - sec) * 1e9) }, frame_id: frame },
    height: 1,
    width: pts.length,
    fields: [
      { name: "x", offset: 0, datatype: 7, count: 1 },
      { name: "y", offset: 4, datatype: 7, count: 1 },
      { name: "z", offset: 8, datatype: 7, count: 1 },
      { name: "intensity", offset: 12, datatype: 7, count: 1 },
    ],
    is_bigendian: false,
    point_step: 16,
    row_step: 16 * pts.length,
    data: new Uint8Array(f.buffer),
    is_dense: true,
  };
}

function scan(stampS: number, frame: string, ranges: number[]): unknown {
  const sec = Math.floor(stampS);
  return {
    header: { stamp: { sec, nanosec: Math.round((stampS - sec) * 1e9) }, frame_id: frame },
    angle_min: 0,
    angle_max: Math.PI / 2,
    angle_increment: Math.PI / 2 / Math.max(1, ranges.length - 1),
    time_increment: 0,
    scan_time: 0,
    range_min: 0.1,
    range_max: 30,
    ranges: Float32Array.from(ranges),
    intensities: new Float32Array(0),
  };
}

/**
 * What the vertex shader computes for point `i` of the ring's buffer: the stored point (in its message's frame) placed by the
 * transform-table row that the point's `aSegment` names, read from the arrays the GPU receives (float32, as uploaded).
 */
function shaderPosition(ring: Ring, i: number): number[] {
  const a = ring.storage!;
  const table = ring.poses;
  const row = ring.slots![i]! * 12;
  const p = [a[i * RING_FLOATS]!, a[i * RING_FLOATS + 1]!, a[i * RING_FLOATS + 2]!];
  return [0, 1, 2].map((r) => Math.fround(table[row + r * 4]! * p[0]! + table[row + r * 4 + 1]! * p[1]! + table[row + r * 4 + 2]! * p[2]! + table[row + r * 4 + 3]!));
}

/** The points the ring draws, in draw order, as [x, y, z, value] with x, y, z in the fixed frame as the shader places them. */
function drawn(points: Points): number[][] {
  const ring = ringOf(points)!;
  const a = ring.storage!;
  const out: number[][] = [];
  for (const g of ring.object.geometry.groups) {
    for (let i = g.start; i < g.start + g.count; i++) out.push([...shaderPosition(ring, i), a[i * RING_FLOATS + 3]!]);
  }
  return out;
}

const segmentInit = (count: number, timeS = 1): RingSegmentInit => ({ count, timeS, stamped: true, frame: "map", pose: identityPose(), lo: Infinity, hi: -Infinity, params: [] });
const ringMaterial = (d: Display): ShaderMaterial => (ringOf(objectOf(d))!.object.material as ShaderMaterial[])[0]!;

afterEach(() => {
  vi.useRealTimers();
  errors.length = 0;
});

describe("decay: point cloud", () => {
  test("decay 0 keeps the zero-copy path and no ring", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud");
    d.feed(cloud(10, "map", [[1, 2, 3, 0]]));
    const points = objectOf(d) as Points;
    expect(pointCloudStats(points)).toMatchObject({ views: 1, copies: 0 });
    expect(ringOf(points)).toBeNull();
    expect(points.geometry.drawRange.count).toBe(1);
  });

  test("messages accumulate, each placed with the transform at its own stamp, and expire against the newest stamp", () => {
    const h = host();
    h.tf.setTransform("map", "base", 10, { x: 0, y: 0, z: 0 }, Q);
    h.tf.setTransform("map", "base", 11, { x: 5, y: 0, z: 0 }, Q);
    h.tf.setTransform("map", "base", 12.5, { x: 10, y: 0, z: 0 }, Q);
    const d = topicDisplay(h, "point-cloud", { decay: 2, colorBy: "flat" });
    const points = objectOf(d) as Points;
    d.feed(cloud(10, "base", [[1, 0, 0, 0]]));
    d.feed(cloud(11, "base", [[1, 0, 0, 0]]));
    h.update(0);
    expect(drawn(points).map((p) => p[0])).toEqual([1, 6]);
    d.feed(cloud(12.5, "base", [[1, 0, 0, 0], [2, 0, 0, 0]]));
    // 12.5 - 10 > 2: the first message is gone; 12.5 - 11 <= 2: the second stays.
    expect(drawn(points).map((p) => p[0])).toEqual([6, 11, 12]);
    const ring = ringOf(points)!;
    expect(ring.segments).toHaveLength(2);
    expect(ring.stats()).toMatchObject({ points: 3, segments: 2, evicted: 1 });
    // The scene object stays in the fixed frame: the display does not move it with TF.
    h.update(1);
    expect(points.position.toArray()).toEqual([0, 0, 0]);
  });

  test("points stay where they were measured when the transform moves later", () => {
    const h = host();
    h.tf.setTransform("map", "base", 1, { x: 0, y: 0, z: 0 }, Q);
    const d = topicDisplay(h, "point-cloud", { decay: 100 });
    const points = objectOf(d) as Points;
    d.feed(cloud(1, "base", [[1, 1, 0, 0]]));
    h.tf.setTransform("map", "base", 2, { x: 50, y: 50, z: 0 }, Q);
    h.update(0);
    h.update(1);
    expect(drawn(points)[0]!.slice(0, 3)).toEqual([1, 1, 0]);
    d.feed(cloud(2, "base", [[1, 1, 0, 0]]));
    expect(drawn(points).map((p) => p[0])).toEqual([1, 51]);
  });

  test("a message's rotation places its points", () => {
    const h = host();
    const quarter = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    h.tf.setTransform("map", "base", 1, { x: 1, y: 0, z: 0 }, quarter);
    const d = topicDisplay(h, "point-cloud", { decay: 5 });
    d.feed(cloud(1, "base", [[2, 0, 0, 0]]));
    const p = drawn(objectOf(d) as Points)[0]!;
    expect(p[0]).toBeCloseTo(1, 6);
    expect(p[1]).toBeCloseTo(2, 6);
  });

  test("a message with no transform to the fixed frame is not kept", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 5 });
    d.feed(cloud(1, "nowhere", [[1, 0, 0, 0]]));
    expect(ringOf(objectOf(d) as Points)).toBeNull();
  });

  test("the cap drops the oldest messages and the buffer, allocated for the cap at the first message, is reused for the rest of the run", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 1000, maxPoints: 10 });
    const points = objectOf(d) as Points;
    for (let i = 0; i < 40; i++) d.feed(cloud(1 + i, "map", [[i, 0, 0, 0], [i, 1, 0, 0], [i, 2, 0, 0]]));
    const ring = ringOf(points)!;
    expect(ring.length).toBeLessThanOrEqual(10);
    expect(ring.length).toBeGreaterThanOrEqual(3);
    // The newest messages are the ones kept.
    const xs = drawn(points).map((p) => p[0] as number);
    expect(xs.at(-1)).toBe(39);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(39 - 3);
    expect(ring.stats().capacity).toBe(10);
    const storage = ring.storage;
    for (let i = 40; i < 80; i++) d.feed(cloud(1 + i, "map", [[i, 0, 0, 0]]));
    expect(ring.storage).toBe(storage);
    expect(ring.stats().growths).toBe(0);
    // A message larger than the cap is cut to it.
    const big = Array.from({ length: 50 }, (_, i) => [i, 0, 0, 0]);
    d.feed(cloud(200, "map", big));
    expect(ring.length).toBe(10);
  });

  test("the draw covers the kept messages in at most two ranges of one object, whatever their number", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 1000, maxPoints: 100 });
    const points = objectOf(d) as Points;
    for (let i = 0; i < 500; i++) d.feed(cloud(1 + i, "map", [[i, 0, 0, 0], [i, 1, 0, 0], [i, 2, 0, 0]]));
    const ring = ringOf(points)!;
    expect(ring.object.geometry.groups.length).toBeLessThanOrEqual(2);
    expect(ring.object.geometry.groups.reduce((n, g) => n + g.count, 0)).toBe(ring.length);
    expect(points.children).toHaveLength(1);
  });

  test("the ring allocates maxPoints at its first message, never grows mid-stream, and keeps its messages in order", () => {
    const ring = new PointRing(createPointsMaterial("segments"), 200000);
    expect(ring.storage).toBeNull();
    const write = (n: number, tag: number): void => {
      const slot = ring.reserve(n);
      for (let i = 0; i < slot.count; i++) slot.array[slot.offset + i * RING_FLOATS] = tag;
      ring.commit(segmentInit(slot.count, tag));
    };
    write(40000, 1);
    expect(ring.stats().capacity).toBe(200000);
    const storage = ring.storage;
    write(40000, 2);
    write(120000, 3);
    expect(ring.storage).toBe(storage);
    expect(ring.stats().growths).toBe(0);
    expect(ring.segments.map((s) => s.timeS)).toEqual([1, 2, 3]);
    const a = ring.storage!;
    expect(ring.segments.map((s) => a[s.start * RING_FLOATS])).toEqual([1, 2, 3]);
    // Each message has its own row of the transform table, and every one of its points names it.
    expect(new Set(ring.segments.map((s) => s.slot)).size).toBe(3);
    for (const s of ring.segments) expect(ring.slots!.subarray(s.start, s.start + s.count).every((v) => v === s.slot)).toBe(true);
    ring.setMaxPoints(100000);
    expect(ring.length).toBe(100000);
    expect(ring.segments.map((s) => s.timeS)).toEqual([3]);
    expect(ring.stats().growths).toBe(1);
    ring.clear();
    expect(ring.length).toBe(0);
    expect(ring.storage).not.toBeNull();
    ring.dispose();
    expect(ring.storage).toBeNull();
  });

  test("the ring keeps at most MAX_SEGMENTS messages, and table rows are reused only by messages that replace dropped ones", () => {
    const ring = new PointRing(createPointsMaterial("segments"), 100000);
    for (let i = 0; i < MAX_SEGMENTS + 10; i++) {
      const slot = ring.reserve(2);
      ring.commit(segmentInit(slot.count, i));
    }
    expect(ring.segments).toHaveLength(MAX_SEGMENTS);
    expect(new Set(ring.segments.map((s) => s.slot)).size).toBe(MAX_SEGMENTS);
    expect(ring.segments[0]!.timeS).toBe(10);
    ring.dispose();
  });

  test("the shader inputs place every kept point where transforming it on the CPU at its message's stamp puts it", () => {
    const h = host();
    const poses: [number, { x: number; y: number; z: number }, { x: number; y: number; z: number; w: number }][] = [
      [1, { x: 1, y: -2, z: 0.5 }, new Quaternion().setFromAxisAngle(new Vector3(0.3, -0.5, 0.8).normalize(), 0.9)],
      [2, { x: -4, y: 3, z: 1 }, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -2.1)],
      [3, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }],
    ];
    for (const [t, p, q] of poses) h.tf.setTransform("map", "lidar", t, p, { x: q.x, y: q.y, z: q.z, w: q.w });
    const d = topicDisplay(h, "point-cloud", { decay: 100, colorBy: "intensity" });
    const sensor = (t: number): number[][] => Array.from({ length: 50 }, (_, i) => [Math.sin(i + t) * 5, Math.cos(i * 2) * 3, (i % 7) - 3, i]);
    for (const [t] of poses) d.feed(cloud(t, "lidar", sensor(t)));
    const ring = ringOf(objectOf(d))!;
    for (const [k, [t, p, q]] of poses.entries()) {
      const segment = ring.segments[k]!;
      const m = new Matrix4().compose(new Vector3(p.x, p.y, p.z), new Quaternion(q.x, q.y, q.z, q.w), new Vector3(1, 1, 1));
      sensor(t).forEach((pt, i) => {
        const reference = new Vector3(Math.fround(pt[0]!), Math.fround(pt[1]!), Math.fround(pt[2]!)).applyMatrix4(m);
        const gpu = shaderPosition(ring, segment.start + i);
        expect(gpu[0]).toBeCloseTo(reference.x, 4);
        expect(gpu[1]).toBeCloseTo(reference.y, 4);
        expect(gpu[2]).toBeCloseTo(reference.z, 4);
        // Picking reads the same placement.
        const picked = ring.pointAt(segment, segment.start + i);
        expect(picked.x).toBeCloseTo(reference.x, 5);
        expect(picked.z).toBeCloseTo(reference.z, 5);
      });
    }
    h.dispose();
  });

  test("decay and the cap change at runtime", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 100 });
    const points = objectOf(d) as Points;
    for (let i = 0; i < 4; i++) d.feed(cloud(1 + i, "map", [[i, 0, 0, 0]]));
    expect(ringOf(points)!.length).toBe(4);
    d.setOptions({ decay: 1.5 });
    expect(drawn(points).map((p) => p[0])).toEqual([2, 3]);
    d.setOptions({ decay: 1.5, maxPoints: 1 });
    expect(ringOf(points)!.length).toBe(1);
    // Back to the latest message only: the ring is released and the last message is drawn from its buffer.
    d.setOptions({ decay: 0 });
    expect(ringOf(points)).toBeNull();
    expect(points.geometry.drawRange.count).toBe(1);
    expect(pointCloudStats(points)!.views).toBeGreaterThan(0);
    // And on again: the message on screen is the first one kept once a frame has run.
    d.setOptions({ decay: 5 });
    expect(points.geometry.drawRange.count).toBe(0);
    h.update(0);
    expect(ringOf(points)!.length).toBe(1);
  });

  test("messages stamped zero expire against the wall clock, and the display asks for a frame when one does", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    let renders = 0;
    const h = new DisplayHost({ fixedFrame: "map", requestRender: () => renders++ });
    const d = topicDisplay(h, "point-cloud", { decay: 2 });
    const points = objectOf(d) as Points;
    d.feed(cloud(0, "map", [[1, 0, 0, 0]]));
    vi.setSystemTime(1_001_000);
    d.feed(cloud(0, "map", [[2, 0, 0, 0]]));
    expect(ringOf(points)!.length).toBe(2);
    const before = renders;
    vi.advanceTimersByTime(1100);
    expect(renders).toBeGreaterThan(before);
    h.update(0);
    expect(drawn(points).map((p) => p[0])).toEqual([2]);
    vi.setSystemTime(1_005_000);
    h.update(1);
    expect(ringOf(points)!.length).toBe(0);
  });

  test("another fixed frame clears what was kept in the previous one", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 100 });
    const points = objectOf(d) as Points;
    d.feed(cloud(1, "map", [[1, 0, 0, 0]]));
    h.update(0);
    h.setFixedFrame("odom");
    h.update(1);
    expect(ringOf(points)!.length).toBe(0);
  });

  test("the colormap range spans the kept messages, or is the fixed min and max", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 2, colorBy: "intensity" });
    d.feed(cloud(1, "map", [[0, 0, 0, 10], [0, 0, 0, 20]]));
    const material = ringMaterial(d);
    expect(uniform(material, "uRange")).toEqual([10, 20]);
    d.feed(cloud(2, "map", [[0, 0, 0, 5], [0, 0, 0, 40]]));
    expect(uniform(material, "uRange")).toEqual([5, 40]);
    // The first message expires; the range follows what is kept.
    d.feed(cloud(3.5, "map", [[0, 0, 0, 15], [0, 0, 0, 16]]));
    expect(uniform(material, "uRange")).toEqual([5, 40]);
    d.feed(cloud(4.5, "map", [[0, 0, 0, 15], [0, 0, 0, 16]]));
    expect(uniform(material, "uRange")).toEqual([15, 16]);
    d.setOptions({ decay: 2, colorBy: "intensity", min: 0, max: 100 });
    expect(uniform(material, "uRange")).toEqual([0, 100]);
    d.setOptions({ decay: 2, colorBy: "intensity", min: 12, max: undefined });
    expect(uniform(material, "uRange")).toEqual([12, 16]);
    expect(uniform(material, "uMode")).toBe(1);
  });

  test("the axis colormap is over the fixed-frame coordinate of the kept points", () => {
    const h = host();
    h.tf.setTransform("map", "base", 1, { x: 0, y: 0, z: 10 }, Q);
    const d = topicDisplay(h, "point-cloud", { decay: 5, colorBy: "axis", axis: "z" });
    d.feed(cloud(1, "base", [[0, 0, 1, 0], [0, 0, 3, 0]]));
    expect(uniform(ringMaterial(d), "uRange")).toEqual([11, 13]);
    // Another axis is measured again over the kept points, in the fixed frame.
    h.tf.setTransform("map", "other", 1, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 });
    d.setOptions({ axis: "y" });
    expect(uniform(ringMaterial(d), "uRange")).toEqual([0, 0]);
    d.feed(cloud(1.5, "other", [[2, 0, 0, 0]]));
    // The quarter turn puts x = 2 of the frame `other` at y = 2 of the fixed frame.
    const [lo, hi] = uniform(ringMaterial(d), "uRange") as number[];
    expect(lo).toBe(0);
    expect(hi).toBeCloseTo(2, 6);
  });

  test("changing the field clears the kept messages, whose values are of the old field", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 5, colorBy: "intensity" });
    const points = objectOf(d) as Points;
    d.feed(cloud(1, "map", [[0, 0, 0, 1]]));
    d.setOptions({ decay: 5, colorBy: "flat" });
    expect(ringOf(points)!.length).toBe(0);
  });

  test("a frame override is the frame the transform is looked up for", () => {
    const h = host();
    h.tf.setTransform("map", "base", 1, { x: 7, y: 0, z: 0 }, Q);
    const d = topicDisplay(h, "point-cloud", { decay: 5, frame: "base" });
    d.feed(cloud(1, "elsewhere", [[1, 0, 0, 0]]));
    expect(drawn(objectOf(d) as Points)[0]![0]).toBe(8);
  });
});

describe("decay: laser scan", () => {
  test("scans become points in the fixed frame at arrival and expire; invalid beams are not drawn", () => {
    const h = host();
    h.tf.setTransform("map", "laser", 1, { x: 0, y: 0, z: 0 }, Q);
    h.tf.setTransform("map", "laser", 2, { x: 10, y: 0, z: 0 }, Q);
    const d = topicDisplay(h, "laser-scan", { decay: 5 });
    const points = objectOf(d) as Points;
    d.feed(scan(1, "laser", [1, Number.NaN, 2]));
    d.feed(scan(2, "laser", [1, 1, 1]));
    const ring = ringOf(points)!;
    expect(ring.length).toBe(6);
    const a = ring.storage!;
    // Beam 0 of the first scan: angle 0, range 1, in the laser frame, placed at the laser's pose at stamp 1.
    expect([a[0], a[1], a[2]]).toEqual([1, 0, 0]);
    expect(shaderPosition(ring, 0)).toEqual([1, 0, 0]);
    // The NaN beam is kept as an undrawable position so that indices match the scan.
    expect(Number.isNaN(a[RING_FLOATS]!)).toBe(true);
    expect(Number.isNaN(shaderPosition(ring, 1)[0]!)).toBe(true);
    // Beam 0 of the second scan: the laser had moved to x = 10.
    expect(a[3 * RING_FLOATS]).toBe(1);
    expect(shaderPosition(ring, 3)).toEqual([11, 0, 0]);
    d.feed(scan(7.5, "laser", [1]));
    expect(ring.segments).toHaveLength(1);
    expect(points.geometry.drawRange.count).toBe(0);
  });

  test("intensity colouring ranges over the kept scans", () => {
    const h = host();
    const d = topicDisplay(h, "laser-scan", { decay: 5, colorBy: "intensity" });
    const points = objectOf(d) as Points;
    const s1 = scan(1, "map", [1, 1]) as { intensities: Float32Array };
    s1.intensities = Float32Array.from([3, 9]);
    const s2 = scan(2, "map", [1, 1]) as { intensities: Float32Array };
    s2.intensities = Float32Array.from([1, 4]);
    d.feed(s1);
    d.feed(s2);
    const ring = ringOf(points)!;
    const material = (ring.object.material as ShaderMaterial[])[0]!;
    expect(uniform(material, "uRange")).toEqual([1, 9]);
    expect(uniform(material, "uMode")).toBe(1);
  });

  test("decay 0 draws the latest scan from its ranges, and back", () => {
    const h = host();
    const d = topicDisplay(h, "laser-scan", { decay: 5 });
    const points = objectOf(d) as Points;
    d.feed(scan(1, "map", [1, 2, 3]));
    d.setOptions({ decay: 0 });
    expect(ringOf(points)).toBeNull();
    expect(points.geometry.drawRange.count).toBe(3);
    expect((points.geometry.getAttribute("aRange") as BufferAttribute).count).toBe(3);
    d.setOptions({ decay: 5 });
    h.update(0);
    expect(ringOf(points)!.length).toBe(3);
  });
});

describe("decay: picking", () => {
  test("a ray picks the nearest kept point and reports its index, message-independent fields and the colour value", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 5, colorBy: "intensity" });
    d.feed(cloud(1, "map", [[0, 0, 0, 7], [1, 0, 0, 8]]));
    d.feed(cloud(2, "map", [[0, 5, 0, 9]]));
    const hit = d.pickRay(new Ray(new Vector3(1, 0, 10), new Vector3(0, 0, -1)), 0.1)!;
    expect(hit.details).toEqual({ kind: "point-cloud", index: 1, fields: { x: 1, y: 0, z: 0, intensity: 8 } });
    expect(d.pickRay(new Ray(new Vector3(3, 3, 10), new Vector3(0, 0, -1)), 0.1)).toBeNull();
    const box = d.pickBox({ viewProjection: orthographic(), width: 100, height: 100, x0: 0, y0: 0, x1: 100, y1: 100, limit: 2 })!;
    expect(box.total).toBe(3);
    expect(box.hits).toHaveLength(2);
  });
});

describe("decay: picking moved messages", () => {
  test("a ray and a box find a point of a rotated and translated message at its place in the fixed frame", () => {
    const h = host();
    const quarter = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    h.tf.setTransform("map", "lidar", 1, { x: 3, y: 1, z: 0 }, quarter);
    const d = topicDisplay(h, "point-cloud", { decay: 5, colorBy: "intensity" });
    // In the lidar frame (2, 0, 0); a quarter turn and the offset put it at (3, 3, 0) of the fixed frame.
    d.feed(cloud(1, "lidar", [[0, 0, 0, 1], [2, 0, 0, 5]]));
    const hit = d.pickRay(new Ray(new Vector3(3, 3, 10), new Vector3(0, 0, -1)), 0.05)!;
    expect(hit.details).toMatchObject({ kind: "point-cloud", index: 1 });
    expect(hit.point.x).toBeCloseTo(3, 6);
    expect(hit.point.y).toBeCloseTo(3, 6);
    expect(hit.distance).toBeCloseTo(10, 6);
    expect((hit.details as { fields: Record<string, number> }).fields["intensity"]).toBe(5);
    // Where the point sits in its own frame there is nothing.
    expect(d.pickRay(new Ray(new Vector3(2, 0, 10), new Vector3(0, 0, -1)), 0.05)).toBeNull();
    // A box around (3, 3) of the fixed frame holds only that point.
    const box = d.pickBox({ viewProjection: orthographic(), width: 100, height: 100, x0: 64, y0: 34, x1: 66, y1: 36, limit: 5 })!;
    expect(box.total).toBe(1);
    expect(box.hits[0]!.point.x).toBeCloseTo(3, 6);
    h.dispose();
  });

  test("a laser beam of a moved scan reports its range and angle in the scan frame", () => {
    const h = host();
    h.tf.setTransform("map", "laser", 1, { x: 10, y: 0, z: 0 }, Q);
    const d = topicDisplay(h, "laser-scan", { decay: 5 });
    d.feed(scan(1, "laser", [2, 2]));
    // Beam 1 is at 90 degrees, range 2: (0, 2) in the laser frame, (10, 2) in the fixed frame.
    const hit = d.pickRay(new Ray(new Vector3(10, 2, 10), new Vector3(0, 0, -1)), 0.05)!;
    expect(hit.details).toMatchObject({ kind: "laser-scan", index: 1 });
    expect((hit.details as { range: number }).range).toBeCloseTo(2, 5);
    expect(hit.point.x).toBeCloseTo(10, 5);
    h.dispose();
  });
});

/** Orthographic: clip x and y are the point's x and y over 10 metres, so the whole canvas covers [-10, 10]. */
function orthographic(): Matrix4 {
  return new Matrix4().set(0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 1);
}

describe("pointBudget", () => {
  const line = (n: number): number[][] => Array.from({ length: n }, (_, i) => [i * 0.01, 0, 0, i]);
  const indexOf = (g: { index: { array: ArrayLike<number> } | null }): number[] => Array.from(g.index?.array ?? []);

  test("above the budget a cloud submits every k-th point through an index; picking still sees every point; 0 draws all", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { pointBudget: 300 });
    const points = objectOf(d) as Points;
    d.feed(cloud(1, "map", line(1000)));
    const g = points.geometry;
    expect(indexOf(g).slice(0, 4)).toEqual([0, 4, 8, 12]);
    expect(g.drawRange.count).toBe(250);
    // Point 1 is not drawn but is still in the data that picking reads.
    const hit = d.pickRay(new Ray(new Vector3(0.01, 0, 10), new Vector3(0, 0, -1)), 0.001)!;
    expect(hit.details).toMatchObject({ index: 1 });
    d.feed(cloud(2, "map", line(200)));
    expect(g.index).toBeNull();
    expect(g.drawRange.count).toBe(200);
    d.feed(cloud(3, "map", line(1000)));
    d.setOptions({ pointBudget: 0 });
    expect([g.index, g.drawRange.count]).toEqual([null, 1000]);
    d.setOptions({ pointBudget: 500 });
    expect([indexOf(g).slice(0, 3), g.drawRange.count]).toEqual([[0, 2, 4], 500]);
    h.dispose();
  });

  test("with decay, the ring draws every k-th point of its room, its draw groups in index entries", () => {
    const ring = new PointRing(createPointsMaterial("segments"), 1000);
    ring.setBudget(250);
    const write = (n: number): void => {
      const slot = ring.reserve(n);
      ring.commit(segmentInit(slot.count));
    };
    write(300);
    const g = ring.object.geometry;
    // The first message allocates room for 1000 points (the cap): every 4th point, 250 index entries.
    expect([ring.stats().capacity, ring.drawStride]).toEqual([1000, 4]);
    expect(g.index?.count).toBe(250);
    expect(indexOf(g).slice(0, 3)).toEqual([0, 4, 8]);
    expect(g.groups).toEqual([{ start: 0, count: 75, materialIndex: 0 }]);
    write(301);
    // Both messages, points 0 to 600, are one run: index entries 0 to 150 (point 600 is entry 150).
    expect(g.groups).toEqual([{ start: 0, count: 151, materialIndex: 0 }]);
    write(500);
    // The ring wrapped: the third message is at 0 to 500, the second at 300 to 601 was overwritten and dropped.
    expect(ring.segments.map((s) => [s.start, s.count])).toEqual([[0, 500]]);
    expect(g.groups).toEqual([{ start: 0, count: 125, materialIndex: 0 }]);
    ring.setBudget(0);
    expect([ring.drawStride, g.index]).toEqual([1, null]);
    expect(g.groups).toEqual([{ start: 0, count: 500, materialIndex: 0 }]);
    ring.dispose();
  });

  test("the budget reaches a decaying cloud's ring and changes at runtime", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { decay: 100, maxPoints: 4000, pointBudget: 1000 });
    d.feed(cloud(1, "map", line(800)));
    const ring = ringOf(objectOf(d))!;
    expect(ring.drawStride).toBe(4);
    d.setOptions({ decay: 100, maxPoints: 4000, pointBudget: 0 });
    expect(ring.drawStride).toBe(1);
    h.dispose();
  });
});
