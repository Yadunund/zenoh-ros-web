// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A decoder for 16-bit greyscale PNG, the depth format of image_transport's png plugin
// (`16UC1; png compressed`) and of the `compressedDepth` plugin. Browser image decoders return 8 bits
// per channel, so a 16-bit PNG needs one of its own. The zlib stream is inflated with
// `DecompressionStream` (native, off the calling thread's JS), the scanlines are unfiltered in place
// and the samples are written into a `Uint16Array` in the host's byte order. Only non-interlaced
// greyscale images of 16 bits are handled; anything else is for the browser's decoder.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The layout of a PNG: its IHDR fields and the zlib data of its IDAT chunks. */
export interface PngInfo {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
  /** Bits per sample. */
  bitDepth: number;
  /** The PNG colour type: 0 is greyscale. */
  colorType: number;
  /** The interlace method: 0 is none. */
  interlace: number;
  /** The concatenated IDAT payloads: a zlib stream. A view of the input when the image has one IDAT chunk. */
  idat: Uint8Array;
}

/** The 16-bit samples of a decoded image, row by row, in the host's byte order. */
export interface Png16 {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
  /** `width * height` samples. */
  data: Uint16Array;
}

/** Whether `data` (from `offset`) starts like a PNG and its IHDR says 16-bit greyscale without interlacing. Reads 29 bytes. */
export function isPng16(data: Uint8Array, offset = 0): boolean {
  if (data.length < offset + 29) return false;
  for (let i = 0; i < 8; i++) if (data[offset + i] !== SIGNATURE[i]) return false;
  return data[offset + 24] === 16 && data[offset + 25] === 0 && data[offset + 28] === 0;
}

/** Reads the header and the image data chunks of a PNG. Throws on a malformed file. CRCs are not checked. */
export function readPng(data: Uint8Array, offset = 0): PngInfo {
  if (data.length < offset + 33) throw new Error("PNG data is truncated");
  for (let i = 0; i < 8; i++) if (data[offset + i] !== SIGNATURE[i]) throw new Error("not a PNG");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = offset + 8;
  let header: { width: number; height: number; bitDepth: number; colorType: number; interlace: number } | null = null;
  const parts: Uint8Array[] = [];
  let total = 0;
  while (pos + 8 <= data.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(data[pos + 4] as number, data[pos + 5] as number, data[pos + 6] as number, data[pos + 7] as number);
    const body = pos + 8;
    if (body + length > data.length) throw new Error("PNG chunk runs past the end of the data");
    if (type === "IHDR") {
      header = { width: view.getUint32(body), height: view.getUint32(body + 4), bitDepth: data[body + 8] as number, colorType: data[body + 9] as number, interlace: data[body + 12] as number };
    } else if (type === "IDAT") {
      parts.push(data.subarray(body, body + length));
      total += length;
    } else if (type === "IEND") break;
    pos = body + length + 4;
  }
  if (!header) throw new Error("PNG has no IHDR");
  if (parts.length === 0) throw new Error("PNG has no image data");
  let idat = parts[0] as Uint8Array;
  if (parts.length > 1) {
    idat = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      idat.set(p, at);
      at += p.length;
    }
  }
  return { ...header, idat };
}

/** Inflates a zlib stream with `DecompressionStream` into a buffer of `size` bytes (the unfiltered size of the image). */
export async function inflateZlib(zlib: Uint8Array, size: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream is not available");
  const reader = new Blob([zlib as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const out = new Uint8Array(size);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      void reader.cancel();
      throw new Error("PNG image data is longer than its header says");
    }
    out.set(value, at);
    at += value.length;
  }
  if (at < size) throw new Error(`PNG image data is ${at} bytes, ${size} needed`);
  return out;
}

/**
 * Reverses the scanline filters of 16-bit greyscale rows in place and writes the samples into `out`. `raw` holds
 * `height` rows of one filter byte and `2 * width` sample bytes (big-endian samples, as PNG stores them).
 */
export function unfilter16(raw: Uint8Array, width: number, height: number, out: Uint16Array): void {
  const stride = width * 2;
  const rowSize = stride + 1;
  for (let y = 0; y < height; y++) {
    const row = y * rowSize;
    const filter = raw[row] as number;
    const start = row + 1;
    const end = start + stride;
    const above = y > 0 ? start - rowSize : -1;
    switch (filter) {
      case 0:
        break;
      case 1:
        for (let i = start + 2; i < end; i++) raw[i] = ((raw[i] as number) + (raw[i - 2] as number)) & 255;
        break;
      case 2:
        if (above >= 0) for (let i = start; i < end; i++) raw[i] = ((raw[i] as number) + (raw[i - rowSize] as number)) & 255;
        break;
      case 3:
        for (let i = start; i < end; i++) {
          const left = i - start >= 2 ? (raw[i - 2] as number) : 0;
          const up = above >= 0 ? (raw[i - rowSize] as number) : 0;
          raw[i] = ((raw[i] as number) + ((left + up) >> 1)) & 255;
        }
        break;
      case 4:
        for (let i = start; i < end; i++) {
          const a = i - start >= 2 ? (raw[i - 2] as number) : 0;
          const b = above >= 0 ? (raw[i - rowSize] as number) : 0;
          const c = above >= 0 && i - start >= 2 ? (raw[i - rowSize - 2] as number) : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          raw[i] = ((raw[i] as number) + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        }
        break;
      default:
        throw new Error(`PNG scanline filter ${filter} is not defined`);
    }
    let o = y * width;
    for (let i = start; i < end; i += 2) out[o++] = ((raw[i] as number) << 8) | (raw[i + 1] as number);
  }
}

/** Decodes a 16-bit greyscale PNG (from `offset` in `data`). Throws for any other kind of PNG. */
export async function decodePng16(data: Uint8Array, offset = 0): Promise<Png16> {
  const info = readPng(data, offset);
  if (info.bitDepth !== 16 || info.colorType !== 0 || info.interlace !== 0) throw new Error("only non-interlaced 16-bit greyscale PNG is supported");
  const { width, height } = info;
  if (width === 0 || height === 0) throw new Error("PNG has no pixels");
  const raw = await inflateZlib(info.idat, height * (width * 2 + 1));
  const out = new Uint16Array(width * height);
  unfilter16(raw, width, height, out);
  return { width, height, data: out };
}
