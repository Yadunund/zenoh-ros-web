// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What an image encoding means for the GPU: how its bytes are laid out in a texture and how the
// shader turns a texel into a colour. No three.js here, so the table is testable on its own.

export type ImageKind = "rgb" | "rgba" | "mono8" | "mono16" | "depth16" | "depth32" | "bayer";

export interface EncodingInfo {
  kind: ImageKind;
  /** The colour channels are in blue, green, red (alpha) order. */
  swap: boolean;
  /** Bytes of one texel of the uploaded texture; the texture is `step / bytesPerTexel` texels wide. */
  bytesPerTexel: number;
  /** For `bayer`: 0 `rggb`, 1 `bggr`, 2 `gbrg`, 3 `grbg`. */
  bayerPattern: number;
}

const TABLE: Record<string, EncodingInfo> = {
  rgb8: { kind: "rgb", swap: false, bytesPerTexel: 1, bayerPattern: 0 },
  bgr8: { kind: "rgb", swap: true, bytesPerTexel: 1, bayerPattern: 0 },
  rgba8: { kind: "rgba", swap: false, bytesPerTexel: 4, bayerPattern: 0 },
  bgra8: { kind: "rgba", swap: true, bytesPerTexel: 4, bayerPattern: 0 },
  mono8: { kind: "mono8", swap: false, bytesPerTexel: 1, bayerPattern: 0 },
  "8UC1": { kind: "mono8", swap: false, bytesPerTexel: 1, bayerPattern: 0 },
  mono16: { kind: "mono16", swap: false, bytesPerTexel: 2, bayerPattern: 0 },
  "16UC1": { kind: "depth16", swap: false, bytesPerTexel: 2, bayerPattern: 0 },
  "32FC1": { kind: "depth32", swap: false, bytesPerTexel: 4, bayerPattern: 0 },
  bayer_rggb8: { kind: "bayer", swap: false, bytesPerTexel: 1, bayerPattern: 0 },
  bayer_bggr8: { kind: "bayer", swap: false, bytesPerTexel: 1, bayerPattern: 1 },
  bayer_gbrg8: { kind: "bayer", swap: false, bytesPerTexel: 1, bayerPattern: 2 },
  bayer_grbg8: { kind: "bayer", swap: false, bytesPerTexel: 1, bayerPattern: 3 },
};

/** The encodings `describeEncoding` knows. */
export const IMAGE_ENCODINGS = Object.keys(TABLE);

/** The layout of an encoding, or null for one the display cannot draw. */
export function describeEncoding(encoding: string): EncodingInfo | null {
  return TABLE[encoding] ?? null;
}

/** The default range of the colour scale of a kind: raw units for `mono16`, metres for depth. */
export function defaultRange(kind: ImageKind): [number, number] {
  return kind === "mono16" ? [0, 65535] : [0.2, 5];
}

/** The MIME type of a compressed image: from the `format` field (`jpeg`, `png`, `rgb8; jpeg compressed bgr8`), or from the first bytes. Null when neither says. */
export function compressedMime(format: string, data: Uint8Array): string | null {
  const f = format.toLowerCase();
  if (f.includes("compresseddepth")) return null;
  if (f.includes("jpeg") || f.includes("jpg")) return "image/jpeg";
  if (f.includes("png")) return "image/png";
  if (f.includes("webp")) return "image/webp";
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.length > 3 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data.length > 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 && data[8] === 0x57) return "image/webp";
  return null;
}
