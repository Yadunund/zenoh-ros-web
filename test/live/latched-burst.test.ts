// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: a deep latched history read by a process whose event loop is blocked while the replies
// arrive, as a page is while it parses meshes. The router drops replies its link cannot take, so the
// subscription has to notice what is missing and ask again. Skipped when the ROS installation is missing.

import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createContext, createNode, QoS } from "../../src/ros/index.js";
import { Session } from "../../src/zenoh/index.js";
import { LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const COUNT = 60;
const SIZE = 200_000;
const BLOCK_MS = 1500;

describe.skipIf(!LIVE_AVAILABLE)("live: a deep latched history and a busy reader", () => {
  let env: LiveEnv;

  beforeAll(async () => {
    env = await LiveEnv.start();
    const publisher = env.spawnPython("latched-burst", path.join(import.meta.dirname, "latched_burst.py"), ["/burst", String(COUNT), String(SIZE)]);
    await until("the latched publisher", () => env.log(publisher).includes("latched_burst ready"), 30_000);
  });

  afterAll(async () => {
    await env.stop();
  });

  test("a burst published while the subscriber is busy arrives whole once another sample follows", async () => {
    const session = await Session.open(env.wsUrl);
    const errors: string[] = [];
    const context = createContext(session, { onError: (e) => errors.push(e.message) });
    const got: number[] = [];
    createNode(context, { name: "busy_reader" }).createSubscription(
      "/burst_live",
      "std_msgs/msg/String",
      (m) => {
        got.push(Number.parseInt(m.data.slice(0, 8), 10));
        if (got.length > 1) return;
        const end = performance.now() + BLOCK_MS;
        while (performance.now() < end);
      },
      { qos: { ...QoS.transientLocal, depth: COUNT } },
    );
    env.spawnPython("burst-live", path.join(import.meta.dirname, "latched_burst.py"), ["/burst_live", String(COUNT), String(SIZE), "3"]);
    try {
      await until("the burst", () => got.length >= COUNT || errors.length > 0, 45_000);
      expect(errors).toEqual([]);
      expect(got).toEqual(Array.from({ length: COUNT }, (_, i) => i));
    } finally {
      context.close();
      session.close();
    }
  });

  test.each([2, 5, 12, 30])("every sample arrives once and in order when the loop blocks %i ms after subscribing", async (delayMs) => {
    const session = await Session.open(env.wsUrl);
    const errors: string[] = [];
    const context = createContext(session, { onError: (e) => errors.push(e.message) });
    const got: number[] = [];
    createNode(context, { name: "busy_reader" }).createSubscription("/burst", "std_msgs/msg/String", (m) => got.push(Number.parseInt(m.data.slice(0, 8), 10)), { qos: { ...QoS.transientLocal, depth: COUNT } });
    setTimeout(() => {
      const end = performance.now() + BLOCK_MS;
      while (performance.now() < end);
    }, delayMs);
    try {
      await until("the history", () => got.length >= COUNT || errors.length > 0, 45_000);
      expect(errors).toEqual([]);
      expect(got).toEqual(Array.from({ length: COUNT }, (_, i) => i));
    } finally {
      context.close();
      session.close();
    }
  });
});
