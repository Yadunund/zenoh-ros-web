// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Interface definitions the library does not bundle (its standard interfaces and nav2_msgs are bundled). The app registers the ones a configuration
// names, from `interfaces/<pkg>/<kind>/<Name>.<kind>` beside the page, on the node that makes the calls.

import { NAV2_DEFINITIONS } from "zenoh-ros-web/nav2";
import type { Node } from "zenoh-ros-web/ros";

export function definitionUrl(name: string, base: string): string {
  const [pkg, kind, type] = name.split("/");
  return new URL(`interfaces/${pkg}/${kind}/${type}.${kind}`, base).href;
}

/** Fetches the definitions of `names`; those of nav2_msgs come with the library and are not fetched. */
export async function loadDefinitions(names: readonly string[], base: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    names.filter((name) => !(name in NAV2_DEFINITIONS)).map(async (name) => {
      const url = definitionUrl(name, base);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`interface ${name}: ${url}: HTTP ${res.status}`);
      out[name] = await res.text();
    }),
  );
  return out;
}

/** Registers definitions on a node's context; the kind in each name says how its text is read. */
export function registerDefinitions(node: Node, definitions: Readonly<Record<string, string>>): void {
  node.context.registerDefinitions(definitions);
}
