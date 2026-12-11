// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: the `domainId` of a viewer opened from a url and of the connection the Worker hosts open
// (`connectNode`). A talker runs on ROS domain 5 (`ROS_DOMAIN_ID` of the publisher process); a node on
// domain 5 receives it and a node on the default domain does not.
// Skipped when the ROS installation is missing.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createViewer, connectNode, type FrameScheduler, type RendererLike } from "../../src/viz/index.js";
import { LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const DOMAIN = 5;
const STRING = "example_interfaces/msg/String";

const renderer: RendererLike = {
  render: () => undefined,
  setSize: () => undefined,
  setPixelRatio: () => undefined,
  dispose: () => undefined,
};
const scheduler: FrameScheduler = { request: () => 0, cancel: () => undefined };

describe.skipIf(!LIVE_AVAILABLE)("live: the domain of a viewer and of a Worker's connection", () => {
  let env: LiveEnv;

  beforeAll(async () => {
    env = await LiveEnv.start();
    env.spawnRos("talker-domain", "demo_nodes_cpp/talker", [], { ROS_DOMAIN_ID: String(DOMAIN) });
  });

  afterAll(async () => {
    await env.stop();
  });

  test("connectNode on the publisher's domain receives its messages", async () => {
    const conn = await connectNode(env.wsUrl, "domain_probe", undefined, DOMAIN);
    try {
      const got: string[] = [];
      conn.node.createSubscription("/chatter", STRING, (m) => got.push((m as { data: string }).data));
      await until("chatter on domain 5", () => got.length >= 2);
      expect(got[0]).toMatch(/^Hello World: \d+$/);
    } finally {
      conn.close();
    }
  });

  test("a viewer created with a url and domainId subscribes on that domain", async () => {
    const viewer = await createViewer({ mode: "main", url: env.wsUrl, domainId: DOMAIN, renderer, scheduler });
    try {
      const got: string[] = [];
      viewer.local!.node!.createSubscription("/chatter", STRING, (m) => got.push((m as { data: string }).data));
      await until("chatter through the viewer", () => got.length >= 2);
    } finally {
      viewer.dispose();
    }
  });

  test("the default domain does not receive it", async () => {
    const conn = await connectNode(env.wsUrl, "domain_probe_default");
    try {
      const got: string[] = [];
      conn.node.createSubscription("/chatter", STRING, (m) => got.push((m as { data: string }).data));
      await new Promise((r) => setTimeout(r, 2500));
      expect(got).toEqual([]);
    } finally {
      conn.close();
    }
  });
});
