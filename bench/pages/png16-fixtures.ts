// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A 16-bit greyscale PNG encoder for the tests: every scanline filter
// (or the adaptive choice libpng makes), any number of IDAT chunks and a zlib level. It shares no code
// with the decoder.

import { zlibSync } from "fflate";

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Filters rows of big-endian 16-bit samples with the filter type chosen per row by `filterOf(y)`. */
export function filterRows(samples: Uint16Array, width: number, height: number, filterOf: (y: number) => number): Uint8Array {
  const stride = width * 2;
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const cur = new Uint8Array(stride);
    for (let x = 0; x < width; x++) {
      const v = samples[y * width + x] as number;
      cur[x * 2] = v >> 8;
      cur[x * 2 + 1] = v & 255;
    }
    rows.push(cur);
  }
  const out = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const f = filterOf(y);
    const cur = rows[y] as Uint8Array;
    const up = y > 0 ? (rows[y - 1] as Uint8Array) : new Uint8Array(stride);
    out[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= 2 ? (cur[i - 2] as number) : 0;
      const b = up[i] as number;
      const c = i >= 2 ? (up[i - 2] as number) : 0;
      const predictor = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
      out[y * (stride + 1) + 1 + i] = ((cur[i] as number) - predictor) & 255;
    }
  }
  return out;
}

/**
 * The filter per row that minimises the sum of absolute residuals, the heuristic libpng applies by default.
 */
export function adaptiveFilters(samples: Uint16Array, width: number, height: number): number[] {
  const stride = width * 2 + 1;
  const filtered = [0, 1, 2, 3, 4].map((f) => filterRows(samples, width, height, () => f));
  const choice: number[] = [];
  for (let y = 0; y < height; y++) {
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const rows = filtered[f] as Uint8Array;
      let sum = 0;
      for (let i = y * stride + 1; i < (y + 1) * stride; i++) {
        const v = rows[i] as number;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    choice.push(best);
  }
  return choice;
}

/** A 16-bit greyscale PNG of `samples`; `filterOf` picks the filter of each row (default none), the zlib `level` defaults to 6 and the image data is split into `idatChunks` chunks. */
export function encodePng16(samples: Uint16Array, width: number, height: number, opts: { filterOf?: (y: number) => number; idatChunks?: number; level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 } = {}): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 16;
  const zlib = zlibSync(filterRows(samples, width, height, opts.filterOf ?? (() => 0)), { level: opts.level ?? 6 });
  const n = Math.max(1, opts.idatChunks ?? 1);
  const size = Math.ceil(zlib.length / n);
  const parts: Uint8Array[] = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header)];
  for (let i = 0; i < zlib.length; i += size) parts.push(chunk("IDAT", zlib.subarray(i, i + size)));
  parts.push(chunk("IEND", new Uint8Array()));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The `compressedDepth` header: an int32 format and the two float32 quantisation parameters. */
export function compressedDepthHeader(a = 0, b = 0): Uint8Array {
  const h = new Uint8Array(12);
  const view = new DataView(h.buffer);
  view.setInt32(0, 0, true);
  view.setFloat32(4, a, true);
  view.setFloat32(8, b, true);
  return h;
}

/** A depth-like test frame: a gradient with a disc, noise and invalid (0) samples, in millimetres. */
export function depthFrame(width: number, height: number): Uint16Array {
  const out = new Uint16Array(width * height);
  let seed = 7;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const disc = (x - width / 2) ** 2 + (y - height / 2) ** 2 < (height / 5) ** 2;
      let v = 800 + (x * 3000) / width + (y * 500) / height - (disc ? 600 : 0) + (seed % 7);
      if (x < 3 || y < 2) v = 0;
      out[y * width + x] = v;
    }
  }
  return out;
}
