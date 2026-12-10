// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// compressedDepth (png and rvl, 16UC1 and quantised 32FC1) from payloads that
// compressed_depth_image_transport encoded (test/fixtures/wire), decoded and compared with the raw
// depth image they were made from; and the RVL decoder on hand-made streams.

import { describe, expect, test } from "vitest";
import type { StandardMessages } from "../../src/ros/index.js";
import { decodeDepth, depthCodecOf, type CompressedImageMessage } from "../../src/viz/builtin/image/compressed.js";
import { decodeRvl, rvlSize } from "../../src/viz/builtin/image/rvl.js";
import { wireFixture } from "./wire-fixtures.js";

type Image = StandardMessages["sensor_msgs/msg/Image"];

/** Encodes pixels as RVL the way compressed_depth_image_transport's RvlCodec does. */
function encodeRvl(pixels: number[]): Uint8Array {
  const words: number[] = [];
  let word = 0;
  let nibbles = 0;
  const vle = (value: number): void => {
    do {
      let nibble = value & 7;
      value >>>= 3;
      if (value) nibble |= 8;
      word = ((word << 4) | nibble) >>> 0;
      if (++nibbles === 8) {
        words.push(word);
        word = 0;
        nibbles = 0;
      }
    } while (value);
  };
  let i = 0;
  let previous = 0;
  while (i < pixels.length) {
    let zeros = 0;
    while (i < pixels.length && pixels[i] === 0) [i, zeros] = [i + 1, zeros + 1];
    vle(zeros);
    let nonzeros = 0;
    for (let j = i; j < pixels.length && pixels[j] !== 0; j++) nonzeros++;
    vle(nonzeros);
    for (let k = 0; k < nonzeros; k++) {
      const current = pixels[i++] as number;
      const delta = current - previous;
      vle(((delta << 1) ^ (delta >> 31)) >>> 0);
      previous = current;
    }
  }
  if (nibbles) words.push((word << (4 * (8 - nibbles))) >>> 0);
  const out = new Uint8Array(words.length * 4);
  const view = new DataView(out.buffer);
  words.forEach((w, k) => view.setUint32(k * 4, w, true));
  return out;
}

describe("RVL", () => {
  test("runs of zeros, deltas both ways and values that need several nibbles", () => {
    const pixels = [0, 0, 0, 1000, 1001, 999, 65535, 0, 0, 7, 7, 7, 0, 30000, 1, 0, 0, 0, 0];
    const out = new Uint16Array(pixels.length);
    decodeRvl(encodeRvl(pixels), 0, out);
    expect(Array.from(out)).toEqual(pixels);
  });

  test("an image of zeros only, and one without zeros", () => {
    for (const pixels of [new Array(37).fill(0), Array.from({ length: 41 }, (_, i) => 500 + ((i * 97) % 300))]) {
      const out = new Uint16Array(pixels.length);
      decodeRvl(encodeRvl(pixels), 0, out);
      expect(Array.from(out)).toEqual(pixels);
    }
  });

  test("a stream that ends early or runs past the image is rejected", () => {
    const stream = encodeRvl([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(() => decodeRvl(stream.subarray(0, 4), 0, new Uint16Array(12))).toThrow(/RVL/);
    expect(() => decodeRvl(stream, 0, new Uint16Array(4))).toThrow(/past the image/);
  });
});

describe("compressedDepth from compressed_depth_image_transport", () => {
  const compressed = (name: string): CompressedImageMessage => wireFixture<CompressedImageMessage>(name, "sensor_msgs/msg/CompressedImage");
  const raw16 = wireFixture<Image>("depth_16UC1_raw", "sensor_msgs/msg/Image");
  const raw32 = wireFixture<Image>("depth_32FC1_raw", "sensor_msgs/msg/Image");
  const samples16 = new Uint16Array(raw16.data.slice().buffer);
  const metres = new Float32Array(raw32.data.slice().buffer);

  test.each(["png", "rvl"] as const)("16UC1 %s restores every millimetre", async (codec) => {
    const m = compressed(`depth_16UC1_${codec}`);
    expect(m.format).toBe(`16UC1; compressedDepth ${codec}`);
    const depth = depthCodecOf(m.format, m.data);
    expect(depth).toEqual({ codec, offset: 12, encoding: "16UC1", quantisation: null });
    if (codec === "rvl") expect(rvlSize(m.data, 12)).toEqual({ width: 64, height: 48 });
    const image = await decodeDepth(m, depth!);
    expect([image.width, image.height, image.encoding, image.step]).toEqual([64, 48, "16UC1", 128]);
    expect(Array.from(new Uint16Array(image.data.slice().buffer))).toEqual(Array.from(samples16));
  });

  test.each(["png", "rvl"] as const)("32FC1 %s restores metres within the plugin's inverse-depth quantisation", async (codec) => {
    const m = compressed(`depth_32FC1_${codec}`);
    const depth = depthCodecOf(m.format, m.data);
    expect(depth?.codec).toBe(codec);
    expect(depth?.encoding).toBe("32FC1");
    const image = await decodeDepth(m, depth!);
    const got = new Float32Array(image.data.slice().buffer);
    expect(got.length).toBe(metres.length);
    let worst = 0;
    for (let i = 0; i < got.length; i++) {
      const want = metres[i] as number;
      const z = got[i] as number;
      if (Number.isNaN(want)) expect(Number.isNaN(z)).toBe(true);
      // depth_quantization 100: the step of the inverse depth is about z^2 / 100 metres.
      else worst = Math.max(worst, Math.abs(z - want) / ((want * want) / 100 + 1e-3));
    }
    expect(worst).toBeLessThan(1);
  });

  test("an RVL image larger than its data can describe is rejected", async () => {
    const m = compressed("depth_16UC1_rvl");
    const data = m.data.slice();
    new DataView(data.buffer).setUint32(12, 100000, true);
    await expect(decodeDepth({ ...m, data }, depthCodecOf(m.format, data)!)).rejects.toThrow(/larger than/);
  });
});
