// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Reads the plugin lists of the Nav2 servers from their parameters, as nav2_rviz_plugins' pluginLoader:
// `<server>/get_parameters` (rcl_interfaces/srv/GetParameters) for one string-array parameter, and the
// list offered is `Default` followed by the names.

import type { Node, StandardServices } from "../ros/index.js";

type GetParameters = StandardServices["rcl_interfaces/srv/GetParameters"];

/** The value of a string-array parameter of a node; null when the node does not answer or the parameter is not a string array. */
export async function getStringArrayParameter(node: Node, server: string, name: string, timeoutMs = 2000): Promise<string[] | null> {
  const client = node.createClient(`${server}/get_parameters`, "rcl_interfaces/srv/GetParameters");
  try {
    const reply: GetParameters["response"] = await client.call({ names: [name] }, { timeoutMs });
    const value = reply.values[0];
    // rcl_interfaces/msg/ParameterType: PARAMETER_STRING_ARRAY = 9.
    if (!value || value.type !== 9) return null;
    return [...value.string_array_value];
  } catch {
    return null;
  } finally {
    client.close();
  }
}

/** The choices of a plugin selector: `Default` and the plugin names of `<server>`'s `param`; empty when the server does not answer. */
export async function pluginChoices(node: Node, server: string, param: string, timeoutMs?: number): Promise<string[]> {
  const names = await getStringArrayParameter(node, server, param, timeoutMs);
  return names === null ? [] : ["Default", ...names];
}
