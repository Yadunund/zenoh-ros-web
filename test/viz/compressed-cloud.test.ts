// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Decoding of point_cloud_transport's CompressedPointCloud2 (zlib, zstd, draco) from payloads that
// bench/publisher's wire_publisher encoded with the point_cloud_transport plugins
// (`wire_publisher dump`, test/fixtures/wire): a 64 x 48 depth-camera cloud of x, y, z, rgb.

import type { Points } from "three";
import { describe, expect, test } from "vitest";
import { createNode, QoS, type StandardMessages } from "../../src/ros/index.js";
import { DisplayHost, type TopicDisplay } from "../../src/viz/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { cloudTransportOf, decodeCompressedCloud, type CompressedPointCloud2 } from "../../src/viz/builtin/cloud/compressed-cloud.js";
import { wireFixture } from "./wire-fixtures.js";

type PointCloud2 = StandardMessages["sensor_msgs/msg/PointCloud2"];

const compressed = (name: string): CompressedPointCloud2 => wireFixture<CompressedPointCloud2>(name, "point_cloud_interfaces/msg/CompressedPointCloud2");
const raw = wireFixture<PointCloud2>("cloud_raw", "sensor_msgs/msg/PointCloud2");

function xyz(c: PointCloud2): Float32Array[] {
  const f = new Float32Array(c.data.buffer.slice(c.data.byteOffset, c.data.byteOffset + c.data.byteLength));
  const out: Float32Array[] = [];
  for (let i = 0; i < c.width * c.height; i++) out.push(f.subarray(i * 4, i * 4 + 4));
  return out;
}

describe("CompressedPointCloud2", () => {
  test("the transport of a topic is its last name component", () => {
    expect(cloudTransportOf("/camera/points/draco")).toBe("draco");
    expect(cloudTransportOf("/camera/points/zstd")).toBe("zstd");
    expect(cloudTransportOf("zlib")).toBe("zlib");
    expect(cloudTransportOf("/camera/points")).toBeNull();
    expect(cloudTransportOf("/camera/draco/points")).toBeNull();
    expect(cloudTransportOf(null)).toBeNull();
  });

  test.each(["zlib", "zstd"])("%s restores the cloud byte for byte", async (format) => {
    const m = compressed(`cloud_${format}`);
    expect(m.format).toBe(format);
    expect(m.compressed_data.length).toBeLessThan(raw.data.length);
    const c = await decodeCompressedCloud(m);
    expect([c.width, c.height, c.point_step, c.row_step, c.is_dense]).toEqual([raw.width, raw.height, raw.point_step, raw.row_step, raw.is_dense]);
    expect(c.fields).toEqual(raw.fields);
    expect(c.header).toEqual(raw.header);
    expect(Buffer.from(c.data).equals(Buffer.from(raw.data))).toBe(true);
  });

  test("lossless draco restores every point", async () => {
    const c = await decodeCompressedCloud(compressed("cloud_draco"));
    expect(c.width * c.height).toBe(raw.width * raw.height);
    expect(c.row_step).toBe(c.width * c.point_step);
    const key = (p: Float32Array): string => Array.from(new Uint32Array(p.buffer, p.byteOffset, 4)).join(",");
    const want = xyz(raw).map(key).sort();
    const got = xyz(c).map(key).sort();
    expect(got).toEqual(want);
  });

  test("quantised draco puts every point within half a quantisation step of a published one", async () => {
    const c = await decodeCompressedCloud(compressed("cloud_draco_q11"));
    const points = xyz(raw);
    expect(c.width * c.height).toBe(points.length);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) for (let k = 0; k < 3; k++) [lo, hi] = [Math.min(lo, p[k] as number), Math.max(hi, p[k] as number)];
    // Each axis is its own one-component attribute, quantised to 11 bits over its own range: the largest range bounds the step.
    const tolerance = (hi - lo) / 2 ** 11;
    const cell = 0.05;
    const grid = new Map<string, Float32Array[]>();
    const cellOf = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    for (const p of points) {
      const k = cellOf(p[0] as number, p[1] as number, p[2] as number);
      grid.set(k, [...(grid.get(k) ?? []), p]);
    }
    let worst = 0;
    for (const q of xyz(c)) {
      let best = Infinity;
      const [x, y, z] = [q[0] as number, q[1] as number, q[2] as number];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (const p of grid.get(cellOf(x + dx * cell, y + dy * cell, z + dz * cell)) ?? [])
              best = Math.min(best, Math.max(Math.abs((p[0] as number) - x), Math.abs((p[1] as number) - y), Math.abs((p[2] as number) - z)));
      worst = Math.max(worst, best);
    }
    expect(worst).toBeLessThanOrEqual(tolerance);
  });

  test("corrupt data and unknown formats are rejected", async () => {
    const z = compressed("cloud_zstd");
    await expect(decodeCompressedCloud({ ...z, compressed_data: z.compressed_data.slice(0, 100) })).rejects.toThrow(/zstd/);
    await expect(decodeCompressedCloud({ ...z, compressed_data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) })).rejects.toThrow(/not a zstd frame/);
    const l = compressed("cloud_zlib");
    await expect(decodeCompressedCloud({ ...l, compressed_data: l.compressed_data.slice(0, 200) })).rejects.toThrow();
    await expect(decodeCompressedCloud({ ...l, row_step: l.row_step - 16 })).rejects.toThrow(/longer than/);
    const d = compressed("cloud_draco");
    await expect(decodeCompressedCloud({ ...d, compressed_data: new Uint8Array(64) })).rejects.toThrow(/not a draco/);
    await expect(decodeCompressedCloud({ ...d, format: "lz4" })).rejects.toThrow(/unsupported/);
    // The modules stay usable after a failure.
    expect((await decodeCompressedCloud(z)).data.length).toBe(raw.data.length);
    expect((await decodeCompressedCloud(d)).data.length).toBe(raw.data.length);
  });
});

describe("the point-cloud display on a point_cloud_transport topic", () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  async function show(topic: string, options: Record<string, unknown>, publishAs: string, message: unknown, count = 1) {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "camera" }).createPublisher(topic, publishAs, { qos: QoS.sensorData });
    const errors: unknown[] = [];
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }), onError: (e) => errors.push(e) });
    const d = h.registry.create("point-cloud", { topic, ...options }) as TopicDisplay;
    h.add(d);
    await sleep(30);
    for (let i = 0; i < count; i++) pub.publish(message as never);
    // A raw PointCloud2 is converted at the next drawn frame (conflation); a decoded one on arrival.
    for (let i = 0; i < 50 && d.messages < 1; i++) {
      await sleep(20);
      h.update(i * 16);
    }
    await sleep(50);
    const points = (d as unknown as { object: Points }).object;
    return { h, d, points, errors };
  }

  test.each(["zlib", "zstd", "draco"])("a %s topic is subscribed as CompressedPointCloud2 and drawn", async (format) => {
    const { h, d, points, errors } = await show(`/camera/points/${format}`, { colorBy: "rgb" }, "point_cloud_interfaces/msg/CompressedPointCloud2", compressed(`cloud_${format}`));
    expect(errors).toEqual([]);
    expect(d.messages).toBe(1);
    expect(d.stats().messages).toBe(1);
    expect(d.transcodeCounts).toEqual({ decoded: 1, dropped: 0, failed: 0 });
    expect(points.geometry.drawRange.count).toBe(raw.width * raw.height);
    expect(d.frame).toBe("map");
    h.dispose();
    expect(d.transcodeCounts).toBeNull();
  });

  test("`transport: compressed` decodes a topic of any name, `raw` keeps PointCloud2", async () => {
    const a = await show("/points_compressed", { transport: "compressed" }, "point_cloud_interfaces/msg/CompressedPointCloud2", compressed("cloud_zstd"));
    expect(a.points.geometry.drawRange.count).toBe(raw.width * raw.height);
    a.h.dispose();
    const b = await show("/odd/zstd", { transport: "raw" }, "sensor_msgs/msg/PointCloud2", raw);
    expect(b.d.transcodeCounts).toBeNull();
    expect(b.points.geometry.drawRange.count).toBe(raw.width * raw.height);
    b.h.dispose();
  });

  test("a message that fails to decode is reported", async () => {
    const bad = { ...compressed("cloud_zstd"), compressed_data: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]) };
    const { h, d, errors } = await show("/camera/points/zstd", {}, "point_cloud_interfaces/msg/CompressedPointCloud2", bad);
    expect(errors.length).toBe(1);
    expect(d.transcodeCounts?.failed).toBe(1);
    expect(d.messages).toBe(0);
    h.dispose();
  });
});
