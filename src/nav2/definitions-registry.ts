// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Node, RosContext } from "../ros/index.js";
import { NAV2_DEFINITIONS } from "./definitions.js";

const registered = new WeakSet<RosContext>();

/**
 * Registers the bundled Nav2 interfaces (`NAV2_DEFINITIONS`) on the context of `target`, once per context.
 * The Nav2 clients of this module call it themselves; call it before a subscription or client of a Nav2 type made otherwise.
 */
export function registerNav2Definitions(target: Node | RosContext): void {
  const context = "context" in target ? target.context : target;
  if (registered.has(context)) return;
  context.registerDefinitions(NAV2_DEFINITIONS);
  registered.add(context);
}
