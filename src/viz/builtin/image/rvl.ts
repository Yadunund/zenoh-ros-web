// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A decoder for RVL (run-length and variable-length coding of 16-bit depth, Wilson 2017), the
// `rvl` format of image_transport's compressedDepth plugin. The stream is a sequence of 32-bit
// little-endian words; each word holds eight 4-bit nibbles, read from the most significant end.
// A value is written in nibbles of 3 bits, low bits first, with the fourth bit set while more
// follow. The pixels are coded as alternating runs: a count of zeros, a count of non-zeros, then
// each non-zero as the zigzag-coded difference to the previous non-zero value.

/** Bytes of the image size compressedDepth writes before an RVL stream: the uint32 column and row counts. */
export const RVL_SIZE_BYTES = 8;

/** The column and row counts that precede an RVL stream at `offset`, or null when the data is too short. */
export function rvlSize(data: Uint8Array, offset = 0): { width: number; height: number } | null {
  if (data.length < offset + RVL_SIZE_BYTES) return null;
  const view = new DataView(data.buffer, data.byteOffset + offset, RVL_SIZE_BYTES);
  return { width: view.getUint32(0, true), height: view.getUint32(4, true) };
}

/**
 * Decodes `out.length` pixels of an RVL stream that starts at `offset` in `data` into `out`. Throws when the stream
 * ends before every pixel is decoded or a run is longer than the pixels left.
 */
export function decodeRvl(data: Uint8Array, offset: number, out: Uint16Array): void {
  const total = out.length;
  const end = data.length;
  let pos = data.byteOffset + offset;
  const limit = data.byteOffset + end;
  const bytes = new Uint8Array(data.buffer);
  let word = 0;
  let nibbles = 0;
  let previous = 0;
  let written = 0;
  // Reads one variable-length value; returns -1 when the stream runs out.
  const vle = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (nibbles === 0) {
        if (pos + 4 > limit) return -1;
        word = ((bytes[pos + 3] as number) << 24) | ((bytes[pos + 2] as number) << 16) | ((bytes[pos + 1] as number) << 8) | (bytes[pos] as number);
        pos += 4;
        nibbles = 8;
      }
      const nibble = word >>> 28;
      word <<= 4;
      nibbles--;
      value |= (nibble & 7) << shift;
      shift += 3;
      if ((nibble & 8) === 0) return value;
      if (shift > 30) throw new Error("RVL value is longer than 31 bits");
    }
  };
  while (written < total) {
    const zeros = vle();
    if (zeros < 0) break;
    if (zeros > total - written) throw new Error("RVL run of zeros runs past the image");
    out.fill(0, written, written + zeros);
    written += zeros;
    if (written === total) break;
    const nonzeros = vle();
    if (nonzeros < 0) break;
    if (nonzeros > total - written) throw new Error("RVL run of values runs past the image");
    for (let i = 0; i < nonzeros; i++) {
      const positive = vle();
      if (positive < 0) throw new Error("RVL stream ends inside a run");
      previous = (previous + ((positive >>> 1) ^ -(positive & 1))) & 0xffff;
      out[written++] = previous;
    }
  }
  if (written < total) throw new Error(`RVL stream holds ${written} of ${total} pixels`);
}
