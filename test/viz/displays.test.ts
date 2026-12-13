// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Converter tests of the display stage, from the payloads captured off the wire from rclcpp
// (test/fixtures/cdr). Nothing here draws: the objects are inspected, which is what the converters
// produce and what the GPU is given.

import { InstancedMesh, InterleavedBufferAttribute, Mesh, Points, type BufferAttribute, type DataTexture, type Object3D, type ShaderMaterial } from "three";
import { describe, expect, test } from "vitest";
import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import {
  DisplayHost,
  eigenSymmetric3,
  mapPalette,
  mapRenderOrder,
  MapDisplay,
  MarkerDisplay,
  MarkerType,
  TfDisplay,
  TopicDisplay,
  type Converter,
  type Display,
} from "../../src/viz/index.js";
import { pointCloudStats } from "../../src/viz/builtin/point-cloud.js";
import { resolveMeshUrl } from "../../src/viz/builtin/marker/mesh-loader.js";
import { createNode, QoS } from "../../src/ros/index.js";
import { loadFixtures } from "../cdr/fixture-replay.js";
import { MemoryRouter } from "../ros/memory-transport.js";

const codecs = createCodecs(standardRegistry(), "compiled");
const fixtures = new Map(loadFixtures().map((f) => [f.fixture.name, f]));

/** Decodes a fixture from a buffer that keeps the CDR body 8-byte aligned, as the transport delivers it; `backing` is that buffer. */
function decode<T = Record<string, never>>(name: string): { message: T; backing: ArrayBuffer } {
  const f = fixtures.get(name);
  if (!f) throw new Error(`no fixture ${name}`);
  const backing = new ArrayBuffer(f.payload.length + 16);
  const input = new Uint8Array(backing, 4, f.payload.length);
  input.set(f.payload);
  return { message: codecs.decode<T>(f.fixture.type, input), backing };
}

function host(): DisplayHost {
  return new DisplayHost({ fixedFrame: "map", onError: (e) => errors.push(e) });
}
const errors: unknown[] = [];

function topicDisplay(h: DisplayHost, type: string, options: Record<string, unknown> = {}): TopicDisplay {
  const d = h.registry.create(type, options) as TopicDisplay;
  h.add(d);
  return d;
}

function find<T extends Object3D>(root: Object3D, test: (o: Object3D) => boolean): T[] {
  const out: T[] = [];
  root.traverse((o) => {
    if (test(o)) out.push(o as T);
  });
  return out;
}

const uniform = (m: ShaderMaterial, name: string): unknown => (m.uniforms[name] as { value: unknown }).value;
const objectOf = (d: Display): Object3D => (d as unknown as { object: Object3D }).object;

describe("PointCloud2", () => {
  test("a cloud of float32 fields is drawn from the received buffer: one interleaved attribute whose stride is the point step", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { colorBy: "intensity" });
    const { message, backing } = decode<{ width: number; data: Uint8Array }>("point_cloud2");
    d.feed(message);
    const points = objectOf(d) as Points;
    const x = points.geometry.getAttribute("aX") as InterleavedBufferAttribute;
    const value = points.geometry.getAttribute("aValue") as InterleavedBufferAttribute;
    expect(x.data.array.buffer).toBe(backing);
    expect(x.data.stride).toBe(4);
    expect(value.offset).toBe(3);
    expect(points.geometry.drawRange.count).toBe(1024);
    expect(pointCloudStats(points)).toEqual({ views: 1, copies: 0, buffersReused: 0 });
    // The values are the message's own.
    const f32 = new Float32Array(message.data.buffer, message.data.byteOffset, 4);
    expect(x.data.array[0]).toBe(f32[0]);
    expect(uniform(points.material as ShaderMaterial, "uMode")).toBe(1);
  });

  test("the GPU buffer is reused for a cloud of the same size, replaced for a larger one, and the range follows the data", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { colorBy: "intensity" });
    const points = objectOf(d) as Points;
    d.feed(decode<never>("point_cloud2").message);
    const buffer = (points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data;
    const version = buffer.version;
    const again = decode<never>("point_cloud2");
    d.feed(again.message);
    expect((points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data).toBe(buffer);
    expect(buffer.array.buffer).toBe(again.backing);
    expect(buffer.version).toBe(version + 1);
    expect(pointCloudStats(points)?.buffersReused).toBe(1);
    const range = uniform(points.material as ShaderMaterial, "uRange") as number[];
    expect(range[0]).toBeGreaterThanOrEqual(0);
    expect(range[1]).toBeLessThanOrEqual(255);
    expect(range[1]).toBeGreaterThan(range[0] as number);
    // A larger cloud needs a new buffer.
    d.feed(decode<never>("point_cloud2_rgb").message);
    expect((points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data).not.toBe(buffer);
    // A smaller cloud of the same layout fits in what the buffer holds and keeps it.
    const bigBuffer = (points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data;
    const rgb = decode<{ width: number; row_step: number; data: Uint8Array }>("point_cloud2_rgb").message;
    d.feed({ ...rgb, width: 50, row_step: 50 * 32, data: rgb.data.subarray(0, 50 * 32) } as never);
    expect((points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data).toBe(bigBuffer);
    expect(points.geometry.drawRange.count).toBe(50);
    d.feed(rgb as never);
    expect((points.geometry.getAttribute("aX") as InterleavedBufferAttribute).data).toBe(bigBuffer);
    expect(points.geometry.drawRange.count).toBe(100);
  });

  test("the copy option packs the cloud into the display's buffer instead of reading the received one", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { colorBy: "intensity", copy: true });
    const points = objectOf(d) as Points;
    const { message, backing } = decode<never>("point_cloud2");
    d.feed(message);
    expect(pointCloudStats(points)).toEqual({ views: 0, copies: 1, buffersReused: 0 });
    const x = points.geometry.getAttribute("aX") as InterleavedBufferAttribute;
    expect(x.data.array.buffer).not.toBe(backing);
    d.setOptions({ copy: false });
    expect(pointCloudStats(points)?.views).toBe(1);
  });

  test("auto colour takes rgb, then rgba, then intensity, and falls back to flat", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud");
    const points = objectOf(d) as Points;
    const mode = (): unknown => uniform(points.material as ShaderMaterial, "uMode");
    d.feed(decode<never>("point_cloud2_rgb").message);
    expect(mode()).toBe(2);
    expect((points.geometry.getAttribute("aValue") as InterleavedBufferAttribute).offset).toBe(4);
    expect(pointCloudStats(points)?.views).toBe(1);
    d.feed(decode<never>("point_cloud2_rgba").message);
    expect(mode()).toBe(3);
    expect(pointCloudStats(points)?.views).toBe(2);
    d.feed(decode<never>("point_cloud2").message);
    expect(mode()).toBe(1);
    d.feed(decode<never>("point_cloud2_organized").message);
    expect(mode()).toBe(0);
    expect(points.geometry.getAttribute("aValue")).toBeUndefined();
    d.setOptions({ colorBy: "intensity" });
    expect(mode()).toBe(0);
    d.setOptions({ colorBy: "axis", axis: "x" });
    expect(mode()).toBe(4);
    const range = uniform(points.material as ShaderMaterial, "uRange") as number[];
    expect(range).toEqual([0, 7]);
  });

  test("a cloud of doubles with a uint8 intensity, padded rows and NaN points is packed, row by row", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud", { colorBy: "intensity" });
    const { message } = decode<never>("point_cloud2_f64");
    d.feed(message);
    const points = objectOf(d) as Points;
    expect(pointCloudStats(points)).toEqual({ views: 0, copies: 1, buffersReused: 0 });
    expect(points.geometry.drawRange.count).toBe(32);
    const x = points.geometry.getAttribute("aX") as InterleavedBufferAttribute;
    const a = x.data.array;
    const stride = x.data.stride;
    expect(stride).toBe(4);
    // Point (row 2, column 3): x = 1.5, y = 1.0, z = 0.75, intensity = 2 * 60 + 15.
    const p = (2 * 8 + 3) * stride;
    expect([a[p], a[p + 1], a[p + 2], a[p + 3]]).toEqual([1.5, 1, 0.75, 135]);
    // The NaN point (row 1, column 3) stays NaN: the shader does not draw it.
    expect(Number.isNaN(a[(1 * 8 + 3) * stride] as number)).toBe(true);
    // A second cloud of the same size reuses the packing buffer and the GPU buffer.
    d.feed(decode<never>("point_cloud2_f64").message);
    expect(pointCloudStats(points)).toEqual({ views: 0, copies: 2, buffersReused: 1 });
  });

  test("packed rgb and rgba values reach the GPU as the bits the message holds", () => {
    const h = host();
    const d = topicDisplay(h, "point-cloud");
    const points = objectOf(d) as Points;
    const rgb = decode<{ data: Uint8Array }>("point_cloud2_rgb");
    d.feed(rgb.message);
    const value = points.geometry.getAttribute("aValue") as InterleavedBufferAttribute;
    const array = value.data.array;
    const bits = new Uint32Array(array.buffer, array.byteOffset, array.length);
    // Point 10 of the fixture: r = 20, g = 235, b = 0x40.
    const at = 10 * value.data.stride + value.offset;
    expect(bits[at]).toBe((20 << 16) | (235 << 8) | 0x40);
  });
});

describe("LaserScan", () => {
  test("the ranges are the attribute as received and the shader gets the scan geometry", () => {
    const h = host();
    const d = topicDisplay(h, "laser-scan");
    const { message, backing } = decode<{ ranges: Float32Array; angle_min: number; angle_increment: number; range_min: number; range_max: number }>("laser_scan");
    d.feed(message);
    const points = objectOf(d) as Points;
    const range = points.geometry.getAttribute("aRange") as BufferAttribute;
    expect(range.array.buffer).toBe(backing);
    expect(range.array).toBe(message.ranges);
    expect(points.geometry.drawRange.count).toBe(360);
    const scan = uniform(points.material as ShaderMaterial, "uScan") as number[];
    expect(scan).toEqual([message.angle_min, message.angle_increment, message.range_min, message.range_max]);
    expect(points.geometry.getAttribute("aValue")).toBeUndefined();
    // Beams that are infinite, NaN or out of range stay in the array; the shader drops them.
    expect(message.ranges.some((r) => !Number.isFinite(r))).toBe(true);
  });

  test("intensity and range colouring add an attribute and a colormap range; the buffer is reused for the next scan", () => {
    const h = host();
    const d = topicDisplay(h, "laser-scan", { colorBy: "intensity" });
    const points = objectOf(d) as Points;
    d.feed(decode<never>("laser_scan").message);
    const attribute = points.geometry.getAttribute("aRange") as BufferAttribute;
    const value = points.geometry.getAttribute("aValue") as BufferAttribute;
    expect(value.count).toBe(360);
    expect(uniform(points.material as ShaderMaterial, "uRange")).toEqual([0, 254]);
    expect(uniform(points.material as ShaderMaterial, "uMode")).toBe(1);
    const next = decode<never>("laser_scan");
    d.feed(next.message);
    expect(points.geometry.getAttribute("aRange")).toBe(attribute);
    expect(attribute.array.buffer).toBe(next.backing);
    d.setOptions({ colorBy: "flat" });
    expect(points.geometry.getAttribute("aValue")).toBeUndefined();
  });
});

describe("Map", () => {
  type Grid = { info: { width: number; height: number; resolution: number }; data: Int8Array };

  test("a grid whose width is a multiple of four is the texture as received, four cells to an RGBA texel", () => {
    const h = host();
    const map = new MapDisplay();
    h.add(map);
    const { message, backing } = decode<Grid>("occupancy_grid");
    map.feed(message as never);
    const mesh = find<Mesh>(objectOf(map), (o) => (o as Mesh).isMesh)[0] as Mesh;
    const texture = uniform(mesh.material as ShaderMaterial, "uCells") as DataTexture;
    expect(texture.image.width).toBe(50);
    expect(texture.image.height).toBe(200);
    expect((texture.image.data as Uint8Array).buffer).toBe(backing);
    expect(map.counts).toMatchObject({ maps: 1, zeroCopyMaps: 1, copiedMaps: 0 });
    expect(uniform(mesh.material as ShaderMaterial, "uSize")).toEqual([200, 200]);
    expect(mesh.scale.x).toBeCloseTo(10, 6);
    expect(mesh.position.toArray()).toEqual([-5, -5, 0]);
    expect(mesh.visible).toBe(true);
  });

  test("layer sets the draw order below the lines and poses, z lifts the grid from its origin, and both can change later", () => {
    const h = host();
    const low = new MapDisplay({ layer: 0 });
    const high = new MapDisplay({ layer: 2, z: 0.05 });
    h.add(low);
    h.add(high);
    const grid = decode<Grid>("occupancy_grid").message as never;
    low.feed(grid);
    high.feed(grid);
    const meshOf = (d: MapDisplay): Mesh => find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh)[0] as Mesh;
    expect(meshOf(low).renderOrder).toBe(mapRenderOrder(0));
    expect(meshOf(high).renderOrder).toBe(mapRenderOrder(2));
    expect(meshOf(low).renderOrder).toBeLessThan(0);
    expect(meshOf(high).renderOrder).toBeGreaterThan(meshOf(low).renderOrder);
    expect(meshOf(low).position.z).toBe(0);
    expect(meshOf(high).position.z).toBeCloseTo(0.05, 9);
    low.setOptions({ layer: 5, z: 0.1 });
    expect(meshOf(low).renderOrder).toBe(mapRenderOrder(5));
    expect(meshOf(low).position.z).toBeCloseTo(0.1, 9);
    low.feed(grid);
    expect(meshOf(low).position.z).toBeCloseTo(0.1, 9);
    expect(mapRenderOrder(1e6)).toBe(mapRenderOrder(999));
  });

  test("any other width goes into a padded buffer that later grids reuse; the origin's rotation is applied", () => {
    const h = host();
    const map = new MapDisplay({ scheme: "costmap" });
    h.add(map);
    const { message } = decode<Grid>("occupancy_grid_small");
    map.feed(message as never);
    const mesh = find<Mesh>(objectOf(map), (o) => (o as Mesh).isMesh)[0] as Mesh;
    const texture = uniform(mesh.material as ShaderMaterial, "uCells") as DataTexture;
    expect(texture.image.width).toBe(2);
    const data = texture.image.data as Uint8Array;
    expect(data.length).toBe(2 * 4 * 5);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) expect(data[r * 8 + c], `${r},${c}`).toBe((message.data[r * 6 + c] as number) & 255);
    expect(mesh.quaternion.z).toBeCloseTo(Math.SQRT1_2, 6);
    expect(mesh.scale.x).toBeCloseTo(0.6, 6);
    map.feed(decode<Grid>("occupancy_grid_small").message as never);
    expect((texture.image.data as Uint8Array)).toBe(data);
    expect(map.counts).toMatchObject({ maps: 2, copiedMaps: 2, bufferAllocations: 1 });
  });

  test("an update is written into the grid and only the rows it covers are uploaded", () => {
    const h = host();
    const map = new MapDisplay();
    h.add(map);
    const full = decode<Grid>("occupancy_grid");
    const update = decode<{ x: number; y: number; width: number; height: number; data: Int8Array }>("occupancy_grid_update").message;
    // An update before the first grid is dropped.
    map.feedUpdate(update);
    expect(map.counts.updates).toBe(0);
    map.feed(full.message as never);
    const mesh = find<Mesh>(objectOf(map), (o) => (o as Mesh).isMesh)[0] as Mesh;
    const texture = uniform(mesh.material as ShaderMaterial, "uCells") as DataTexture;
    const original = (texture.image.data as Uint8Array).slice();
    // Before the grid has reached the GPU the whole texture is uploaded.
    map.feedUpdate(update);
    expect(texture.updateRanges).toHaveLength(0);
    expect(map.counts.updates).toBe(1);
    texture.onUpdate?.(texture);
    const data = texture.image.data as Uint8Array;
    expect(data.buffer).not.toBe(full.backing);
    expect(new Uint8Array(full.backing).slice(4 + 0, 4 + 8).length).toBe(8);
    map.feedUpdate(update);
    // Rows 20 to 23, texel-aligned: x = 10 starts in texel 2 and the width 8 ends at 18, in texel 4.
    expect(texture.updateRanges).toHaveLength(4);
    const stride = 50 * 4;
    expect(texture.updateRanges[0]).toEqual({ start: 20 * stride + 8, count: 12 });
    expect(texture.updateRanges[3]).toEqual({ start: 23 * stride + 8, count: 12 });
    for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) expect(data[(20 + r) * stride + 10 + c]).toBe((update.data[r * 8 + c] as number) & 255);
    // Cells outside the rectangle keep what the map said.
    expect(data[0]).toBe(original[0]);
    expect(data[19 * stride + 10]).toBe(original[19 * stride + 10]);
    // A whole grid replaces the data and clears the ranges.
    map.feed(decode<Grid>("occupancy_grid").message as never);
    expect(texture.updateRanges).toHaveLength(0);
    // Updates outside the grid are ignored.
    map.feedUpdate({ ...update, x: 199 });
    expect(map.counts.updates).toBe(2);
  });

  test("the display subscribes to the map (latched) and to its updates topic through the node", async () => {
    const router = new MemoryRouter();
    const robot = createNode(router.connect(), { name: "nav" });
    const mapPub = robot.createPublisher("/map", "nav_msgs/msg/OccupancyGrid", { qos: QoS.transientLocal });
    const updPub = robot.createPublisher("/map_updates", "map_msgs/msg/OccupancyGridUpdate");
    const map = decode<Grid>("occupancy_grid").message;
    mapPub.publish(map as never);
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const display = new MapDisplay({ topic: "/map" });
    h.add(display);
    await new Promise((r) => setTimeout(r, 30));
    expect(display.counts.maps).toBe(1);
    updPub.publish(decode<never>("occupancy_grid_update").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(display.counts.updates).toBe(1);
    display.setOptions({ updatesTopic: null });
    updPub.publish(decode<never>("occupancy_grid_update").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(display.counts.updates).toBe(1);
    h.dispose();
  });

  test("a 4000 x 4000 grid is one 1000 x 4000 texture taken from the received buffer; an update writes into a copy and uploads its rows", () => {
    const h = host();
    const map = new MapDisplay();
    h.add(map);
    const backing = new ArrayBuffer(4000 * 4000 + 8);
    const data = new Int8Array(backing, 8, 4000 * 4000);
    data[3999 * 4000 + 3999] = 100;
    map.feed({ header: { frame_id: "map", stamp: { sec: 0, nanosec: 0 } }, info: { width: 4000, height: 4000, resolution: 0.05, origin: { position: { x: -100, y: -100, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }, data } as never);
    const mesh = find<Mesh>(objectOf(map), (o) => (o as Mesh).isMesh)[0] as Mesh;
    const texture = uniform(mesh.material as ShaderMaterial, "uCells") as DataTexture;
    expect([texture.image.width, texture.image.height]).toEqual([1000, 4000]);
    expect((texture.image.data as Uint8Array).buffer).toBe(backing);
    expect(map.counts.zeroCopyMaps).toBe(1);
    texture.onUpdate?.(texture);
    map.feedUpdate({ x: 3900, y: 3900, width: 100, height: 100, data: new Int8Array(100 * 100).fill(50) });
    expect(texture.updateRanges).toHaveLength(100);
    expect(texture.updateRanges[0]).toEqual({ start: 3900 * 4000 + 3900, count: 100 });
    const written = texture.image.data as Uint8Array;
    expect(written.buffer).not.toBe(backing);
    expect(written[3999 * 4000 + 3999]).toBe(50);
    expect(data[3999 * 4000 + 3999]).toBe(100);
  });

  test("palettes: the map scheme runs white to black with unknown grey; the costmap leaves free cells transparent", () => {
    const m = mapPalette("map");
    expect([...m.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
    expect([...m.subarray(100 * 4, 100 * 4 + 4)]).toEqual([0, 0, 0, 255]);
    expect([...m.subarray(255 * 4, 255 * 4 + 4)]).toEqual([0x70, 0x89, 0x86, 255]);
    const c = mapPalette("costmap");
    expect(c[3]).toBe(0);
    expect([...c.subarray(50 * 4, 50 * 4 + 4)]).toEqual([127, 0, 128, 255]);
    expect([...c.subarray(99 * 4, 99 * 4 + 4)]).toEqual([0, 255, 255, 255]);
    expect([...c.subarray(100 * 4, 100 * 4 + 4)]).toEqual([255, 0, 255, 255]);
  });

  test("disposing frees the grid texture and the palette", () => {
    const h = host();
    const map = new MapDisplay();
    h.add(map);
    map.feed(decode<Grid>("occupancy_grid").message as never);
    const mesh = find<Mesh>(objectOf(map), (o) => (o as Mesh).isMesh)[0] as Mesh;
    const freed: string[] = [];
    (uniform(mesh.material as ShaderMaterial, "uCells") as DataTexture).addEventListener("dispose", () => freed.push("cells"));
    (uniform(mesh.material as ShaderMaterial, "uPalette") as DataTexture).addEventListener("dispose", () => freed.push("palette"));
    h.dispose();
    expect(freed.sort()).toEqual(["cells", "palette"]);
  });
});

describe("Path, Polygon, poses and odometry", () => {
  test("a path is one instanced line strip with a segment per pair of poses", () => {
    const h = host();
    const d = topicDisplay(h, "path");
    d.feed(decode<never>("path").message);
    const lines = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh)[0] as Mesh;
    expect((lines.geometry as unknown as { instanceCount: number }).instanceCount).toBe(9);
    const start = lines.geometry.getAttribute("iStart") as InterleavedBufferAttribute;
    const end = lines.geometry.getAttribute("iEnd") as InterleavedBufferAttribute;
    expect(start.data.array[0]).toBe(0);
    // Pose 2 is at (1.0, 1.0).
    expect([start.data.array[2 * 7], start.data.array[2 * 7 + 1]]).toEqual([1, 1]);
    expect(end.offset).toBe(7);
    d.setOptions({ poses: "axes", poseLength: 0.5 });
    const instanced = find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh);
    expect(instanced.reduce((n, m) => n + m.count, 0)).toBe(10 * 3);
  });

  test("a polygon is closed: the loop has as many segments as points", () => {
    const h = host();
    const d = topicDisplay(h, "polygon");
    d.feed(decode<never>("polygon_stamped").message);
    const lines = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh)[0] as Mesh;
    expect((lines.geometry as unknown as { instanceCount: number }).instanceCount).toBe(4);
    const start = lines.geometry.getAttribute("iStart") as InterleavedBufferAttribute;
    const end = lines.geometry.getAttribute("iEnd") as InterleavedBufferAttribute;
    expect([end.data.array[3 * 7 + 7], end.data.array[3 * 7 + 8]]).toEqual([start.data.array[0], start.data.array[1]]);
  });

  test("a pose is an arrow of two instances or axes of three; a pose array has one glyph per pose", () => {
    const h = host();
    const pose = topicDisplay(h, "pose");
    pose.feed(decode<never>("pose_stamped").message);
    const count = (d: Display): number => find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh).reduce((n, m) => n + m.count, 0);
    expect(count(pose)).toBe(2);
    pose.setOptions({ shape: "axes" });
    expect(count(pose)).toBe(3);
    pose.setOptions({ shape: "arrow" });
    expect(count(pose)).toBe(2);
    const array = topicDisplay(h, "pose-array");
    array.feed(decode<never>("pose_array").message);
    expect(count(array)).toBe(10);
    const meshes = find<InstancedMesh>(objectOf(array), (o) => (o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).count > 0);
    // Pose 3 of the array is at (3, 1.5, -3).
    const shaft = meshes[0] as InstancedMesh;
    expect([shaft.instanceMatrix.array[3 * 16 + 12], shaft.instanceMatrix.array[3 * 16 + 13], shaft.instanceMatrix.array[3 * 16 + 14]]).toEqual([3, 1.5, -3]);
  });

  test("the covariance of a pose is an ellipsoid with the eigenvalues as semi-axes", () => {
    const h = host();
    const d = topicDisplay(h, "pose-covariance", { covarianceScale: 1 });
    d.feed(decode<never>("pose_with_covariance_stamped").message);
    const ellipsoid = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh && !(o as InstancedMesh).isInstancedMesh)[0] as Mesh;
    expect(ellipsoid.visible).toBe(true);
    const e = ellipsoid.matrix.elements;
    // The fixture's diagonal is 0.01, 0.08, 0.15: the three axes are twice the standard deviations.
    const lengths = [Math.hypot(e[0] as number, e[1] as number, e[2] as number), Math.hypot(e[4] as number, e[5] as number, e[6] as number), Math.hypot(e[8] as number, e[9] as number, e[10] as number)].sort();
    expect(lengths[0]).toBeCloseTo(2 * Math.sqrt(0.01), 6);
    expect(lengths[1]).toBeCloseTo(2 * Math.sqrt(0.08), 6);
    expect(lengths[2]).toBeCloseTo(2 * Math.sqrt(0.15), 6);
    expect([e[12], e[13], e[14]]).toEqual([4, 5, 6]);
    d.setOptions({ covariance: false });
    expect(ellipsoid.visible).toBe(false);
  });

  test("odometry keeps the last N poses, skips poses within the tolerance, and shows the covariance of the latest", () => {
    const h = host();
    const d = topicDisplay(h, "odometry", { keep: 3 });
    const { message } = decode<{ pose: { pose: { position: { x: number } } } }>("odometry");
    const count = (): number => find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh).reduce((n, m) => n + m.count, 0);
    for (let i = 0; i < 5; i++) {
      message.pose.pose.position.x = i;
      d.feed(message);
    }
    expect(count()).toBe(3 * 2);
    // Within the tolerance of the last pose: not added.
    message.pose.pose.position.x = 4.01;
    d.feed(message);
    expect(count()).toBe(3 * 2);
    d.setOptions({ keep: 5 });
    expect(count()).toBe(3 * 2);
    d.setOptions({ keep: 1 });
    expect(count()).toBe(2);
    const ellipsoid = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh && !(o as InstancedMesh).isInstancedMesh)[0] as Mesh;
    expect(ellipsoid.visible).toBe(true);
  });

  test("odometry compares each pose with the last one kept, so a slow drift adds a pose every tolerance", () => {
    const h = host();
    const d = topicDisplay(h, "odometry", { keep: 100, positionTolerance: 0.1 });
    const { message } = decode<{ pose: { pose: { position: { x: number } } } }>("odometry");
    const count = (): number => find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh).reduce((n, m) => n + m.count, 0);
    for (let i = 0; i < 31; i++) {
      message.pose.pose.position.x = i * 0.04;
      d.feed(message);
    }
    // 0, 0.12, 0.24, ... : one pose per three steps, and the first.
    expect(count() / 2).toBe(11);
  });

  test("the eigen-decomposition of a symmetric 3x3 matrix reconstructs it", () => {
    const a = [4, 1, -2, 1, 2, 0.5, -2, 0.5, 3];
    const values = new Float64Array(3);
    const vectors = new Float64Array(9);
    eigenSymmetric3(Float64Array.from(a), values, vectors);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += (vectors[i * 3 + k] as number) * (values[k] as number) * (vectors[j * 3 + k] as number);
        expect(s).toBeCloseTo(a[i * 3 + j] as number, 9);
      }
    }
    expect((values[0] as number) + (values[1] as number) + (values[2] as number)).toBeCloseTo(9, 9);
  });
});

describe("TF display", () => {
  test("draws axes at every frame in the fixed frame and a link to each parent, redrawn when transforms change", () => {
    const h = host();
    const d = new TfDisplay();
    h.add(d);
    const q = { x: 0, y: 0, z: 0, w: 1 };
    h.tf.setTransform("map", "odom", 0, { x: 1, y: 0, z: 0 }, q, true);
    h.tf.setTransform("odom", "base_link", 1, { x: 0, y: 2, z: 0 }, q);
    h.tf.setTransform("base_link", "laser", 0, { x: 0, y: 0, z: 0.5 }, q, true);
    h.update(0);
    expect(d.drawn).toBe(4);
    const axes = find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh);
    expect(axes.reduce((n, m) => n + m.count, 0)).toBe(4 * 3);
    const links = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh && !(o as InstancedMesh).isInstancedMesh)[0] as Mesh;
    expect((links.geometry as unknown as { instanceCount: number }).instanceCount).toBe(3);
    // The laser is at (1, 2, 0.5) in the map frame.
    const shaft = axes.find((m) => m.count > 0) as InstancedMesh;
    const laser = 3 * 3;
    expect([shaft.instanceMatrix.array[laser * 16 + 12], shaft.instanceMatrix.array[laser * 16 + 13], shaft.instanceMatrix.array[laser * 16 + 14]]).toEqual([1, 2, 0.5]);
    h.tf.setTransform("odom", "base_link", 2, { x: 0, y: 3, z: 0 }, q);
    h.update(1);
    expect(shaft.instanceMatrix.array[laser * 16 + 13]).toBe(3);
    d.setOptions({ frames: ["map", "odom"] });
    h.update(2);
    expect(d.drawn).toBe(2);
    h.dispose();
  });

  test("the host redraws on every TF change while the display is attached", () => {
    let requests = 0;
    const h = new DisplayHost({ fixedFrame: "map", requestRender: () => requests++ });
    h.add(new TfDisplay());
    const before = requests;
    h.tf.setTransform("map", "base", 1, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    expect(requests).toBeGreaterThan(before);
  });
});

function stlTriangle(): Uint8Array {
  const bytes = new Uint8Array(84 + 50);
  new DataView(bytes.buffer).setUint32(80, 1, true);
  const f = new Float32Array(bytes.buffer, 0, 0);
  void f;
  const dv = new DataView(bytes.buffer);
  const verts = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  for (let i = 0; i < 9; i++) dv.setFloat32(84 + 12 + i * 4, verts[i] as number, true);
  return bytes;
}

describe("Marker and MarkerArray", () => {
  type Marker = { ns: string; id: number; type: number; action: number };
  type MarkerArray = { markers: Marker[] };
  const q = { x: 0, y: 0, z: 0, w: 1 };

  function markerHost(options: Record<string, unknown> = {}, now = () => 0): { h: DisplayHost; d: MarkerDisplay } {
    const h = host();
    const d = new MarkerDisplay("marker-array", options, now);
    h.add(d);
    return { h, d };
  }

  test.each([["marker"], ["marker-array"]] as const)("a %s latched before the display subscribed is drawn, and live ones after it", async (type) => {
    const router = new MemoryRouter();
    const array = type === "marker-array";
    const qos = { qos: { ...QoS.transientLocal, depth: 10 } };
    const pub = createNode(router.connect(), { name: "p" }).createPublisher<unknown>("/layout", `visualization_msgs/msg/${array ? "MarkerArray" : "Marker"}`, qos);
    const template = decode<MarkerArray>("marker_array_shapes").message.markers[0] as Marker;
    const publish = (id: number): void => {
      const m = { ...template, ns: "latched", id, action: 0 };
      pub.publish(array ? { markers: [m] } : m);
    };
    publish(1);
    publish(2);
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "s" }) });
    const d = new MarkerDisplay(type, { topic: "/layout" });
    h.add(d);
    await new Promise((r) => setTimeout(r, 50));
    const ids = (): number[] => [...((d as unknown as { byNamespace: Map<string, Map<number, unknown>> }).byNamespace.get("latched")?.keys() ?? [])];
    expect(ids()).toEqual([1, 2]);
    publish(3);
    expect(ids()).toEqual([1, 2, 3]);
    h.dispose();
  });

  test("every type of the captured array is drawn, and the shapes go to shared instanced batches", () => {
    const { h, d } = markerHost();
    const { message } = decode<MarkerArray>("marker_array_shapes");
    expect(new Set(message.markers.map((m) => m.type))).toEqual(new Set(Object.values(MarkerType).filter((t) => t <= 11)));
    h.tf.setTransform("map", "base_link", 0, { x: 5, y: 0, z: 0 }, q);
    d.feedArray(message as never);
    h.update(0);
    expect(d.size()).toBe(14);
    // Two arrows (two instances each), one cube plus the frame-locked cube, one sphere, one cylinder.
    const stats = d.inventory;
    expect(stats.instances).toBe(2 + 2 + 2 + 1 + 1);
    expect(stats.batches).toBeLessThanOrEqual(6);
    const lists = find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).count === 6);
    expect(lists.length).toBe(2);
    // The per-point colours of the list marker's line segments and the points reach the GPU.
    const points = find<Points>(objectOf(d), (o) => (o as Points).isPoints)[0] as Points;
    const color = points.geometry.getAttribute("aColor") as InterleavedBufferAttribute;
    expect(color.data.array[3 + 7]).toBeCloseTo(0.15, 6);
    expect(points.geometry.drawRange.count).toBe(6);
    // Triangles are flat shaded: the normal of the first triangle is +z.
    const triangles = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh && (o as Mesh).geometry.getAttribute("normal") !== undefined && (o as Mesh).geometry.getAttribute("aColor") !== undefined)[0] as Mesh;
    const normal = triangles.geometry.getAttribute("normal") as BufferAttribute;
    expect([normal.getX(0), normal.getY(0), normal.getZ(0)]).toEqual([0, 0, 1]);
    expect(triangles.geometry.drawRange.count).toBe(6);
  });

  test("a marker with a frame follows it when frame locked and stays where it was put otherwise", () => {
    const { h, d } = markerHost();
    const marker = (id: number, locked: boolean, frame: string): Marker =>
      ({
        header: { frame_id: frame, stamp: { sec: 0, nanosec: 0 } },
        ns: "t",
        id,
        type: MarkerType.CUBE,
        action: 0,
        pose: { position: { x: 0, y: 0, z: 0 }, orientation: q },
        scale: { x: 1, y: 1, z: 1 },
        color: { r: 1, g: 1, b: 1, a: 1 },
        lifetime: { sec: 0, nanosec: 0 },
        frame_locked: locked,
        points: [],
        colors: [],
        text: "",
        mesh_resource: "",
        mesh_file: { filename: "", data: new Uint8Array(0) },
        mesh_use_embedded_materials: false,
      }) as unknown as Marker;
    h.tf.setTransform("map", "base", 0, { x: 1, y: 0, z: 0 }, q);
    d.feedArray({ markers: [marker(1, true, "base"), marker(2, false, "base")] } as never);
    h.update(0);
    const mesh = find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh)[0] as InstancedMesh;
    const x = (slot: number): number => mesh.instanceMatrix.array[slot * 16 + 12] as number;
    expect([x(0), x(1)]).toEqual([1, 1]);
    h.tf.setTransform("map", "base", 1, { x: 4, y: 0, z: 0 }, q);
    h.update(1);
    expect([x(0), x(1)]).toEqual([4, 1]);
    // A marker whose frame is unknown is hidden (zero scale) until the transform exists.
    d.feedMarker(marker(3, false, "nowhere") as never);
    h.update(2);
    expect(mesh.instanceMatrix.array[2 * 16]).toBe(0);
    h.tf.setTransform("map", "nowhere", 0, { x: 7, y: 0, z: 0 }, q, true);
    h.update(3);
    expect(x(2)).toBe(7);
    expect(mesh.instanceMatrix.array[2 * 16]).toBe(1);
  });

  test("DELETE removes one marker, DELETEALL all, and a marker of another type replaces the one under its id", () => {
    const { h, d } = markerHost();
    d.feedArray(decode<MarkerArray>("marker_array_shapes").message as never);
    h.update(0);
    const before = d.size();
    d.feedArray(decode<MarkerArray>("marker_array_removals").message as never);
    h.update(1);
    expect(before).toBe(14);
    expect(d.size()).toBe(0);
    d.feedArray(decode<MarkerArray>("marker_array_shapes").message as never);
    const one = decode<MarkerArray>("marker_array_shapes").message.markers[2] as Marker;
    one.action = 2;
    one.id = 3;
    d.feedMarker(one as never);
    h.update(2);
    expect(d.size()).toBe(13);
    const cube = decode<MarkerArray>("marker_array_shapes").message.markers[2] as Marker;
    cube.type = MarkerType.SPHERE;
    d.feedMarker(cube as never);
    h.update(3);
    expect(d.size()).toBe(13);
  });

  test("a marker with a lifetime goes away when it runs out, and the display asks for a frame then", async () => {
    let t = 0;
    let requests = 0;
    const h = new DisplayHost({ fixedFrame: "map", requestRender: () => requests++ });
    const d = new MarkerDisplay("marker-array", {}, () => t);
    h.add(d);
    const { message } = decode<MarkerArray & { markers: { lifetime: { sec: number; nanosec: number } }[] }>("marker_array_shapes");
    for (const m of message.markers) m.lifetime = { sec: 0, nanosec: 0 };
    (message.markers[13] as { lifetime: { sec: number; nanosec: number } }).lifetime = { sec: 0, nanosec: 20_000_000 };
    h.tf.setTransform("map", "base_link", 0, { x: 0, y: 0, z: 0 }, q);
    const before = requests;
    d.feedArray(message as never);
    h.update(0);
    expect(d.size()).toBe(14);
    await new Promise((r) => setTimeout(r, 60));
    expect(requests).toBeGreaterThan(before + 1);
    t = 25;
    h.update(1);
    expect(d.size()).toBe(13);
    h.dispose();
  });

  test("a thousand cubes are one instanced draw", () => {
    const { h, d } = markerHost();
    const base = (decode<MarkerArray>("marker_array").message.markers[0] as unknown) as Record<string, unknown>;
    const markers = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: i, ns: "bulk", pose: { position: { x: i, y: 0, z: 0 }, orientation: q } }));
    d.feedArray({ markers } as never);
    h.update(0);
    expect(d.inventory).toMatchObject({ batches: 1, instances: 1000 });
    const drawn = find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).count > 0);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.count).toBe(1000);
    expect(drawn[0]?.instanceMatrix.array[999 * 16 + 12]).toBe(999);
    // Modifying the markers again reuses the batch and its GPU buffers.
    const mesh = drawn[0] as InstancedMesh;
    d.feedArray({ markers } as never);
    h.update(1);
    expect(find<InstancedMesh>(objectOf(d), (o) => (o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).count > 0)[0]).toBe(mesh);
  });

  test("meshes are fetched through the base URL, parsed as STL and shared between markers; others show a placeholder", async () => {
    expect(resolveMeshUrl("package://robot/meshes/base.stl", { meshBaseUrl: "http://host/meshes/" })).toBe("http://host/meshes/robot/meshes/base.stl");
    expect(resolveMeshUrl("https://x/y.stl")).toBe("https://x/y.stl");
    expect(resolveMeshUrl("package://robot/a.stl")).toBeNull();
    const fetched: string[] = [];
    const stl = stlTriangle();
    const { h, d } = markerHost({
      meshBaseUrl: "http://host",
      fetch: async (url: string) => {
        fetched.push(url);
        return { ok: true, status: 200, arrayBuffer: async () => stl.buffer };
      },
    });
    const shapes = decode<MarkerArray>("marker_array_shapes").message;
    const mesh = shapes.markers.find((m) => m.type === MarkerType.MESH_RESOURCE) as Marker;
    const second = { ...mesh, id: 99 };
    d.feedArray({ markers: [mesh, second] } as never);
    await new Promise((r) => setTimeout(r, 20));
    h.update(0);
    expect(fetched).toEqual(["http://host/robot/meshes/base.stl"]);
    expect(d.inventory.meshesRequested).toBe(1);
    const meshes = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh && (o as Mesh).geometry.getAttribute("position")?.count === 3);
    expect(meshes.length).toBe(2);
    expect(meshes[0]?.geometry).toBe(meshes[1]?.geometry);
    // Without a base URL the package URI cannot be fetched: a placeholder and an error.
    errors.length = 0;
    const plain = markerHost();
    plain.d.feedMarker(mesh as never);
    expect(String((errors[0] as Error).message)).toContain("meshBaseUrl");
    // The merged lines and text meshes are always there; the placeholder is the one other mesh.
    expect(find<Mesh>(objectOf(plain.d), (o) => (o as Mesh).isMesh && o.userData["pickable"] !== false).length).toBe(1);
  });

  test("disposing frees the batches, lists and textures", () => {
    const { h, d } = markerHost();
    d.feedArray(decode<MarkerArray>("marker_array_shapes").message as never);
    h.update(0);
    const geometries = find<Mesh>(objectOf(d), (o) => (o as Mesh).isMesh).map((m) => m.geometry);
    let freed = 0;
    for (const g of geometries) g.addEventListener("dispose", () => freed++);
    h.dispose();
    expect(freed).toBeGreaterThan(5);
  });
});

describe("converters are the generic extension point", () => {
  test("a user's converter registers next to the built-ins", () => {
    const converter: Converter<never, Object3D> = { messageType: "std_msgs/msg/Bool", create: () => new Mesh(), update: () => undefined };
    const h = host();
    h.registry.registerConverter("mine", converter);
    expect(h.registry.types()).toEqual(expect.arrayContaining(["tf", "map", "point-cloud", "laser-scan", "path", "pose", "pose-array", "pose-covariance", "odometry", "polygon", "marker", "marker-array", "mine"]));
  });
});
