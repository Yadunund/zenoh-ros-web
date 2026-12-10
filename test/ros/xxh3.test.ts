// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { gidOf, xxh3_128 } from "../../src/ros/xxh3.js";

// Reference values from the xxhash library (XXH3-128, seed 0) over bytes (i * 7 + length) mod 251;
// the lengths cover every code path of the algorithm.
const VECTORS: [number, bigint, bigint][] = [
  [0, 0x6001c324468d497fn, 0x99aa06d3014798d8n],
  [1, 0xe12ef9d2eb86ceebn, 0x51025a4491835505n],
  [2, 0x33b0814d4f061d86n, 0xa6ca2b661368d462n],
  [3, 0xa9088dda485b481cn, 0xce31763cbf8245a5n],
  [4, 0x1c39dbb553a705e0n, 0xdd40da4fb215e214n],
  [5, 0xa01b505ca452370fn, 0xf120c14344fc8bd9n],
  [8, 0xed2e15d607e65102n, 0xf69a63d1bfe6b421n],
  [9, 0x7d29026a8dab645bn, 0xe6437f593809a3c5n],
  [16, 0x93e2125b8d5e83bdn, 0xe8920f24c46d190en],
  [17, 0x9f166f98e8c7d6d8n, 0x87a3d4506bedd564n],
  [32, 0xa9e5525d1313ef69n, 0x948b89cc364a6c14n],
  [33, 0x68b69cadb7e045b4n, 0x063278d1aa45afc0n],
  [64, 0x64f19e15f22651a1n, 0xd7304ccf31c63c60n],
  [65, 0x6305c203af3a3bc7n, 0x4319dbe9dd86c699n],
  [96, 0x4ef0c0055a12439bn, 0x58cbe1630604738cn],
  [97, 0x9eb2ab71569e84a0n, 0xcabae17de2962b65n],
  [128, 0x80e322fe3e18bc35n, 0x64928727c148c21bn],
  [129, 0x87d0ab6f8d73ed7fn, 0x0811b872b34056cdn],
  [160, 0xc66920475f337688n, 0x06285a1a48c1b474n],
  [200, 0x1ff9fa381ee8f181n, 0xb90977e04c50cda7n],
  [240, 0xe8689d52910bd588n, 0x0ebb5cea091604e4n],
  [241, 0xee80e3642dbe5d90n, 0xb2575d97dc362e8cn],
  [300, 0xad60ce9a1ae1f4c6n, 0x70dd57d46d766db2n],
  [1024, 0xb29a0eb57f6d9a67n, 0x3c410599ed25aa29n],
  [1025, 0x4fc94c4a42c6553cn, 0x62034e20dc2fcc02n],
  [2000, 0xfd453a7f4eb2dcb3n, 0xaedaacb6763996ben],
  [5000, 0x912184915add6822n, 0x24ef5e0bc745804bn],
];

test.each(VECTORS)("xxh3_128 of %i bytes matches the reference", (n, lo, hi) => {
  const data = Uint8Array.from({ length: n }, (_, i) => (i * 7 + n) % 251);
  expect(xxh3_128(data)).toEqual([lo, hi]);
});

test("a GID is the low then the high 64 bits, little-endian", () => {
  const gid = gidOf("");
  expect(gid.byteLength).toBe(16);
  expect(Array.from(gid.subarray(0, 8))).toEqual([0x7f, 0x49, 0x8d, 0x46, 0x24, 0xc3, 0x01, 0x60]);
  expect(Array.from(gid.subarray(8))).toEqual([0xd8, 0x98, 0x47, 0x01, 0xd3, 0x06, 0xaa, 0x99]);
});
