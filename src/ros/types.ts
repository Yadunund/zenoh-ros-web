// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The interface definitions a ROS context knows: codecs, RIHS01 hashes, and which message types
// carry buffer fields (which makes rmw_zenoh endpoints for them buffer-aware).

import { createCodecs, normalizeName, standardRegistry, typeHash, type CodecMode, type Codecs, type Registry } from "../cdr/index.js";

export class RosTypes {
  readonly registry: Registry;
  private readonly codecs: Codecs;
  private readonly hashes = new Map<string, string>();
  private readonly buffers = new Map<string, boolean>();

  constructor(registry: Registry = standardRegistry(), mode: CodecMode = "auto") {
    this.registry = registry;
    this.codecs = createCodecs(registry, mode);
  }

  get codecMode(): "compiled" | "interpreted" {
    return this.codecs.mode;
  }

  encode(type: string, value: unknown): Uint8Array {
    return this.codecs.encode(type, value);
  }

  decode<T>(type: string, bytes: Uint8Array): T {
    return this.codecs.decode<T>(type, bytes);
  }

  /** `RIHS01_<hex>` of a message, service or action. */
  hash(type: string): string {
    const name = normalizeName(type);
    let h = this.hashes.get(name);
    if (!h) {
      if (!this.registry.has(name)) throw new Error(`unknown interface "${type}"; register its definition first`);
      h = typeHash(this.registry, name);
      this.hashes.set(name, h);
    }
    return h;
  }

  /**
   * True when a message has a field rosidl turns into a Buffer: an unbounded `uint8[]` (or `char[]`),
   * in the message or in a message nested in it. rmw_zenoh treats endpoints of such types as
   * buffer-aware (liveliness_utils.cpp backends component, rmw_publisher_data.cpp).
   */
  hasBufferFields(type: string): boolean {
    const name = normalizeName(type);
    const hit = this.buffers.get(name);
    if (hit !== undefined) return hit;
    const seen = new Set<string>();
    const visit = (n: string): boolean => {
      if (seen.has(n)) return false;
      seen.add(n);
      for (const f of this.registry.message(n).fields) {
        if (f.primitive) {
          if ((f.type === "uint8" || f.type === "char") && f.array?.kind === "unbounded") return true;
        } else if (visit(normalizeName(f.type))) return true;
      }
      return false;
    };
    const result = visit(name);
    this.buffers.set(name, result);
    return result;
  }

  /** Forgets cached answers after definitions were registered. */
  invalidate(): void {
    this.hashes.clear();
    this.buffers.clear();
  }
}
