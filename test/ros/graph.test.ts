// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { typeHash, standardRegistry } from "../../src/cdr/index.js";
import { createNode, QoS } from "../../src/ros/index.js";
import { MemoryRouter } from "./memory-transport.js";

const registry = standardRegistry();
const hash = (t: string): string => typeHash(registry, t);
const qos = "::,10:,:,:,,";
const ZID = "ab".padEnd(32, "0");

/** Declares the tokens of a remote node, as an rclcpp process would. */
function remote(router: MemoryRouter, tokens: string[]) {
  const t = router.connect();
  for (const k of tokens) t.declareToken(`@ros2_lv/0/${ZID}/${k}`);
  return t;
}

const FIB = "example_interfaces::action::dds_::Fibonacci";
const fibHash = (part: string): string => hash(`example_interfaces/action/Fibonacci${part}`);

const ROS_TOKENS = [
  "0/0/NN/%/%/talker",
  `0/1/MP/%/%/talker/%chatter/std_msgs::msg::dds_::String_/${hash("std_msgs/msg/String")}/${qos}`,
  "0/2/NN/%/%/fib_server".replace("0/2", "1/2"),
  `1/3/SS/%/%/fib_server/%fibonacci%_action%send_goal/${FIB}_SendGoal_/${fibHash("_SendGoal")}/${qos}`,
  `1/4/SS/%/%/fib_server/%fibonacci%_action%get_result/${FIB}_GetResult_/${fibHash("_GetResult")}/${qos}`,
  `1/5/SS/%/%/fib_server/%fibonacci%_action%cancel_goal/action_msgs::srv::dds_::CancelGoal_/${hash("action_msgs/srv/CancelGoal")}/${qos}`,
  `1/6/MP/%/%/fib_server/%fibonacci%_action%feedback/${FIB}_FeedbackMessage_/${fibHash("_FeedbackMessage")}/${qos}`,
  `1/7/MP/%/%/fib_server/%fibonacci%_action%status/action_msgs::msg::dds_::GoalStatusArray_/${hash("action_msgs/msg/GoalStatusArray")}/${qos}`,
  `1/8/SS/%/%/fib_server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${hash("example_interfaces/srv/AddTwoInts")}/${qos}`,
];

describe("graph", () => {
  test("lists nodes, topics with types, services and actions from tokens", async () => {
    const router = new MemoryRouter();
    remote(router, ROS_TOKENS);
    const node = createNode(router.connect(), { name: "web" });
    const graph = node.graph;
    await graph.ready;
    expect(graph.nodes().map((n) => n.fullName)).toEqual(["/fib_server", "/talker", "/web"]);
    expect(graph.topics()).toEqual([
      { name: "/chatter", types: ["std_msgs/msg/String"], publishers: 1, subscriptions: 0 },
      { name: "/fibonacci/_action/feedback", types: ["example_interfaces/action/Fibonacci_FeedbackMessage"], publishers: 1, subscriptions: 0 },
      { name: "/fibonacci/_action/status", types: ["action_msgs/msg/GoalStatusArray"], publishers: 1, subscriptions: 0 },
    ]);
    expect(graph.services().map((s) => [s.name, s.types])).toEqual([
      ["/add_two_ints", ["example_interfaces/srv/AddTwoInts"]],
      ["/fibonacci/_action/cancel_goal", ["action_msgs/srv/CancelGoal"]],
      ["/fibonacci/_action/get_result", ["example_interfaces/action/Fibonacci_GetResult"]],
      ["/fibonacci/_action/send_goal", ["example_interfaces/action/Fibonacci_SendGoal"]],
    ]);
    expect(graph.actions()).toEqual([{ name: "/fibonacci", types: ["example_interfaces/action/Fibonacci"], servers: 1, clients: 0 }]);
    const pubs = graph.publishers("/chatter");
    expect(pubs).toHaveLength(1);
    expect(pubs[0]?.node).toBe("/talker");
    expect(pubs[0]?.qos.depth).toBe(10);
    expect(pubs[0]?.typeHash).toBe(hash("std_msgs/msg/String"));
    expect(pubs[0]?.gid).toHaveLength(16);
  });

  test("our own entities appear, marked local", async () => {
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "web", namespace: "/ui" });
    node.createPublisher("/cmd", "geometry_msgs/msg/Twist");
    node.createSubscription("/cmd", "geometry_msgs/msg/Twist", () => undefined);
    node.createClient("/add", "example_interfaces/srv/AddTwoInts");
    const graph = node.graph;
    await graph.ready;
    expect(graph.nodes().map((n) => n.fullName)).toEqual(["/ui/web"]);
    expect(graph.topics()).toEqual([{ name: "/cmd", types: ["geometry_msgs/msg/Twist"], publishers: 1, subscriptions: 1 }]);
    expect(graph.publishers("/cmd")[0]?.local).toBe(true);
    expect(graph.clients("/add")).toHaveLength(1);
    expect(graph.services()).toEqual([]);
  });

  test("a second session sees the first's entities and they disappear on close", async () => {
    const router = new MemoryRouter();
    const t1 = router.connect();
    const node = createNode(t1, { name: "one" });
    node.createPublisher("/x", "std_msgs/msg/String");
    const second = createNode(router.connect(), { name: "two" });
    await second.graph.ready;
    expect(second.graph.nodes().map((n) => n.fullName)).toEqual(["/one", "/two"]);
    expect(second.graph.topics().map((t) => t.name)).toEqual(["/x"]);
    const events: string[] = [];
    second.graph.onChange((e) => events.push(`${e.type}:${e.entity.kind}`));
    node.close();
    expect(second.graph.nodes().map((n) => n.fullName)).toEqual(["/two"]);
    expect(second.graph.topics()).toEqual([]);
    expect(events).toEqual(["dropped:MP", "dropped:NN"]);
  });

  test("changes arrive as events and waitFor resolves on them", async () => {
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "web" });
    await node.graph.ready;
    const waiting = node.graph.waitFor(() => node.graph.topics().some((t) => t.name === "/late"), 2000);
    createNode(router.connect(), { name: "other" }).createPublisher("/late", "std_msgs/msg/String", { qos: QoS.transientLocal });
    expect(await waiting).toBe(true);
    expect(await node.graph.waitFor(() => false, 20)).toBe(false);
  });

  test("tokens that are not rmw_zenoh entities are ignored", async () => {
    const router = new MemoryRouter();
    router.connect().declareToken("@ros2_lv/0/zz/0/0/NN/%");
    const node = createNode(router.connect(), { name: "web" });
    await node.graph.ready;
    expect(node.graph.nodes().map((n) => n.fullName)).toEqual(["/web"]);
  });

  test("another domain is not seen", async () => {
    const router = new MemoryRouter();
    createNode(router.connect(), { name: "other", domainId: 5 });
    const node = createNode(router.connect(), { name: "web" });
    await node.graph.ready;
    expect(node.graph.nodes().map((n) => n.fullName)).toEqual(["/web"]);
  });
});
