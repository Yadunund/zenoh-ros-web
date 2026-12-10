// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Payloads that bench/publisher's wire_publisher encoded with the point_cloud_transport plugins and
// compressed_depth_image_transport (`wire_publisher dump --out test/fixtures/wire`): frame 0 of its
// depth camera at 64 x 48, as CDR bytes a subscriber receives.

import { readFileSync } from "node:fs";
import path from "node:path";
import { createCodecs, standardRegistry } from "../../src/cdr/index.js";

const codecs = createCodecs(standardRegistry(), "compiled");
const FIXTURES = path.join(import.meta.dirname, "..", "fixtures", "wire");

/** Decodes fixture `name` as `type`, from a buffer that keeps the CDR body 8-byte aligned as the transport delivers it. */
export function wireFixture<T>(name: string, type: string): T {
  const bytes = readFileSync(path.join(FIXTURES, `${name}.cdr`));
  const aligned = new Uint8Array(new ArrayBuffer(bytes.length + 8), 4, bytes.length);
  aligned.set(bytes);
  return codecs.decode<T>(type, aligned);
}
