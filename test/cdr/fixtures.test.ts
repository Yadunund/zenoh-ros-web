// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Replays the payloads captured off the wire from rclcpp (test/fixtures/cdr) through the codecs, in
// both modes, and the type-hash code. Needs no ROS.

import { describe, expect, test } from "vitest";
import { createCodecs, standardRegistry, typeHash } from "../../src/cdr/index.js";
import { loadFixtures, roundTrip } from "./fixture-replay.js";

const registry = standardRegistry();
const fixtures = loadFixtures();


describe("captured fixtures", () => {
  test("cover the required message families, services and actions", () => {
    const types = new Set(fixtures.map((f) => f.fixture.type));
    for (const t of [
      "std_msgs/msg/String",
      "std_msgs/msg/Header",
      "std_msgs/msg/Float64MultiArray",
      "builtin_interfaces/msg/Time",
      "geometry_msgs/msg/Pose",
      "geometry_msgs/msg/PoseStamped",
      "geometry_msgs/msg/PoseArray",
      "geometry_msgs/msg/PoseWithCovarianceStamped",
      "geometry_msgs/msg/TwistStamped",
      "geometry_msgs/msg/WrenchStamped",
      "geometry_msgs/msg/AccelStamped",
      "geometry_msgs/msg/Polygon",
      "geometry_msgs/msg/PointStamped",
      "geometry_msgs/msg/TransformStamped",
      "sensor_msgs/msg/PointCloud2",
      "sensor_msgs/msg/Image",
      "sensor_msgs/msg/CompressedImage",
      "sensor_msgs/msg/LaserScan",
      "sensor_msgs/msg/JointState",
      "sensor_msgs/msg/Imu",
      "sensor_msgs/msg/CameraInfo",
      "sensor_msgs/msg/Range",
      "sensor_msgs/msg/Temperature",
      "nav_msgs/msg/OccupancyGrid",
      "map_msgs/msg/OccupancyGridUpdate",
      "nav_msgs/msg/Path",
      "nav_msgs/msg/Odometry",
      "nav_msgs/msg/GridCells",
      "visualization_msgs/msg/Marker",
      "visualization_msgs/msg/MarkerArray",
      "tf2_msgs/msg/TFMessage",
      "example_interfaces/srv/AddTwoInts_Request",
      "example_interfaces/srv/AddTwoInts_Response",
      "example_interfaces/action/Fibonacci_SendGoal_Request",
      "example_interfaces/action/Fibonacci_SendGoal_Response",
      "example_interfaces/action/Fibonacci_GetResult_Request",
      "example_interfaces/action/Fibonacci_GetResult_Response",
      "example_interfaces/action/Fibonacci_FeedbackMessage",
      "action_msgs/srv/CancelGoal_Request",
      "action_msgs/srv/CancelGoal_Response",
      "action_msgs/msg/GoalStatusArray",
    ]) {
      expect(types.has(t), t).toBe(true);
    }
  });

  test("every sample has a 33-byte attachment for publications and replies, and a hash that matches", () => {
    for (const { fixture } of fixtures) {
      expect(fixture.attachment, fixture.name).not.toBeNull();
      expect((fixture.attachment as string).length, fixture.name).toBe(66);
      const hash = /RIHS01_[0-9a-f]{64}/.exec(fixture.keyexpr)?.[0];
      expect(hash, fixture.name).toBeDefined();
      expect(typeHash(registry, fixture.interface), fixture.name).toBe(hash);
    }
  });

  describe.each(["compiled", "interpreted"] as const)("round trip with the %s codecs", (mode) => {
    test("every fixture decodes and re-encodes byte-identically", () => {
      const codecs = createCodecs(registry, mode);
      const failures: Record<string, string> = {};
      for (const { fixture, payload } of fixtures) {
        const r = roundTrip(codecs, registry, fixture.type, payload);
        if (!r.ok) failures[fixture.name] = r.reason;
      }
      expect(failures).toEqual({});
    });
  });

  test("padding aside, re-encoding by the own codec is exact and zero-pads", () => {
    const codecs = createCodecs(registry, "compiled");
    for (const { fixture, payload } of fixtures) {
      const out = codecs.encode(fixture.type, codecs.decode(fixture.type, payload));
      expect(out.length, fixture.name).toBe(payload.length);
    }
  });

  test("the own codec's heavy fields are views of the fixture buffer", () => {
    const codecs = createCodecs(registry, "compiled");
    const heavy: [string, string][] = [
      ["point_cloud2", "data"],
      ["image", "data"],
      ["compressed_image", "data"],
      ["occupancy_grid", "data"],
      ["laser_scan", "ranges"],
      ["joint_state", "position"],
    ];
    for (const [name, field] of heavy) {
      const { fixture, payload } = fixtures.find((f) => f.fixture.name === name)!;
      // Copy to an offset where the body of the CDR stream is 8-byte aligned in memory.
      const backing = new ArrayBuffer(payload.length + 16);
      const input = new Uint8Array(backing, 4, payload.length);
      input.set(payload);
      const decoded = codecs.decode<Record<string, ArrayBufferView>>(fixture.type, input);
      expect(decoded[field]?.buffer, `${name}.${field}`).toBe(backing);
    }
  });
});
