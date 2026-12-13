// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The parameters of any ROS 2 node, through the services every node has.

import type { Node, Publishable, StandardServices } from "zenoh-ros-web/ros";

export interface Param {
  name: string;
  value: number;
  text: string;
  min: number;
  max: number;
}

const DOUBLE = 3;
const TIMEOUT = { timeoutMs: 2500 };

async function call<K extends keyof StandardServices>(node: Node, service: string, type: K, request: Publishable<StandardServices[K]["request"]>): Promise<StandardServices[K]["response"]> {
  const client = node.createClient(service, type);
  try {
    return await client.call(request, TIMEOUT);
  } finally {
    client.close();
  }
}

/** The floating-point parameters of a node that have a range. */
export async function readParams(node: Node, target: string): Promise<Param[]> {
  const { result } = await call(node, `${target}/list_parameters`, "rcl_interfaces/srv/ListParameters", {});
  const names = result.names.filter((n) => !n.startsWith("qos_overrides"));
  const [{ values }, { descriptors }] = await Promise.all([
    call(node, `${target}/get_parameters`, "rcl_interfaces/srv/GetParameters", { names }),
    call(node, `${target}/describe_parameters`, "rcl_interfaces/srv/DescribeParameters", { names }),
  ]);
  const out: Param[] = [];
  names.forEach((name, i) => {
    const range = descriptors[i]?.floating_point_range[0];
    if (values[i]?.type !== DOUBLE || !range || descriptors[i]!.read_only) return;
    out.push({ name, value: values[i]!.double_value, text: descriptors[i]!.description, min: range.from_value, max: range.to_value });
  });
  return out;
}

/** Sets one floating-point parameter; rejects with the node's reason when it refuses. */
export async function writeParam(node: Node, target: string, name: string, value: number): Promise<void> {
  const { results } = await call(node, `${target}/set_parameters`, "rcl_interfaces/srv/SetParameters", {
    parameters: [{ name, value: { type: DOUBLE, double_value: value } }],
  });
  if (!results[0]?.successful) throw new Error(results[0]?.reason || "refused");
}

/** Reports floating-point parameters anyone changes, this page included. */
export function watchParams(node: Node, listener: (target: string, name: string, value: number) => void): void {
  node.createSubscription("/parameter_events", "rcl_interfaces/msg/ParameterEvent", (e) => {
    for (const p of [...e.new_parameters, ...e.changed_parameters]) if (p.value.type === DOUBLE) listener(e.node, p.name, p.value.double_value);
  });
}

export async function setBool(node: Node, service: string, data: boolean): Promise<void> {
  const r = await call(node, service, "example_interfaces/srv/SetBool", { data });
  if (!r.success) throw new Error(r.message);
}
