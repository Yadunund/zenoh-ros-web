// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: latched (transient-local) maps from an rclcpp publisher, requested through a private
// rmw_zenohd: two 2000 x 2000 grids at once (the Nav2 scene) and one 4000 x 4000 grid (16 MB).
// Skipped when the ROS installation or the scene publisher is missing.

import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createContext, createNode, QoS, type RosContext } from "../../src/ros/index.js";
import { Session } from "../../src/zenoh/index.js";
import { benchBinary, LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const SCENE = existsSync(benchBinary("scene_publisher"));
const GRID_TYPE = "nav_msgs/msg/OccupancyGrid";
/** An OccupancyGrid of side n at one byte per cell: the CDR header, the message header, info and the data. */
const gridBytes = (n: number): number => n * n + 104;

describe.skipIf(!LIVE_AVAILABLE || !SCENE)("live: latched maps from an rclcpp publisher", () => {
  let env: LiveEnv;
  const sessions: Session[] = [];
  const contexts: RosContext[] = [];

  beforeAll(async () => {
    env = await LiveEnv.start();
  });

  afterEach(() => {
    for (const c of contexts.splice(0)) c.close();
    for (const s of sessions.splice(0)) s.close();
  });

  afterAll(async () => {
    await env.stop();
  });

  async function node(warnings: string[], errors: string[]) {
    const session = await Session.open(env.wsUrl, { onWarning: (m) => warnings.push(m) });
    sessions.push(session);
    const context = createContext(session, { onError: (e) => errors.push(e.message) });
    contexts.push(context);
    return { session, node: createNode(context, { name: "latched_maps" }) };
  }

  async function startScene(scene: string): Promise<void> {
    const publisher = env.spawnBench(`scene-${scene}`, "scene_publisher", ["--scene", scene]);
    await until("the scene publisher", () => env.log(publisher).includes("scene_publisher ready"), 60_000);
  }

  test("two 4 MB latched maps requested at the same moment both arrive", async () => {
    await startScene("nav2");
    const warnings: string[] = [];
    const errors: string[] = [];
    const { session, node: n } = await node(warnings, errors);
    const sizes = new Map<string, number>();
    for (const topic of ["/map", "/global_costmap/costmap"]) {
      n.createRawSubscription(topic, GRID_TYPE, (payload) => void sizes.set(topic, payload.byteLength), { qos: QoS.transientLocal });
    }
    await until("both maps", () => sizes.size === 2, 30_000);
    expect([...sizes.values()]).toEqual([gridBytes(2000), gridBytes(2000)]);
    expect(session.stats.reassembliesAbandoned).toBe(0);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("a 16 MB latched map arrives", async () => {
    await startScene("large-map");
    const warnings: string[] = [];
    const errors: string[] = [];
    const { node: n } = await node(warnings, errors);
    let size = 0;
    n.createRawSubscription("/large/map", GRID_TYPE, (payload) => (size = payload.byteLength), { qos: QoS.transientLocal });
    await until("the map", () => size > 0, 30_000);
    expect(size).toBe(gridBytes(4000));
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});
