// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { afterAll, beforeAll, expect, test } from "vitest";
import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import { ATTACHMENT_SIZE, encodeAttachment } from "../../src/ros/index.js";
import { alignedCopy, closeSessions, defs, fixedCosts, fixtures, type CaseDef } from "../../bench/pages/layer-cases.js";
import { TimingTransport } from "../../bench/pages/timing-transport.js";
import type { Sample, Transport } from "../../src/zenoh/index.js";

const codecs = createCodecs(standardRegistry());
const header = { stamp: { sec: 1, nanosec: 2 }, frame_id: "7" };

function add(name: string, type: string, topic: string, message: unknown): void {
  const attachment = encodeAttachment(1n, 123n, Uint8Array.from({ length: 16 }, (_, i) => i));
  fixtures.set(name, { name, type, keyexpr: `0/${topic}/x::msg::dds_::T_/RIHS01_00`, attachment, cdr: alignedCopy(codecs.encode(type, message)) });
}

let cases: CaseDef[] = [];

beforeAll(() => {
  add("bench_joint_state", "sensor_msgs/msg/JointState", "js", { header, name: ["a", "b"], position: [1, 2], velocity: [], effort: [] });
  add("bench_point_cloud2_1mb", "sensor_msgs/msg/PointCloud2", "pc", { header, height: 1, width: 4, fields: [], is_bigendian: false, point_step: 16, row_step: 64, data: new Uint8Array(300_000).fill(5), is_dense: true });
  add("bench_image_640x480", "sensor_msgs/msg/Image", "img", { header, height: 2, width: 2, encoding: "rgb8", is_bigendian: 0, step: 6, data: new Uint8Array(200_000).fill(9) });
  add("bench_twist_stamped", "geometry_msgs/msg/TwistStamped", "tw", { header, twist: { linear: { x: 1, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 1 } } });
  add("bench_pose_stamped", "geometry_msgs/msg/PoseStamped", "po", { header, pose: { position: { x: 1, y: 2, z: 3 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } });
  cases = defs();
});

afterAll(() => closeSessions());

test("every case prepares, runs and reports its payload size", async () => {
  expect(cases.length).toBeGreaterThan(20);
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  for (const c of cases) {
    const prep = await c.setup();
    prep.run();
    prep.run();
    if (c.payload !== "-") expect(c.bytes).toBe(fixtures.get(c.payload)?.cdr.byteLength);
  }
});

test("the transport cases deliver the replayed payload, fragmented when it exceeds a batch", async () => {
  const detail = async (op: string, payload: string): Promise<Record<string, unknown>> => {
    const c = cases.find((x) => x.layer === "transport" && x.op === op && x.payload === payload);
    if (!c) throw new Error(`no case ${op} ${payload}`);
    return (await c.setup()).detail ?? {};
  };
  expect((await detail("receive to Sample", "bench_joint_state"))["linkMessages"]).toBe(1);
  expect((await detail("receive to Sample", "bench_point_cloud2_1mb"))["linkMessages"]).toBeGreaterThan(1);
  expect((await detail("receive to Sample", "bench_image_640x480"))["linkMessages"]).toBeGreaterThan(1);
  expect((await detail("receive to Sample", "bench_joint_state"))["hasAttachment"]).toBe(true);
  expect((await detail("receive to Sample, timing on", "bench_joint_state"))["payloadOffsetMod8"]).toBe(4);
});

test("the ros dispatch cases hand every replayed sample to the handler, also with ordering and de-duplication on", async () => {
  for (const op of ["dispatch, volatile", "dispatch, transient local", "dispatch, volatile, timing transport"]) {
    const c = cases.find((x) => x.layer === "ros" && x.op === op && x.payload === "bench_joint_state");
    if (!c) throw new Error(`no case ${op}`);
    const prep = await c.setup();
    const counts = new Set<unknown>();
    for (let i = 0; i < 5; i++) counts.add(prep.run());
    // The handler count rises with every run: no sample is dropped as a duplicate.
    expect(counts.size).toBe(5);
  }
});

test("the timing transport hands the handler the readings of the sample being delivered", () => {
  const handlers: ((s: Sample) => void)[] = [];
  const inner = {
    declareSubscriber: (_k: string, h: (s: Sample) => void) => {
      handlers.push(h);
      return { id: 1, undeclare: () => undefined };
    },
  } as unknown as Transport;
  const t = new TimingTransport(inner);
  let seen: unknown;
  t.declareSubscriber("k", () => {
    seen = t.current;
  });
  const timing = { firstFragmentAt: 1, lastFragmentAt: 2, reassembledAt: 3 };
  handlers[0]?.({ keyexpr: "k", kind: "put", payload: new Uint8Array(1), timing });
  expect(seen).toBe(timing);
  handlers[0]?.({ keyexpr: "k", kind: "put", payload: new Uint8Array(1) });
  expect(seen).toBeUndefined();
});

test("fixed costs: the attachment adds its 33 bytes plus framing, and the entity tokens are counted", async () => {
  const fixed = await fixedCosts();
  expect(fixed.attachmentBytes).toBe(ATTACHMENT_SIZE);
  for (const p of fixed.push) {
    const added = p.withAttachment - p.withoutAttachment;
    expect(added).toBeGreaterThanOrEqual(ATTACHMENT_SIZE);
    expect(added).toBeLessThanOrEqual(ATTACHMENT_SIZE + 4);
    expect(p.mappedKeyWithAttachment).toBeLessThan(p.withAttachment);
  }
  const tokens = (label: string): number => fixed.tokens.find((t) => t.entity === label)?.tokens.length ?? -1;
  expect(tokens("node")).toBe(1);
  expect(tokens("publisher, volatile")).toBe(1);
  expect(tokens("publisher, transient local")).toBe(2);
  expect(tokens("subscription, volatile (JointState)")).toBe(1);
  expect(fixed.tokens.find((t) => t.entity === "subscription, buffer fields (PointCloud2)")?.subscribers).toBe(2);
  expect(tokens("service client")).toBe(1);
});
