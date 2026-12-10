// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { ddsTypeName, expandName, mangleName, normalizeNamespace, rosTypeName, topicKeyexpr } from "../../src/ros/names.js";
import { QoS, qosFromToken, qosToToken, toRmwQos } from "../../src/ros/qos.js";
import { entityKeyexpr, makeEntity, parseEntity, zidHex } from "../../src/ros/liveliness.js";

describe("names", () => {
  test("type names", () => {
    expect(ddsTypeName("geometry_msgs/msg/Twist")).toBe("geometry_msgs::msg::dds_::Twist_");
    expect(ddsTypeName("example_interfaces/srv/AddTwoInts")).toBe("example_interfaces::srv::dds_::AddTwoInts_");
    expect(ddsTypeName("example_interfaces/action/Fibonacci_SendGoal")).toBe("example_interfaces::action::dds_::Fibonacci_SendGoal_");
    expect(rosTypeName("geometry_msgs::msg::dds_::Twist_")).toBe("geometry_msgs/msg/Twist");
    expect(rosTypeName("not a ros type")).toBe("not a ros type");
  });

  test("topic names expand against the node", () => {
    expect(expandName("/chatter", "/", "n")).toBe("/chatter");
    expect(expandName("chatter", "/", "n")).toBe("/chatter");
    expect(expandName("chatter", "/robot", "n")).toBe("/robot/chatter");
    expect(expandName("~/state", "/robot", "n")).toBe("/robot/n/state");
    expect(expandName("~", "/", "n")).toBe("/n");
    expect(() => expandName("a//b", "/", "n")).toThrow();
    expect(() => expandName("", "/", "n")).toThrow();
    expect(() => expandName("has space", "/", "n")).toThrow();
  });

  test("namespaces are normalized", () => {
    expect(normalizeNamespace("")).toBe("/");
    expect(normalizeNamespace("robot/")).toBe("/robot");
    expect(normalizeNamespace("/a/b")).toBe("/a/b");
  });

  test("a topic's key expression drops the outer slashes", () => {
    expect(topicKeyexpr(7, "/chatter", "std_msgs::msg::dds_::String_", "RIHS01_ab")).toBe("7/chatter/std_msgs::msg::dds_::String_/RIHS01_ab");
    expect(topicKeyexpr(0, "/a/b/", "T", "H")).toBe("0/a/b/T/H");
  });

  test("mangling replaces slashes with percent signs", () => {
    expect(mangleName("/robot/ns")).toBe("%robot%ns");
  });
});

describe("qos tokens", () => {
  test("the rmw_zenoh default profile has an all-empty token", () => {
    expect(qosToToken({ ...toRmwQos(QoS.default), depth: 42 })).toBe("::,:,:,:,,");
  });

  test.each([
    ["rclcpp default (reliable, volatile, keep last 10)", QoS.default, "::,10:,:,:,,"],
    ["sensor data", QoS.sensorData, "2::,5:,:,:,,"],
    ["transient local keep last 1", QoS.transientLocal, ":1:,1:,:,:,,"],
    ["tf_static", QoS.staticTransforms, ":1:,100:,:,:,,"],
    ["keep all", { history: "keep_all", depth: 0 } as const, "::2,:,:,:,,"],
  ])("%s", (_name, profile, token) => {
    const rmw = toRmwQos(profile);
    expect(qosToToken(rmw)).toBe(token);
    expect(qosFromToken(token)).toEqual(rmw);
  });

  test("explicit deadlines and liveliness are encoded", () => {
    const rmw = toRmwQos({ deadline: { sec: 1, nsec: 500 }, liveliness: "manual_by_topic", livelinessLeaseDuration: { sec: 2, nsec: 0 } });
    expect(qosToToken(rmw)).toBe("::,10:1,500:,:3,2,0");
    expect(qosFromToken(qosToToken(rmw))).toEqual(rmw);
  });

  test("malformed tokens are rejected", () => {
    expect(qosFromToken("")).toBeUndefined();
    expect(qosFromToken("::,x:,:,:,,")).toBeUndefined();
    expect(qosFromToken("9::,:,:,:,,")).toBeUndefined();
    expect(qosFromToken("::,:,:,:,")).toBeUndefined();
  });
});

describe("entity tokens", () => {
  const node = { domain: 3, namespace: "/robot", name: "driver", enclave: "/" };

  test("the node token", () => {
    const e = makeEntity({ kind: "NN", zid: "abcd", nid: "0", id: "0", node });
    expect(e.keyexpr).toBe("@ros2_lv/3/abcd/0/0/NN/%/%robot/driver");
    expect(parseEntity(e.keyexpr)).toEqual(e);
  });

  test("a publisher token carries topic, type, hash and QoS", () => {
    const e = makeEntity({
      kind: "MP",
      zid: "abcd",
      nid: "0",
      id: "4",
      node,
      topic: { name: "/robot/scan", type: "sensor_msgs::msg::dds_::LaserScan_", hash: "RIHS01_00", qos: toRmwQos(QoS.sensorData) },
    });
    expect(e.keyexpr).toBe("@ros2_lv/3/abcd/0/4/MP/%/%robot/driver/%robot%scan/sensor_msgs::msg::dds_::LaserScan_/RIHS01_00/2::,5:,:,:,,");
    expect(parseEntity(e.keyexpr)).toEqual(e);
  });

  test("backends are the optional last component", () => {
    const e = makeEntity({
      kind: "MS",
      zid: "ab",
      nid: "0",
      id: "1",
      node: { ...node, namespace: "/" },
      topic: { name: "/image", type: "sensor_msgs::msg::dds_::Image_", hash: "RIHS01_00", qos: toRmwQos(QoS.default), backends: { cpu: "" } },
    });
    expect(e.keyexpr.endsWith("/::,10:,:,:,,/backends:cpu:")).toBe(true);
    const parsed = parseEntity(e.keyexpr);
    expect(parsed?.topic?.backends).toEqual({ cpu: "" });
    expect(entityKeyexpr(parsed as NonNullable<typeof parsed>)).toBe(e.keyexpr);
  });

  test("backend fields are escaped", () => {
    const e = makeEntity({
      kind: "MP",
      zid: "ab",
      nid: "0",
      id: "1",
      node,
      topic: { name: "/t", type: "T", hash: "H", qos: toRmwQos(), backends: { "cu:da": "m;1/2" } },
    });
    expect(e.keyexpr.endsWith("backends:cu%3Ada:m%3B1%2F2")).toBe(true);
    expect(parseEntity(e.keyexpr)?.topic?.backends).toEqual({ "cu:da": "m;1/2" });
  });

  test.each([
    "",
    "@ros2_lv/0/z/0/0/NN/%/%",
    "other/0/z/0/0/NN/%/%/n",
    "@ros2_lv/0/z/0/0/XX/%/%/n",
    "@ros2_lv/x/z/0/0/NN/%/%/n",
    "@ros2_lv/0/z/0/0/MP/%/%/n/%t/T/H",
    "@ros2_lv/0/z/0/0/MP/%/%/n/%t/T/H/bad",
  ])("%j is not an entity token", (key) => {
    expect(parseEntity(key)).toBeUndefined();
  });

  test("a Zenoh id is written with its bytes reversed", () => {
    expect(zidHex(Uint8Array.of(1, 2, 0xab))).toBe("ab0201");
  });
});
