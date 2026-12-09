// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Registry } from "./registry.js";
import { STANDARD_DEFINITIONS } from "./standard-definitions.js";

/** The name of this layer. */
export const CDR_LAYER = "cdr" as const;

export * from "./codec.js";
export { CdrError } from "./runtime.js";
export * from "./msg-parser.js";
export * from "./registry.js";
export * from "./sha256.js";
export * from "./type-hash.js";
export { STANDARD_DEFINITIONS } from "./standard-definitions.js";

/** A registry holding every bundled standard interface (messages, services and actions). */
export function standardRegistry(): Registry {
  const registry = new Registry();
  registry.addDefinitions(STANDARD_DEFINITIONS);
  return registry;
}
