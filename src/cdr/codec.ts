// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Codecs per message type: XCDR1 little-endian decoders and encoders for the types of a registry.
//
// Decoded values are plain objects keyed by the field names of the definition. Numeric arrays are
// typed arrays (Uint8Array for byte, char and uint8; BigInt64Array and BigUint64Array for 64-bit
// integers; boolean[] for bool arrays), and 64-bit integer scalars are bigint. Numeric arrays are
// views over the input buffer when the element offset is aligned for the element type; an array at
// an unaligned offset is copied once. The encoder accepts typed arrays or plain arrays.

import { codegenAvailable, compileCodec, type CompiledCodec } from "./codegen.js";
import { interpretCodec } from "./interpreter.js";
import { Planner } from "./plan.js";
import type { Registry } from "./registry.js";
import { withType } from "./runtime.js";

/** `compiled` generates code per type, `interpreted` walks a plan (needed under a Content-Security-Policy that forbids string evaluation), `auto` picks `compiled` when string evaluation is allowed. */
export type CodecMode = "compiled" | "interpreted" | "auto";

/** Encoders and decoders of the messages of a registry. */
export interface Codecs {
  /** `compiled` when generated code is in use, `interpreted` otherwise. */
  readonly mode: "compiled" | "interpreted";
  /** Decodes a CDR payload (with its 4-byte encapsulation header) into a message of `type`. */
  decode<T = unknown>(type: string, bytes: Uint8Array): T;
  /** Encodes a message of `type` into a CDR payload with its encapsulation header. */
  encode(type: string, value: unknown): Uint8Array;
}

/**
 * Creates codecs for a registry's messages, compiled on first use. `auto` (the default) compiles
 * when string evaluation is allowed and interprets otherwise.
 */
export function createCodecs(registry: Registry, mode: CodecMode = "auto"): Codecs {
  const actual: "compiled" | "interpreted" = mode === "auto" ? (codegenAvailable() ? "compiled" : "interpreted") : mode;
  const planner = new Planner(registry);
  const cache = new Map<string, CompiledCodec>();
  const get = (type: string): CompiledCodec => {
    let c = cache.get(type);
    if (!c) {
      const plan = planner.plan(type);
      c = actual === "compiled" ? compileCodec(plan) : interpretCodec(plan);
      cache.set(type, c);
    }
    return c;
  };
  return {
    mode: actual,
    decode<T>(type: string, bytes: Uint8Array): T {
      const c = get(type);
      try {
        return c.decode(bytes) as T;
      } catch (e) {
        throw withType(type, e);
      }
    },
    encode(type, value) {
      const c = get(type);
      try {
        return c.encode(value);
      } catch (e) {
        throw withType(type, e);
      }
    },
  };
}
