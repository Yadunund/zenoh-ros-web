// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Decoding of `sensor_msgs/CompressedImage` (JPEG, PNG, WebP), off the calling thread and in a Worker
// as well as on the main thread.
//
// A JPEG goes through WebCodecs' `ImageDecoder` where the browser has it: the decoded frame's planes
// (Y, Cb, Cr as the JPEG stores them, 4:2:0, 4:2:2 or 4:4:4) are copied into a buffer of the decoder's
// and uploaded as single-channel textures that the image surface converts to RGB in its shader; a
// greyscale or CMYK JPEG, which the decoder returns as RGB pixels, is uploaded as an RGBA image. Every
// other format, and a JPEG in a browser without `ImageDecoder`, is decoded by `createImageBitmap`.
// A 16-bit greyscale PNG (image_transport's `16UC1; png compressed`, and `compressedDepth` with its
// 12-byte header) has 16 bits per sample, which `createImageBitmap` does not return, so it is decoded
// here (png16.ts) into a raw `sensor_msgs/Image` (16UC1 or mono16, or 32FC1 for a quantised
// compressedDepth) that the surface colour-maps like any other depth image; compressedDepth's `rvl`
// format is decoded the same way (rvl.ts). Decoding is asynchronous,
// so the decoder keeps one image in flight and only the newest of those that arrive meanwhile: a slow
// decode drops frames instead of queueing them.

import type { StandardMessages } from "../../../ros/index.js";
import { compressedMime } from "./encoding.js";
import type { ImageMessage, ImageSurface, PlanarImage, PlanarMatrix } from "./image-surface.js";
import { decodePng16, isPng16 } from "./png16.js";
import { decodeRvl, RVL_SIZE_BYTES, rvlSize } from "./rvl.js";

export type CompressedImageMessage = StandardMessages["sensor_msgs/msg/CompressedImage"];

export interface DecoderCounts {
  decoded: number;
  /** Messages replaced by a newer one before they were decoded. */
  dropped: number;
  failed: number;
}

/** Bytes of the header `compressedDepth` puts before the PNG: an int32 format and two float32 quantisation parameters. */
export const COMPRESSED_DEPTH_HEADER_BYTES = 12;

/** How a compressed image whose samples are 16 bits is turned into raw pixels. */
export interface DepthCodec {
  /** The coding of the samples: a 16-bit greyscale PNG, or compressedDepth's RVL stream (after its column and row counts). */
  codec: "png" | "rvl";
  /** Offset of the PNG, or of the RVL image size, in the message data. */
  offset: number;
  /** The encoding of the raw image: `16UC1` (millimetres), `mono16`, or `32FC1` (metres, from a quantised `compressedDepth`). */
  encoding: "16UC1" | "mono16" | "32FC1";
  /** For `32FC1`: the quantisation parameters, `depth = a / (sample - b)`. */
  quantisation: { a: number; b: number } | null;
}

/**
 * Whether the message holds 16-bit samples that the browser's decoder cannot return: a 16-bit greyscale PNG whose `format` says PNG
 * (`16UC1; png compressed`, `mono16; png compressed`) or `compressedDepth` (`16UC1; compressedDepth png`, `32FC1; compressedDepth png`),
 * or a `compressedDepth` RVL stream (`16UC1; compressedDepth rvl`, `32FC1; compressedDepth rvl`). Returns how to decode it, or null for
 * every other message.
 */
export function depthCodecOf(format: string, data: Uint8Array): DepthCodec | null {
  const f = format.toLowerCase();
  const depth = f.includes("compresseddepth");
  const rvl = depth && f.includes("rvl");
  if (!rvl && !f.includes("png")) return null;
  const lead = f.split(";")[0]?.trim() ?? "";
  const offset = depth ? COMPRESSED_DEPTH_HEADER_BYTES : 0;
  if (rvl ? data.length < offset + RVL_SIZE_BYTES : !isPng16(data, offset)) return null;
  const codec = rvl ? "rvl" : "png";
  if (depth && lead === "32fc1") {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { codec, offset, encoding: "32FC1", quantisation: { a: view.getFloat32(4, true), b: view.getFloat32(8, true) } };
  }
  return { codec, offset, encoding: lead === "mono16" ? "mono16" : "16UC1", quantisation: null };
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** The samples of an RVL message that `depthCodecOf` accepted. Throws on a malformed stream or an image of no pixels. */
export function decodeDepthRvl(data: Uint8Array, offset: number): { width: number; height: number; data: Uint16Array } {
  const size = rvlSize(data, offset);
  if (!size || size.width === 0 || size.height === 0) throw new Error("RVL image has no pixels");
  // The stream codes at least one nibble per run, so it cannot describe more than 16 pixels per byte of data.
  if (size.width * size.height > (data.length - offset) * 16 + 16) throw new Error(`RVL image of ${size.width} x ${size.height} is larger than its data can hold`);
  const out = new Uint16Array(size.width * size.height);
  decodeRvl(data, offset + RVL_SIZE_BYTES, out);
  return { width: size.width, height: size.height, data: out };
}

/** Decodes a message that `depthCodecOf` accepted into a raw image: 16UC1 or mono16 in the host's byte order, or float32 metres (NaN where the sample is 0). */
export async function decodeDepth(message: CompressedImageMessage, depth: DepthCodec): Promise<ImageMessage> {
  const samples = depth.codec === "rvl" ? decodeDepthRvl(message.data, depth.offset) : await decodePng16(message.data, depth.offset);
  let data: Uint8Array;
  let step = samples.width * 2;
  if (depth.quantisation) {
    const { a, b } = depth.quantisation;
    const metres = new Float32Array(samples.data.length);
    const values = samples.data;
    for (let i = 0; i < values.length; i++) {
      const v = values[i] as number;
      metres[i] = v === 0 ? Number.NaN : a / (v - b);
    }
    data = new Uint8Array(metres.buffer);
    step = samples.width * 4;
  } else data = new Uint8Array(samples.data.buffer, samples.data.byteOffset, samples.data.byteLength);
  return {
    header: message.header,
    height: samples.height,
    width: samples.width,
    encoding: depth.encoding,
    is_bigendian: LITTLE_ENDIAN ? 0 : 1,
    step,
    data,
  };
}

/** What a compressed image decodes to: a bitmap, raw pixels (a 16-bit PNG, a JPEG decoded to RGB) or the YCbCr planes of a JPEG. */
export type DecodedImage = { kind: "bitmap"; bitmap: ImageBitmap } | { kind: "image"; image: ImageMessage } | { kind: "planes"; planes: PlanarImage };

/** Puts a decoded image on a surface; the surface takes ownership of a bitmap. */
export function showDecoded(surface: ImageSurface, decoded: DecodedImage): void {
  if (decoded.kind === "bitmap") surface.feedBitmap(decoded.bitmap);
  else if (decoded.kind === "planes") surface.feedPlanes(decoded.planes);
  else surface.feed(decoded.image);
}

/** The plane sizes of each planar format `ImageDecoder` returns for a JPEG: the divisors of the chroma planes' width and height. */
const CHROMA: Partial<Record<VideoPixelFormat, [number, number]>> = { I420: [2, 2], I422: [2, 1], I444: [1, 1], NV12: [2, 2] };

/** The `sensor_msgs/Image` encoding of each RGB format `ImageDecoder` returns. The fourth byte of `X` formats is padding, which the surface does not read. */
const PACKED: Partial<Record<VideoPixelFormat, "rgba8" | "bgra8">> = { RGBA: "rgba8", RGBX: "rgba8", BGRA: "bgra8", BGRX: "bgra8" };

/** The colour matrix of a frame's colour space; a JPEG (JFIF) is BT.601. */
function matrixOf(space: VideoColorSpace | undefined): PlanarMatrix {
  const m: string | null | undefined = space?.matrix;
  return m === "bt709" ? "bt709" : m === "bt2020-ncl" ? "bt2020" : "bt601";
}

/** Whether `ImageDecoder` exists in this thread. */
export function hasImageDecoder(): boolean {
  return typeof ImageDecoder !== "undefined";
}

/**
 * Copies a decoded frame into `buffer` (grown when too small, returned) and describes it: the planes of a
 * YCbCr frame, or the pixels of an RGB frame as an `Image`. Null for a format the surface cannot draw.
 */
export async function framePixels(
  frame: VideoFrame,
  buffer: ArrayBuffer | null,
  header: CompressedImageMessage["header"],
): Promise<{ buffer: ArrayBuffer; decoded: DecodedImage } | null> {
  const format = frame.format;
  if (!format) return null;
  const chroma = CHROMA[format];
  const packed = PACKED[format];
  if (!chroma && !packed) return null;
  const width = frame.visibleRect?.width ?? frame.displayWidth;
  const height = frame.visibleRect?.height ?? frame.displayHeight;
  const cw = chroma ? Math.ceil(width / chroma[0]) : 0;
  const ch = chroma ? Math.ceil(height / chroma[1]) : 0;
  // Planes packed tightly one after the other, so each is a plain view and needs no row length on upload.
  const layout: PlaneLayout[] = packed
    ? [{ offset: 0, stride: width * 4 }]
    : format === "NV12"
      ? [
          { offset: 0, stride: width },
          { offset: width * height, stride: cw * 2 },
        ]
      : [
          { offset: 0, stride: width },
          { offset: width * height, stride: cw },
          { offset: width * height + cw * ch, stride: cw },
        ];
  const bytes = packed ? width * height * 4 : width * height + cw * ch * 2;
  const target = buffer && buffer.byteLength >= bytes ? buffer : new ArrayBuffer(bytes);
  await frame.copyTo(new Uint8Array(target, 0, bytes), { layout });
  if (packed) {
    const image: ImageMessage = { header, height, width, encoding: packed, is_bigendian: 0, step: width * 4, data: new Uint8Array(target, 0, bytes) };
    return { buffer: target, decoded: { kind: "image", image } };
  }
  const y = new Uint8Array(target, 0, width * height);
  const planes =
    format === "NV12"
      ? [y, new Uint8Array(target, width * height, cw * ch * 2)]
      : [y, new Uint8Array(target, width * height, cw * ch), new Uint8Array(target, width * height + cw * ch, cw * ch)];
  const space = frame.colorSpace;
  return {
    buffer: target,
    decoded: {
      kind: "planes",
      planes: { layout: format === "NV12" ? "nv12" : "planar", width, height, chromaWidth: cw, chromaHeight: ch, planes, matrix: matrixOf(space), fullRange: space?.fullRange ?? true },
    },
  };
}

/** Options of a `CompressedDecoder`. */
export interface CompressedDecoderOptions {
  /** Decode JPEG with `ImageDecoder` into planes where it exists. Default true; false decodes every image with `createImageBitmap`. */
  planes?: boolean;
}

/** A decoder of compressed images. `Tag` travels with a message to its decoded image (the handler's timing, for instance). */
export class CompressedDecoder<Tag = undefined> {
  readonly counts: DecoderCounts = { decoded: 0, dropped: 0, failed: 0 };
  private busy = false;
  private waiting: { message: CompressedImageMessage; tag: Tag } | null = null;
  private disposed = false;
  /** JPEG goes through `ImageDecoder`; false once it returned a format the surface cannot draw. */
  private planes: boolean;
  /**
   * Two buffers the planes are copied into, used in turn: the one handed out last stays untouched until the
   * next image is handed out, so a texture upload that has not happened yet never reads a half-written image.
   */
  private readonly buffers: [ArrayBuffer | null, ArrayBuffer | null] = [null, null];
  private next = 0;

  /** `onDecoded` takes ownership of each decoded image (a bitmap is closed by its new owner); `onError` receives every failure. */
  constructor(
    private readonly onDecoded: (decoded: DecodedImage, message: CompressedImageMessage, tag: Tag) => void,
    private readonly onError: (error: Error) => void,
    options: CompressedDecoderOptions = {},
  ) {
    this.planes = options.planes !== false && hasImageDecoder();
  }

  push(message: CompressedImageMessage, tag: Tag): void {
    if (this.disposed) return;
    if (this.busy) {
      if (this.waiting) this.counts.dropped++;
      this.waiting = { message, tag };
      return;
    }
    void this.decode(message, tag);
  }

  private deliver(decoded: DecodedImage, message: CompressedImageMessage, tag: Tag): void {
    if (this.disposed) {
      if (decoded.kind === "bitmap") decoded.bitmap.close();
      return;
    }
    this.counts.decoded++;
    this.onDecoded(decoded, message, tag);
  }

  /** Decodes a JPEG with `ImageDecoder`; false when the frame's format is one the surface cannot draw. */
  private async decodePlanes(message: CompressedImageMessage, tag: Tag): Promise<boolean> {
    const decoder = new ImageDecoder({ data: message.data as Uint8Array<ArrayBuffer>, type: "image/jpeg" });
    let frame: VideoFrame | null = null;
    try {
      frame = (await decoder.decode()).image;
      const slot = this.next;
      const out = await framePixels(frame, this.buffers[slot] ?? null, message.header);
      if (!out) return false;
      this.buffers[slot] = out.buffer;
      this.next = 1 - slot;
      this.deliver(out.decoded, message, tag);
      return true;
    } finally {
      frame?.close();
      decoder.close();
    }
  }

  private async decode(message: CompressedImageMessage, tag: Tag): Promise<void> {
    this.busy = true;
    try {
      const depth = depthCodecOf(message.format, message.data);
      if (depth) {
        const image = await decodeDepth(message, depth);
        this.deliver({ kind: "image", image }, message, tag);
        return;
      }
      const mime = compressedMime(message.format, message.data);
      if (!mime) throw new Error(`unsupported compressed image format "${message.format}"`);
      if (mime === "image/jpeg" && this.planes) {
        try {
          if (await this.decodePlanes(message, tag)) return;
        } catch (e) {
          // A browser whose ImageDecoder does not take JPEG says so with NotSupportedError; any other error is the image's.
          if (!(e instanceof Error && e.name === "NotSupportedError")) throw e;
        }
        this.planes = false;
      }
      if (typeof createImageBitmap === "undefined") throw new Error("createImageBitmap is not available");
      const bitmap = await createImageBitmap(new Blob([message.data as Uint8Array<ArrayBuffer>], { type: mime }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      this.deliver({ kind: "bitmap", bitmap }, message, tag);
    } catch (e) {
      this.counts.failed++;
      this.onError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      this.busy = false;
      const next = this.waiting;
      this.waiting = null;
      if (next && !this.disposed) void this.decode(next.message, next.tag);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.waiting = null;
    this.buffers[0] = this.buffers[1] = null;
  }
}
