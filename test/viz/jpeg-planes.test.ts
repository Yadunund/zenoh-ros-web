// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The JPEG path through WebCodecs' ImageDecoder: the decoder copies a frame's planes into its own
// buffers (two, used in turn), hands RGB frames over as raw images and falls back to createImageBitmap
// for formats it cannot draw; the surface makes one texture per plane and converts with the frame's
// colour matrix. ImageDecoder and VideoFrame are stubs here.

import { type DataTexture, type Matrix3, type ShaderMaterial } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ImageSurface } from "../../src/viz/index.js";
import { CompressedDecoder, framePixels, type DecodedImage } from "../../src/viz/builtin/image/compressed.js";
import { yuvToRgb, type PlanarImage } from "../../src/viz/builtin/image/image-surface.js";

const header = { stamp: { sec: 1, nanosec: 0 }, frame_id: "camera" };
const jpegMessage = { header, format: "jpeg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A VideoFrame stub of `format` whose copyTo fills plane p with the value p + 1 (or each byte's index for packed formats). */
function fakeFrame(format: string, width: number, height: number, matrix = "smpte170m", fullRange: boolean | null = true): VideoFrame & { closed: boolean; layouts: PlaneLayout[][] } {
  const frame = {
    format,
    visibleRect: { x: 0, y: 0, width, height },
    displayWidth: width,
    displayHeight: height,
    colorSpace: { matrix, fullRange },
    closed: false,
    layouts: [] as PlaneLayout[][],
    copyTo(dest: Uint8Array, options: { layout: PlaneLayout[] }): Promise<PlaneLayout[]> {
      frame.layouts.push(options.layout);
      const ends = options.layout.map((l, i) => options.layout[i + 1]?.offset ?? dest.length);
      options.layout.forEach((l, p) => dest.fill(p + 1, l.offset, ends[p]));
      return Promise.resolve(options.layout);
    },
    close() {
      frame.closed = true;
    },
  };
  return frame as unknown as VideoFrame & { closed: boolean; layouts: PlaneLayout[][] };
}

/** Stubs ImageDecoder with one that returns frames from `next`. */
function stubDecoder(next: () => VideoFrame | Error): { constructed: number } {
  const counts = { constructed: 0 };
  class FakeImageDecoder {
    constructor() {
      counts.constructed++;
    }
    decode(): Promise<{ image: VideoFrame }> {
      const f = next();
      return f instanceof Error ? Promise.reject(f) : Promise.resolve({ image: f });
    }
    close(): void {}
  }
  vi.stubGlobal("ImageDecoder", FakeImageDecoder);
  return counts;
}

describe("JPEG planes from ImageDecoder", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("an I420 frame of odd size gives Y and two chroma planes of the rounded-up half size, packed tightly", async () => {
    const frame = fakeFrame("I420", 5, 3);
    const out = await framePixels(frame, null, header);
    expect(out?.decoded.kind).toBe("planes");
    const p = (out?.decoded as { planes: PlanarImage }).planes;
    expect([p.layout, p.width, p.height, p.chromaWidth, p.chromaHeight]).toEqual(["planar", 5, 3, 3, 2]);
    expect(p.planes.map((x) => x.length)).toEqual([15, 6, 6]);
    expect(p.planes.map((x) => x[0])).toEqual([1, 2, 3]);
    expect(frame.layouts[0]).toEqual([
      { offset: 0, stride: 5 },
      { offset: 15, stride: 3 },
      { offset: 21, stride: 3 },
    ]);
    expect([p.matrix, p.fullRange]).toEqual(["bt601", true]);
  });

  test("4:2:2, 4:4:4 and NV12 have their plane sizes; the colour space sets the matrix and range", async () => {
    const i422 = (await framePixels(fakeFrame("I422", 7, 4, "bt709", false), null, header))?.decoded as { planes: PlanarImage };
    expect([i422.planes.chromaWidth, i422.planes.chromaHeight, i422.planes.matrix, i422.planes.fullRange]).toEqual([4, 4, "bt709", false]);
    const i444 = (await framePixels(fakeFrame("I444", 7, 4, "bt470bg", null), null, header))?.decoded as { planes: PlanarImage };
    expect([i444.planes.chromaWidth, i444.planes.chromaHeight, i444.planes.matrix, i444.planes.fullRange]).toEqual([7, 4, "bt601", true]);
    const nv12 = (await framePixels(fakeFrame("NV12", 6, 4), null, header))?.decoded as { planes: PlanarImage };
    expect([nv12.planes.layout, nv12.planes.planes.length, nv12.planes.planes[1]?.length]).toEqual(["nv12", 2, 3 * 2 * 2]);
  });

  test("an RGB frame (greyscale or CMYK JPEG) is a raw bgra8 or rgba8 image; another format is refused", async () => {
    const out = await framePixels(fakeFrame("BGRX", 3, 2), null, header);
    expect(out?.decoded.kind).toBe("image");
    const image = (out?.decoded as { image: { encoding: string; step: number; data: Uint8Array } }).image;
    expect([image.encoding, image.step, image.data.length]).toEqual(["bgra8", 12, 24]);
    expect(await framePixels(fakeFrame("I420A", 4, 4), null, header)).toBeNull();
  });

  test("a buffer large enough is reused; a smaller one is replaced", async () => {
    const big = new ArrayBuffer(1000);
    expect((await framePixels(fakeFrame("I420", 8, 8), big, header))?.buffer).toBe(big);
    const small = new ArrayBuffer(10);
    expect((await framePixels(fakeFrame("I420", 8, 8), small, header))?.buffer).not.toBe(small);
  });

  test("the decoder alternates two buffers, so the image on the surface is never the one being written", async () => {
    const frames: ReturnType<typeof fakeFrame>[] = [];
    stubDecoder(() => {
      const f = fakeFrame("I420", 4, 4);
      frames.push(f);
      return f;
    });
    const got: DecodedImage[] = [];
    const d = new CompressedDecoder((x) => got.push(x), (e) => {
      throw e;
    });
    for (let i = 0; i < 3; i++) {
      d.push(jpegMessage, undefined);
      await tick();
      await tick();
    }
    const buffers = got.map((g) => (g as { planes: PlanarImage }).planes.planes[0]?.buffer);
    expect(got.map((g) => g.kind)).toEqual(["planes", "planes", "planes"]);
    expect(buffers[0]).not.toBe(buffers[1]);
    expect(buffers[2]).toBe(buffers[0]);
    expect(frames.every((f) => f.closed)).toBe(true);
    expect(d.counts).toEqual({ decoded: 3, dropped: 0, failed: 0 });
  });

  test("a format the surface cannot draw, or a browser that does not decode JPEG this way, falls back to createImageBitmap for good", async () => {
    const bitmap = vi.fn(() => Promise.resolve({ width: 4, height: 4, close() {} }));
    vi.stubGlobal("createImageBitmap", bitmap);
    const unsupported = stubDecoder(() => fakeFrame("I420A", 4, 4));
    const got: string[] = [];
    const d = new CompressedDecoder((x) => got.push(x.kind), () => {});
    d.push(jpegMessage, undefined);
    await tick();
    await tick();
    d.push(jpegMessage, undefined);
    await tick();
    expect(got).toEqual(["bitmap", "bitmap"]);
    expect(unsupported.constructed).toBe(1);
    const notSupported = Object.assign(new Error("no jpeg"), { name: "NotSupportedError" });
    stubDecoder(() => notSupported);
    const got2: string[] = [];
    const errors: string[] = [];
    const d2 = new CompressedDecoder((x) => got2.push(x.kind), (e) => errors.push(e.message));
    d2.push(jpegMessage, undefined);
    await tick();
    await tick();
    expect([got2, errors]).toEqual([["bitmap"], []]);
  });

  test("a corrupt JPEG is a failure, and the next one still goes through ImageDecoder", async () => {
    let n = 0;
    stubDecoder(() => (n++ === 0 ? new Error("corrupt") : fakeFrame("I420", 2, 2)));
    const got: string[] = [];
    const errors: string[] = [];
    const d = new CompressedDecoder((x) => got.push(x.kind), (e) => errors.push(e.message));
    d.push(jpegMessage, undefined);
    await tick();
    d.push(jpegMessage, undefined);
    await tick();
    await tick();
    expect([got, errors, d.counts.failed]).toEqual([["planes"], ["corrupt"], 1]);
  });

  test("planes: false decodes JPEG with createImageBitmap even where ImageDecoder exists", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 4, height: 4, close() {} }));
    const calls = stubDecoder(() => fakeFrame("I420", 4, 4));
    const got: string[] = [];
    const d = new CompressedDecoder((x) => got.push(x.kind), () => {}, { planes: false });
    d.push(jpegMessage, undefined);
    await tick();
    expect([got, calls.constructed]).toEqual([["bitmap"], 0]);
  });
});

describe("ImageSurface planes", () => {
  const uniform = (m: ShaderMaterial, name: string): unknown => (m.uniforms[name] as { value: unknown }).value;
  const planar = (width: number, height: number, cw: number, ch: number): PlanarImage => ({
    layout: "planar",
    width,
    height,
    chromaWidth: cw,
    chromaHeight: ch,
    planes: [new Uint8Array(width * height), new Uint8Array(cw * ch), new Uint8Array(cw * ch)],
    matrix: "bt601",
    fullRange: true,
  });

  test("one R8 texture per plane, the chroma scaled to the subsampled size of an odd image, reused while the size holds", () => {
    const s = new ImageSurface();
    s.feedPlanes(planar(5, 3, 3, 2));
    expect(s.material.defines).toHaveProperty("FMT_YUV");
    expect([s.width, s.height, s.counts.planes]).toEqual([5, 3, 1]);
    const y = uniform(s.material, "uData") as DataTexture;
    const cb = uniform(s.material, "uChromaA") as DataTexture;
    expect([y.image.width, y.image.height, cb.image.width, cb.image.height]).toEqual([5, 3, 3, 2]);
    expect(uniform(s.material, "uChromaScale")).toEqual([5 / 6, 3 / 4]);
    s.feedPlanes(planar(5, 3, 3, 2));
    expect(uniform(s.material, "uData")).toBe(y);
    expect(uniform(s.material, "uChromaA")).toBe(cb);
    s.dispose();
  });

  test("4:4:4 samples chroma at the image's own coordinates; NV12 has two textures and its own define", () => {
    const s = new ImageSurface();
    s.feedPlanes(planar(4, 4, 4, 4));
    expect(uniform(s.material, "uChromaScale")).toEqual([1, 1]);
    s.feedPlanes({ ...planar(4, 4, 2, 2), layout: "nv12", planes: [new Uint8Array(16), new Uint8Array(8)] });
    expect(s.material.defines).toHaveProperty("FMT_NV12");
    expect(uniform(s.material, "uChromaA")).toBe(uniform(s.material, "uChromaB"));
    s.dispose();
  });

  test("a raw image or a bitmap after planes frees the plane textures", () => {
    const s = new ImageSurface();
    s.feedPlanes(planar(4, 4, 2, 2));
    const textures = [uniform(s.material, "uData"), uniform(s.material, "uChromaA"), uniform(s.material, "uChromaB")] as DataTexture[];
    const spies = textures.map((t) => vi.spyOn(t, "dispose"));
    s.feedBitmap({ width: 4, height: 4, close() {} } as unknown as ImageBitmap);
    expect(spies.map((x) => x.mock.calls.length)).toEqual([1, 1, 1]);
    expect(s.material.defines).toHaveProperty("FMT_BITMAP");
    s.dispose();
  });

  test("short planes are an error", () => {
    const s = new ImageSurface();
    expect(() => s.feedPlanes({ ...planar(4, 4, 2, 2), planes: [new Uint8Array(16), new Uint8Array(3), new Uint8Array(4)] })).toThrow(/plane 1/);
    s.dispose();
  });

  test("the matrix and offset are set from the image's colour space", () => {
    const s = new ImageSurface();
    s.feedPlanes({ ...planar(2, 2, 1, 1), matrix: "bt709", fullRange: false });
    const m = (uniform(s.material, "uYuvMatrix") as Matrix3).elements;
    // Column-major: element 6 is row 0, column 2 (Cr into R).
    expect(m[6]).toBeCloseTo(1.5748 * (255 / 224), 4);
    s.dispose();
  });
});

describe("yuvToRgb", () => {
  const apply = (c: ReturnType<typeof yuvToRgb>, y: number, u: number, v: number): number[] => {
    const d = [y / 255 - c.offset[0], u / 255 - c.offset[1], v / 255 - c.offset[2]];
    return [0, 1, 2].map((r) => Math.round(255 * ((c.matrix[r * 3] as number) * (d[0] as number) + (c.matrix[r * 3 + 1] as number) * (d[1] as number) + (c.matrix[r * 3 + 2] as number) * (d[2] as number))));
  };

  test("BT.601 full range is JFIF's conversion", () => {
    const c = yuvToRgb("bt601", true);
    // JFIF: R = Y + 1.402 (Cr - 128), G = Y - 0.344136 (Cb - 128) - 0.714136 (Cr - 128), B = Y + 1.772 (Cb - 128).
    const jfif = (y: number, cb: number, cr: number): number[] => [y + 1.402 * (cr - 128), y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128), y + 1.772 * (cb - 128)].map(Math.round);
    for (const [y, cb, cr] of [
      [76, 85, 255],
      [150, 44, 21],
      [29, 255, 107],
      [200, 100, 160],
    ] as const)
      expect(apply(c, y, cb, cr)).toEqual(jfif(y, cb, cr));
    expect(apply(c, 128, 128, 128)).toEqual([128, 128, 128]);
  });

  test("limited range maps 16 to black and 235 to white", () => {
    for (const m of ["bt601", "bt709", "bt2020"] as const) {
      const c = yuvToRgb(m, false);
      expect(apply(c, 16, 128, 128)).toEqual([0, 0, 0]);
      expect(apply(c, 235, 128, 128)).toEqual([255, 255, 255]);
    }
  });
});
