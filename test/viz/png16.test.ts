// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// 16-bit greyscale PNG: the decoder on every scanline filter, the detection of the formats image_transport
// publishes, and the compressed decoder and the displays turning such a message into a colour-mapped depth image.

import type { DataTexture, ShaderMaterial } from "three";
import { describe, expect, test } from "vitest";
import { createNode, QoS } from "../../src/ros/index.js";
import { DisplayHost, ImageDisplay, ImagePanel, type ImageMessage } from "../../src/viz/index.js";
import { CompressedDecoder, decodeDepth, depthCodecOf } from "../../src/viz/builtin/image/compressed.js";
import { decodePng16, isPng16, readPng, unfilter16 } from "../../src/viz/builtin/image/png16.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { compressedDepthHeader, depthFrame, encodePng16 } from "../../bench/pages/png16-fixtures.js";

const W = 37;
const H = 23;
const frame = depthFrame(W, H);
const header = { stamp: { sec: 5, nanosec: 0 }, frame_id: "camera_optical" };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const message = (format: string, data: Uint8Array): never => ({ header, format, data }) as never;
const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

describe("png16 decoder", () => {
  test.each([
    ["none", () => 0],
    ["sub", () => 1],
    ["up", () => 2],
    ["average", () => 3],
    ["paeth", () => 4],
    ["mixed", (y: number) => y % 5],
  ])("reproduces every sample with the %s filter", async (_name, filterOf) => {
    const png = encodePng16(frame, W, H, { filterOf });
    const out = await decodePng16(png);
    expect([out.width, out.height]).toEqual([W, H]);
    expect(Array.from(out.data)).toEqual(Array.from(frame));
  });

  test("joins several IDAT chunks, and reads from an offset", async () => {
    const png = encodePng16(frame, W, H, { filterOf: (y) => 1 + (y % 4), idatChunks: 5 });
    expect(readPng(png).idat.length).toBeGreaterThan(0);
    const out = await decodePng16(concat(new Uint8Array(12), png), 12);
    expect(Array.from(out.data)).toEqual(Array.from(frame));
  });

  test("keeps the full 16 bits of a sample", async () => {
    const samples = new Uint16Array([0, 1, 255, 256, 65535, 40000]);
    const out = await decodePng16(encodePng16(samples, 3, 2, { filterOf: () => 2 }));
    expect(Array.from(out.data)).toEqual(Array.from(samples));
  });

  test("detects 16-bit greyscale only", () => {
    const png = encodePng16(frame, W, H);
    expect(isPng16(png)).toBe(true);
    expect(isPng16(concat(compressedDepthHeader(), png), 12)).toBe(true);
    const eight = png.slice();
    eight[24] = 8;
    expect(isPng16(eight)).toBe(false);
    const rgb = png.slice();
    rgb[25] = 2;
    expect(isPng16(rgb)).toBe(false);
    expect(isPng16(new Uint8Array(40))).toBe(false);
    expect(isPng16(new Uint8Array(5))).toBe(false);
  });

  test("rejects malformed and unsupported data", async () => {
    const png = encodePng16(frame, W, H);
    await expect(decodePng16(new Uint8Array(100))).rejects.toThrow(/not a PNG/);
    await expect(decodePng16(png.subarray(0, 60))).rejects.toThrow(/truncated|past the end|no image data/);
    const eight = png.slice();
    eight[24] = 8;
    await expect(decodePng16(eight)).rejects.toThrow(/16-bit greyscale/);
    expect(() => unfilter16(new Uint8Array([9, 0, 0]), 1, 1, new Uint16Array(1))).toThrow(/filter 9/);
  });
});

describe("16-bit PNG in a CompressedImage", () => {
  const png = encodePng16(frame, W, H, { filterOf: (y) => y % 5 });

  test("the format names that image_transport uses are recognised", () => {
    expect(depthCodecOf("16UC1; png compressed", png)).toEqual({ codec: "png", offset: 0, encoding: "16UC1", quantisation: null });
    expect(depthCodecOf("mono16; png compressed", png)?.encoding).toBe("mono16");
    expect(depthCodecOf("16UC1; compressedDepth png", concat(compressedDepthHeader(), png))).toEqual({ codec: "png", offset: 12, encoding: "16UC1", quantisation: null });
    expect(depthCodecOf("32FC1; compressedDepth png", concat(compressedDepthHeader(1000, 2), png))).toEqual({ codec: "png", offset: 12, encoding: "32FC1", quantisation: { a: 1000, b: 2 } });
    expect(depthCodecOf("rgb8; png compressed", png)?.encoding).toBe("16UC1");
    expect(depthCodecOf("jpeg", png)).toBeNull();
    expect(depthCodecOf("16UC1; png compressed", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });

  test("decodes to a 16UC1 image in the host's byte order, in millimetres", async () => {
    const m = message("16UC1; png compressed", png);
    const image = await decodeDepth(m, depthCodecOf("16UC1; png compressed", png)!);
    expect([image.width, image.height, image.encoding, image.step]).toEqual([W, H, "16UC1", W * 2]);
    expect(image.header).toBe(header);
    expect(Array.from(new Uint16Array(image.data.buffer, image.data.byteOffset, W * H))).toEqual(Array.from(frame));
  });

  test("a quantised compressedDepth image becomes float metres, NaN where the sample is 0", async () => {
    const samples = new Uint16Array([0, 100, 200, 300]);
    const data = concat(compressedDepthHeader(1000, 50), encodePng16(samples, 2, 2));
    const image = await decodeDepth(message("32FC1; compressedDepth png", data), depthCodecOf("32FC1; compressedDepth png", data)!);
    expect([image.encoding, image.step]).toEqual(["32FC1", 8]);
    const metres = new Float32Array(image.data.buffer, image.data.byteOffset, 4);
    expect(metres[0]).toBeNaN();
    expect(metres[1]).toBeCloseTo(1000 / 50, 4);
    expect(metres[3]).toBeCloseTo(1000 / 250, 4);
  });

  test("the compressed decoder hands a 16-bit PNG over as a raw image and counts it", async () => {
    const images: ImageMessage[] = [];
    const errors: string[] = [];
    const d = new CompressedDecoder<undefined>((decoded) => decoded.kind === "image" && images.push(decoded.image), (e) => errors.push(e.message));
    d.push(message("16UC1; png compressed", png), undefined);
    await sleep(30);
    expect(images).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(d.counts).toEqual({ decoded: 1, dropped: 0, failed: 0 });
  });

  function depthTexture(surface: { material: ShaderMaterial }): DataTexture {
    return (surface.material.uniforms["uData"] as { value: DataTexture }).value;
  }

  test("the image display colour-maps it as depth with the configured range", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "camera" }).createPublisher("/depth/compressedDepth", "sensor_msgs/msg/CompressedImage", { qos: QoS.sensorData });
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new ImageDisplay(true, { topic: "/depth/compressedDepth", frame: "map", minValue: 0.3, maxValue: 5 });
    h.add(d);
    await sleep(30);
    pub.publish({ header, format: "16UC1; compressedDepth png", data: concat(compressedDepthHeader(), png) });
    await sleep(80);
    expect(d.decoderCounts).toEqual({ decoded: 1, dropped: 0, failed: 0 });
    expect(d.stats().messages).toBe(1);
    const surface = d.imageSurface;
    expect([surface.width, surface.height]).toEqual([W, H]);
    expect(Array.from(depthTexture(surface).image.data as Uint16Array)).toEqual(Array.from(frame));
    expect(surface.material.uniforms["uRange"]!.value).toEqual([0.3, 5]);
    expect(surface.material.defines).toHaveProperty("FMT_DEPTH16");
    expect(surface.counts.bitmaps).toBe(0);
    d.setOptions({ minValue: 0.5, maxValue: 3 });
    expect(surface.material.uniforms["uRange"]!.value).toEqual([0.5, 3]);
    h.dispose();
  });

  test("the 2D panel shows it", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "camera" }).createPublisher("/depth/compressed", "sensor_msgs/msg/CompressedImage", { qos: QoS.sensorData });
    const scheduled: (() => void)[] = [];
    const renderer = { render: () => undefined, setSize: () => undefined, setPixelRatio: () => undefined, dispose: () => undefined };
    const panel = new ImagePanel(null, { topic: "/depth/compressed", minValue: 0.3, maxValue: 5 }, { node: createNode(router.connect(), { name: "panel" }), renderer, scheduler: { request: (cb) => scheduled.push(cb as () => void), cancel: () => undefined } });
    await sleep(30);
    pub.publish({ header, format: "16UC1; png compressed", data: png });
    await sleep(80);
    const s = panel.stats();
    expect(s.decoder).toEqual({ decoded: 1, dropped: 0, failed: 0 });
    expect([s.width, s.height, s.stats.messages]).toEqual([W, H, 1]);
    expect(s.uploads.bitmaps).toBe(0);
    panel.dispose();
  });
});
