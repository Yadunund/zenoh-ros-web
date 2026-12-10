// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Costmap Cost tool of nav2_rviz_plugins (costmap_cost_tool.cpp) without the pointer part: the cost of
// a point of the fixed frame in the local and the global costmap, from their GetCosts services
// (`local_costmap/get_cost_local_costmap`, `global_costmap/get_cost_global_costmap`), without the footprint.
// A view gets the point from a click (the Publish Point tool with `publish: false` gives one).

import type { Node, ServiceClient } from "../ros/index.js";
import { registerNav2Definitions } from "./definitions-registry.js";

/** The costs of one point: null for a costmap whose service did not answer, and whether the point lies outside each costmap. */
export interface PointCosts {
  /** The frame of the point. */
  frameId: string;
  /** Metres. */
  x: number;
  /** Metres. */
  y: number;
  /** The local costmap's cost (0 free to 254 lethal, 255 unknown). */
  local: number | null;
  /** The global costmap's cost. */
  global: number | null;
  /** True when the local costmap answered that the point is outside it (its cost is then 255, no information). */
  localOutside: boolean;
  /** True when the global costmap answered that the point is outside it. */
  globalOutside: boolean;
}

type Request = { use_footprint: boolean; poses: unknown[] };
type Response = { costs: Float32Array | number[]; success?: boolean };

/** Options of `CostmapCostClient`. */
export interface CostmapCostOptions {
  /** The local costmap's service; default `local_costmap/get_cost_local_costmap`. */
  localService?: string;
  /** The global costmap's service; default `global_costmap/get_cost_global_costmap`. */
  globalService?: string;
  /** How long to wait for each answer, in milliseconds. Default 1000, as the tool waits for the services. */
  timeoutMs?: number;
}

/** Asks both costmaps for the cost of points. */
export class CostmapCostClient {
  private readonly local: ServiceClient<Request, Response>;
  private readonly global: ServiceClient<Request, Response>;

  /** Creates the two service clients on `node`. */
  constructor(
    node: Node,
    private readonly options: CostmapCostOptions = {},
  ) {
    registerNav2Definitions(node);
    this.local = node.createClient<Request, Response>(options.localService ?? "local_costmap/get_cost_local_costmap", "nav2_msgs/srv/GetCosts");
    this.global = node.createClient<Request, Response>(options.globalService ?? "global_costmap/get_cost_global_costmap", "nav2_msgs/srv/GetCosts");
  }

  /** The costs of the point (`x`, `y`) of `frameId` in both costmaps, asked at once. */
  async costs(frameId: string, x: number, y: number, stamp = { sec: 0, nanosec: 0 }): Promise<PointCosts> {
    const request: Request = { use_footprint: false, poses: [{ header: { stamp, frame_id: frameId }, pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }] };
    // The costmap answers success false, with the cost 255, for a point outside it.
    const ask = async (client: ServiceClient<Request, Response>): Promise<{ cost: number | null; outside: boolean }> => {
      try {
        const reply = await client.call(request, { timeoutMs: this.options.timeoutMs ?? 1000 });
        const cost = reply.costs[0];
        return { cost: cost === undefined ? null : cost, outside: reply.success === false };
      } catch {
        return { cost: null, outside: false };
      }
    };
    const [local, global] = await Promise.all([ask(this.local), ask(this.global)]);
    return { frameId, x, y, local: local.cost, global: global.cost, localOutside: local.outside, globalOutside: global.outside };
  }

  /** Withdraws the clients. */
  close(): void {
    this.local.close();
    this.global.close();
  }
}

/** One line of the costs of a point: where it is, and each costmap's cost with one decimal as the tool logs it (`no answer` for a costmap that did not answer, `outside` for a point outside it). */
export function formatCosts(c: PointCosts): string {
  const v = (n: number | null, outside: boolean): string => (outside ? "outside" : n === null ? "no answer" : n.toFixed(1));
  return `(${c.x.toFixed(2)}, ${c.y.toFixed(2)}) in ${c.frameId}: local costmap ${v(c.local, c.localOutside)}, global costmap ${v(c.global, c.globalOutside)}`;
}
