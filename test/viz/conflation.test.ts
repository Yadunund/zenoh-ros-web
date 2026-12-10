// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Conflation of topic displays: a display that shows only its latest message converts the newest one
// at the next frame and counts the ones it replaced; displays whose converter must see every message
// (decay, odometry history) and displays with `conflate: false` convert each message on arrival, in order.

import { Group, type Object3D } from "three";
import { afterEach, describe, expect, test } from "vitest";
import { createNode } from "../../src/ros/index.js";
import { ringOf } from "../../src/viz/builtin/decay.js";
import { DisplayHost, TopicDisplay, type Converter } from "../../src/viz/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";

const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
const objectOf = (d: TopicDisplay): Object3D => (d as unknown as { object: Object3D }).object;

const hosts: DisplayHost[] = [];
afterEach(() => {
  for (const h of hosts.splice(0)) h.dispose();
});

function setup(): { host: DisplayHost; renders: () => number; pub: ReturnType<typeof createNode> } {
  const router = new MemoryRouter();
  const pub = createNode(router.connect(), { name: "pub" });
  let renders = 0;
  const host = new DisplayHost({ node: createNode(router.connect(), { name: "viewer" }), fixedFrame: "map", requestRender: () => renders++ });
  hosts.push(host);
  return { host, renders: () => renders, pub };
}

/** A converter that records the x of every PointStamped it converts. */
function recorder(seen: number[], everyMessage = false): Converter<{ point: { x: number } }, Group> {
  return {
    messageType: "geometry_msgs/msg/PointStamped",
    create: () => new Group(),
    update: (_o, m) => {
      seen.push(m.point.x);
    },
    everyMessage: () => everyMessage,
  };
}

function display(host: DisplayHost, converter: Converter<never, Group>, options: Record<string, unknown>): TopicDisplay {
  const d = new TopicDisplay("recorder", converter as unknown as Converter, options);
  host.add(d);
  return d;
}

describe("conflation", () => {
  test("messages between two frames: only the newest is converted, at the frame, and the others count as conflated", async () => {
    const { host, renders, pub } = setup();
    const seen: number[] = [];
    const d = display(host, recorder(seen) as unknown as Converter<never, Group>, { topic: "/p" });
    const p = pub.createPublisher("/p", "geometry_msgs/msg/PointStamped");
    await tick();
    for (let i = 1; i <= 5; i++) p.publish({ header: { frame_id: "map" }, point: { x: i } });
    await tick();
    expect(seen).toEqual([]);
    expect(renders()).toBeGreaterThan(0);
    host.update(0);
    expect(seen).toEqual([5]);
    expect(d.stats()).toMatchObject({ messages: 5, conflated: 4 });
    expect(d.messages).toBe(1);
    // Nothing new: the next frame converts nothing.
    host.update(16);
    expect(seen).toEqual([5]);
    p.publish({ header: { frame_id: "map" }, point: { x: 6 } });
    await tick();
    host.update(32);
    expect(seen).toEqual([5, 6]);
    expect(d.stats()).toMatchObject({ messages: 6, conflated: 4 });
  });

  test("a converter that must see every message, and `conflate: false`, convert each message on arrival in order", async () => {
    const { host, pub } = setup();
    const every: number[] = [];
    const off: number[] = [];
    display(host, recorder(every, true) as unknown as Converter<never, Group>, { topic: "/p" });
    const d2 = display(host, recorder(off) as unknown as Converter<never, Group>, { topic: "/p", conflate: false });
    const p = pub.createPublisher("/p", "geometry_msgs/msg/PointStamped");
    await tick();
    for (let i = 1; i <= 4; i++) p.publish({ header: { frame_id: "map" }, point: { x: i } });
    await tick();
    expect(every).toEqual([1, 2, 3, 4]);
    expect(off).toEqual([1, 2, 3, 4]);
    expect(d2.stats()).toMatchObject({ messages: 4, conflated: 0 });
  });

  test("a display that starts to need every message converts the message it was holding first", async () => {
    const { host, pub } = setup();
    const seen: number[] = [];
    let every = false;
    const conv = { ...recorder(seen), everyMessage: () => every };
    display(host, conv as unknown as Converter<never, Group>, { topic: "/p" });
    const p = pub.createPublisher("/p", "geometry_msgs/msg/PointStamped");
    await tick();
    p.publish({ header: { frame_id: "map" }, point: { x: 1 } });
    p.publish({ header: { frame_id: "map" }, point: { x: 2 } });
    await tick();
    every = true;
    p.publish({ header: { frame_id: "map" }, point: { x: 3 } });
    await tick();
    expect(seen).toEqual([2, 3]);
  });

  test("decaying point clouds and laser scans keep every message; without decay only the newest per frame", async () => {
    const { host, pub } = setup();
    const cloud = host.registry.create("point-cloud", { topic: "/cloud", decay: 100 }) as TopicDisplay;
    const latest = host.registry.create("point-cloud", { topic: "/cloud" }) as TopicDisplay;
    const scan = host.registry.create("laser-scan", { topic: "/scan", decay: 100 }) as TopicDisplay;
    host.add(cloud);
    host.add(latest);
    host.add(scan);
    const cp = pub.createPublisher("/cloud", "sensor_msgs/msg/PointCloud2");
    const sp = pub.createPublisher("/scan", "sensor_msgs/msg/LaserScan");
    await tick();
    const fields = ["x", "y", "z"].map((name, i) => ({ name, offset: i * 4, datatype: 7, count: 1 }));
    for (let i = 1; i <= 3; i++) {
      const data = new Uint8Array(new Float32Array([i, 0, 0]).buffer);
      cp.publish({ header: { stamp: { sec: i, nanosec: 0 }, frame_id: "map" }, height: 1, width: 1, fields, point_step: 12, row_step: 12, data, is_dense: true });
      sp.publish({ header: { stamp: { sec: i, nanosec: 0 }, frame_id: "map" }, angle_min: 0, angle_increment: 0.1, range_min: 0, range_max: 10, ranges: [1, 2] });
    }
    await tick();
    host.update(0);
    expect(ringOf(objectOf(cloud))!.segments).toHaveLength(3);
    expect(ringOf(objectOf(scan))!.segments).toHaveLength(3);
    expect(latest.stats()).toMatchObject({ messages: 3, conflated: 2 });
    expect(latest.messages).toBe(1);
  });

  test("odometry with a history keeps every message; with one pose it conflates", async () => {
    const { host, pub } = setup();
    const history = host.registry.create("odometry", { topic: "/odom", keep: 10, positionTolerance: 0, angleTolerance: 0 }) as TopicDisplay;
    const single = host.registry.create("odometry", { topic: "/odom", keep: 1 }) as TopicDisplay;
    host.add(history);
    host.add(single);
    const op = pub.createPublisher("/odom", "nav_msgs/msg/Odometry");
    await tick();
    for (let i = 1; i <= 3; i++) op.publish({ header: { frame_id: "map" }, pose: { pose: { position: { x: i }, orientation: { w: 1 } } } });
    await tick();
    host.update(0);
    expect(history.messages).toBe(3);
    expect(single.messages).toBe(1);
    expect(single.stats().conflated).toBe(2);
  });
});
