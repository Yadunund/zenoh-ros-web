// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Decoding of point_cloud_transport's `point_cloud_interfaces/msg/CompressedPointCloud2` into the
// `sensor_msgs/msg/PointCloud2` it was made from, in the thread that receives it (the Worker in
// Worker mode). The `format` field names the plugin:
//
// - `zlib`: the cloud's data compressed by zlib with a gzip header (the plugin's default), or a zlib
//   header; inflated by the browser's `DecompressionStream`, natively and off the JS thread.
// - `zstd`: the data as one zstd frame; decompressed by zstd's decoder compiled to WebAssembly.
// - `draco`: a draco point cloud with one attribute per field of the message (the plugin removes
//   invalid points and, by default, duplicates, so width and height describe the decoded points);
//   decoded by draco's decoder compiled to WebAssembly, which writes each attribute straight into
//   an interleaved buffer at its field's offset.
//
// The two WebAssembly modules are loaded the first time a message of their format arrives
// (wasm.ts). The decoded data is a buffer of its own, so the point-cloud display may keep it.

import type { StandardMessages } from "../../../ros/index.js";
import type { Transcoder, TranscoderSelector } from "../../transcoder.js";
import { copyIn, loadDraco, loadZstd } from "./wasm.js";

/** A `point_cloud_interfaces/msg/CompressedPointCloud2` message. */
export type CompressedPointCloud2 = StandardMessages["point_cloud_interfaces/msg/CompressedPointCloud2"];
type PointCloud2 = StandardMessages["sensor_msgs/msg/PointCloud2"];

/** The point_cloud_transport formats `decodeCompressedCloud` decodes. */
export const CLOUD_FORMATS = ["draco", "zlib", "zstd"] as const;

/** A point_cloud_transport format `decodeCompressedCloud` decodes. */
export type CloudFormat = (typeof CLOUD_FORMATS)[number];

/** The transport of a point_cloud_transport topic from its last name component (`/camera/points/draco` is `draco`), or null for any other topic. */
export function cloudTransportOf(topic: string | null | undefined): CloudFormat | null {
  const last = topic?.slice(topic.lastIndexOf("/") + 1) ?? "";
  return (CLOUD_FORMATS as readonly string[]).includes(last) ? (last as CloudFormat) : null;
}

/** Bytes of the decoded data: `row_step` times `height`, as the publisher's cloud had. */
function rawBytes(m: CompressedPointCloud2): number {
  return m.row_step * m.height;
}

function withData(m: CompressedPointCloud2, data: Uint8Array): PointCloud2 {
  return { header: m.header, height: m.height, width: m.width, fields: m.fields, is_bigendian: m.is_bigendian, point_step: m.point_step, row_step: m.row_step, data, is_dense: m.is_dense };
}

/** Inflates a gzip or zlib stream with `DecompressionStream` into a buffer of exactly `size` bytes. */
export async function inflate(compressed: Uint8Array, size: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream is not available");
  const gzip = compressed.length > 2 && compressed[0] === 0x1f && compressed[1] === 0x8b;
  const reader = new Blob([compressed as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream(gzip ? "gzip" : "deflate"))
    .getReader();
  const out = new Uint8Array(size);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      void reader.cancel();
      throw new Error(`zlib cloud data is longer than the ${size} bytes its header describes`);
    }
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error(`zlib cloud data is ${at} bytes, ${size} described`);
  return out;
}

/** Decompresses one zstd frame into a buffer of exactly `size` bytes. */
export async function unzstd(compressed: Uint8Array, size: number): Promise<Uint8Array> {
  const z = await loadZstd();
  const src = copyIn(z, compressed);
  const dst = z.malloc(Math.max(1, size));
  try {
    if (dst === 0) throw new Error(`zstd decoder could not allocate ${size} bytes`);
    const recorded = Number(z.zrw_zstd_content_size(src, compressed.length));
    if (recorded === -2) throw new Error("zstd cloud data is not a zstd frame");
    if (recorded >= 0 && recorded !== size) throw new Error(`zstd cloud data holds ${recorded} bytes, ${size} described`);
    const n = Number(z.zrw_zstd_decompress(dst, size, src, compressed.length));
    if (n < 0) throw new Error("zstd cloud data is corrupt");
    if (n !== size) throw new Error(`zstd cloud data is ${n} bytes, ${size} described`);
    return new Uint8Array(z.memory.buffer, dst, size).slice();
  } finally {
    z.free(src);
    if (dst !== 0) z.free(dst);
  }
}

/** Decodes a draco point cloud into interleaved points of `point_step` bytes, attribute i at the offset of field i. Resolves to the points and their count. */
export async function undraco(m: CompressedPointCloud2): Promise<{ data: Uint8Array; points: number }> {
  const d = await loadDraco();
  const src = copyIn(d, m.compressed_data);
  let out = 0;
  try {
    const n = d.zrw_draco_decode(src, m.compressed_data.length);
    if (n < 0) throw new Error("draco cloud data is not a draco point cloud");
    const attributes = d.zrw_draco_num_attributes();
    if (attributes > m.fields.length) throw new Error(`draco cloud data has ${attributes} attributes for ${m.fields.length} fields`);
    const step = m.point_step;
    const bytes = n * step;
    out = d.malloc(Math.max(1, bytes));
    if (out === 0) throw new Error(`draco decoder could not allocate ${bytes} bytes`);
    new Uint8Array(d.memory.buffer, out, bytes).fill(0);
    for (let i = 0; i < attributes; i++) {
      const field = m.fields[i] as PointCloud2["fields"][number];
      if (d.zrw_draco_write(i, out, step, field.offset) !== 0) throw new Error(`draco attribute ${i} does not fit field "${field.name}" at offset ${field.offset} of ${step}-byte points`);
    }
    return { data: new Uint8Array(d.memory.buffer, out, bytes).slice(), points: n };
  } finally {
    d.zrw_draco_release();
    d.free(src);
    if (out !== 0) d.free(out);
  }
}

/** Decodes a `CompressedPointCloud2` of one of `CLOUD_FORMATS` into a `PointCloud2`. Rejects an unknown format or corrupt data. */
export async function decodeCompressedCloud(message: CompressedPointCloud2): Promise<PointCloud2> {
  const format = message.format.trim().toLowerCase();
  switch (format) {
    case "zlib":
      return withData(message, await inflate(message.compressed_data, rawBytes(message)));
    case "zstd":
      return withData(message, await unzstd(message.compressed_data, rawBytes(message)));
    case "draco": {
      // The decoded points are one row; their count is the decoder's, which the message's width and height match when the publisher set them.
      const { data, points } = await undraco(message);
      const organised = points === message.width * message.height;
      const width = organised ? message.width : points;
      const height = organised ? message.height : 1;
      return withData({ ...message, width, height, row_step: width * message.point_step }, data);
    }
    default:
      throw new Error(`unsupported point_cloud_transport format "${message.format}"`);
  }
}

/** The `transport` option of the point-cloud display. */
export interface CloudTransportOptions {
  /**
   * `raw` subscribes to `sensor_msgs/msg/PointCloud2`; `compressed` to point_cloud_transport's
   * `point_cloud_interfaces/msg/CompressedPointCloud2` (draco, zlib or zstd, as each message's `format` says), decoded before it is drawn.
   * Default: `compressed` when the topic's last name component is `draco`, `zlib` or `zstd`, else `raw`. Read when the topic is set.
   */
  transport?: "raw" | "compressed";
}

/** Decodes point_cloud_transport's `CompressedPointCloud2` into `PointCloud2` for the point-cloud display. */
export const compressedCloudTranscoder: Transcoder<CompressedPointCloud2, PointCloud2> = {
  messageType: "point_cloud_interfaces/msg/CompressedPointCloud2",
  decode: decodeCompressedCloud,
};

/** The point-cloud display's transcoder for a topic: `compressedCloudTranscoder` per the `transport` option (`CloudTransportOptions`), else none. */
export const pointCloudTranscoders: TranscoderSelector = (topic, options) => {
  const t = (options as CloudTransportOptions).transport;
  const compressed = t === "compressed" || (t !== "raw" && cloudTransportOf(topic) !== null);
  return compressed ? (compressedCloudTranscoder as Transcoder) : null;
};
