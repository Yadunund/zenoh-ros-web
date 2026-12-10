// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { STANDARD_DEFINITIONS, standardRegistry, splitName } from "../../src/cdr/index.js";
import { RosTypes } from "../../src/ros/types.js";
import { generateTypes } from "../../scripts/gen-types.js";

describe("buffer fields", () => {
  const types = new RosTypes(standardRegistry());

  test("the bundled messages with an unbounded uint8[] directly or through a nested message", () => {
    // Direct: the set `grep -l "sequence<uint8>" share/*/msg/*.idl` finds in the ROS installation.
    // Nested: Marker (through MeshFile) and what contains it; the live tier confirms against rclcpp
    // publishers that Marker and MarkerArray tokens carry the backends component.
    const expected = [
      "example_interfaces/msg/UInt8MultiArray",
      "map_msgs/msg/PointCloud2Update",
      "point_cloud_interfaces/msg/CompressedPointCloud2",
      "sensor_msgs/msg/CompressedImage",
      "sensor_msgs/msg/Image",
      "sensor_msgs/msg/PointCloud2",
      "std_msgs/msg/UInt8MultiArray",
      "visualization_msgs/msg/InteractiveMarker",
      "visualization_msgs/msg/InteractiveMarkerControl",
      "visualization_msgs/msg/InteractiveMarkerInit",
      "visualization_msgs/msg/InteractiveMarkerUpdate",
      "visualization_msgs/msg/Marker",
      "visualization_msgs/msg/MarkerArray",
      "visualization_msgs/msg/MeshFile",
    ];
    const found = Object.keys(STANDARD_DEFINITIONS)
      .filter((n) => splitName(n).kind === "msg" && types.hasBufferFields(n))
      .sort();
    expect(found).toEqual(expected);
  });

  test("a message nesting one is buffer-aware too; bounded and byte arrays are not", () => {
    const r = standardRegistry();
    r.addMessage("t/msg/Holder", "sensor_msgs/Image image");
    r.addMessage("t/msg/Bounded", "uint8[<=4] data\nbyte[] raw\nuint8[3] fixed");
    r.addMessage("t/msg/Chars", "char[] data");
    const t = new RosTypes(r);
    expect(t.hasBufferFields("t/msg/Holder")).toBe(true);
    expect(t.hasBufferFields("t/msg/Bounded")).toBe(false);
    expect(t.hasBufferFields("t/msg/Chars")).toBe(true);
  });
});

describe("generated types", () => {
  test("src/ros/standard-types.ts is what scripts/gen-types.ts generates", () => {
    const file = readFileSync(path.join(import.meta.dirname, "../../src/ros/standard-types.ts"), "utf8");
    expect(file).toBe(generateTypes());
  });

  test("64-bit integers are bigint and byte arrays are Uint8Array", () => {
    const text = generateTypes().replace(/\/\*\*.*?\*\/ ?/g, "");
    expect(text).toContain('"example_interfaces/srv/AddTwoInts": {');
    expect(text).toMatch(/request: \{\s+a: bigint;\s+b: bigint;/);
    expect(text).toMatch(/"sensor_msgs\/msg\/Image": \{[^}]*data: Uint8Array;/);
    expect(text).toMatch(/"nav_msgs\/msg\/Odometry": \{[^}]*pose: StandardMessages\["geometry_msgs\/msg\/PoseWithCovariance"\]/);
    expect(text).toMatch(/covariance: Float64Array;/);
  });
});
