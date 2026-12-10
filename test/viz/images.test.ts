// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The image displays from images of every encoding captured off the wire from rclcpp: how the bytes
// reach the texture (zero copy where the layout allows), the compressed path, the Camera display and the
// 2D panel. Nothing here draws.

import jpeg from "jpeg-js";
import { DataTexture, FloatType, RGBAFormat, RedFormat, RedIntegerFormat, UnsignedByteType, UnsignedShortType, type Mesh, type ShaderMaterial } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DisplayHost, ImageDisplay, ImagePanel, ImageSurface, CameraDisplay, compressedMime, describeEncoding, infoTopicOf, resolveColormap, type ImageMessage } from "../../src/viz/index.js";
import { CompressedDecoder } from "../../src/viz/builtin/image/compressed.js";
import { createNode, QoS } from "../../src/ros/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { decode } from "./fixture-decode.js";

const uniform = (m: ShaderMaterial, name: string): unknown => (m.uniforms[name] as { value: unknown }).value;
const textureOf = (s: ImageSurface): DataTexture => uniform(s.material, "uData") as DataTexture;
const image = (name: string, offset = 4): { message: ImageMessage; backing: ArrayBuffer } => decode<ImageMessage>(name, offset);

describe("encodings", () => {
  test("every supported encoding is described, and an unknown one is not", () => {
    for (const e of ["rgb8", "bgr8", "rgba8", "bgra8", "mono8", "8UC1", "mono16", "16UC1", "32FC1", "bayer_rggb8", "bayer_bggr8", "bayer_gbrg8", "bayer_grbg8"]) expect(describeEncoding(e), e).not.toBeNull();
    expect(describeEncoding("yuv422")).toBeNull();
    expect(describeEncoding("bgr8")!.swap).toBe(true);
    expect(describeEncoding("bayer_gbrg8")!.bayerPattern).toBe(2);
  });

  test("the colour maps run from the first colour to the last, grey being linear", () => {
    const g = resolveColormap("gray");
    expect([...g.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
    expect([...g.subarray(255 * 4, 255 * 4 + 4)]).toEqual([255, 255, 255, 255]);
    expect(g[128 * 4]).toBe(128);
    const r = resolveColormap("depth-rainbow");
    expect(r[0]).toBeLessThan(r[255 * 4]!);
    expect(r[255 * 4 + 2]).toBeLessThan(40);
  });

  test("compressed formats are told by their name, or by their first bytes", () => {
    const jpg = decode<{ format: string; data: Uint8Array }>("compressed_image_jpeg").message;
    const png = decode<{ format: string; data: Uint8Array }>("compressed_image_png").message;
    expect(jpg.format).toBe("rgb8; jpeg compressed bgr8");
    expect(compressedMime(jpg.format, jpg.data)).toBe("image/jpeg");
    expect(compressedMime(png.format, png.data)).toBe("image/png");
    expect(compressedMime("", jpg.data)).toBe("image/jpeg");
    expect(compressedMime("", png.data)).toBe("image/png");
    expect(compressedMime("16UC1; compressedDepth png", png.data)).toBeNull();
    expect(compressedMime("", new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  test("the captured JPEG and PNG are the images they claim to be", () => {
    const jpg = decode<{ data: Uint8Array }>("compressed_image_jpeg").message.data;
    const decoded = jpeg.decode(jpg, { useTArray: true });
    expect([decoded.width, decoded.height]).toEqual([32, 24]);
    const png = decode<{ data: Uint8Array }>("compressed_image_png").message.data;
    expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    // Width and height are in the IHDR chunk.
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([32, 24]);
  });
});

describe("ImageSurface uploads", () => {
  test("rgb and bgr rows go to the GPU as they arrived: a one-channel texture as wide as a row is long in bytes", () => {
    const s = new ImageSurface();
    const { message, backing } = image("image_bgr8");
    s.feed(message);
    const t = textureOf(s);
    expect([t.image.width, t.image.height]).toEqual([24, 5]);
    expect(t.format).toBe(RedFormat);
    expect(t.type).toBe(UnsignedByteType);
    expect((t.image.data as Uint8Array).buffer).toBe(backing);
    expect(t.unpackAlignment).toBe(1);
    expect(uniform(s.material, "uSwap")).toBe(true);
    expect(uniform(s.material, "uSize")).toEqual([7, 5]);
    expect(s.material.defines).toHaveProperty("FMT_RGB");
    expect(s.counts).toEqual({ zeroCopy: 1, copied: 0, bitmaps: 0, planes: 0 });
    s.dispose();
  });

  test("rgba is an RGBA texture of the image's own size", () => {
    const s = new ImageSurface();
    const { message, backing } = image("image_rgba8");
    s.feed(message);
    const t = textureOf(s);
    expect([t.image.width, t.image.height, t.format]).toEqual([6, 4, RGBAFormat]);
    expect((t.image.data as Uint8Array).buffer).toBe(backing);
    expect(uniform(s.material, "uSwap")).toBe(false);
  });

  test("mono8 and Bayer are one channel, the Bayer pattern is passed on", () => {
    const s = new ImageSurface();
    s.feed(image("image_mono8").message);
    expect(s.material.defines).toHaveProperty("FMT_MONO8");
    expect(textureOf(s).image.width).toBe(12);
    s.feed(image("image_bayer_rggb8").message);
    expect(s.material.defines).toHaveProperty("FMT_BAYER");
    expect(s.material.defines).not.toHaveProperty("FMT_MONO8");
    expect(uniform(s.material, "uBayer")).toBe(0);
  });

  test("mono16 and 16UC1 are R16UI textures over a Uint16Array of the received buffer", () => {
    const s = new ImageSurface();
    const { message, backing } = image("image_mono16");
    s.feed(message);
    let t = textureOf(s);
    expect([t.format, t.type, t.internalFormat]).toEqual([RedIntegerFormat, UnsignedShortType, "R16UI"]);
    expect([t.image.width, t.image.height]).toEqual([5, 4]);
    const data = t.image.data as Uint16Array;
    expect(data.buffer).toBe(backing);
    expect(data[3]).toBe(9000);
    expect(s.material.defines).toHaveProperty("FMT_MONO16");
    s.feed(image("image_depth16").message);
    t = textureOf(s);
    expect(s.material.defines).toHaveProperty("FMT_DEPTH16");
    expect((t.image.data as Uint16Array)[5]).toBe(0);
    expect((t.image.data as Uint16Array)[6]).toBe(500 + 6 * 200);
  });

  test("32FC1 is an R32F texture over a Float32Array of the received buffer", () => {
    const s = new ImageSurface();
    const { message, backing } = image("image_depth32");
    s.feed(message);
    const t = textureOf(s);
    expect([t.type, t.internalFormat]).toEqual([FloatType, "R32F"]);
    const data = t.image.data as Float32Array;
    expect(data.buffer).toBe(backing);
    expect(data[2]).toBeCloseTo(0.8, 6);
    expect(Number.isNaN(data[7])).toBe(true);
  });

  test("a buffer that does not fit its element type is copied, once, into a buffer the surface reuses", () => {
    const s = new ImageSurface();
    // The body starts at an odd offset, so the 16-bit data is not 2-aligned.
    const first = image("image_mono16", 5);
    expect(first.message.data.byteOffset % 2).toBe(1);
    s.feed(first.message);
    const data = textureOf(s).image.data as Uint16Array;
    expect(data.buffer).not.toBe(first.backing);
    expect(data[3]).toBe(9000);
    expect(s.counts.copied).toBe(1);
    s.feed(image("image_mono16", 5).message);
    expect((textureOf(s).image.data as Uint16Array).buffer).toBe(data.buffer);
  });

  test("a big-endian 16-bit image is byte-swapped into the surface's buffer", () => {
    const s = new ImageSurface();
    const { message } = image("image_mono16_bigendian");
    expect(message.is_bigendian).toBe(1);
    s.feed(message);
    const data = textureOf(s).image.data as Uint16Array;
    expect(data[3]).toBe(9000);
    expect(data[19]).toBe(57000);
    expect(s.counts.copied).toBe(1);
  });

  test("an image of the same size reuses the texture; a new size makes a new one", () => {
    const s = new ImageSurface();
    s.feed(image("image_rgba8").message);
    const first = textureOf(s);
    s.feed(image("image_rgba8").message);
    expect(textureOf(s)).toBe(first);
    s.feed(image("image_mono8").message);
    expect(textureOf(s)).not.toBe(first);
  });

  test("bad input is reported: an unknown encoding, data shorter than the image", () => {
    const s = new ImageSurface();
    const { message } = image("image_rgba8");
    expect(() => s.feed({ ...message, encoding: "yuv422" })).toThrow(/unsupported image encoding/);
    expect(() => s.feed({ ...message, data: message.data.subarray(0, 10) })).toThrow(/bytes, .* needed/);
  });

  test("the colour range and scale follow the style, with the defaults of the encoding", () => {
    const s = new ImageSurface();
    s.feed(image("image_mono16").message);
    expect(uniform(s.material, "uRange")).toEqual([0, 65535]);
    s.feed(image("image_depth16").message);
    expect(uniform(s.material, "uRange")).toEqual([0.2, 5]);
    s.setStyle({ minValue: 1, maxValue: 3, colormap: "gray", alpha: 0.5 });
    expect(uniform(s.material, "uRange")).toEqual([1, 3]);
    expect(s.material.transparent).toBe(true);
  });

  test("a decoded bitmap becomes the texture and the previous bitmap is closed", () => {
    const s = new ImageSurface();
    const close = vi.fn();
    s.feedBitmap({ width: 32, height: 24, close } as unknown as ImageBitmap);
    expect([s.width, s.height]).toEqual([32, 24]);
    expect(s.material.defines).toHaveProperty("FMT_BITMAP");
    s.feedBitmap({ width: 32, height: 24, close } as unknown as ImageBitmap);
    expect(close).toHaveBeenCalledTimes(1);
    s.dispose();
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("compressed decoding", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("one image is decoded at a time and only the newest of those that wait is kept", async () => {
    const jpg = decode<never>("compressed_image_jpeg").message;
    const release: (() => void)[] = [];
    const made: number[] = [];
    vi.stubGlobal("createImageBitmap", (blob: Blob) => new Promise((resolve) => release.push(() => resolve({ width: blob.size, height: 1, close() {} }))));
    const got: ImageBitmap[] = [];
    const d = new CompressedDecoder((b) => b.kind === "bitmap" && got.push(b.bitmap), (e) => made.push(e.message.length));
    d.push(jpg, undefined);
    d.push(jpg, undefined);
    d.push(jpg, undefined);
    d.push(jpg, undefined);
    expect(release).toHaveLength(1);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(release).toHaveLength(1);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toHaveLength(2);
    expect(d.counts).toEqual({ decoded: 2, dropped: 2, failed: 0 });
  });

  test("an unsupported format and a failing decode are reported", async () => {
    const jpg = decode<{ format: string; data: Uint8Array }>("compressed_image_jpeg").message;
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("bad image")));
    const errs: string[] = [];
    const d = new CompressedDecoder(() => {}, (e) => errs.push(e.message));
    d.push({ ...jpg, format: "16UC1; compressedDepth png", data: new Uint8Array([1, 2, 3, 4, 5]) } as never, undefined);
    d.push(jpg as never, undefined);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(errs[0]).toMatch(/unsupported compressed image format/);
    expect(errs[1]).toBe("bad image");
    expect(d.counts.failed).toBe(2);
  });
});

describe("compressed displays", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("an image counts as handled when its bitmap is on the surface: images replaced while a decode ran are not", async () => {
    const release: (() => void)[] = [];
    vi.stubGlobal("createImageBitmap", () => new Promise((resolve) => release.push(() => resolve({ width: 32, height: 24, close() {} }))));
    const router = new MemoryRouter();
    const camera = createNode(router.connect(), { name: "camera" });
    const pub = camera.createPublisher("/cam/image/compressed", "sensor_msgs/msg/CompressedImage", { qos: QoS.sensorData });
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new ImageDisplay(true, { topic: "/cam/image/compressed" });
    h.add(d);
    await new Promise((r) => setTimeout(r, 30));
    const m = decode<never>("compressed_image_jpeg").message;
    for (let i = 0; i < 4; i++) pub.publish(m);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.stats().messages).toBe(0);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 10));
    release.shift()!();
    await new Promise((r) => setTimeout(r, 10));
    expect(d.stats().messages).toBe(2);
    expect(d.decoderCounts).toEqual({ decoded: 2, dropped: 2, failed: 0 });
    expect(d.imageSurface.width).toBe(32);
    h.dispose();
  });
});

describe("Image display", () => {
  test("a quad of the image's aspect ratio, `width` metres wide, in the header's frame", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new ImageDisplay(false, { width: 2 });
    h.add(d);
    d.feed(image("image_bgr8").message);
    const quad = (d as unknown as { mesh: Mesh }).mesh;
    expect(quad.scale.toArray()).toEqual([2, (2 * 5) / 7, 1]);
    expect(quad.visible).toBe(true);
    expect(d.frame).toBe("camera_optical");
    // Placed through TF at that frame.
    h.tf.setTransform("map", "camera_optical", 0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    h.update(0);
    expect((d as unknown as { object: { position: { x: number } } }).object.position.x).toBe(1);
    h.dispose();
  });

  test("the optical plane puts the image ahead of the frame, its top towards -y", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new ImageDisplay(false, { plane: "optical", distance: 2 });
    h.add(d);
    d.feed(image("image_rgba8").message);
    const quad = (d as unknown as { mesh: Mesh }).mesh;
    expect(quad.position.z).toBe(2);
    expect(quad.rotation.x).toBeCloseTo(Math.PI);
    h.dispose();
  });

  test("images arrive through the node and the display counts them", async () => {
    const router = new MemoryRouter();
    const camera = createNode(router.connect(), { name: "camera" });
    const pub = camera.createPublisher("/cam/image", "sensor_msgs/msg/Image", { qos: QoS.sensorData });
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new ImageDisplay(false, { topic: "/cam/image" });
    h.add(d);
    await new Promise((r) => setTimeout(r, 30));
    pub.publish(image("image_depth32").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.stats().messages).toBe(1);
    expect(d.imageSurface.width).toBe(6);
    h.dispose();
  });

  test("dispose frees the texture and the quad", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new ImageDisplay(false);
    h.add(d);
    d.feed(image("image_mono8").message);
    const dispose = vi.spyOn(textureOf(d.imageSurface), "dispose");
    d.dispose();
    expect(dispose).toHaveBeenCalled();
    h.dispose();
  });
});

describe("Camera display", () => {
  test("the info topic is the camera_info beside the image topic", () => {
    expect(infoTopicOf("/cam/image_raw")).toBe("/cam/camera_info");
    expect(infoTopicOf("/cam/image_raw/compressed")).toBe("/cam/camera_info");
    expect(infoTopicOf("/image")).toBe("/camera_info");
  });

  test("the image plane and the frustum follow the intrinsics of the CameraInfo", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new CameraDisplay({ distance: 2 });
    h.add(d);
    d.feedInfo(decode<never>("camera_info").message);
    d.feed({ ...image("image_rgba8").message, width: 6 });
    const root = (d as unknown as { root: { children: Mesh[] } }).root;
    const quad = root.children[0] as Mesh;
    // 640 x 480 pixels at fx = fy = 525 and distance 2.
    expect(quad.scale.x).toBeCloseTo((640 / 525) * 2, 9);
    expect(quad.scale.y).toBeCloseTo((480 / 525) * 2, 9);
    expect(quad.position.z).toBe(2);
    // The principal point is at (319.5, 239.5): the plane's centre is half a pixel from the axis.
    expect(quad.position.x).toBeCloseTo(((320 - 319.5) / 525) * 2, 9);
    const lines = root.children[1] as unknown as { geometry: { getAttribute(n: string): { array: Float32Array; count: number } } };
    const positions = lines.geometry.getAttribute("position");
    expect(positions.count).toBe(16);
    expect([...positions.array.subarray(0, 6)]).toEqual([0, 0, 0, expect.closeTo(((0 - 319.5) / 525) * 2, 5), expect.closeTo(((0 - 239.5) / 525) * 2, 5), 2]);
    d.setOptions({ view: "frustum" });
    expect(quad.visible).toBe(false);
    h.dispose();
  });

  test("an image and a camera info arrive on their own topics", async () => {
    const router = new MemoryRouter();
    const cam = createNode(router.connect(), { name: "camera" });
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new CameraDisplay({ topic: "/cam/image_raw" });
    h.add(d);
    await new Promise((r) => setTimeout(r, 30));
    cam.createPublisher("/cam/camera_info", "sensor_msgs/msg/CameraInfo", { qos: QoS.sensorData }).publish(decode<never>("camera_info").message);
    cam.createPublisher("/cam/image_raw", "sensor_msgs/msg/Image", { qos: QoS.sensorData }).publish(image("image_mono8").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.stats().messages).toBe(1);
    expect(d.updateStats().messages).toBe(1);
    h.dispose();
  });
});

describe("ImagePanel", () => {
  const scheduled: (() => void)[] = [];
  const scheduler = { request: (cb: () => void) => scheduled.push(cb), cancel: () => undefined };
  const stubRenderer = () => ({ render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn(), dispose: vi.fn() });

  test("one frame is drawn for any number of images before the next frame, and the image fits the canvas", () => {
    const renderer = stubRenderer();
    const panel = new ImagePanel(null, { fit: "contain" }, { renderer, scheduler: scheduler as never });
    panel.resize(100, 100, 2);
    expect(renderer.setPixelRatio).toHaveBeenCalledWith(2);
    panel.feed(image("image_bgr8").message);
    panel.feed(image("image_bgr8").message);
    scheduled.splice(0).forEach((cb) => cb());
    expect(renderer.render).toHaveBeenCalledTimes(1);
    // A 7 x 5 image in a square canvas is as wide as the canvas and 5/7 as tall.
    const scale = uniform(panel.imageSurface.material, "uScale") as number[];
    expect(scale[0]).toBe(1);
    expect(scale[1]).toBeCloseTo(5 / 7, 9);
    panel.setOptions({ fit: "stretch" });
    expect(uniform(panel.imageSurface.material, "uScale")).toEqual([1, 1]);
    expect(panel.stats().uploads.zeroCopy).toBe(2);
    panel.dispose();
    expect(renderer.dispose).toHaveBeenCalled();
  });

  test("images arrive through the node", async () => {
    const router = new MemoryRouter();
    const cam = createNode(router.connect(), { name: "camera" });
    const pub = cam.createPublisher("/cam/image", "sensor_msgs/msg/Image", { qos: QoS.sensorData });
    const panel = new ImagePanel(null, { topic: "/cam/image" }, { renderer: stubRenderer(), scheduler: scheduler as never, node: createNode(router.connect(), { name: "panel" }) });
    await new Promise((r) => setTimeout(r, 30));
    pub.publish(image("image_rgba8").message);
    await new Promise((r) => setTimeout(r, 30));
    expect(panel.stats().stats.messages).toBe(1);
    expect(panel.stats().width).toBe(6);
    panel.dispose();
  });
});
