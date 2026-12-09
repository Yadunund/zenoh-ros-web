// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Loads the captured fixtures and runs them through a codec.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Registry } from "../../src/cdr/registry.js";
import { paddingOffsets } from "./padding.js";

export interface Fixture {
  name: string;
  kind: "topic" | "service-request" | "service-response";
  type: string;
  interface: string;
  keyexpr: string;
  attachment: string | null;
  file: string;
  bytes: number;
}

export const FIXTURE_DIR = fileURLToPath(new URL("../fixtures/cdr/", import.meta.url));

export function loadFixtures(dir: string = FIXTURE_DIR): { fixture: Fixture; payload: Uint8Array }[] {
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as { fixtures: Fixture[] };
  return manifest.fixtures.map((fixture) => ({ fixture, payload: new Uint8Array(readFileSync(path.join(dir, fixture.file))) }));
}

/** Anything that decodes a payload to a value and encodes it back. */
export interface RoundTripCodec {
  decode(type: string, payload: Uint8Array): unknown;
  encode(type: string, value: unknown): Uint8Array;
}

export type RoundTrip = { ok: true } | { ok: false; reason: string };

/**
 * Decodes and re-encodes a payload; the result says whether the bytes are identical (alignment
 * padding aside, which the serializer leaves uninitialised), and how not if they are not.
 */
export function roundTrip(codec: RoundTripCodec, registry: Registry, type: string, payload: Uint8Array): RoundTrip {
  let value: unknown;
  try {
    value = codec.decode(type, payload);
  } catch (e) {
    return { ok: false, reason: `decode threw: ${e instanceof Error ? e.message : String(e)}` };
  }
  let out: Uint8Array;
  try {
    out = codec.encode(type, value);
  } catch (e) {
    return { ok: false, reason: `encode threw: ${e instanceof Error ? e.message : String(e)}` };
  }
  const pad = paddingOffsets(registry, type, payload);
  if (out.length !== payload.length) return { ok: false, reason: `re-encoded length ${out.length}, input ${payload.length}` };
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== payload[i] && !pad.has(i)) return { ok: false, reason: `first differing byte at offset ${i}: ${out[i]} != ${payload[i]}` };
  }
  return { ok: true };
}
