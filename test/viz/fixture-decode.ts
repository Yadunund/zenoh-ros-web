// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Decodes a captured fixture from a buffer that keeps the CDR body 8-byte aligned, as the
// transport delivers it.

import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import { loadFixtures } from "../cdr/fixture-replay.js";

const codecs = createCodecs(standardRegistry(), "compiled");
const fixtures = new Map(loadFixtures().map((f) => [f.fixture.name, f]));

/** `backing` is the buffer the decoded arrays are views of. */
export function decode<T = Record<string, never>>(name: string, offset = 4): { message: T; backing: ArrayBuffer } {
  const f = fixtures.get(name);
  if (!f) throw new Error(`no fixture ${name}`);
  const backing = new ArrayBuffer(f.payload.length + 16);
  const input = new Uint8Array(backing, offset, f.payload.length);
  input.set(f.payload);
  return { message: codecs.decode<T>(f.fixture.type, input), backing };
}

export function encode(type: string, message: unknown): Uint8Array {
  return codecs.encode(type, message);
}
